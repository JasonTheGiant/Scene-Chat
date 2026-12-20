import type { DirectorOutput } from '../shared/types'

/**
 * A turn sent with video shows its picture as the first frame of the video, so the picture is the
 * instant the motion starts from. A director sometimes stages the instant after the motion's first
 * beat instead: the motion opens a garment, and the picture already has it open, or already shows
 * what the motion has happen once it is open. The video then starts at its end, and the opening is
 * never seen. This finds that, by the words of the direction, for a motion that starts by opening,
 * removing or pulling aside something worn: the case seen (T-0030). A motion that starts in any other
 * way is not checked, and a reply that opens with the garment already open has a motion that does not
 * start by opening it, so it is left alone.
 */

type Image = DirectorOutput['image']

const sentences = (text: string): string[] =>
  text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean)

/** What is worn, in general words; the items of the direction's own outfit are added to these. */
const GARMENTS = [
  'shirt', 'blouse', 'dress', 'bodice', 'top', 'bra', 'robe', 'gown', 'jacket', 'coat', 'skirt', 'pants', 'trousers', 'jeans', 'shorts',
  'panties', 'underwear', 'lingerie', 'towel', 'corset', 'button', 'buttons', 'zipper', 'zip', 'fly', 'closure', 'closures', 'fastening',
  'fastenings', 'clasp', 'hook', 'hooks', 'lace', 'laces', 'strap', 'straps', 'fabric', 'cloth', 'clothes', 'clothing', 'garment', 'sweater',
  'hoodie', 'kimono', 'nightgown', 'nightie', 'belt', 'swimsuit', 'bikini', 'leotard', 'uniform', 'apron', 'vest', 'tunic', 'cardigan',
  'sash', 'wrap', 'neckline', 'collar', 'waistband', 'stockings', 'tights', 'briefs', 'boxers', 'thong', 'camisole', 'slip', 'velcro'
]

/** The nouns of the outfit's items ("forest-green fitted bodice (torso)" gives "bodice"). */
const itemNouns = (items: string[] | undefined): string[] =>
  (items ?? []).flatMap((x) => {
    const words = x.replace(/\(.*?\)/g, ' ').toLowerCase().match(/[a-z]+/g) ?? []
    return words.length ? [words[words.length - 1]] : []
  })

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[a-z]+/g) ?? []

const isGarment = (w: string, garments: Set<string>): boolean => garments.has(w) || garments.has(w.replace(/s$/, ''))

/**
 * Where a pattern matches next to something worn: within four words either side and in the same
 * clause, so that "her mouth slightly open" after a comma in a sentence that names her bodice does not
 * count. The match and where it ends, or nothing.
 */
const nearGarment = (pattern: RegExp, text: string, garments: Set<string>, state = false): { said: string; end: number } | undefined => {
  const all = new RegExp(pattern.source, 'gi')
  for (let m = all.exec(text); m; m = all.exec(text)) {
    const end = m.index + m[0].length
    // a state: "poised to rip open", "about to pull it down" is what is still to come
    if (state && wordsOf(text.slice(0, m.index)).slice(-3).includes('to') && !/^to(\s|$)/i.test(m[0])) {
      if (m[0].length === 0) all.lastIndex++
      continue
    }
    const before = wordsOf(text.slice(0, m.index).split(/[,;:()]/).pop() ?? '').slice(-4)
    const after = wordsOf(text.slice(end).split(/[,;:()]/)[0]).slice(0, 4)
    if ([...before, ...wordsOf(m[0]), ...after].some((w) => isGarment(w, garments))) return { said: m[0].toLowerCase(), end }
    if (m[0].length === 0) all.lastIndex++
  }
  return undefined
}

/** Opening, removing or pulling aside, as a motion says it happens. */
const OPENS =
  /\b(open(s|ed|ing)?|unbutton\w*|unzip\w*|unfasten\w*|unlac\w*|unti(e|es|ed)|untying|unhook\w*|unclasp\w*|undo(es|ing)?|undid|rip(s|ped|ping)?|tear(s|ing)?|tore|torn|remov\w*|strip(s|ped|ping)?|peel\w*|part(s|ed|ing)?|slid\w*\s+(\w+\s+){0,3}(off|down)|slip\w*\s+(\w+\s+){0,3}(off|down)|pull\w*\s+(\w+\s+){0,4}(off|down|aside|apart|away|open)|tug\w*\s+(\w+\s+){0,4}(off|down|aside|apart|away|open)|fall\w*\s+(away|open|off|apart)|fell\s+(away|open|off|apart)|drop\w*\s+(away|off|to))\b/i

/** The state after: a garment that is open, gone or pulled aside. */
const OPENED =
  /\b(open(ed)?(?!-)|undone|unbuttoned|unzipped|unfastened|unlaced|untied|unhooked|ripped|torn|removed|stripped|parted|(pulled|pushed|tugged|peeled|yanked|slid|slipped)\s+(\w+\s+){0,3}(aside|down|off|open|apart|away)|(pulling|pushing|tugging|peeling|yanking|sliding|slipping)\s+(\w+\s+){0,5}(aside|down|off|open|apart|away)|fallen\s+(open|away|off)|hanging\s+open|gaping)\b/i

/** Hands on someone, as a motion has it happen once something is open. */
const CONTACT = ['grip', 'grab', 'squeez', 'cup', 'caress', 'pinch', 'knead', 'strok', 'clutch', 'slap', 'kiss', 'bit', 'rub', 'massag']

const contactWords = (text: string): Set<string> => {
  const found = new Set<string>()
  for (const w of wordsOf(text)) for (const c of CONTACT) if (w.startsWith(c) && (c !== 'bit' || /^bit(e|es|ing|ten)$/.test(w)) && (c !== 'cup' || /^cup(s|ped|ping)?$/.test(w)) && (c !== 'rub' || /^rub(s|bed|bing)?$/.test(w))) found.add(c)
  return found
}

/** The first beat of what a video has happen: the first sentence of its first part. */
export const firstBeat = (image: Pick<Image, 'motion' | 'beats'>): string => sentences(image.beats?.[0] ?? image.motion ?? '')[0] ?? ''

/**
 * What makes the picture of a turn sent with video look like the instant after the motion's first
 * beat, in words for the record and for the correction; empty when it does not, or when the motion
 * does not start by opening something worn.
 */
