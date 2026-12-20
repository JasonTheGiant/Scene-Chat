import { useEffect, useRef, useState } from 'react'
import { Check, Copy, FileCheck, Film, FolderOpen, Image as ImageIcon, Loader2, NotebookPen, Volume2 } from 'lucide-react'
import { modelLabel, recipeText, valueLabel, type Recipe, type RecipeLora, type RecipeModel, type RecipePass, type RecipeValue, type TurnRecipes as Recipes } from '../../../shared/recipe'
import { media } from '../lib'
import { useStore } from '../store'

/**
 * Prompts and settings: what ComfyUI was asked for when it made the picture and the video of a turn,
 * one card for each thing it made. The prompt as the model was given it, the negative prompt, the
 * model files, the LoRAs with their strengths and the sampler's numbers, each with a button that
 * copies it, and one that copies the whole card as a block of text for a post somewhere else.
 *
 * It is the second view of "How this turn was made" (TurnFlow.tsx). The data is the server's
 * (turn:recipes, server/recipe.ts), read from the graph ComfyUI wrote into each file it saved.
 */

/** Puts a text on the clipboard. A page that is not served over https has no clipboard of its own: there the old way through a text field is used. */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* refused: the old way below */
  }
  const field = document.createElement('textarea')
  field.value = text
  field.setAttribute('readonly', '')
  field.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0'
  document.body.appendChild(field)
  field.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch {
    ok = false
  }
  field.remove()
  return ok
}

function CopyButton({ text, label, title, primary }: { text: string; label?: string; title?: string; primary?: boolean }): React.JSX.Element {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle')
  const copy = (): void => {
    void copyText(text).then((ok) => {
      setState(ok ? 'done' : 'failed')
      setTimeout(() => setState('idle'), 1600)
    })
  }
  return (
    <button className={`btn small recipe-copy ${primary ? 'primary' : ''}`} onClick={copy} title={title}>
      {state === 'done' ? <Check size={13} /> : <Copy size={13} />}
      {state === 'done' ? 'Copied' : state === 'failed' ? 'Could not copy' : (label ?? 'Copy')}
    </button>
  )
}

/** Opens Explorer on the folder of the file a card describes, with the file selected. Explorer opens on the PC that runs the app, also when the button is pressed on a phone. */
function ShowFileButton({ file, kind }: { file: string; kind: Recipe['kind'] }): React.JSX.Element {
  const [state, setState] = useState<'idle' | 'done' | 'busy'>('idle')
  const [error, setError] = useState('')
  const show = (): void => {
    setState('busy')
    setError('')
    window.api.app.showFile(file).then(
      () => {
        setState('done')
        setTimeout(() => setState('idle'), 1600)
      },
      (e: unknown) => {
        setState('idle')
        setError(e instanceof Error ? e.message : String(e))
        setTimeout(() => setError(''), 4000)
      }
    )
  }
  const what = kind === 'sound' ? 'the video the sound is laid under' : `the ${kind} file`
  return (
    <button
      className={`btn small recipe-copy ${error ? 'failed' : ''}`}
      onClick={show}
      disabled={state === 'busy'}
      title={error || `Opens the folder of ${what} in Explorer, with the file selected, on the PC that runs Scene Chat`}
    >
      {state === 'done' ? <Check size={13} /> : <FolderOpen size={13} />}
      {state === 'done' ? 'Opened on the PC' : error ? 'Not found' : 'Open file location'}
    </button>
  )
}

const KIND = { picture: ImageIcon, video: Film, sound: Volume2 } as const

/** A text of the recipe, with its name above it and a button that copies it. */
function TextBlock({ name, text, hint, none }: { name: string; text: string | undefined; hint?: string; none?: string }): React.JSX.Element | null {
  if (text === undefined) return null
  return (
    <div className="recipe-text">
      <div className="recipe-label">
        <b>{name}</b>
        {hint && <span>{hint}</span>}
        <span className="spacer" />
        {text.trim() && <CopyButton text={text.trim()} />}
      </div>
      {text.trim() ? <pre>{text.trim()}</pre> : <div className="recipe-none">{none ?? 'None'}</div>}
    </div>
  )
}

const strengthOf = (l: RecipeLora): string => (l.strength === undefined ? '' : `${l.strength}${l.clip === undefined ? '' : ` · text encoder ${l.clip}`}`)

/** Inputs everybody knows by name: on whatever node they stand, they need no node named beside them. */
const COMMON = new Set(['steps', 'cfg', 'sampler_name', 'scheduler', 'seed', 'noise_seed', 'denoise'])

/** Rows of a name and what it is: model files, LoRAs with their strengths, values. */
function Rows({ models = [], loras = [], values = [] }: { models?: RecipeModel[]; loras?: RecipeLora[]; values?: RecipeValue[] }): React.JSX.Element {
  return (
    <dl className="recipe-list">
      {models.map((m) => (
        <div key={`${m.role} ${m.name}`}>
          <dt>{m.role}</dt>
          <dd title={m.name}>{modelLabel(m.name)}</dd>
        </div>
      ))}
      {loras.map((l, i) => (
        <div key={`${l.name} ${i}`} className={l.strength === 0 ? 'off' : ''} title={l.strength === 0 ? 'At strength 0 a LoRA is loaded and changes nothing.' : l.name}>
          <dt>LoRA</dt>
          <dd>
            {modelLabel(l.name)}
            {strengthOf(l) && <i>{strengthOf(l)}</i>}
          </dd>
        </div>
      ))}
      {values.map((v, i) => (
        <div key={`${v.on ?? ''} ${v.name} ${i}`} title={v.on ? `${v.name} of ${v.on}` : v.name}>
          <dt>{valueLabel(v.name)}</dt>
          <dd>
            {String(v.value)}
            {v.on && !COMMON.has(v.name) && <small>{v.on}</small>}
          </dd>
        </div>
      ))}
    </dl>
  )
}

