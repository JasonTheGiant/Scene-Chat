import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { LabConfig, LabSetup } from '../../../../shared/lab'
import { isComfyModel, isOwnModel } from '../../../../shared/types'
import { errorText } from '../../lib'
import { useStore } from '../../store'
import ModelPicker from '../ModelPicker'
import { Check, Field, Fold, Num, Sub, type LabForm, type SettingsForm, type VisionMode } from './parts'
import { floorFor, makerOffer, PRECISION_FLOORS, precisionBits, precisionText, rankOffers, ROUTING_IDLE_MINUTES, type LabOfferRules, type LabOffersView, type LabRouting } from '../../../../shared/offers'
import { smallMoney } from '../LabOffers'

/**
 * The lab's part of the Settings form. The lab keeps its own settings (its model, its limits, the
 * owner's brief), so they are fetched when the dialog opens and saved with it (`saveLab`).
 */
export function useLabForm(): LabForm {
  const { toast } = useStore()
  const [setup, setSetupState] = useState<LabSetup>()
  const [config, setConfig] = useState<LabConfig>()
  const [brief, setBriefState] = useState('')
  const [token, setTokenState] = useState<string | undefined>(undefined)
  const [vision, setVisionState] = useState<VisionMode>('same')
  const [dirty, setDirty] = useState(false)
  useEffect(() => {
    void window.api.lab
      .setup()
      .then((fresh) => {
        setSetupState(fresh)
        setConfig(fresh.config)
        setBriefState(fresh.brief)
        setVisionState(!fresh.config.visionModel ? 'same' : fresh.config.visionModel === 'local' ? 'local' : 'other')
      })
      .catch((e) => toast(errorText(e)))
  }, [toast])
  return {
    setup,
    config,
    brief,
    token,
    vision,
    dirty,
    up: (patch) => {
      setConfig((c) => (c ? { ...c, ...patch } : c))
      setDirty(true)
    },
    setBrief: (text) => {
      setBriefState(text)
      setDirty(true)
    },
    setToken: (t) => {
      setTokenState(t)
      setDirty(true)
    },
    setVision: (mode) => {
      setVisionState(mode)
      setDirty(true)
    },
    setSetup: setSetupState
  }
}

/** Saves what the lab's part of the form holds, if any of it was changed. */
export async function saveLab(lab: LabForm): Promise<void> {
  if (!lab.dirty || !lab.config) return
  const visionModel = lab.vision === 'same' ? '' : lab.vision === 'local' ? 'local' : lab.config.visionModel === 'local' ? '' : lab.config.visionModel
  await window.api.lab.saveSetup({ config: { ...lab.config, visionModel }, brief: lab.brief, ...(lab.token !== undefined ? { civitaiToken: lab.token } : {}) })
}