export function firstFrameFaults(image: Image): string[] {
  if (!image.opening || !image.motion) return []
  const beat = firstBeat(image)
  const garments = new Set([...GARMENTS, ...itemNouns(image.outfit)])
  const opens = beat ? nearGarment(OPENS, beat, garments) : undefined
  if (!opens) return []
  const faults: string[] = []
  // the picture in words: the brief (or the caption), and each figure's staging
  const said: { where: string; text: string }[] = [
    ...(image.outfit ?? []).map((text) => ({ where: 'image.outfit', text })),
    ...sentences(image.brief || image.prompt || '').map((text) => ({ where: 'image.prompt', text })),
    ...(image.figures ?? []).flatMap((f) => [f.place, f.doing].filter(Boolean).map((text) => ({ where: `image.figures (${f.who})`, text })))
  ]
  for (const { where, text } of said) {
    const opened = nearGarment(OPENED, text, garments, true)
    if (opened) faults.push(`${where} already has it ${opened.said}: "${text}"`)
  }
  // what the motion has happen after the opening, already in the picture (what it has happen up to the opening is not)
  const later = contactWords([beat.slice(opens.end), ...sentences(image.beats?.length ? image.beats.join(' ') : image.motion).slice(1)].join(' '))
  for (const c of contactWords(beat.slice(0, opens.end))) later.delete(c)
  if (later.size)
    for (const { where, text } of said) {
      if (where === 'image.outfit') continue
      // hands on the garment itself ("gripping the Velcro closures of her bodice") are where the first frame may have them
      const off = text.split(/[,;:()]/).filter((clause) => !wordsOf(clause).some((w) => isGarment(w, garments)))
      const hit = [...contactWords(off.join(' '))].filter((c) => later.has(c))
      if (hit.length) faults.push(`${where} already shows what the motion has happen after it ("${hit.join('", "')}"): "${text}"`)
    }
  return [...new Set(faults)].slice(0, 8)
}

/**
 * What the director is told when its picture is the instant after the motion's first beat. alternates:
 * the names of the library's alternates, whose keys it is reminded of (a picture key is of the first frame only).
 */
export function firstFrameCorrection(image: Image, faults: string[], alternates: string[] = []): string {
  return [
    'CORRECTION. Your direction of this turn contradicts itself, so direct it again.',
    `This turn is sent with video: the picture is the FIRST FRAME of the video, the instant before anything in image.motion happens. Your image.motion starts with: "${firstBeat(image)}" But your picture already shows that done:`,
    ...faults.map((f) => `- ${f}`),
    `Direct the picture as the instant before that first beat: the garment it opens is still closed and worn, in image.outfit and in image.prompt and image.figures; hands are at most touching or reaching for its fastening; nothing the motion has happen after its first beat is in the picture yet. ${alternates.map((n) => `image.${n} says only whether that first frame is of the alternate "${n}"; image.video_${n} says whether any part of the video is. `).join('')}Keep what image.motion has happen. Answer with the whole JSON again.`
  ].join('\n')
}

// ---------------------------------------------------------------- what the message has already established (T-0037, T-0038), and a staging at odds with itself (T-0039)

/**
 * The other way round. The user's own message can say that a change of position is finished and
 * name the position that now holds ("She is now sitting on the edge of the counter"), or that a
 * contact is made and an activity is going on ("I take her hand and start shaking it"). A writer
 * often tells that over again in the reply, and a director that follows the reply then stages the
 * first frame before it and has the video play its beginning: what the message established is not
 * in the first frame at all. Whether a message says such a thing, and whether a direction starts
 * from it, is a matter of meaning and not of words, so the director's model is asked, in short
 * calls of their own (pipeline.ts): one about a position (T-0037), one about a contact or an
 * activity under way (T-0038). A third asks whether the staging contradicts itself about the one
 * instant it shows (T-0039): a figure seated in "place" and climbing in "doing". This file holds
 * what is asked, how the answers are read, and what the director is then told. Two things are
 * checked without a model: a sentence quoted of the message has to stand in its narration, and a
 * phrase quoted of the direction has to stand in the direction.
 */

type Field = 'staging' | 'brief' | 'motion'
type Quoted = { field: Field; text: string }
type Message = { role: 'system' | 'user'; content: string }

const QUOTED_SCHEMA = {
  type: 'array',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['field', 'text'],
    properties: { field: { type: 'string', enum: ['staging', 'brief', 'motion'] }, text: { type: 'string' } }
  }
}

/** The direction as the checks and the corrections read it: the staging figure by figure, the brief, and what the video has happen. */
const directionParts = (image: Image): { where: string; field: Field; who?: string; text: string }[] => [
  ...(image.figures ?? []).flatMap((f) => [f.place, f.doing].filter(Boolean).map((text) => ({ where: `image.figures (${f.who})`, field: 'staging' as const, who: f.who, text }))),
  ...(image.brief || image.prompt ? [{ where: 'image.prompt', field: 'brief' as const, text: image.brief || image.prompt }] : []),
  ...(image.beats?.length
    ? image.beats.map((text, i) => ({ where: `image.beats[${i}]`, field: 'motion' as const, text }))
    : image.motion
      ? [{ where: 'image.motion', field: 'motion' as const, text: image.motion }]
      : [])
]

const accountOf = (image: Image): string => (image.beats?.length ? 'image.beats' : 'image.motion')

/** The direction as a check is shown it. */
const directionText = (image: Image, withMotion = true): string => {
  const parts = directionParts(image)
  const of = (field: Field): string => parts.filter((p) => p.field === field).map((p) => (field === 'brief' ? p.text : `- ${p.where.replace(/^image\./, '')}: ${p.text}`)).join('\n') || '(none)'
  const staging =
    (image.figures ?? [])
      .map((f) => `- ${f.who}\n    PLACE: ${f.place || '(none)'}\n    DOING: ${f.doing || '(none)'}`)
      .join('\n') || '(nobody)'
  return `STAGING (the first frame, figure by figure):
${staging}

SHOT BRIEF (the first frame):
${of('brief')}${withMotion ? `\n\nMOTION (what the video has happen from the first frame on):\n${of('motion')}` : ''}`
}

/** A check's question about a turn: the message, the reply and the direction. */
const turnText = (user: string, message: string, reply: string, image: Image): string => `# ${user}'S MESSAGE
${message.trim().slice(0, 4000)}

# THE REPLY
${reply.trim().slice(0, 4000)}

# THE DIRECTION
${directionText(image)}

Answer now.`

/** Text as it is compared: letters and digits only, in lower case, so that quotation marks, dashes and spacing do not decide. */
const plain = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** The spoken parts of a message taken out: what stands between quotation marks is said, not narrated. */
const narration = (message: string): string => message.replace(/"[^"\n]*"|“[^”\n]*”|«[^»\n]*»/g, ' ')

const one = (x: unknown): string => (typeof x === 'string' ? x.replace(/\s+/g, ' ').trim() : '')

