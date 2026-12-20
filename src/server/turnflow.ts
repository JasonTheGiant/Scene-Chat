import { CAMERA_STILL, turnKindOf } from '../shared/types'
import { pointLine, summary as checkSummary } from './picturecheck'
import type { Chat, DirectorOutput, FlowOutput, FlowOutputId, FlowStep, FlowStepId, FlowUse, ModelCalls, Pov, RuleSelection, SceneImage, SceneVideo, Settings, Swipe, TurnFlow, TurnStep, VideoPromptPieces } from '../shared/types'

/**
 * How a turn was made, step by step, read from what is kept with it: which steps it had, what each
 * wrote, which later step took what, and what each call to a text model was given and cost
 * (Swipe.calls, kept by calls.ts). Only what the turn has is in it: a turn sent as text has no
 * picture.
 *
 * It is the data of the chat's "How this turn was made" view (TurnFlow.tsx) and of the lab's
 * chat_turn_flow, so both say the same.
 */

/** A step's calls as the view shows them. */
function useOf(c: ModelCalls | undefined): FlowUse | undefined {
  if (!c) return undefined
  const sent = c.fixed + c.rules + c.material
  // the service's own count for the last call, shared out by length; without one, the lengths themselves
  const tokens = c.lastPromptTokens !== undefined && sent > 0
  const share = (n: number): number => (tokens ? Math.round((c.lastPromptTokens! * n) / sent) : n)
  return {
    model: c.model,
    calls: c.calls,
    seconds: Math.round(c.ms / 100) / 10,
    promptTokens: c.promptTokens,
    completionTokens: c.completionTokens,
    cost: c.cost,
    given: { fixed: share(c.fixed), rules: share(c.rules), material: share(c.material), unit: tokens ? 'tokens' : 'characters' },
    wrote: { characters: c.wrote, tokens: c.lastCompletionTokens }
  }
}

const plus = (a: number | undefined, b: number | undefined): number | undefined => (a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0))

/** Several steps' calls as one (the video wording, which is made of up to six kinds of call). */
function together(list: ModelCalls[]): FlowUse | undefined {
  if (!list.length) return undefined
  const uses = list.map((c) => useOf(c)!)
  const tokens = uses.every((u) => u.given.unit === 'tokens')
  // one unit for the whole: tokens when every call was counted, the lengths otherwise
  const given = (key: 'fixed' | 'rules' | 'material'): number => (tokens ? uses.reduce((n, u) => n + u.given[key], 0) : list.reduce((n, c) => n + c[key], 0))
  const models = [...new Set(list.map((c) => c.model))]
  return {
    model: models.join(', '),
    calls: list.reduce((n, c) => n + c.calls, 0),
    seconds: Math.round(list.reduce((n, c) => n + c.ms, 0) / 100) / 10,
    promptTokens: list.reduce<number | undefined>((n, c) => plus(n, c.promptTokens), undefined),
    completionTokens: list.reduce<number | undefined>((n, c) => plus(n, c.completionTokens), undefined),
    cost: list.reduce<number | undefined>((n, c) => plus(n, c.cost), undefined),
    given: { fixed: given('fixed'), rules: given('rules'), material: given('material'), unit: tokens ? 'tokens' : 'characters' },
    wrote: { characters: list.reduce((n, c) => n + c.wrote, 0), tokens: list.reduce<number | undefined>((n, c) => plus(n, c.lastCompletionTokens), undefined) }
  }
}

const VIDEO_CALLS: { step: TurnStep; name: string }[] = [
  { step: 'turnTags', name: 'Which kinds of moment the turn is' },
  { step: 'videoLine', name: 'The line said in it' },
  { step: 'videoDirection', name: 'What happens in it' },
  { step: 'videoBeats', name: 'What happens in each part' },
  { step: 'videoOpening', name: "The first frame, rewritten into the video model's format" },
  { step: 'videoPrompt', name: 'The changes of the motion prompt' },
  { step: 'sound', name: 'The sound prompt' }
]