const sameFiles = (a: RecipePass, b: RecipePass): boolean => JSON.stringify([a.models, a.loras]) === JSON.stringify([b.models, b.loras])

function Card({ recipe, focused }: { recipe: Recipe; focused: boolean }): React.JSX.Element {
  const set = useStore((s) => s.set)
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: 'start' })
  }, [focused])
  const Sign = KIND[recipe.kind]
  const facts: RecipeValue[] = recipe.facts.map((f) => ({ name: f.name, value: f.value }))
  const several = recipe.passes.length > 1
  // passes that sample with different files say so each; passes that share them leave it to the list above
  const apart = several && recipe.passes.some((p) => !sameFiles(p, recipe.passes[0]))
  const pictures = [...(recipe.media ? [{ label: 'The picture as it was made', media: recipe.media }] : []), ...recipe.given]
  return (
    <section className={`recipe-card ${focused ? 'focused' : ''}`} ref={ref}>
      <header className="recipe-head">
        <Sign size={17} />
        <h3>{recipe.title}</h3>
        {recipe.from === 'file' ? (
          <span className="recipe-from" title="ComfyUI writes the graph it ran into every file it saves. This is read from that graph, so it is what ran, whatever the settings are now.">
            <FileCheck size={12} /> read from the file
          </span>
        ) : (
          <span className="recipe-from record" title="The file holds no graph: this is what the app kept with the turn.">
            <NotebookPen size={12} /> from the turn&apos;s record
          </span>
        )}
        <span className="spacer" />
        {recipe.file && <ShowFileButton file={recipe.file} kind={recipe.kind} />}
        <CopyButton primary text={recipeText(recipe)} label="Copy all" title="The prompt, the negative prompt and the settings as one block of text, in the layout picture sites read" />
      </header>

      {pictures.length > 0 && (
        <div className="recipe-given">
          {pictures.map((g, i) =>
            g.media ? (
              <figure key={i}>
                <img src={media(g.media)} alt="" draggable={false} onClick={() => set({ lightbox: media(g.media!) })} />
                {g.label && <figcaption>{g.label}</figcaption>}
              </figure>
            ) : (
              <div key={i} className="recipe-given-note">
                {g.label}
              </div>
            )
          )}
        </div>
      )}

      <TextBlock name="Prompt" text={recipe.prompt} hint={recipe.written !== undefined ? 'as the model was given it' : undefined} />
      {recipe.written !== undefined && <TextBlock name="As it was written" text={recipe.written} hint="before the app put it into the form the model takes" />}
      <TextBlock name="Negative prompt" text={recipe.negative} none="None: the graph gives the model no negative prompt." />

      {(recipe.models.length > 0 || recipe.loras.length > 0) && (
        <div className="recipe-part">
          <div className="recipe-label">
            <b>Models</b>
            <span className="spacer" />
            <CopyButton text={[...recipe.models.map((m) => `${m.role}: ${m.name}`), ...recipe.loras.filter((l) => l.strength !== 0).map((l) => `LoRA: ${l.name}${l.strength === undefined ? '' : ` (${strengthOf(l)})`}`)].join('\n')} />
          </div>
          <Rows models={recipe.models} loras={recipe.loras} />
        </div>
      )}

      <div className="recipe-part">
        <div className="recipe-label">
          <b>Settings</b>
        </div>
        {several ? (
          recipe.passes.map((p, i) => (
            <div key={i} className="recipe-pass">
              <div className="recipe-pass-head">
                Pass {i + 1} of {recipe.passes.length} <span>{p.node}</span>
              </div>
              <Rows models={apart ? p.models : []} loras={apart ? p.loras : []} values={p.values} />
            </div>
          ))
        ) : (
          <Rows values={[...(recipe.passes[0]?.values ?? []), ...facts]} />
        )}
        {several && <Rows values={facts} />}
      </div>

      {recipe.notes.map((n) => (
        <p key={n} className="recipe-note">
          {n}
        </p>
      ))}

      {recipe.graph && (
        <details className="recipe-graph">
          <summary>
            The whole graph, as ComfyUI ran it
            <CopyButton text={JSON.stringify(recipe.graph, null, 2)} label="Copy the graph" title="In ComfyUI's API format: ComfyUI opens it when it is saved as a .json file and dropped onto its window" />
          </summary>
          <pre>{JSON.stringify(recipe.graph, null, 2)}</pre>
        </details>
      )}
    </section>
  )
}

export default function TurnRecipes({ chatId, messageId, focus }: { chatId: string; messageId: string; focus?: string }): React.JSX.Element {
  const [recipes, setRecipes] = useState<Recipes | undefined>()
  const [error, setError] = useState('')

  useEffect(() => {
    let gone = false
    window.api.turn.recipes(chatId, messageId).then(
      (r) => !gone && setRecipes(r),
      (e: unknown) => !gone && setError(e instanceof Error ? e.message : String(e))
    )
    return () => {
      gone = true
    }
  }, [chatId, messageId])

  if (error) return <div className="flow-error">{error}</div>
  if (!recipes)
    return (
      <div className="flow-wait">
        <Loader2 size={16} className="spin" /> Reading the files
      </div>
    )
  if (!recipes.recipes.length) return <div className="flow-note">ComfyUI made nothing for this turn: it has no picture and no video.</div>
  return (
    <div className="recipes">
      {recipes.recipes.map((r) => (
        <Card key={r.id} recipe={r} focused={!!focus && (r.id === focus || (focus === 'video' && r.id === 'video-1'))} />
      ))}
    </div>
  )
}