/** An answer as an object, or nothing when it cannot be read. */
const answer = (raw: string): Record<string, unknown> | undefined => {
  const text = raw.trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  try {
    const j = JSON.parse(start >= 0 && end > start ? text.slice(start, end + 1) : text) as unknown
    return j && typeof j === 'object' && !Array.isArray(j) ? (j as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

/** The sentence an answer names, when it stands in the narration of the message; otherwise ''. */
const inNarration = (x: unknown, message: string, least = 6): string => {
  const said = one(x).replace(/^["“]+|["”]+$/g, '')
  return plain(said).length >= least && plain(narration(message)).includes(plain(said)) ? said.slice(0, 400) : ''
}

/** The phrases an answer quotes of the direction, those that stand in the part it names. */
const quotedOf = (x: unknown, image: Image): Quoted[] => {
  const parts = directionParts(image)
  return (Array.isArray(x) ? x : [])
    .map((c) => ({ field: one((c as { field?: unknown })?.field), text: one((c as { text?: unknown })?.text) }))
    .filter((c): c is Quoted => ['staging', 'brief', 'motion'].includes(c.field) && plain(c.text).length >= 4)
    .filter((c) => parts.some((p) => p.field === c.field && plain(p.text).includes(plain(c.text))))
    .slice(0, 8)
}

/** Quoted phrases as faults, each with the part of the direction it stands in; how many of a field there were. */
const quotedFaults = (image: Image, quoted: Quoted[], field: Field, says: string, faults: string[]): number => {
  const parts = directionParts(image)
  let n = 0
  for (const c of quoted.filter((x) => x.field === field)) {
    const part = parts.find((p) => p.field === field && plain(p.text).includes(plain(c.text)))
    if (!part) continue
    faults.push(`${part.where} ${says}: "${c.text}"`)
    n++
  }
  return n
}

// ---------------------------------------------------------------- a position the message states as reached (T-0037, T-0039)

/** What the model found: the sentence of the message, whose position it is, the position in plain words, and how the direction stands to it. */
export interface Established {
  /** The sentence of the user's message that states the position as reached, as the message has it. */
  said: string
  /** The persons that sentence puts in the position, by name: the direction is held to it for them and for nobody else. */
  who: string[]
  /** That position in a plain sentence. */
  position: string
  /** The first frame as staged already has it, or is the instant before it or partway into it. */
  picture: 'reached' | 'not_reached'
  /** What the video has happen starts once it is reached, or tells the way into it again. */
  motion: 'after' | 'repeats'
  /** Phrases of the direction that have the way into it still to come or under way. */
  conflicts: Quoted[]
}

export const ESTABLISHED_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['stated', 'who', 'position', 'picture', 'motion', 'conflicts'],
  properties: {
    stated: { type: 'string' },
    who: { type: 'array', items: { type: 'string' } },
    position: { type: 'string' },
    picture: { type: 'string', enum: ['reached', 'not_reached', 'none'] },
    motion: { type: 'string', enum: ['after', 'repeats', 'none'] },
    conflicts: QUOTED_SCHEMA
  }
}

/** What a check is given of a turn. camera: the user is not a figure of the picture but its camera ('first': their eyes; 'second': it stands beside them). */
export interface TurnAsked {
  user: string
  message: string
  reply: string
  image: Image
  camera?: 'first' | 'second'
  /** What the settings add to every call of a story model (prompts.ts withFrame). */
  frame: (text: string) => string
}

/**
 * What the director's model is asked about a direction of a turn sent with video: whether the
 * user's message states a position as already reached, whose, and whether the direction starts from it.
 */
export function establishedMessages(o: TurnAsked): Message[] {
  const { user } = o
  const system = `You check one thing about how a turn of an interactive story was directed for a video. The video's first frame is a picture, and the video then plays what the reply has happen. You are given ${user}'s latest message, the reply to it, and the direction: how the first frame is staged (STAGING, SHOT BRIEF) and what the video has happen from that frame on (MOTION).

The question: does ${user}'s message itself STATE A POSITION AS ALREADY REACHED, and if it does, does the direction start from that position, or does it play the way into it?

Respond with ONLY a JSON object, no prose, no code fences, with exactly these keys:
{
  "stated": string,     // the sentence of ${user}'s message, copied word for word, that states a position as already reached. "" when the message has none.
  "who": string[],      // the persons that sentence puts in the position, and nobody else: each by the name the story uses ("${user}" for ${user}). [] when "stated" is "".
  "position": string,   // that position in one plain sentence of your own: who is where, in which posture, facing which way, resting on or touching whom or what. "" when "stated" is "".
  "picture": "reached" | "not_reached" | "none",   // the first frame as staged: are the persons of "who" already in that position ("reached"), or is it the instant before the position is reached, or partway into it ("not_reached")? "none" when "stated" is "".
  "motion": "after" | "repeats" | "none",           // MOTION: does it start once the position is reached ("after"), or does it tell the way of the persons of "who" into that position, wholly or in part ("repeats")? "none" when "stated" is "".
  "conflicts": [ { "field": "staging" | "brief" | "motion", "text": string } ]   // each phrase of the direction, copied word for word, that has the way into the position still to come or under way; [] when there is none or "stated" is ""
}

WHAT COUNTS AS STATED:
- In its narration, the message describes where someone now IS, as the outcome of a move: words about the position itself, as a state that holds when the message ends. Examples: "I lift her onto the counter. She is now sitting on its edge, facing me." (stated: "She is now sitting on its edge, facing me."). "We end up side by side on the floor." "I turn him around so that his back is to me."
- It does NOT count when the message only tells a move as something that is done, with no words that describe the position it ends in as a state: "I lift her onto the counter." The reply and the video play such a move out, and "stated" is "".
- It does not count when a move is only begun or attempted ("I start to lift her"), or asked for, ordered, offered or wished ("Sit on the counter." "Could you turn around?"), or put as what should or will happen.
- Words that are SPOKEN in the message (inside quotation marks) never count: they are something said, not something that is so.
- Only the position of a PERSON counts: where their body is, their posture, which way they face, whom or what they rest on, hold or touch. A sentence about a thing does not count, whatever it says of it: what is worn or taken off ("Her coat is now off and hangs on the hook." gives ""), where an object now is, what is open or shut. Feelings do not count either.
- What someone DOES is not a position: an activity, a rhythm, a touch that is made or kept ("I rub her shoulders." "She is stroking the cat.") is not where a body is, and gives "" here.
- In doubt, "stated" is "".

WHOSE POSITION:
- The position is that of the persons the sentence itself puts in it, and of nobody else. "I sit down in the front row" puts ${user} in a seat and says nothing of where anyone else is. "We are now side by side" puts both there.
- Judge "picture", "motion" and "conflicts" for the persons of "who" ONLY. What any other figure does in the first frame, and what the reply has that figure still do (walk over, climb in, sit down later), is never a conflict, however much it differs from the stated position.${
    o.camera
      ? `\n- ${user} is not a figure of this picture: ${o.camera === 'first' ? `the camera is ${user}'s own eyes` : `the camera stands beside ${user}, who is beyond the edge of the frame`}. A position that is ${user}'s alone is "reached" when the picture is seen from where that position puts ${user}, and nothing a figure in front of the camera does makes it "not_reached". MOTION "repeats" it only when MOTION has the camera itself make that move.`
      : ''
  }

HOW TO READ THE DIRECTION:
- The reply often tells the same move over again in its own words. That changes nothing: what ${user}'s message states as reached is reached before the first frame.
- "not_reached": a person of "who" is still where they were before the move, or is in the middle of it (being lifted, pulled, turned, lowered; on the way; about to arrive), or the staging lacks the contact the position has.
- "repeats": MOTION has a step of getting into the position (the pull, the lift, the turn, the landing, settling into place for the first time). Movement that happens IN the position once it is reached is not a repeat.`
  return [
    { role: 'system', content: o.frame(system) },
    { role: 'user', content: turnText(user, o.message, o.reply, o.image) }
  ]
}

/**
 * The model's answer, read. Nothing (undefined) when it cannot be read, when it names no sentence,
 * or when the sentence it names does not stand in the narration of the message: a position the
 * message does not state in its own words is not treated as stated.
 */
export function parseEstablished(raw: string, message: string, image: Image): Established | undefined {
  const j = answer(raw)
  const said = j ? inNarration(j.stated, message) : ''
  if (!j || !said) return undefined
  return {
    said,
    who: (Array.isArray(j.who) ? j.who : []).map(one).filter((w) => w && w.length <= 60).slice(0, 6),
    position: one(j.position).slice(0, 400),
    picture: j.picture === 'not_reached' ? 'not_reached' : 'reached',
    motion: j.motion === 'repeats' ? 'repeats' : 'after',
    conflicts: quotedOf(j.conflicts, image)
  }
}

/**
 * Where a direction does not start from the position the message states, in words for the record
 * and for the correction; empty when it does, or when the message states none.
 */
export function establishedFaults(image: Image, e: Established | undefined): string[] {
  if (!e || (e.picture === 'reached' && e.motion === 'after')) return []
  const faults: string[] = []
  const staged = quotedFaults(image, e.conflicts, 'staging', 'still has it coming about', faults) + quotedFaults(image, e.conflicts, 'brief', 'still has it coming about', faults)
  if (e.picture === 'not_reached' && staged === 0) faults.push('the first frame (image.figures, image.prompt) is staged before that position is reached, or partway into it')
  if (e.motion === 'repeats' && quotedFaults(image, e.conflicts, 'motion', 'tells the way into it again', faults) === 0) faults.push(`${accountOf(image)} tells the way into that position again`)
  return [...new Set(faults)].slice(0, 8)
}

/** What the director is told when its direction does not start from a position the user's message states as reached. */
export function establishedCorrection(user: string, image: Image, e: Established, faults: string[]): string {
  const account = accountOf(image)
  const who = e.who.length ? e.who.join(' and ') : 'whoever that sentence names'
  return [
    `CORRECTION. Your direction of this turn contradicts ${user}'s own message, so direct it again.`,
    `${user}'s message states a position as ALREADY REACHED: "${e.said}"${e.position ? ` That is: ${e.position}` : ''} It is the position of ${who}, and of nobody else.`,
    'But your direction does not start from it:',
    ...faults.map((f) => `- ${f}`),
    `This turn is sent with video: the picture is the FIRST FRAME of the video. What ${user}'s message states as reached is reached before that frame, even though the reply tells the same move over again in its own words: that retelling is not played. Direct the picture as the instant AFTER the move is complete. ${who} ${e.who.length === 1 ? 'is' : 'are'} already in the stated position, with the contact that position has, in image.figures (each "place" and "doing") and in image.prompt, and the camera frames the picture so that the position and its contact are in view, with an entry in image.figures for each part of ${user}'s body that it rests on or touches when the rules for ${user} in the picture call for one. ${account} names no step of getting into the position (no pull, lift, turn, landing or first settling into place): it starts with the first thing the reply has happen once the position is reached, and goes on from there to the end of the reply. Every other figure stays as the reply has them at that instant: do not put anyone into the position whom that sentence does not name, and leave in ${account} whatever the reply has them still do. Everything else stays as you directed it. Answer with the whole JSON again.`
  ].join('\n')
}

