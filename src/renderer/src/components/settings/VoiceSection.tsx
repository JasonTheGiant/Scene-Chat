import type { Settings, SoundSettings } from '../../../../shared/types'
import { useStore } from '../../store'
import { Check, Field, Fold, Num, Sub, type SettingsForm } from './parts'

/** What the sound settings are until the server has said otherwise (a page loaded before the server knew of them). */
const NO_SOUND: SoundSettings = { voice: { workflow: '', chunk: 0, timeoutMinutes: 10 }, video: { workflow: '', auto: true, negative: '', timeoutMinutes: 15 } }

/** Replies read aloud, and the sound of videos. */
export default function VoiceSection({ f }: { f: SettingsForm }): React.JSX.Element {
  const { s, up, setS, soundWorkflows, elModels } = f
  const { keys } = useStore()
  const sound: SoundSettings = { voice: { ...NO_SOUND.voice, ...s.sound?.voice }, video: { ...NO_SOUND.video, ...s.sound?.video } }
  const upVoice = (patch: Partial<SoundSettings['voice']>): void => setS((p) => ({ ...p, sound: { ...sound, voice: { ...sound.voice, ...patch } } }))
  const upVideo = (patch: Partial<SoundSettings['video']>): void => setS((p) => ({ ...p, sound: { ...sound, video: { ...sound.video, ...patch } } }))
  /** One slot: the adopted workflows of its kind, and what the one in it is. */
  const slot = (kind: 'voice' | 'video', value: string, none: string, onChange: (name: string) => void): React.JSX.Element => {
    const fitting = soundWorkflows.filter((w) => w.kind === kind)
    const current = fitting.find((w) => w.name === value)
    return (
      <>
        <select className="input" value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">{none}</option>
          {value && !current && <option value={value}>{value} (not in the library any more)</option>}
          {fitting.map((w) => (
            <option key={w.name} value={w.name}>
              {w.name} (on this PC)
            </option>
          ))}
        </select>
        {current?.description && <p className="muted small set-about">{current.description}</p>}
        {!fitting.length && (
          <p className="muted small">
            Nothing on this PC is set up for it yet. Ask the lab: it tries {kind === 'voice' ? 'speech' : 'sound'} models and sets up the one you liked the sound of.
          </p>
        )}
      </>
    )
  }
  const voiceUses = soundWorkflows.find((w) => w.kind === 'voice' && w.name === sound.voice.workflow)?.placeholders ?? []
  const e = s.eleven

  return (
    <>
      <Sub title="Reading replies aloud" hint="Either ElevenLabs reads (an online service: the text of each reply is sent to it), or a speech model on this PC does, and nothing leaves it." />
      <Field block label="Who reads">{slot('voice', sound.voice.workflow, 'ElevenLabs (online)', (workflow) => upVoice({ workflow }))}</Field>
      {sound.voice.workflow ? (
        <>
          <p className="muted small">
            {voiceUses.includes('voice')
              ? 'This one copies a voice from a recording: each character needs one (character editor → Voice on this PC).'
              : voiceUses.includes('description')
                ? 'This one makes a voice from a description in words: each character needs one (character editor → Voice on this PC).'
                : 'Voices are picked for each character in the character editor.'}
          </p>
          <Fold summary={`${sound.voice.chunk ? `${sound.voice.chunk} characters at a time` : 'a whole reply at once'} · gives up after ${sound.voice.timeoutMinutes} min`}>
            <div className="grid-2">
              <Field label="Text at a time (characters)" hint="A speech model reads well up to the length it was trained on. A longer reply is read in pieces, cut at sentence ends, and joined. 0: a whole reply at once.">
                <Num value={sound.voice.chunk} min={0} max={5000} step={10} onChange={(chunk) => upVoice({ chunk })} />
              </Field>
              <Field label="Give up after (minutes)">
                <Num value={sound.voice.timeoutMinutes} min={1} max={120} onChange={(timeoutMinutes) => upVoice({ timeoutMinutes })} />
              </Field>
            </div>
          </Fold>
        </>
      ) : (
        <>
          {!keys?.eleven && (
            <div className="set-note">
              ElevenLabs needs a key before it can read:{' '}
              <button className="link" onClick={() => f.go('connections')}>
                Accounts &amp; connections
              </button>
            </div>
          )}
          <p className="muted small">Voices are picked for each character in the character editor.</p>
          <Fold title="Advanced: ElevenLabs model" summary={e.modelId}>
            <Field label="Model" hint="ElevenLabs has several; they differ in quality, speed and price. A character can have its own.">
              {elModels.length ? (
                <select className="input" value={e.modelId} onChange={(ev) => up('eleven', { modelId: ev.target.value })}>
                  {!elModels.some((m) => m.id === e.modelId) && <option value={e.modelId}>{e.modelId}</option>}
                  {elModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.id})
                    </option>
                  ))}
                </select>
              ) : (
                <input className="input mono" value={e.modelId} onChange={(ev) => up('eleven', { modelId: ev.target.value })} />
              )}
            </Field>
          </Fold>
        </>
      )}
      <Field label="What is read">
        <select className="input" value={e.narration} onChange={(ev) => up('eleven', { narration: ev.target.value as Settings['eleven']['narration'] })}>
          <option value="all">Everything: narration and speech</option>
          <option value="skip-actions">Everything but *actions*</option>
          <option value="dialogue">Only what is said, in "quotes"</option>
        </select>
      </Field>
      <Check checked={e.autoGenerate} onChange={(autoGenerate) => up('eleven', { autoGenerate })} label="Make the voice for every reply" hint="It is kept, so a reply can be played again at no cost. Off: only when you press play on a reply." />
      <Check checked={e.autoPlay} onChange={(autoPlay) => up('eleven', { autoPlay })} label="Play new replies by themselves" />

      <Sub title="Sound for videos" hint="A sound model on this PC watches the finished video and makes the sound for it. A video whose own model makes sound keeps that sound without any of this." />
      <Field block label="What makes the sound">{slot('video', sound.video.workflow, 'Nothing: videos are silent', (workflow) => upVideo({ workflow }))}</Field>
      {sound.video.workflow && (
        <>
          <Check checked={sound.video.auto} onChange={(auto) => upVideo({ auto })} label="Give every new video sound" hint="Off: only when you ask for it, with the sound button on a video." />
          <Fold summary={`gives up after ${sound.video.timeoutMinutes} min`}>
            <div className="grid-2">
              <Field label="Never to be heard" hint="A negative prompt for the sound.">
                <input className="input" value={sound.video.negative} onChange={(ev) => upVideo({ negative: ev.target.value })} />
              </Field>
              <Field label="Give up after (minutes)">
                <Num value={sound.video.timeoutMinutes} min={1} max={240} onChange={(timeoutMinutes) => upVideo({ timeoutMinutes })} />
              </Field>
            </div>
          </Fold>
        </>
      )}
    </>
  )
}
