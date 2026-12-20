import { highLengthOf, videoLengthOf, type VideoProfile } from '../../../../shared/types'
import { useStore } from '../../store'
import { useAlternates } from '../../alternates'
import LengthSlider from '../LengthSlider'
import { Field, Fold, Sub, type SettingsForm } from './parts'

type NumKey = 'seconds' | 'fps' | 'frameStep' | 'megapixels' | 'sizeStep' | 'timeoutMinutes' | 'extendContext' | 'extendOverlap'

/**
 * One video profile: the workflow that makes its videos, and under folds what belongs to that
 * workflow's model. `off` words the empty choice of the workflow ("Off", "Same as standard").
 */
function Profile({ f, p, change, standard, off }: { f: SettingsForm; p: VideoProfile; change: (patch: Partial<VideoProfile>) => void; standard: boolean; off: string }): React.JSX.Element {
  const { videoWorkflows, comfyLists } = f
  // a workflow is offered where it fits: one that continues a video only for that, one that takes an end picture only for that
  const pick = (value: string, slot: 'start' | 'end' | 'extend', none: string, onChange: (v: string) => void): React.JSX.Element => (
    <select className="input" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{none}</option>
      {value && !videoWorkflows.some((w) => w.name === value) && <option value={value}>{value} (not found)</option>}
      {videoWorkflows
        .filter((w) => (slot === 'extend' ? !!w.continues && !w.end : !w.continues && w.end === (slot === 'end')))
        .map((w) => (
          <option key={w.name} value={w.name}>
            {w.name}
          </option>
        ))}
    </select>
  )
  const picked = videoWorkflows.find((w) => w.name === p.workflow)
  const models = comfyLists?.interpolation
  // never more frames a second than a video can be played at
  const factor = Math.min(p.interpolationFactor, Math.floor(120 / p.fps))
  const num = (key: NumKey, label: string, hint: string, min: number, max: number, step = 1): React.JSX.Element => (
    <Field label={label} hint={hint}>
      <input className="input" type="number" step={step} min={min} max={max} value={p[key]} onChange={(e) => change({ [key]: Number(e.target.value) })} />
    </Field>
  )
  const on = standard || !!p.workflow
  return (
    <>
      <Field label="Workflow" hint={standard ? 'What makes a video. Off: the camera button on a picture only says that none is set.' : undefined}>
        {/* what the workflow's model needs comes back with it: the numbers it was last used with */}
        {pick(p.workflow, 'start', off, (v) => change({ workflow: v, ...(videoWorkflows.find((w) => w.name === v)?.numbers ?? {}) }))}
      </Field>
      {picked?.description && <p className="muted small set-about">{picked.description}</p>}
      {standard && !videoWorkflows.length && <p className="muted small">No video workflow is set up yet. Ask the lab for one: it finds a video model that fits your PC, tests it, and puts it here.</p>}
      {on && (
        <>
          <Field label="When you pick a picture to end on" hint="A workflow that takes a first and a last picture, and fills in the movement between them.">
            {pick(p.endWorkflow, 'end', 'None', (v) => change({ endWorkflow: v }))}
          </Field>

          <Fold title="Longer videos" summary={p.extendWorkflow ? `continued by ${p.extendWorkflow}` : 'each part starts from the last frame of the one before'}>
            <p className="muted small">
              A video model makes a few seconds at a time. A longer video split into clips (the length above) is several such parts in a row.{' '}
              {p.extendWorkflow
                ? 'With this workflow, each further part is given the part before and carries on from its last frames, so the movement goes on across the join.'
                : 'Without a workflow for it, each further part starts from the last frame of the part before: a still picture, so the movement comes to rest at a join and starts again. The lab can set up a workflow that carries the movement on.'}
            </p>
            <div className="grid-3">
              <Field label="Continued by">{pick(p.extendWorkflow, 'extend', 'The last frame', (v) => change({ extendWorkflow: v }))}</Field>
              {p.extendWorkflow && num('extendContext', 'Frames it continues from', '', 1, 128)}
              {p.extendWorkflow && num('extendOverlap', 'Frames it repeats', 'Left out at the join.', 0, 128)}
            </div>
          </Fold>

          <Fold title="Smoother playback" summary={p.interpolation ? `${p.interpolation.replace(/\.[a-z]+$/i, '')}${factor >= 2 ? `, ${p.fps} → ${p.fps * factor} frames a second` : ''}` : 'off'}>
            <p className="muted small">A small model draws the frames in between, so a video made at {p.fps} frames a second plays more smoothly. It keeps its length. The app does this itself, after any workflow.</p>
            <div className="grid-2">
              <Field label="Smoothing model">
                {models || !p.interpolation ? (
                  <select className="input" value={p.interpolation} onChange={(e) => change({ interpolation: e.target.value })}>
                    <option value="">Off</option>
                    {p.interpolation && !models?.includes(p.interpolation) && <option value={p.interpolation}>{p.interpolation} (not found)</option>}
                    {(models ?? []).map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                ) : (
                  // ComfyUI is not running, so there is no list: the name can still be read and cleared
                  <input className="input mono" value={p.interpolation} onChange={(e) => change({ interpolation: e.target.value })} />
                )}
              </Field>
              {p.interpolation && (
                <Field label="Frames for each frame" hint={factor >= 2 ? `${p.fps} a second plays at ${p.fps * factor}${factor < p.interpolationFactor ? ' (120 is the most)' : ''}` : `None: ${p.fps} a second is already above 60`}>
                  <select className="input" value={p.interpolationFactor} onChange={(e) => change({ interpolationFactor: Number(e.target.value) })}>
                    {[...new Set([2, 3, 4, p.interpolationFactor])]
                      .sort((a, b) => a - b)
                      .map((n) => (
                        <option key={n} value={n}>
                          ×{n}
                        </option>
                      ))}
                  </select>
                </Field>
              )}
            </div>
            {!p.interpolation && models && !models.length && <p className="muted small">ComfyUI has no smoothing model yet. The lab can fetch one.</p>}
            {p.interpolation && picked?.interpolates && <p className="muted small warn">The workflow {picked.name} already smooths its video by itself, so with this on it happens twice. Turn this off, or pick a workflow that does not.</p>}
          </Fold>

          <Fold title="Advanced: the video model's numbers" summary={`${p.seconds} s · ${p.fps} fps · ${p.megapixels} MP`}>
            <p className="muted small">
              These belong to the video model, not to taste, and come with the workflow when you pick it: the lab sets them. The clip length is what the model was trained to make in one go; asked for much more in one clip, a model
              may loop or fall apart, which is why a longer video can be split into clips of this length.
            </p>
            <div className="grid-3">
              {num('seconds', 'Clip length (seconds)', 'One part of a video.', 1, 20, 0.5)}
              {num('fps', 'Frames a second', 'As the model makes them.', 1, 60)}
              {num('megapixels', 'Frame size (MP)', 'Smaller is faster.', 0.1, 2.5, 0.05)}
              {num('frameStep', 'Frame step', 'The model counts frames in these.', 1, 32)}
              {num('sizeStep', 'Size step', 'Width and height are multiples of it.', 2, 64)}
              {num('timeoutMinutes', 'Give up after (minutes)', '', 1, 240)}
            </div>
            <Field label="Never show" hint={standard ? 'A negative prompt for the video. The negative of the standard path from Pictures is added for standard pictures.' : 'A negative prompt for the video. The alternate\'s negative from Pictures is added.'}>
              <textarea className="input" rows={2} value={p.negative} onChange={(e) => change({ negative: e.target.value })} />
            </Field>
          </Fold>
        </>
      )}
    </>
  )
}

/** How many times as long a high quality video can be set to be; 1 is off. */
const HIGH_LENGTHS = [1, 1.5, 2, 3, 4]

/** Setting a picture in motion: how long (a standard video, and one asked for in high quality), and what makes it. */
export default function VideoSection({ f }: { f: SettingsForm }): React.JSX.Element {
  const { s, up } = f
  const { closeSettings, openRules } = useStore()
  const v = s.video
  const high = highLengthOf(v)
  const alternates = useAlternates()
  // an alternate's profile as the form shows it: its own, else the everyday numbers with no workflow (left empty, the everyday one makes its videos)
  const profileOf = (name: string): VideoProfile => v.byAlternate?.[name] ?? { ...v, workflow: '', endWorkflow: '', extendWorkflow: '', variants: undefined }
  // a length that is none of the choices (one that came from the profiles of before) is offered too
  const highLengths = [...new Set([...HIGH_LENGTHS, high])].sort((a, b) => a - b)
  // the length of a high quality video at each choice: the length above, so many times as long (made as the length above is made)
  const highSeconds = (times: number): string => `${videoLengthOf({ ...v, highLength: times }, undefined, 'high').seconds} s`
  return (
    <>
      <p className="muted small">
        The camera button on a picture sets that picture in motion. A video is made by a <b>workflow</b>: a recipe for one video model, which the lab has built and tested on your PC. You pick the workflow; nearly everything else
        here comes with it.
      </p>
      <Field block label="Length of a new video" hint="In steps of the clip the video model makes in one go. A longer video is one render of that length, or split into clips of the model's length.">
        <LengthSlider
          parts={v.parts ?? 1}
          split={v.split === true}
          seconds={v.seconds}
          alternateSeconds={Object.fromEntries(Object.entries(v.byAlternate ?? {}).flatMap(([name, p]) => (p.workflow && alternates.some((a) => a.name === name) ? [[name, p.seconds]] : [])))}
          highLength={high}
          onChange={(parts) => up('video', { parts })}
          onSplit={(split) => up('video', { split })}
        />
      </Field>

      <Field
        block
        label="High quality"
        hint="A longer video, which you ask for by name: the camera marked HQ on a picture, and a choice when you send with a video. It is this many times as long as a standard one, with whichever workflow makes the video, and the reply is written to fill it. Nothing uses it unasked."
      >
        <div className="segmented" role="group" aria-label="Length of a high quality video" style={{ alignSelf: 'flex-start', maxWidth: '100%' }}>
          {highLengths.map((times) => (
            <button type="button" key={times} className={times === high ? 'active' : ''} title={times === 1 ? 'No high quality: nothing offers it' : `${times} times the length of a standard video`} onClick={() => up('video', { highLength: times })}>
              {times === 1 ? 'Off' : `${times}× · ${highSeconds(times)}`}
            </button>
          ))}
        </div>
      </Field>

      <Sub title="Everyday videos" />
      <Profile f={f} p={v} change={(patch) => up('video', patch)} standard off="Off" />

      <div className="set-note">
        A workflow that is right for one kind of video only (one trained on a single movement, say) is not set here: it belongs to the ruleset of that kind of turn.{' '}
        <button
          className="link"
          onClick={() => {
            closeSettings()
            openRules()
          }}
        >
          Rules
        </button>
      </div>

      {alternates.length > 0 && (
        <>
          <Sub title="Alternates" hint="Each can have a workflow of its own, with that model's numbers. Left empty, the everyday one is used." />
          {alternates.map((a) => (
            <Fold key={a.name} title={`Videos of ${a.name}`} summary={v.byAlternate?.[a.name]?.workflow || 'same as everyday'}>
              <Profile f={f} p={profileOf(a.name)} change={(patch) => up('video', { byAlternate: { ...v.byAlternate, [a.name]: { ...profileOf(a.name), ...patch } } })} standard={false} off="Same as everyday" />
            </Fold>
          ))}
        </>
      )}
    </>
  )
}