// ---------------------------------------------------------------- a contact or an activity the message says is under way (T-0038)

/** What the model found: the sentence of the message, what is under way in plain words, what the message rules out, and how the direction stands to it. */
export interface UnderWay {
  /** The sentence of the user's message that says the contact is made or the activity is going on. */
  said: string
  /** That in a plain sentence: who does what to whom or what, with which contact. */
  what: string
  /** The words of the message that rule a step out ("but do not ..."), as the message has them; '' when it rules none out. */
  not: string
  /** The first frame as staged has it under way, or is the instant before the contact or the start. */
  picture: 'under_way' | 'before'
  /** What the video has happen carries it on, or makes the contact or starts the activity as if for the first time. */
  motion: 'continues' | 'starts_again'
  /** Phrases of the direction that have it not yet begun, or begin it again. */
  conflicts: Quoted[]
}

export const UNDER_WAY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['stated', 'what', 'not', 'picture', 'motion', 'conflicts'],
  properties: {
    stated: { type: 'string' },
    what: { type: 'string' },
    not: { type: 'string' },
    picture: { type: 'string', enum: ['under_way', 'before', 'none'] },
    motion: { type: 'string', enum: ['continues', 'starts_again', 'none'] },
    conflicts: QUOTED_SCHEMA
  }
}

/**
 * What the director's model is asked about a direction of a turn sent with video: whether the
 * user's message says a contact is made or an activity is going on, and whether the direction
 * starts in the middle of it or before it.
 */
export function underWayMessages(o: TurnAsked): Message[] {
  const { user } = o
  const system = `You check whether a video starts an action over that is already under way. It is the video of a turn of an interactive story: its first frame is a picture, and the video then plays what the reply has happen. You are given ${user}'s latest message, the reply to it, and the direction: how the first frame is staged (STAGING, SHOT BRIEF) and what the video has happen from that frame on (MOTION).

The question: does ${user}'s message itself say that A CONTACT IS MADE or AN ACTIVITY IS GOING ON when the message ends, and if it does, does the direction start in the middle of it, or before it?

Respond with ONLY a JSON object, no prose, no code fences, with exactly these keys:
{
  "stated": string,    // the sentence of ${user}'s message, copied word for word, that says the contact is made or the activity is going on. "" when the message has none.
  "what": string,      // that in one plain sentence of your own: who does what to whom or to what, and what touches what. "" when "stated" is "".
  "not": string,       // the words of ${user}'s message, copied word for word, that rule a step out ("but do not lift it"). "" when the message rules nothing out.
  "picture": "under_way" | "before" | "none",        // the first frame as staged: is the contact made and the activity in mid-course ("under_way"), or is it the instant before the contact or before the activity begins ("before")? "none" when "stated" is "".
  "motion": "continues" | "starts_again" | "none",   // MOTION: does it carry the activity on ("continues"), or does it make the contact or begin the activity as if for the first time ("starts_again")? "none" when "stated" is "".
  "conflicts": [ { "field": "staging" | "brief" | "motion", "text": string } ]   // each phrase of the direction, copied word for word, that has the contact not yet made or the activity not yet begun, or that begins it again; [] when there is none or "stated" is ""
}

WHAT COUNTS AS STATED:
- In its narration, the message says that an activity which GOES ON has begun and is going on when the message ends: a rhythm, a repeated or continuing movement, a hold that is kept. It may be ${user}'s doing or a character's that the message narrates. Examples: "I take her hand and start shaking it up and down." "I rest my palms on his shoulders and knead them." "She starts sanding the board in long strokes."
- Or it says that a contact between two bodies, or between a person and a thing, is made and kept: "I lay my hand on her arm and leave it there."
- A single move that is over once it is done is NOT an activity that goes on: lifting someone onto something, sitting down, turning around, handing a thing over, picking a thing up. The reply and the video play such a move out, and "stated" is "".
- It does not count when the contact or the activity is only asked for, ordered, offered, wished, imagined, or put as what should or will happen; when it is only approached (reaching toward, leaning in, about to touch); or when the message says it is not done.
- When the message makes one contact and rules a further step out ("I hold the brush against the canvas but do not move it"), "stated" is the contact that is made and "not" is the step that is ruled out. The step ruled out is never part of what is under way.
- Words that are SPOKEN in the message (inside quotation marks) never count.
- Opening, removing or putting on something that is WORN does not count here, whatever the message says of it. A change of where someone is or of their posture does not count here either.
- In doubt, "stated" is "".

HOW TO READ THE DIRECTION:
- The reply often tells the beginning over again in its own words. That changes nothing: what ${user}'s message says is under way is under way before the first frame.
- "before": the staging or the brief has the contact not yet made (approaching, reaching, about to touch, waiting for the first touch, just short of it), or the activity not yet begun.
- "starts_again": MOTION makes the contact or begins the activity as if for the first time (the approach, the first touch, taking hold, the first push, starting up). An activity that simply goes on, speeds up, slows down or changes is "continues".`
  return [
    { role: 'system', content: o.frame(system) },
    { role: 'user', content: turnText(user, o.message, o.reply, o.image) }
  ]
}