const len = (...texts: (string | undefined | null)[]): number => texts.reduce((n: number, t) => n + (t?.length ?? 0), 0)
const staged = (figures: { who: string; place: string; doing: string }[] | undefined): number => (figures ?? []).reduce((n, f) => n + len(f.who, f.place, f.doing), 0)
const yes = (b: unknown): string => (b ? 'yes' : 'no')

const leftOutOf = (r: RuleSelection | undefined): FlowStep['leftOut'] => (r?.leftOut?.length || r?.givenAfterAll?.length ? { characters: r.characters ?? 0, lines: r.leftOut ?? [], givenAfterAll: r.givenAfterAll } : undefined)

/** A caption that was written once more for the "@expect" lines of its rules (pipeline.ts heldToRules). */
const expectedOf = (r: RuleSelection | undefined): FlowStep['retried'] =>
  r?.expected && {
    why: 'Its first caption did not have what these rules ask for (the words after @expect). It wrote once more, shown the rules again.',
    found: r.expected.lacked,
    outcome:
      r.expected.retry === 'error'
        ? 'The second call failed; the first caption is used.'
        : r.expected.kept === 'retry'
          ? r.expected.retry === 'passed'
            ? 'The second caption has it, and is used.'
            : 'The second caption still lacks some of it, but less, and is used.'
          : 'The second caption lacks as much; the first caption is used.',
    left: r.expected.left
  }

/** Rule isolation: a step that wrote for a model with no rules for it yet (SceneImage.unguided, SceneVideo.unguided). */
const unguidedOf = (blocks: string[] | undefined): Pick<FlowStep, 'unguided'> => (blocks?.length ? { unguided: { says: NO_RULES, blocks: [...blocks] } } : {})
export const NO_RULES = 'no rules for this model'

/** A direction that was made once more for the "@expect" lines of director.extra (pipeline.ts directed). */
const heldOf = (r: RuleSelection | undefined): FlowStep['retried'] =>
  r?.expected && {
    why:
      r.expected.retry === 'skipped'
        ? 'Its direction did not have what these rules of director.extra ask for (the fields and words after @expect). It was not directed again: in the reply before this one a second answer did not have them either.'
        : 'Its first direction did not have what these rules of director.extra ask for (the fields and words after @expect). It directed once more, shown the rules again.',
    found: r.expected.lacked,
    outcome:
      r.expected.retry === 'skipped'
        ? 'The first answer is used. The rule line or its @expect words need another look: they may ask for something this picture does not have.'
        : r.expected.retry === 'error'
        ? 'The second call failed; the first answer is used.'
        : r.expected.kept === 'retry'
          ? r.expected.retry === 'passed'
            ? 'The second answer has it, and is used.'
            : 'The second answer still lacks some of it, and is used.'
          : 'The second answer had more wrong with it; the first answer is used.',
    left: r.expected.left
  }

/** The director's second answer, whatever it was for: its first frame, rules it is held to, or both (one second answer serves both). */
const directedTwice = (f: DirectorOutput['image']['firstFrame'], r: RuleSelection | undefined): FlowStep['retried'] => {
  const frame = f?.found.length || !r?.expected ? retriedOf(f) : undefined
  const held = heldOf(r)
  if (!frame || !held) return frame ?? held
  const left = [...(frame.left ?? []), ...(held.left ?? [])]
  return {
    why: `${frame.why.replace(/ It directed once more, told so\.$/, '')} And: ${held.why}`,
    found: [...frame.found, ...held.found],
    outcome: f?.retry === 'error' ? frame.outcome : f?.kept === 'first' ? 'The second answer had more wrong with it; the first answer is used.' : left.length ? 'The second answer still has some of it, and is used.' : 'The second answer has none of it, and is used.',
    left: left.length ? left : undefined
  }
}

