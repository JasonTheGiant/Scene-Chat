import { useState } from 'react'
import { alternatesIn, type Alternate } from '../../../shared/alternates'
import type { RulesetLibrary, RuleTag } from '../../../shared/rulesets'
import { alternatesSeen } from '../alternates'
import { Field } from './settings/parts'
import Hint, { HintButton } from './Hint'

type Draft = { name: string; about: string; when: string; video: string; otherwise: string; check: string; private: boolean }

const draftOf = (a: Alternate | undefined, tag: RuleTag | undefined): Draft => ({
  name: a?.name ?? '',
  about: tag?.about ?? '',
  when: a?.when ?? '',
  video: a?.video ?? '',
  otherwise: a?.otherwise ?? '',
  check: a?.check ?? '',
  private: !!a?.private
})

/**
 * The owner's alternate (shared/alternates.ts): a second way of making pictures and videos, used when a
 * condition the owner writes holds of a picture. The library can hold several; this page offers one: it
 * shows the first and makes one when there is none.
 */
export default function AlternateSection({ lib, used, onLib, complain }: { lib: RulesetLibrary | undefined; used: (name: string) => number; onLib: (lib: RulesetLibrary) => void; complain: (e: unknown) => void }): React.JSX.Element {
  const list = alternatesIn(lib)
  const first = list[0]
  const tag = lib?.tags.find((t) => t.name === first?.name)
  const [draft, setDraft] = useState<Draft>()
  const [busy, setBusy] = useState(false)
  const edit = (patch: Partial<Draft>): void => setDraft((d) => ({ ...(d ?? draftOf(first, tag)), ...patch }))

  const save = async (): Promise<void> => {
    if (!draft) return
    setBusy(true)
    try {
      // an extra left empty is taken away ("-")
      const next = await window.api.rulesets.saveAlternate({
        name: draft.name.trim(),
        about: draft.about.trim(),
        when: draft.when.trim(),
        video: draft.video.trim() || '-',
        otherwise: draft.otherwise.trim() || '-',
        check: draft.check.trim() || '-',
        private: draft.private
      })
      onLib(next)
      alternatesSeen(next)
      setDraft(undefined)
    } catch (e) {
      complain(e)
    }
    setBusy(false)
  }
  const remove = async (): Promise<void> => {
    if (!first || !confirm(`Remove the alternate "${first.name}"? From then on every picture and video is made the standard way. Its negative and video profile stay in Settings, unused.`)) return
    try {
      const next = await window.api.rulesets.removeAlternate(first.name)
      onLib(next)
      alternatesSeen(next)
    } catch (e) {
      complain(e)
    }
  }

  return (
    <section className="rules-section" id="rules-alternates">
      <h3>
        Alternate <HintButton id="alternates" />
      </h3>
      <Hint id="alternates" />
      <p className="muted small">
        A second way of making pictures and videos. For every picture, the director answers whether your condition holds; when it does, the picture is made as the alternate: with its own negative (Settings → Pictures), its own
        caption wording (the picture model's rules), its own video model (Settings → Video) and whatever the rulesets of its tag add. When it does not, the picture is made the standard way. With no alternate, every picture is.
      </p>
      {!first && !draft && (
        <div className="row gap-sm">
          <button className="btn small" disabled={!lib} onClick={() => setDraft(draftOf(undefined, undefined))}>
            Make an alternate
          </button>
        </div>
      )}
      {first && !draft && (
        <>
        <div className="rules-context">
          <div className="rules-context-row">
            <span className="rules-context-when">{first.name}</span>
            <span className="rules-context-brings">{tag?.about}</span>
          </div>
          <div className="rules-context-row">
            <span className="rules-context-when">Used when</span>
            <span className="rules-context-brings">{first.when}</span>
          </div>
          <div className="rules-context-row">
            <span className="rules-context-when">For a video</span>
            <span className="rules-context-brings">{first.video || <span className="muted">the same condition, for anything the video shows</span>}</span>
          </div>
          {first.otherwise && (
            <div className="rules-context-row">
              <span className="rules-context-when">Otherwise</span>
              <span className="rules-context-brings">{first.otherwise}</span>
            </div>
          )}
          {first.check && (
            <div className="rules-context-row">
              <span className="rules-context-when">Checked by</span>
              <span className="rules-context-brings">{first.check}</span>
            </div>
          )}
          <div className="rules-context-row">
            <span className="rules-context-when">On screen</span>
            <span className="rules-context-brings">{first.private ? 'private' : 'rated like any other picture'}</span>
          </div>
        </div>
          <div className="row gap-sm">
            <button className="btn small" onClick={() => setDraft(draftOf(first, tag))}>
              Change
            </button>
            <button className="btn small" disabled={used(first.name) > 0} title={used(first.name) ? 'A ruleset is of it: remove that first' : undefined} onClick={() => void remove()}>
              Remove
            </button>
          </div>
        </>
      )}
      {draft && (
        <div className="rules-alternate-form">
          <Field label="Name" hint="One word of lower-case letters, digits and hyphens. It is the alternate's tag: rulesets of it, and @when lines, name it so. It cannot be changed afterwards.">
            <input className="input" value={draft.name} disabled={!!first} onChange={(e) => edit({ name: e.target.value })} />
          </Field>
          <Field label="What it is" hint="One sentence, for you.">
            <input className="input" value={draft.about} onChange={(e) => edit({ about: e.target.value })} />
          </Field>
          <Field label="Used when" hint="What has to be true of a picture for it to be made this way, in plain words. The director reads it for every picture.">
            <textarea className="input" rows={3} value={draft.when} onChange={(e) => edit({ when: e.target.value })} />
          </Field>
          <Field label="For a video (optional)" hint="When a video of a standard picture is made as the alternate: what has to happen in it. Left empty: the condition above, for anything the video shows on its way.">
            <textarea className="input" rows={2} value={draft.video} onChange={(e) => edit({ video: e.target.value })} />
          </Field>
          <Field label="Otherwise (optional)" hint="A line for whoever writes a standard video's motion: what it keeps to so that it does not become the alternate.">
            <textarea className="input" rows={2} value={draft.otherwise} onChange={(e) => edit({ otherwise: e.target.value })} />
          </Field>
          <Field label="Check question (optional)" hint="A yes/no question about a finished picture, asked when pictures are checked: yes means it looks like the alternate. Left empty: not asked.">
            <input className="input" value={draft.check} onChange={(e) => edit({ check: e.target.value })} />
          </Field>
          <label className="check small">
            <input type="checkbox" checked={draft.private} onChange={(e) => edit({ private: e.target.checked })} />
            Its pictures and videos are private (the screen hides them without asking the checking model)
          </label>
          <div className="row gap-sm end">
            <button className="btn small" onClick={() => setDraft(undefined)}>
              Cancel
            </button>
            <button className="btn small primary" disabled={busy || !draft.name.trim() || !draft.about.trim() || !draft.when.trim()} onClick={() => void save()}>
              Save
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