/** The model's answer, read; nothing when it cannot be read or when the sentence it names does not stand in the narration of the message. */
export function parseUnderWay(raw: string, message: string, image: Image): UnderWay | undefined {
  const j = answer(raw)
  const said = j ? inNarration(j.stated, message) : ''
  if (!j || !said) return undefined
  return {
    said,
    what: one(j.what).slice(0, 400),
    not: inNarration(j.not, message, 4),
    picture: j.picture === 'before' ? 'before' : 'under_way',
    motion: j.motion === 'starts_again' ? 'starts_again' : 'continues',
    conflicts: quotedOf(j.conflicts, image)
  }
}

/** Where a direction starts before what the message says is under way, or starts it over; empty when it does neither, or when the message says no such thing. */
export function underWayFaults(image: Image, u: UnderWay | undefined): string[] {
  if (!u || (u.picture === 'under_way' && u.motion === 'continues')) return []
  const faults: string[] = []
  const staged = quotedFaults(image, u.conflicts, 'staging', 'has it not yet begun', faults) + quotedFaults(image, u.conflicts, 'brief', 'has it not yet begun', faults)
  if (u.picture === 'before' && staged === 0) faults.push('the first frame (image.figures, image.prompt) is staged before the contact is made or the activity has begun')
  if (u.motion === 'starts_again' && quotedFaults(image, u.conflicts, 'motion', 'starts it over', faults) === 0) faults.push(`${accountOf(image)} makes the contact or begins the activity as if for the first time`)
  return [...new Set(faults)].slice(0, 8)
}

/** What the director is told when its direction starts before what the user's message says is under way. */
export function underWayCorrection(user: string, image: Image, u: UnderWay, faults: string[]): string {
  const account = accountOf(image)
  return [
    `CORRECTION. Your direction of this turn contradicts ${user}'s own message, so direct it again.`,
    `${user}'s message says this is ALREADY UNDER WAY when the message ends: "${u.said}"${u.what ? ` That is: ${u.what}` : ''}`,
    ...(u.not ? [`The message also says what is NOT done: "${u.not}". That stays not done: neither the picture nor ${account} adds it.`] : []),
    'But your direction starts before it, or starts it over:',
    ...faults.map((f) => `- ${f}`),
    `This turn is sent with video: the picture is the FIRST FRAME of the video. What ${user}'s message says is under way is under way in that frame, even though the reply tells its beginning over again in its own words: that retelling is not played. Direct the picture as an instant IN THE MIDDLE of it: the contact is made and the hands and bodies are where the activity has them, in image.figures (each "place" and "doing") and in image.prompt, framed so that the contact is in view. ${account} does not make the contact or begin the activity a second time (no approach, no first touch, no taking hold, no starting up): it carries the activity on as the reply has it go on, and then tells what the reply has happen next, to the end of the reply. Nothing is added that neither the message nor the reply has happen. Everything else stays as you directed it. Answer with the whole JSON again.`
  ].join('\n')
}

// ---------------------------------------------------------------- a staging at odds with itself (T-0039)

/** Two phrases of a direction that cannot both be true of one figure in the one instant the picture shows. */
export interface StagingConflict {
  who: string
  first: { where: string; text: string }
  second: { where: string; text: string }
}

export const STAGING_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['conflicts'],
  properties: {
    conflicts: {
      type: 'array',
      items: { type: 'object', additionalProperties: false, required: ['who', 'first', 'second'], properties: { who: { type: 'string' }, first: { type: 'string' }, second: { type: 'string' } } }
    }
  }
}

/**
 * What the director's model is asked about the staging of a turn sent with video: whether it gives
 * a figure two postures or places for the one instant of the first frame. A director that mixes the
 * instant the reply opens on with the one it ends on writes "seated" under place and "one boot on
 * the step" under doing, and a caption made from both shows neither.
 */
export function stagingMessages(o: { image: Image; frame: (text: string) => string }): Message[] {
  const system = `You check whether the staging of a picture contradicts itself. The picture is the first frame of a video: ONE frozen instant. You are given its STAGING (for each figure, PLACE: where in the frame it is, how much of it shows, its posture and which way it faces; DOING: what its body does in that instant) and its SHOT BRIEF. All of it describes that one instant.

Respond with ONLY a JSON object, no prose, no code fences, with exactly this key:
{
  "conflicts": [ { "who": string, "first": string, "second": string } ]   // "who": the figure. "first" and "second": two phrases of the direction, each copied word for word, that cannot both be true of that figure in the same instant. [] when there is none.
}

WHAT IS A CONFLICT:
- Two postures at once: PLACE has a figure seated, and DOING or the BRIEF has that figure standing, climbing or walking; lying and kneeling; and the like.
- Two places at once: at the door, and in a seat across the room.
- The same thing done and not yet done: holding a cup, and reaching for that cup.

WHAT IS NOT A CONFLICT:
- A detail that one part gives and another leaves out, or the same thing in other words.
- One part of a body doing something else than the rest: seated with one hand raised; standing with one foot on a step.
- A gesture, a look, an expression or a reaction told twice.
- How much of a figure the frame shows, or from where it is seen ("seen from the waist up", a close-up, from above): that is the camera, not a posture, and is never a conflict, neither with a posture nor with another phrase about the camera.
- Different figures in different postures or places.
- In doubt, [].`
  return [
    { role: 'system', content: o.frame(system) },
    { role: 'user', content: `${directionText(o.image, false)}\n\nAnswer now.` }
  ]
}