const retriedOf = (f: DirectorOutput['image']['firstFrame']): FlowStep['retried'] =>
  f && {
    why: [
      !f.about || f.about.includes('first-beat') ? "Its first frame was already the moment after the video's first beat, so the video would have started at its end." : '',
      f.about?.includes('position')
        ? 'The message the reply answers states a position as already reached, and its first frame was still the moment before that position, or its video played the way into it again.'
        : '',
      f.about?.includes('action')
        ? 'The message the reply answers says that a contact is made or an activity is going on, and its first frame was still the moment before it, or its video started it over.'
        : '',
      f.about?.includes('staging') ? 'Its staging gave a figure two postures or places for the one instant of the first frame.' : '',
      f.about?.includes('first-move') ? "Its first frame already had a figure in the position that figure's first move in the video ends in, so the video could not play that move." : '',
      f.about?.includes('released') ? 'Its video moved an object away (let go of, dropped, rolling off) that its first frame did not show in its place.' : '',
      'It directed once more, told so.'
    ]
      .filter(Boolean)
      .join(' '),
    found: f.found,
    outcome:
      f.retry === 'passed'
        ? f.about?.some((a) => a !== 'first-beat')
          ? 'The second answer has none of it, and is used.'
          : 'The second answer starts before the first beat, and is used.'
        : f.retry === 'error'
          ? 'The second call failed; the first answer is used.'
          : f.kept === 'retry'
            ? 'The second answer still has some of it, but less, and is used.'
            : 'The second answer had more of it; the first answer is used.',
    left: f.left
  }

const stateOf =(image: { status: string; error?: string } | undefined): Pick<FlowStep, 'state' | 'error'> =>
  !image || image.status === 'done' ? {} : image.status === 'error' ? { state: 'failed', error: image.error } : { state: 'making' }

const madeWith = (image: SceneImage): string => [image.unet, ...(image.loras ?? []).map((l) => l.name)].filter(Boolean).join(' + ')

/** Where a piece of the line went, in words. */
const LINE_AT: Record<NonNullable<VideoPromptPieces['lines']>[number]['at'], string> = {
  marker: 'put in at its marker',
  end: 'put in after the changes (no marker for it)',
  'in the changes': 'already in the changes, not put in again',
  'left out': 'not put in (the dialogue template is empty)'
}

/** How the app put a video's motion prompts together, part by part, in lengths only (SceneVideo.pieces), and the blocks it had no text for. */
function assembledOf(video: SceneVideo): FlowStep['assembled'] {
  const list = video.pieces ?? []
  if (!list.some(Boolean) && !video.unguided?.length) return undefined
  const lines: string[] = []
  list.forEach((p, i) => {
    const part = list.length > 1 ? `Part ${i + 1}: ` : ''
    if (!p) return void lines.push(`${part}a prompt the app did not put together (written before, or fallen back on)`)
    const input = p.input === 'end' ? 'a video that ends on a picture' : p.input === 'extend' ? 'a continuation' : 'a video from a picture'
    lines.push(
      `${part}for ${input}; ${p.opening ? `the opening ${p.opening.length} characters (${p.openingFrom === 'converted' ? 'the caption rewritten for the video model' : 'the caption word for word'})` : 'no opening (it continues the clip before)'}; the changes ${p.changes.length} characters`
    )
    if (p.openingNote) lines.push(`${part}the opening: ${p.openingNote}`)
    p.lines?.forEach((l, j) => lines.push(`${part}piece ${j + 1} of the line (${l.say.length} characters): ${LINE_AT[l.at]}`))
    if (p.markersRemoved) lines.push(`${part}${p.markersRemoved} marker${p.markersRemoved === 1 ? '' : 's'} with no piece taken out`)
  })
  if (video.unguided?.length) lines.push(`No rules for this model: ${video.unguided.join(', ')} had no text for it, so the prompt was written without model guidance.`)
  const put = list.filter(Boolean).length
  return {
    summary: put ? `Put together by the app${list.length > 1 ? ` (${put} of ${list.length} prompts)` : ''}${video.unguided?.length ? ' · no rules for this model' : ''}` : 'No rules for this model',
    lines,
    ...(video.unguided?.length ? { unguided: video.unguided } : {})
  }
}