/** The lab: who runs it, how far it may go by itself, and what it is told about the owner's taste. */
export default function LabSection({ f }: { f: SettingsForm }): React.JSX.Element {
  const { s, up, pickable, lab } = f
  const { closeSettings, openRules } = useStore()
  const { setup, config } = lab
  if (!setup || !config)
    return (
      <div className="muted center pad">
        <Loader2 size={16} className="spin" />
      </div>
    )
  const history = s.openrouter.modelHistory ?? []
  const picker = (value: string, onChange: (v: string) => void): React.JSX.Element => (
    <ModelPicker value={value} onChange={onChange} models={pickable} history={history} onForget={(id) => up('openrouter', { modelHistory: history.filter((x) => x !== id) })} hideModerated={s.openrouter.hideModerated} />
  )
  const open = setup.tickets.filter((t) => t.status === 'open').length
  const rewritten = setup.rules.filter((r) => r.rewritten).length
  return (
    <>
      <p className="muted small">
        The lab is an assistant with tools. You tell it what you want in plain words (a video model that fits this PC, a look for your pictures, why something came out wrong) and it finds models, downloads them, tests them and sets
        them up. It asks before it deletes anything.
      </p>
      <Field block label="Orchestrator" hint="The model that runs the lab. It has to be one that can use tools, and a large online model does this job far better than a small one.">
        {picker(config.orchestratorModel, (orchestratorModel) => lab.up({ orchestratorModel }))}
        {isComfyModel(config.orchestratorModel) && <em className="hint warn">ComfyUI's text encoder cannot use tools, so the lab cannot run on it. Pick an online model, or one of a model server.</em>}
      </Field>

      <Field block label="Who looks at the test pictures" hint="The lab judges its own test pictures. This is the model that sees them.">
        <select className="input" value={lab.vision} onChange={(e) => lab.setVision(e.target.value as VisionMode)}>
          <option value="same">The orchestrator itself (it has to be a model that takes pictures)</option>
          <option value="local">ComfyUI's text encoder: pictures never leave this PC</option>
          <option value="other">Another model</option>
        </select>
        {lab.vision === 'other' && picker(config.visionModel === 'local' ? '' : config.visionModel, (visionModel) => lab.up({ visionModel }))}
        {lab.vision !== 'local' &&
          (isOwnModel(lab.vision === 'same' ? config.orchestratorModel : config.visionModel) ? (
            <em className="hint">That model runs on your own PC: the pictures it is shown stay there.</em>
          ) : (
            <em className="hint">The pictures it is shown are sent to that model's service through OpenRouter.</em>
          ))}
      </Field>

      <Field label="Your brief" hint="What you want from it, in your own words. It reads this at the start of every turn.">
        <textarea className="input" rows={6} value={lab.brief} onChange={(e) => lab.setBrief(e.target.value)} placeholder="What you want from models and add-ons, what counts as a good result, what to avoid…" />
      </Field>

      <Check
        checked={config.goOn !== false}
        onChange={(goOn) => lab.up({ goOn })}
        label="Keep it working when it stops early"
        hint={'Some models write what they will do next and then stop, and the work waits until you write "continue". With this on, the lab tells it to go on by itself (twice in a row at most).'}
      />

      <Check
        checked={!!config.civitaiAdult}
        onChange={(civitaiAdult) => lab.up({ civitaiAdult })}
        label="Civitai: include adult models and pictures"
        hint="Off: the lab's Civitai searches leave out what Civitai rates adult, and example pictures are asked at its lowest level. Either way, what comes back is screened, and models of minors or real people are left out."
      />

      <Fold title="Advanced: limits" summary={`${config.maxSteps} steps and ${config.maxRenders} renders a turn`}>
        <div className="grid-3">
          <Field label="Steps in one turn" hint="Then it pauses and reports.">
            <Num value={config.maxSteps} min={1} onChange={(maxSteps) => lab.up({ maxSteps })} />
          </Field>
          <Field label="Renders in one turn" hint="Test pictures and videos.">
            <Num value={config.maxRenders} min={1} onChange={(maxRenders) => lab.up({ maxRenders })} />
          </Field>
          <Field label="Ask before a trial longer than (minutes)" hint="Of graphics card time, as it is expected. 0: always ask.">
            <Num value={config.trialAskMinutes} min={0} onChange={(trialAskMinutes) => lab.up({ trialAskMinutes })} />
          </Field>
        </div>
        <Check
          checked={!!config.trialRelease}
          onChange={(trialRelease) => lab.up({ trialRelease })}
          label="In a trial, empty the graphics card after each model"
          hint="A trial renders everything of one model, then the next. With this on, ComfyUI is told to let go of the models after each of those groups, and the trial's card shows how long that took: the time to start fresh on a model, as a cold start would take it. It costs time: the next group loads its model from disk again. And it also unloads what your chats have loaded, so the next picture or video of a chat starts cold too. Off, a model simply stays loaded until another needs the room."
        />
        <Check
          checked={config.toolList === 'full'}
          onChange={(full) => lab.up({ toolList: full ? 'full' : 'short' })}
          label="Send every tool's full description with every step"
          hint="Off, the lab's model gets a short list of its tools (a sentence each) and reads a tool's full description when it first uses it. The tool list it is sent with every step is then a third as long, and a step costs less. On, it has every description in front of it all the time: for a model that misuses tools with the short list. A model on your PC with a small context gets the short list either way."
        />
      </Fold>

      <Providers config={config} up={lab.up} />

      <Fold title="Its notes" summary={`${setup.notes.trim() ? setup.notes.trim().split('\n').length : 0} lines`}>
        <div className="lab-pre-wrap small muted">{setup.notes.trim() || 'Nothing yet. It writes down what it learns: add-ons worth keeping, settings that work.'}</div>
      </Fold>
      <Fold title="Change requests" summary={`${open} open, ${setup.tickets.length} in all`}>
        {setup.tickets.length === 0 && <div className="small muted">None. When it needs a change to the app itself, it files a request for whoever does the engineering.</div>}
        {setup.tickets.map((t) => (
          <div key={t.id} className="lab-ticket">
            <span className={`lab-tag ${t.status}`}>{t.closedBy ? `${t.status} by the lab` : t.status}</span>
            <span className="mono">{t.id}</span> {t.title}
            {t.resolution && <div className="small muted">{t.resolution}</div>}
          </div>
        ))}
      </Fold>
      <p className="muted small">
        The lab has rewritten {rewritten} of the {setup.rules.length} blocks of wording the app ships with. They can be read, and put back, on the{' '}
        <button
          className="link"
          onClick={() => {
            closeSettings()
            openRules()
          }}
        >
          Rules page
        </button>
        .
      </p>
      <p className="muted small">Sessions, notes and the brief are kept in {setup.dataDir}</p>
    </>
  )
}

/**
 * Which provider the lab's steps go to: the app's own picking, and the owner's limits for the model
 * the lab runs on. The limits are kept by model, because a precision means something else for each.
 */
function Providers({ config, up }: { config: LabConfig; up: (patch: Partial<LabConfig>) => void }): React.JSX.Element {
  const model = config.orchestratorModel
  const online = !!model && !isOwnModel(model)
  const [view, setView] = useState<LabOffersView>()
  useEffect(() => {
    setView(undefined)
    if (!online) return
    let live = true
    void window.api.lab
      .modelOffers(model)
      .then((v) => live && setView(v))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [model, online])
  const routing: LabRouting = config.routing ?? {}
  const picking = routing.pick !== false
  const rules: LabOfferRules = routing.models?.[model] ?? {}
  const setRules = (patch: Partial<LabOfferRules>): void => {
    const next = Object.fromEntries(Object.entries({ ...rules, ...patch }).filter(([, v]) => v !== undefined && v !== false)) as LabOfferRules
    const { [model]: _old, ...rest } = routing.models ?? {}
    up({ routing: { ...routing, models: Object.keys(next).length ? { ...rest, [model]: next } : rest } })
  }
  // the list as OpenRouter gave it, judged again by what the form holds now
  const offers = view?.ranked.map((r) => r.offer) ?? []
  const ranked = view && offers.length ? rankOffers(offers, { model, rules, skip: config.skipProviders, tools: true, context: view.shape.read + 16_000 }, view.shape, Object.fromEntries(view.ranked.flatMap((r) => (r.seen ? [[r.offer.tag, r.seen]] : [])))) : []
  const usable = ranked.filter((r) => !r.out)
  const maker = makerOffer(model, offers)
  const makerBits = precisionBits(maker?.precision)
  const floor = floorFor(model, offers, rules)
  const counts = new Map<number, number>()
  let unstated = 0
  for (const o of offers) {
    const bits = precisionBits(o.precision)
    if (bits === undefined) unstated++
    else counts.set(bits, (counts.get(bits) ?? 0) + 1)
  }
  const spread = [...[...counts].sort((a, b) => a[0] - b[0]).map(([bits, n]) => `${n} at ${bits}-bit`), ...(unstated ? [`${unstated} do not say`] : [])].join(', ')
  const summary = !online ? 'The lab’s model runs on your PC' : !picking ? 'OpenRouter picks' : ranked.length ? `The app picks · ${usable.length} of ${ranked.length} providers allowed` : 'The app picks'
  return (
    <Fold title="Providers" summary={summary}>
      <Check
        checked={picking}
        onChange={(pick) => up({ routing: { ...routing, pick } })}
        label="Let the app pick the provider"
        hint="An online model is run by many providers at different prices, and a provider charges far less for text it has just read. On, the lab starts each chat at the cheapest provider that fits the limits below and is not failing or slow right now, and keeps the chat there; it looks again when a turn starts after a pause. Off, OpenRouter chooses with every request. The button under a lab chat’s title shows who serves it, and lets you change it for that chat."
      />
      {!online && <p className="muted small">{model ? 'The lab’s model runs on your own PC, so there is no provider to pick.' : 'Pick the lab’s model first.'}</p>}
      {online && (
        <>
          <Sub title={`Limits for ${model}`} hint="Kept for this model only: the same precision is the original for one model and a step down for another." />
          {view?.error && <em className="hint warn">OpenRouter’s list of providers could not be read ({view.error}), so the figures below are missing. The limits can still be set.</em>}
          <Field
            label="Lowest precision allowed"
            hint={
              <>
                Precision is how exactly a provider keeps the model’s numbers (its quantization). Lower is cheaper to run and can make the model a little worse.
                {offers.length > 0 && ` Of the ${offers.length} providers of this model: ${spread}.`}
                {maker && ` ${maker.provider}, its maker, serves it at ${precisionText(maker.precision)}.`}
              </>
            }
          >
            <select className="input" value={rules.floor === undefined ? 'maker' : String(rules.floor)} onChange={(e) => setRules({ floor: e.target.value === 'maker' ? undefined : Number(e.target.value) })}>
              <option value="maker">{makerBits ? `As its maker serves it: ${makerBits}-bit or better` : offers.length ? 'As its maker serves it (its maker is not among the providers: any)' : 'As its maker serves it'}</option>
              <option value="0">Any</option>
              {PRECISION_FLOORS.map((bits) => (
                <option key={bits} value={bits}>
                  {bits}-bit or better
                </option>
              ))}
            </select>
          </Field>
          <Check
            checked={!!rules.statedOnly}
            onChange={(statedOnly) => setRules({ statedOnly })}
            label="Only providers that state their precision"
            hint={`Off, providers that do not say are used too.${unstated ? ` For this model that is ${unstated} of ${offers.length}.` : ''}`}
          />
          <Field label="Most a provider may charge to read a million tokens ($)" hint="Empty: no limit. The app picks the cheapest anyway; this keeps a dear provider from standing in when the cheaper ones fail.">
            <input
              className="input"
              type="number"
              min={0}
              step={0.05}
              placeholder="No limit"
              value={rules.maxRead ?? ''}
              onChange={(e) => setRules({ maxRead: e.target.value === '' || !(Number(e.target.value) > 0) ? undefined : Number(e.target.value) })}
            />
          </Field>
          {ranked.length > 0 && (
            <p className={`small ${usable.length ? 'muted' : 'hint warn'}`}>
              {usable.length
                ? `With these limits ${usable.length} of the ${ranked.length} providers can be used right now. The cheapest is ${usable[0].offer.provider}${usable[0].offer.tag.toLowerCase() !== usable[0].offer.provider.toLowerCase() ? ` (${usable[0].offer.tag})` : ''} at ${precisionText(usable[0].offer.precision)}, about ${smallMoney(usable[0].step)} for a step that reads ${Math.round((view?.shape.read ?? 0) / 1000)}k tokens.`
                : `With these limits none of the ${ranked.length} providers can be used (lowest precision allowed: ${floor ? `${floor}-bit` : 'any'}), and the lab’s turns would stop with that message. Loosen one of them.`}
            </p>
          )}
        </>
      )}
      <Field
        label="Providers to skip"
        hint="Some providers lose or garble the lab’s tool calls. Names written here, separated by commas, are never used for the lab’s model, whoever picks. An opened tool row in the lab says which provider wrote the call."
      >
        <ProviderList value={config.skipProviders ?? []} onChange={(skipProviders) => up({ skipProviders })} />
      </Field>
      <Field label="Minutes of quiet after which a change costs nothing" hint="A provider forgets a conversation after a few minutes without a request, and then reads it at its full price again, as any other provider would. After this long the app looks for a cheaper provider when a turn starts.">
        <Num value={routing.idleMinutes ?? ROUTING_IDLE_MINUTES} min={0} onChange={(idleMinutes) => up({ routing: { ...routing, idleMinutes } })} />
      </Field>
    </Fold>
  )
}

/** A list of names as one line of text: the text is kept as typed, so a comma being written is not taken away. */
function ProviderList({ value, onChange }: { value: string[]; onChange: (names: string[]) => void }): React.JSX.Element {
  const [text, setText] = useState(value.join(', '))
  return (
    <input
      className="input"
      value={text}
      placeholder="None"
      onChange={(e) => {
        setText(e.target.value)
        onChange(
          e.target.value
            .split(',')
            .map((p) => p.trim())
            .filter(Boolean)
        )
      }}
    />
  )
}