/** The model's answer, read: the conflicts whose two phrases both stand in the direction, in different words. */
export function parseStaging(raw: string, image: Image): StagingConflict[] {
  const j = answer(raw)
  if (!j || !Array.isArray(j.conflicts)) return []
  const parts = directionParts(image)
  const whereOf = (text: string): { where: string; text: string } | undefined => {
    if (plain(text).length < 4) return undefined
    const part = parts.find((p) => plain(p.text).includes(plain(text)))
    return part && { where: part.where, text }
  }
  const out: StagingConflict[] = []
  for (const c of j.conflicts) {
    const first = whereOf(one((c as { first?: unknown })?.first))
    const second = whereOf(one((c as { second?: unknown })?.second))
    if (!first || !second || plain(first.text) === plain(second.text)) continue
    // the frame only: what the video has happen is meant to differ from it
    if (![first, second].every((p) => p.where.startsWith('image.figures') || p.where === 'image.prompt')) continue
    out.push({ who: one((c as { who?: unknown })?.who).slice(0, 80), first, second })
  }
  return out.slice(0, 6)
}

/** A staging's conflicts in words for the record and for the correction. */
export function stagingFaults(conflicts: StagingConflict[]): string[] {
  return [...new Set(conflicts.map((c) => `${c.first.where} has "${c.first.text}" and ${c.second.where === c.first.where ? 'also' : c.second.where} has "${c.second.text}": both cannot be so in one instant`))]
}

/** What the director is told when its staging of the first frame contradicts itself. */
export function stagingCorrection(image: Image, faults: string[]): string {
  const account = accountOf(image)
  const first = firstBeat(image)
  return [
    "CORRECTION. Your staging of this turn's picture contradicts itself, so direct it again.",
    ...faults.map((f) => `- ${f}`),
    `The picture is ONE instant: the FIRST FRAME of the video, the instant before the first thing ${account} has happen.${first ? ` That first thing is: "${first}" A figure it moves is staged where that movement STARTS, not where it ends.` : ''} Give each figure the place, the posture and the doing it has at that instant, and no other: "place" and "doing" of image.figures and image.prompt say the same of it, and the first movement of ${account} starts from exactly that pose. Where a figure gets to later belongs in ${account}, not in the picture. Everything else stays as you directed it. Answer with the whole JSON again.`
  ].join('\n')
}

// ---------------------------------------------------------------- a first frame that already has the position the first move ends in (T-0040)

/**
 * A figure's first move in the video is a change of body position (standing up, lying back, sitting
 * down, climbing in, turning around), and the picture already shows the figure in the position that
 * move ends in. The video cannot play the move from there: it shows something else, or goes back and
 * does it. This is the first-beat fault (T-0030, found by words for a garment) for a posture, and it
 * is a matter of meaning, so the director's model is asked, figure by figure. Only the first thing a
 * figure does counts: a gesture, a look or a tremble first, and the figure is left alone, as is any
 * change of position that comes later.
 */
export interface FirstMove {
  /** The figure, as the staging names it. */
  who: string
  /** The phrase of the motion with the move. */
  move: string
  /** The posture or place the move starts from, and the one it ends in, in plain words. */
  from: string
  to: string
  /** The phrase of the staging or the brief that already has the figure where the move ends. */
  staged: { where: string; text: string }
}

export const FIRST_MOVE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['moves'],
  properties: {
    moves: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['who', 'move', 'from', 'to', 'staged', 'frame'],
        properties: {
          who: { type: 'string' },
          move: { type: 'string' },
          from: { type: 'string' },
          to: { type: 'string' },
          staged: { type: 'string' },
          frame: { type: 'string', enum: ['before', 'partway', 'after'] }
        }
      }
    }
  }
}

/** What the video starts with, as the check reads it: the first part of a video in several parts, or the whole account of one in a single take. */
const opening = (image: Image): string => (image.beats?.length ? image.beats[0] : (image.motion ?? '')).trim()

/** What the director's model is asked about a direction of a turn sent with video: whether a figure's first move is a change of body position that the picture already has done. */
export function firstMoveMessages(o: { image: Image; frame: (text: string) => string }): Message[] {
  const system = `You check the plan of a short video against its first frame. The first frame is a picture: ONE frozen instant. You are given the STAGING of that picture (for each figure, PLACE: where in the frame it is, how much of it shows, its posture and which way it faces; DOING: what its body does in that instant), its SHOT BRIEF, and MOTION: what the video has happen from that frame on, in order.

The question, for each figure by itself: is the FIRST thing MOTION has that figure do a CHANGE OF BODY POSITION, and if it is, does the picture already show the figure in the position that change ends in?

A change of body position is a discrete move of the whole body from one posture, support or facing to another: sitting down, standing up, lying down or back, sitting up, kneeling down, getting up, climbing onto or off something, stepping in or out, walking from one place to another, turning around.

Respond with ONLY a JSON object, no prose, no code fences, with exactly this key:
{
  "moves": [
    {
      "who": string,      // the figure, by the name STAGING gives it
      "move": string,     // the phrase of MOTION, copied word for word, that has this figure's first change of body position
      "from": string,     // the posture or place that move starts from, in a few plain words ("seated on the chair")
      "to": string,       // the posture or place it ends in ("standing")
      "staged": string,   // the phrase of STAGING or of the SHOT BRIEF, copied word for word, that says which posture or place this figure has in the picture
      "frame": "before" | "partway" | "after"   // the picture shows the figure in the "from" state ("before"), in the middle of the move ("partway"), or already in the "to" state ("after")
    }
  ]
}
One entry at most for a figure. [] when no figure's first action in MOTION is a change of body position.

RULES:
- Look only at the FIRST thing MOTION has a figure do. When that is not a change of body position (a gesture, a look, a facial reaction, speaking, trembling, breathing, a movement of an arm, a hand or the head, shifting weight, a balance adjustment, any movement within the posture the figure already has), the figure gets NO entry, even when MOTION has it change position later.
- "after" only when the picture clearly has the figure in the posture or place the move ENDS in, so that the move cannot be played from the picture: staged standing, and MOTION begins with the figure standing up; staged lying on the back, and MOTION begins with lying back; staged seated, and MOTION begins with sitting down; staged facing the window, and MOTION begins with turning to face the window.
- "before": the move can start from the picture as staged. Staged on the step, and MOTION begins with climbing in. Staged seated, and MOTION begins with standing up. Staged standing, and MOTION begins with walking across the room.
- "partway": the staging shows the move itself in mid-course (rising, being lifted, halfway down, mid-turn).
- A reaction, a gesture or an expression that STAGING and MOTION both tell is not a change of body position.
- How much of a figure the frame shows ("seen from the waist up") is the camera, not a posture.
- Each figure by itself: the posture of one figure says nothing about another's, and a figure MOTION does not move gets no entry.
- In doubt, "before".`
  const image = o.image.beats?.length ? { ...o.image, beats: [o.image.beats[0]] } : o.image
  return [
    { role: 'system', content: o.frame(system) },
    { role: 'user', content: `${directionText(image)}\n\nAnswer now.` }
  ]
}