export function flowOf(o: { chat: Chat; message: { id: string }; index: number; swipe: Swipe; settings: Settings }): TurnFlow {
  const { chat, swipe, settings } = o
  const d = swipe.director
  const image = swipe.image
  const end = swipe.endImage
  const video = image?.video
  const pov: Pov = chat.povOverride ?? settings.comfy.defaultPov
  const calls = swipe.calls ?? []
  const call = (step: TurnStep): ModelCalls | undefined => calls.find((c) => c.step === step)

  const steps: FlowStep[] = []
  const outputs: FlowOutput[] = []
  const out = (output: Omit<FlowOutput, 'usedBy'>): void => void outputs.push({ ...output, usedBy: [] })

  // ---- the reply
  const writer = call('writer')
  // a reply the writer wrote names its model; a greeting is the card's, and no step of the turn made it
  const wrote = !!writer || !!swipe.model
  const planned = call('plan')
  const plan = swipe.plan?.trim()
  if (wrote)
    steps.push({
      id: 'writer',
      title: 'Writer',
      kind: 'model',
      model: writer?.model ?? swipe.model,
      worksOut: plan
        ? "Writes what the character says and does next, in the voice of the card, from a short plan that the director's model wrote after your message."
        : 'Writes what the character says and does next, in the voice of the card.',
      reads: ['the card', 'your persona', 'the scene as it stood', 'the story so far', 'the guidance of the turn before', 'your message'],
      use: useOf(writer),
      parts: planned && writer ? [{ ...useOf(planned)!, name: `The plan (${planned.model})` }, { ...useOf(writer)!, name: 'The reply' }] : undefined,
      plan,
      inputs: [],
      writes: ['reply'],
      ...(swipe.status === 'writing' ? { state: 'making' as const } : swipe.status === 'error' && !d ? { state: 'failed' as const, error: swipe.error } : {})
    })
  out({
    id: 'reply',
    title: wrote ? 'The reply' : 'The greeting',
    about: wrote ? 'What the character says and does: what you read in the chat.' : "The chat's first message, as the card has it.",
    by: wrote ? 'writer' : undefined,
    characters: swipe.content.length,
    tokens: writer?.lastCompletionTokens
  })

  // ---- the director
  if (d) {
    const directing = call('director')
    // with a model of its own for captions the director writes a brief, and without one the caption itself
    const briefed = !!d.image.brief?.trim()
    const captions = briefed || !!call('caption')
    const wantsPicture = !!(d.image.prompt || d.image.brief)
    steps.push({
      id: 'director',
      title: 'Director',
      kind: 'model',
      model: directing?.model,
      worksOut: `Reads the reply and settles what is true after it: place, look, clothing, cast, story notes. ${
        wantsPicture ? `Picks the instant to show, stages it${captions ? '' : ', writes its caption'} and answers the questions the later steps go by.` : 'Leaves guidance for the next reply.'
      }`,
      reads: ['the card', 'the scene as it stood', 'the story so far'],
      use: useOf(directing),
      leftOut: leftOutOf(d.image.rules?.director),
      retried: directedTwice(d.image.firstFrame, d.image.rules?.director),
      // with no caption model the director writes the caption itself, by the caption blocks
      ...(captions ? {} : unguidedOf(image?.unguided)),
      inputs: [{ output: 'reply', part: 'all of it', how: 'given' }],
      writes: ['answers', 'direction', ...(captions || !d.image.prompt ? [] : (['caption'] as const)), 'scene'],
      ...(swipe.status === 'directing' ? { state: 'making' as const } : {})
    })
    const rawLength = swipe.directorRaw?.length || undefined
    // an output's share of what the service counted for the director's answer, by length
    const share = (characters: number): number | undefined => (directing?.lastCompletionTokens !== undefined && rawLength ? Math.round((directing.lastCompletionTokens * characters) / rawLength) : undefined)

    const tags = d.image.asked?.length ? `kinds of moment: ${d.image.tags?.length ? d.image.tags.join(', ') : 'none'} (of ${d.image.asked.length} asked)` : undefined
    const says = [d.image.alternate && `alternate: ${d.image.alternate}`, d.image.view && `facing: ${d.image.view}`, `shape: ${d.image.aspect}`, pov === 'third' ? `you in frame: ${yes(d.image.user)}` : undefined, d.image.shot && `shot: ${d.image.shotName ?? d.image.shot}`, d.image.shots && `filmed as: ${d.image.shots === 'cuts' ? 'cuts' : 'one take'}`, d.image.camera && `camera: ${d.image.camera === CAMERA_STILL ? 'still' : 'moves'}`, tags]
      .filter(Boolean)
      .join(' · ')
    out({
      id: 'answers',
      title: 'Answers',
      about: 'Short answers to fixed questions. The app goes by them; no model reads them as text.',
      by: 'director',
      characters: says.length,
      says
    })
    const directionParts = [
      { name: captions ? 'The shot brief' : 'The shot', characters: len(d.image.brief) },
      { name: 'Who is where, doing what', characters: staged(d.image.figures) },
      { name: 'What happens in the video', characters: len(d.image.motion, ...(d.image.beats ?? [])) },
      { name: 'What is worn at that instant', characters: len(...(d.image.outfit ?? [])) },
      { name: 'The last picture', characters: len(d.image.last?.brief) + staged(d.image.last?.figures) }
    ].filter((p) => p.characters > 0)
    const directionLength = directionParts.reduce((n, p) => n + p.characters, 0)
    if (directionLength)
      out({
        id: 'direction',
        title: 'Direction',
        about: 'The instant to show, how it is staged, and for a video what happens from there.',
        by: 'director',
        characters: directionLength,
        tokens: share(directionLength),
        parts: directionParts
      })
    const sceneParts = [
      { name: 'The scene record', characters: len(d.scene.location, d.scene.time, d.scene.description, d.scene.present, d.scene.mood, d.scene.setting, d.scene.world, d.look, d.user_role, ...d.outfit) + len(JSON.stringify(d.cast ?? []) === '[]' ? '' : JSON.stringify(d.cast)) },
      { name: 'Story notes', characters: len(d.analysis, d.beat, d.guidance, ...d.memory) }
    ].filter((p) => p.characters > 0)
    const sceneLength = sceneParts.reduce((n, p) => n + p.characters, 0)
    out({
      id: 'scene',
      title: 'Scene record',
      about: 'Where things stand after the reply, and where the story could go next.',
      by: 'director',
      characters: sceneLength,
      tokens: share(sceneLength),
      parts: sceneParts,
      kept: true
    })

    // ---- the caption: the director's own, or a step of its own
    const caption = image?.prompt || d.image.prompt
    const captioning = call('caption')
    // a turn sent as text has a brief and no caption: one is written when a picture of it is asked for
    if (captions && (caption || captioning)) {
      steps.push({
        id: 'caption',
        title: 'Caption writer',
        kind: 'model',
        model: captioning?.model,
        worksOut: 'Turns the brief into the caption the picture model is given: who is in frame, their look and clothing at that instant, the place, the camera.',
        reads: ['the card', 'your persona'],
        use: useOf(captioning),
        leftOut: leftOutOf(d.image.rules?.caption),
        retried: expectedOf(d.image.rules?.caption),
        ...unguidedOf(image?.unguided),
        inputs: [
          { output: 'direction', part: 'the brief and the staging', how: 'given' },
          { output: 'scene', part: 'place, look, clothing', how: 'given' },
          { output: 'answers', part: 'which rule lines it gets', how: 'picks' }
        ],
        writes: ['caption']
      })
    }
    if (caption)
      out({
        id: 'caption',
        title: 'Caption',
        about: 'The picture in words, as the picture model is given it.',
        by: captions ? 'caption' : 'director',
        characters: caption.length,
        tokens: captions ? captioning?.lastCompletionTokens : share(caption.length)
      })
  }

  // ---- the picture
  const pictured = (o: { image: SceneImage | undefined; last: boolean }): void => {
    const img = o.image
    if (!img) return
    const ids = o.last ? ({ caption: 'lastCaption', picture: 'lastPicture' } as const) : ({ caption: 'caption', picture: 'picture' } as const)
    steps.push({
      id: ids.picture,
      title: o.last ? 'Last picture' : 'Picture',
      kind: 'render',
      model: madeWith(img) || undefined,
      worksOut: `ComfyUI renders the picture${img.mode === 'i2i' ? ' on the reference image' : ''}. No text model is called.`,
      reads: img.mode === 'i2i' ? ['the reference image'] : [],
      inputs: [
        { output: ids.caption, part: 'all of it', how: 'given' },
        { output: 'answers', part: 'the model and the shape', how: 'picks' }
      ],
      writes: [ids.picture],
      // held against the direction by the decision model, when pictures are checked (picturecheck.ts)
      ...(img.check ? { checked: { summary: `Checked by ${img.check.model}: ${checkSummary(img.check)}`, lines: [...img.check.points.map(pointLine), ...(img.check.again?.other.lacked ?? []).map((l) => `the render that was not kept: ${l}`)] } } : {}),
      ...stateOf(img)
    })
    out({
      id: ids.picture,
      title: o.last ? 'Last picture' : 'Picture',
      about: o.last ? 'The picture the video ends on.' : 'Shown in the chat.',
      by: ids.picture,
      size: `${img.width} × ${img.height}`
    })
  }
  pictured({ image, last: false })

  // ---- the last picture of a video that runs from one picture to another
  if (d?.image.last && (end || d.image.last.prompt)) {
    const lastCaption = end?.prompt || d.image.last.prompt
    const captioning = call('lastCaption')
    if (d.image.last.brief?.trim() || captioning)
      steps.push({
        id: 'lastCaption',
        title: 'Caption writer, last picture',
        kind: 'model',
        model: captioning?.model,
        worksOut: 'Writes the caption of the picture the video ends on, knowing the first caption, so that what stays the same is said in the same words.',
        reads: ['the card', 'your persona'],
        use: useOf(captioning),
        leftOut: leftOutOf(d.image.rules?.lastCaption),
        retried: expectedOf(d.image.rules?.lastCaption),
        inputs: [
          { output: 'direction', part: 'the last picture', how: 'given' },
          { output: 'caption', part: 'all of it', how: 'given' },
          { output: 'scene', part: 'place, look, clothing', how: 'given' },
          { output: 'answers', part: 'which rule lines it gets', how: 'picks' }
        ],
        writes: ['lastCaption']
      })
    if (lastCaption)
      out({ id: 'lastCaption', title: 'Last caption', about: 'The last picture in words.', by: d.image.last.brief?.trim() || captioning ? 'lastCaption' : 'director', characters: lastCaption.length, tokens: captioning?.lastCompletionTokens })
    pictured({ image: end, last: true })
  }

  // ---- the video
  if (video) {
    const wording = VIDEO_CALLS.flatMap((v) => {
      const c = call(v.step)
      return c ? [{ name: v.name, c }] : []
    })
    const prompts = video.parts?.length ? video.parts.map((p) => p.prompt) : [video.prompt]
    const written = len(...prompts, video.sound?.prompt, video.speech?.text)
    const pieced = (video.pieces ?? []).filter((p): p is VideoPromptPieces => !!p)
    // a video whose motion prompt is there was worded, whether or not the calls were counted then
    if (wording.length || written) {
      steps.push({
        id: 'videoWording',
        title: 'Video wording',
        kind: 'model',
        model: [...new Set(wording.map((w) => w.c.model))].join(', ') || undefined,
        worksOut: pieced
          ? 'Words the video, put together by the app: the first frame (the opening, by the template of the video model), what moves and how it is filmed from there (written by the model), and the words said (put in by the template), and the sound heard where it has one.'
          : 'Words the video: what moves and how it is filmed from the instant of the picture on, and the line said or the sound heard, where it has them.',
        assembled: assembledOf(video),
        reads: [],
        use: together(wording.map((w) => w.c)),
        ...unguidedOf(video.unguided),
        parts: wording.length > 1 ? wording.map((w) => ({ ...useOf(w.c)!, name: w.name })) : undefined,
        inputs: [
          { output: 'reply', part: 'all of it', how: 'given' },
          { output: 'caption', part: 'all of it', how: 'given' },
          ...(d ? [{ output: 'direction' as const, part: 'the brief, what happens', how: 'given' as const }] : []),
          ...(d ? [{ output: 'answers' as const, part: 'which rulesets apply', how: 'picks' as const }] : [])
        ],
        writes: ['prompts']
      })
      out({
        id: 'prompts',
        title: prompts.length > 1 ? 'Motion prompts' : 'Motion prompt',
        about: 'What moves, as the video model is given it.',
        by: 'videoWording',
        characters: written,
        size: prompts.length > 1 ? `${prompts.length} parts` : undefined,
        parts: [
          ...(pieced.length
            ? [
                { name: 'The opening (the first frame, put in)', characters: len(...pieced.map((p) => p.opening)) },
                { name: 'The changes (written)', characters: len(...pieced.map((p) => p.changes)) },
                { name: 'The motion prompts as put together', characters: len(...prompts) }
              ]
            : [{ name: prompts.length > 1 ? 'The motion prompts' : 'The motion prompt', characters: len(...prompts) }]),
          { name: 'The sound prompt', characters: len(video.sound?.prompt) },
          { name: 'The line said', characters: len(video.speech?.text) }
        ].filter((p) => p.characters > 0)
      })
    }
    const ended = !!video.endImage && outputs.some((x) => x.id === 'lastPicture')
    steps.push({
      id: 'video',
      title: 'Video',
      kind: 'render',
      model: video.workflow || undefined,
      worksOut: `ComfyUI makes the video from the picture${ended ? ', to end on the last picture' : ''}. No text model is called.`,
      reads: [],
      inputs: [
        { output: 'picture', part: 'its first frame', how: 'given' },
        ...(ended ? [{ output: 'lastPicture' as const, part: 'its last frame', how: 'given' as const }] : []),
        ...(outputs.some((x) => x.id === 'prompts') ? [{ output: 'prompts' as const, part: 'all of it', how: 'given' as const }] : []),
        ...(d ? [{ output: 'answers' as const, part: 'the workflow', how: 'picks' as const }] : [])
      ],
      writes: ['video'],
      ...stateOf(video)
    })
    out({
      id: 'video',
      title: 'Video',
      about: 'Shown in the chat.',
      by: 'video',
      size: video.frames && video.fps ? `${Math.round((video.frames / video.fps) * 10) / 10} seconds` : undefined
    })
  }

  // an input names only what the turn has; and each output knows who takes it
  const has = new Set<FlowOutputId>(outputs.map((x) => x.id))
  for (const s of steps) {
    s.inputs = s.inputs.filter((i) => has.has(i.output))
    for (const i of s.inputs) {
      const from = outputs.find((x) => x.id === i.output)!
      if (!from.usedBy.includes(s.id)) from.usedBy.push(s.id)
    }
  }

  const order: FlowStepId[] = ['writer', 'director', 'caption', 'picture', 'lastCaption', 'lastPicture', 'videoWording', 'video']
  steps.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))

  return {
    chat: chat.id,
    message: o.message.id,
    position: o.index + 1,
    sentAs: turnKindOf(swipe),
    viewpoint: pov,
    recorded: calls.length > 0,
    totals: {
      calls: calls.reduce((n, c) => n + c.calls, 0),
      promptTokens: calls.reduce<number | undefined>((n, c) => plus(n, c.promptTokens), undefined),
      completionTokens: calls.reduce<number | undefined>((n, c) => plus(n, c.completionTokens), undefined),
      cost: calls.reduce<number | undefined>((n, c) => plus(n, c.cost), undefined),
      seconds: Math.round(calls.reduce((n, c) => n + c.ms, 0) / 100) / 10
    },
    steps,
    outputs
  }
}