/** Two names for one figure: one stands in the other ("Mara" and "Mara Lind"). */
const sameWho = (a: string, b: string): boolean => {
  const x = plain(a)
  const y = plain(b)
  return !!x && !!y && (x === y || ` ${x} `.includes(` ${y} `) || ` ${y} `.includes(` ${x} `))
}

/**
 * The model's answer, read: the moves it says the picture already has done, each kept only when its
 * figure is one of the staging, the phrase of the motion stands in what the video starts with, and
 * the phrase of the staging stands in that figure's own staging or in the brief. except: the persons
 * a stated position is of (T-0037): for them the message decides, and the position check has it.
 */
export function parseFirstMoves(raw: string, image: Image, except?: string[]): FirstMove[] {
  const j = answer(raw)
  if (!j || !Array.isArray(j.moves)) return []
  const start = plain(opening(image))
  const parts = directionParts(image)
  const out: FirstMove[] = []
  for (const m of j.moves as Record<string, unknown>[]) {
    if (m?.frame !== 'after') continue
    const figure = (image.figures ?? []).find((f) => sameWho(f.who, one(m.who)))
    const move = one(m.move)
    const staged = one(m.staged)
    if (!figure || plain(move).length < 4 || plain(staged).length < 4 || !start.includes(plain(move))) continue
    if (except && (except.length === 0 || except.some((w) => sameWho(w, figure.who)))) continue
    const part = parts.find((p) => (p.field === 'brief' || (p.field === 'staging' && p.who === figure.who)) && plain(p.text).includes(plain(staged)))
    if (!part || out.some((x) => x.who === figure.who)) continue
    out.push({ who: figure.who, move, from: one(m.from).slice(0, 120), to: one(m.to).slice(0, 120), staged: { where: part.where, text: staged } })
  }
  return out.slice(0, 6)
}

/** The moves in words for the record and for the correction. */
export function firstMoveFaults(image: Image, moves: FirstMove[]): string[] {
  const account = image.beats?.length ? 'image.beats[0]' : 'image.motion'
  return moves.map((m) => `${m.staged.where} already has "${m.staged.text}", and ${account} begins with ${m.who}'s move into it: "${m.move}"`)
}

/** What the director is told when its picture already has the position a figure's first move ends in. */
export function firstMoveCorrection(image: Image, moves: FirstMove[], faults: string[]): string {
  const account = accountOf(image)
  return [
    "CORRECTION. Your picture of this turn already has a position that the video's first move brings about, so direct it again.",
    ...faults.map((f) => `- ${f}`),
    `This turn is sent with video: the picture is the FIRST FRAME of the video, the instant BEFORE the first thing ${account} has happen, and the video plays that move from there. So direct the picture as the state immediately before it: ${moves.map((m) => `${m.who} still ${m.from || 'where the move starts from'}, not yet ${m.to || 'where it ends'}`).join('; ')}, in image.figures (each "place" and "doing") and in image.prompt, and ${account} stays as it is. Only when that move is already over before anything the video shows (the reply does not have it happen), keep the picture and take the move out of ${account} instead. Either way the picture and ${account} agree: no figure is staged in a position and then moved into it. Do not change the position of any other figure. Everything else stays as you directed it. Answer with the whole JSON again.`
  ].join('\n')
}

// ---------------------------------------------------------------- an object the video moves away that the picture does not show (T-0042)

/**
 * The video has an object leave its place (someone drops it, sets it down or tosses it aside; it
 * falls, rolls away or is knocked away), and the picture does not show that object there: the
 * director left it out of the staging, of its own accord or because a rule of the lab's told it to,
 * and kept the reply's beat in the motion. A video model cannot let go of what its first frame does
 * not show: it makes the object up as the video starts, or plays something else. Whether a phrase has
 * an object leave its place, and whether a picture in words shows it there, is a matter of meaning,
 * so the director's model is asked. The same question is asked twice in the making of a video: of
 * the direction (its staging and brief against its motion), and of what was written from it (the
 * caption against the motion prompt), since the caption writer can leave an object out, the motion
 * writer, who reads the reply, can bring its beat back, and a direction's one second answer can be
 * used up by another fault.
 */
export interface Released {
  /** The object, in a few plain words. */
  thing: string
  /** Where the motion has it be when the video starts ("in Mara's right hand"); '' when the answer does not say. */
  from: string
  /** The phrase of the motion that has it leave that place. */
  phrase: string
  /** How the picture has the object: not at all, or somewhere else (shown: the phrase that says where). */
  picture: 'absent' | 'elsewhere'
  shown?: string
}

export const RELEASED_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['things'],
  properties: {
    things: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['thing', 'from', 'leaves', 'picture', 'shown'],
        properties: {
          thing: { type: 'string' },
          from: { type: 'string' },
          leaves: { type: 'string' },
          picture: { type: 'string', enum: ['there', 'absent', 'elsewhere'] },
          shown: { type: 'string' }
        }
      }
    }
  }
}

/**
 * What the director's model is asked about a video and its first frame: whether the motion has an
 * object leave its place that the picture does not show there. picture: the first frame in words (a
 * direction's staging and brief, or a caption). motion: what the video has happen (the director's
 * account, or a motion prompt).
 */
export function releasedMessages(o: { picture: string; motion: string; frame: (text: string) => string }): Message[] {
  const system = `You check whether a short video moves an object away that its first frame does not show. The first frame is a picture: ONE frozen instant. You are given PICTURE: what that picture shows, in words (its staging figure by figure and its shot brief, or its caption), and MOTION: what the video has happen from that frame on, in order.

The question: does MOTION have an OBJECT that is already there when the video starts LEAVE ITS PLACE, and if it does, does PICTURE show that object in that place?

An object leaves its place when someone lets go of it (drops it, lets it fall or slip, releases it, tosses or throws it, puts or sets it down, hands it over), or when it falls, slides or rolls away, or is knocked, pushed, pulled or taken away or out. It counts only for an object that is there from the start of the video, in a hand, on a body or lying where the action is: an object that MOTION first has someone pick up, fetch, take out or be handed is not counted.

Respond with ONLY a JSON object, no prose, no code fences, with exactly this key:
{
  "things": [
    {
      "thing": string,     // the object, in a few plain words ("the wooden spoon")
      "from": string,      // where MOTION has the object be when the video starts, in a few plain words ("in Mara's right hand", "on the edge of the table")
      "leaves": string,    // the phrase of MOTION, copied word for word, that has it leave that place
      "picture": "there" | "absent" | "elsewhere",   // "there": PICTURE shows the object in that place. "absent": PICTURE does not show the object anywhere. "elsewhere": PICTURE shows the object, but in another place than MOTION has it start from
      "shown": string      // the phrase of PICTURE, copied word for word, that shows the object; "" when "picture" is "absent"
    }
  ]
}
[] when MOTION has no object leave its place.

RULES:
- An OBJECT is a loose thing a hand can hold: a tool, a cup, a book, a phone, a toy, a weapon, a bag, a brush. Not a part of a body, not a person, and not a thing someone only leans on or grips where it stands (a railing, the edge of a table, a door handle, a steering wheel).
- Something WORN is not this question: a garment or an accessory that is opened, pulled aside, taken off or dropped is never an entry.
- Letting go of a person, of a hand or another part of a body, or of a hold on furniture is not counted. Neither is a part of a body that moves away from something.
- "there" when PICTURE says in any words that the object is in that place: for an object in a hand, that the person has, holds, grips, carries or uses it, or does something that cannot be done without it in the hand (writing: the pen).
- One entry at most for an object.
- In doubt, "there".`
  return [
    { role: 'system', content: o.frame(system) },
    { role: 'user', content: `# PICTURE\n${o.picture.trim() || '(nothing)'}\n\n# MOTION\n${o.motion.trim() || '(nothing)'}\n\nAnswer now.` }
  ]
}

/** A direction's first frame in words, and what its video has happen, as the question above is given them. */
export const releasedOf = (image: Image): { picture: string; motion: string } => ({
  picture: directionText(image, false),
  motion: image.beats?.length ? image.beats.join('\n') : (image.motion ?? '')
})

/**
 * The model's answer, read: the objects it says the picture does not show in their place, each kept
 * only when the phrase that has it leave stands in the motion. An object said to be elsewhere in the
 * picture whose phrase does not stand in the picture counts as not shown.
 */
export function parseReleased(raw: string, picture: string, motion: string): Released[] {
  const j = answer(raw)
  if (!j || !Array.isArray(j.things)) return []
  const out: Released[] = []
  for (const t of j.things as Record<string, unknown>[]) {
    if (t?.picture !== 'absent' && t?.picture !== 'elsewhere') continue
    const thing = one(t.thing).slice(0, 80)
    const phrase = one(t.leaves)
    if (!thing || plain(phrase).length < 4 || !plain(motion).includes(plain(phrase))) continue
    if (out.some((x) => plain(x.thing) === plain(thing))) continue
    const shown = one(t.shown)
    const stands = t.picture === 'elsewhere' && plain(shown).length >= 4 && plain(picture).includes(plain(shown))
    out.push({ thing, from: one(t.from).slice(0, 120), phrase: phrase.slice(0, 300), picture: stands ? 'elsewhere' : 'absent', ...(stands ? { shown: shown.slice(0, 300) } : {}) })
  }
  return out.slice(0, 4)
}

/**
 * The objects the answer says the motion moves away and the picture DOES show in their place: nothing
 * is wrong with them, and a direction that is made once more for another reason is reminded of them,
 * since a second answer that restages the picture tends to drop the object from it and keep its beat
 * in the motion (seen on T-0042's turn: the fault came with the second answer more often than with the first).
 */
export function parseShown(raw: string, motion: string): { thing: string; from: string }[] {
  const j = answer(raw)
  if (!j || !Array.isArray(j.things)) return []
  return (j.things as Record<string, unknown>[])
    .filter((t) => t?.picture === 'there' && plain(one(t.leaves)).length >= 4 && plain(motion).includes(plain(one(t.leaves))))
    .map((t) => ({ thing: one(t.thing).slice(0, 80), from: one(t.from).slice(0, 120) }))
    .filter((t) => t.thing)
    .slice(0, 4)
}

/** What a direction that is made once more for another reason is told of the objects its video moves away and its picture shows. */
export function shownReminder(image: Image, shown: { thing: string; from: string }[]): string {
  const account = accountOf(image)
  return `ALSO KEEP THIS RIGHT: ${account} has ${shown.map((t) => `${t.thing}${t.from ? ` (${t.from})` : ''}`).join(', and ')} leave ${shown.length === 1 ? 'its place' : 'their places'}, and your picture shows ${shown.length === 1 ? 'it' : 'them'} there. In the direction you write now the two still agree: whatever ${account} has someone let go of, drop or move away is in image.figures and image.prompt, in the place it leaves; an object you take out of the picture goes out of ${account} as well, with everything that happens to it.`
}

/** The objects in words for the record and for the correction. account: where the phrase stands ("image.motion", "the motion prompt"). */
export function releasedFaults(account: string, things: Released[]): string[] {
  return things.map((t) => `${account} has ${t.thing} leave its place${t.from ? ` (${t.from})` : ''}: "${t.phrase}", and the first frame ${t.picture === 'elsewhere' ? `does not show it there: it has "${t.shown}"` : 'does not show it'}`)
}

/** What the director is told when its video moves an object away that its picture does not show. */
export function releasedCorrection(image: Image, things: Released[], faults: string[]): string {
  const account = accountOf(image)
  const names = things.map((t) => t.thing).join(', ')
  return [
    'CORRECTION. Your video moves an object away that your picture does not show in its place, so direct it again.',
    ...faults.map((f) => `- ${f}`),
    `This turn is sent with video: the picture is the FIRST FRAME of the video, and a video can only let go of, drop or move away what its first frame shows. So the picture and ${account} have to agree about ${things.length === 1 ? 'that object' : 'those objects'} (${names}). Choose ONE of two, by what the reply makes of it and by what your instructions say of it:`,
    `(a) What happens to it is something this moment is about, and nothing in your instructions keeps it out of the picture: then the first frame shows it where ${account} has it start (in the hand that holds it). Say so in that figure's "doing" in image.figures and in image.prompt, and ${account} keeps what happens to it.`,
    `(b) It is incidental, or your instructions keep it out of the picture: then it is not in the video either. Take the object out of ${account} altogether: no letting go of it, nothing of where it falls, lands or rolls, no sound it makes. ${account} then begins with the next thing the reply has happen, and the picture stays without the object.`,
    `Never a mix of the two: an object that is not in the first frame is not in ${account}, and an object ${account} moves away is in the first frame, in the place it leaves. Everything else stays as you directed it. Answer with the whole JSON again.`
  ].join('\n')
}

/**
 * What the motion writer is told when the changes it wrote move an object away that the picture's caption
 * does not show. Since the motion prompt is put together by the app (rule isolation, slice B) the writer
 * writes only the changes, and the opening is put before them: it is asked for its text again, not for a
 * whole prompt, which would have it say the opening a second time.
 */
export function releasedPromptCorrection(things: Released[], faults: string[]): string {
  const names = things.map((t) => t.thing).join(', ')
  return [
    'CORRECTION. Your text moves an object away that the picture does not show in its place, so write it again.',
    ...faults.map((f) => `- ${f}`),
    `The video starts on the picture, and a video can only let go of, drop or move away what its first frame shows. Write your text again without ${things.length === 1 ? 'that object' : 'those objects'} (${names}): no letting go of it, nothing of where it falls, lands or rolls, and no sound it makes. It begins with the next thing that happens, and keeps everything else as it is (its markers too), in the same shape and for the same length of video. Output only your text, as before: not the opening.`
  ].join('\n')
}
