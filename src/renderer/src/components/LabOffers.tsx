import { useCallback, useEffect, useRef, useState } from 'react'
import { Loader2, RefreshCw, X } from 'lucide-react'
import { precisionText, type LabOffer, type LabOffersView, type LabPin, type RankedOffer } from '../../../shared/offers'
import { errorText } from '../lib'
import { useStore } from '../store'

/**
 * Which provider serves a lab chat (shared/offers.ts): a small button under the chat's title that
 * says who, with a dot for how it is doing, and the dialog it opens: what the provider charges and
 * how fast it has been here against what OpenRouter lists, and the other providers with what a step
 * would cost at each and what changing to it costs now.
 */

/** $0.25, $14.50: a price for a million tokens. */
const perMillion = (n: number): string => `$${n.toFixed(2)}`
/** What one step or one change costs: 2.4¢, $0.16. */
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`
export const smallMoney = (dollars: number): string => (dollars <= 0 ? 'nothing' : dollars < 0.0005 ? 'under 0.1¢' : dollars < 0.1 ? `${(dollars * 100).toFixed(1)}¢` : `$${dollars.toFixed(2)}`)
const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`
const percent = (share: number): string => `${Math.round(share * 100)}%`
/** "Wafer", or "Wafer (wafer/us)" when the provider has more than one offer in the list. */
const nameIn = (o: LabOffer, all: { offer: LabOffer }[]): string => (all.filter((r) => r.offer.provider === o.provider).length > 1 ? `${o.provider} (${o.tag})` : o.provider)

/** How the chat's provider is doing: ok, worth a look (slower than listed, or clearly dearer than another that can be used), or not known. */
export function offerState(view: LabOffersView | undefined): { tone: 'ok' | 'look' | 'none'; why: string } {
  const cur = view?.ranked.find((r) => r.offer.tag === view.current)
  if (!view || !cur) return { tone: 'none', why: '' }
  if (cur.out) return { tone: 'look', why: `It is ${cur.out}.` }
  if (view.measured?.verdict === 'slower than listed') return { tone: 'look', why: 'It has been slower in this chat than OpenRouter lists it.' }
  const best = view.ranked.find((r) => !r.out)
  if (best && best !== cur && best.step < cur.step * 0.9) return { tone: 'look', why: `${best.offer.provider} would cost less a step.` }
  return { tone: view.measured?.verdict ? 'ok' : 'none', why: view.measured?.verdict ? 'It is as fast here as OpenRouter lists it.' : '' }
}

/** Keeps the view of a session's offers: read when the session opens, when its offer changes and when a turn ends. */
export function useLabOffers(sessionId: string | undefined, pin: LabPin | undefined, running: boolean): { view?: LabOffersView; reload: (fresh?: boolean) => Promise<void> } {
  const [view, setView] = useState<LabOffersView>()
  // an answer that arrives after the page has moved to another chat is not that chat's
  const shown = useRef(sessionId)
  shown.current = sessionId
  const reload = useCallback(
    async (fresh?: boolean): Promise<void> => {
      if (!sessionId) return setView(undefined)
      const id = sessionId
      const next = await window.api.lab.offers(id, fresh).catch(() => undefined)
      if (next && shown.current === id) setView(next)
    },
    [sessionId]
  )
  useEffect(() => {
    setView(undefined)
  }, [sessionId])
  useEffect(() => {
    void reload()
  }, [reload, pin?.tag, pin?.by, running])
  return { view, reload }
}

/** The button under the chat's title. Nothing for a model that does not run at OpenRouter. */
export function OfferChip({ view, pin, onOpen }: { view?: LabOffersView; pin?: LabPin; onOpen: () => void }): React.JSX.Element | null {
  if (!view?.ranked.length) return null
  const state = offerState(view)
  const who = pin?.provider
  return (
    <button
      className={`lab-offer-chip ${state.tone}`}
      onClick={onOpen}
      title={who ? `${who} serves this chat${pin?.by === 'owner' ? ' (your choice)' : ''}. ${state.why} Click for prices, speed and the other providers.` : 'Which provider serves this chat: click for the providers of this model and their prices.'}
    >
      <i className="lab-offer-dot" />
      {who ?? (view.picking ? 'Provider' : 'OpenRouter picks')}
    </button>
  )
}

function Row({ r, view, busy, onUse }: { r: RankedOffer & { switch: number }; view: LabOffersView; busy: boolean; onUse?: () => void }): React.JSX.Element {
  const o = r.offer
  const current = o.tag === view.current
  const seen = r.seen && r.seen.steps > 0 ? r.seen : undefined
  return (
    <div className={`lab-offer-row ${current ? 'current' : ''} ${r.out ? 'out' : ''}`}>
      <div className="lab-offer-who">
        <b>{o.provider}</b>
        {o.tag.toLowerCase() !== o.provider.toLowerCase() && <span className="mono muted"> {o.tag}</span>}
        {current && <span className="lab-tag done">this chat</span>}
        {o.tier && <span className="lab-tag">{o.tier}</span>}
      </div>
      <div className="lab-offer-facts">
        <span title="How exactly this provider keeps the model's numbers. Lower precision is cheaper to run and can make the model a little worse.">{precisionText(o.precision)}</span>
        <span title="For a million tokens: to read, to read text it has just read, to write.">
          {perMillion(o.read)} read{o.cached !== undefined ? ` · ${perMillion(o.cached)} again` : ''} · {perMillion(o.written)} written
        </span>
        {(o.speed || o.firstMs) && (
          <span title="By OpenRouter's list, over the last half hour: the wait for the first word, and tokens written a second.">
            {o.firstMs ? seconds(o.firstMs) : ''}
            {o.firstMs && o.speed ? ' · ' : ''}
            {o.speed ? `${Math.round(o.speed)} tok/s` : ''}
          </span>
        )}
      </div>
      {seen && (
        <div className="lab-offer-seen muted">
          In your lab chats: {seen.steps} {seen.steps === 1 ? 'step' : 'steps'}
          {seen.read > 0 ? `, ${percent(seen.cached / seen.read)} read at the lower price` : ''}
          {seen.timed > 0 ? `, ${Math.round(seen.speed / seen.timed)} tok/s` : ''}
          {seen.broken > 0 ? `, ${seen.broken} broken tool ${seen.broken === 1 ? 'call' : 'calls'}` : ''}.
        </div>
      )}
      {r.out ? (
        <div className="lab-offer-out">Not used: {r.out}.</div>
      ) : (
        <div className="lab-offer-cost">
          <span>
            About <b>{smallMoney(r.step)}</b> a step
          </span>
          {!current && <span className="muted">changing now costs {smallMoney(r.switch)}</span>}
          {!current && onUse && (
            <button className="btn small" disabled={busy} onClick={onUse}>
              Use
            </button>
          )}
        </div>
      )}
    </div>
  )
}

export function OffersDialog({ sessionId, view, reload, onClose }: { sessionId: string; view?: LabOffersView; reload: (fresh?: boolean) => Promise<void>; onClose: () => void }): React.JSX.Element {
  const { toast, openSettings } = useStore()
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState<string>()
  const act = async (run: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    try {
      await run()
      await reload()
    } catch (e) {
      toast(errorText(e))
    } finally {
      setBusy(false)
      setAsking(undefined)
    }
  }
  const cur = view?.ranked.find((r) => r.offer.tag === view.current)
  const usable = view?.ranked.filter((r) => !r.out) ?? []
  const others = usable.filter((r) => r !== cur)
  const out = view?.ranked.filter((r) => r.out && r !== cur) ?? []
  const best = usable[0]
  const m = view?.measured
  const state = offerState(view)
  const target = view?.ranked.find((r) => r.offer.tag === asking)
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal lab-offers">
        <header className="modal-head">
          <h2>Provider for this chat</h2>
          <button className="icon-btn" title="Read OpenRouter's list again" disabled={busy} onClick={() => void act(() => reload(true))}>
            <RefreshCw size={15} className={busy ? 'spin' : ''} />
          </button>
          <button className="icon-btn" title="Close" onClick={onClose}>
            <X size={18} />
          </button>
        </header>
        <div className="modal-body">
          {!view && (
            <div className="muted center pad">
              <Loader2 size={16} className="spin" />
            </div>
          )}
          {view?.error && <p className="hint warn">OpenRouter's list of providers could not be read: {view.error}</p>}
          {view && !view.error && (
            <>
              <p className="muted small">
                {view.model} is run by {view.ranked.length} providers at different prices. A provider charges far less for text it has just read, so a chat is cheapest when it stays with one.{' '}
                {view.picking
                  ? 'The app picks the cheapest one that fits your limits and is not failing or slow, and keeps the chat there.'
                  : 'The app’s own picking is off, so OpenRouter chooses with every request unless you choose one here.'}
              </p>

              {cur ? (
                <div className="lab-offer-now">
                  <Row r={cur} view={view} busy={busy} />
                  <div className="lab-offer-measured">
                    <span className={`lab-offer-verdict ${state.tone}`}>
                      <i className="lab-offer-dot" />
                      {state.tone === 'look' ? 'Worth a look' : state.tone === 'ok' ? 'As expected' : 'Not measured yet'}
                    </span>
                    {m ? (
                      <span>
                        In this chat’s last {m.steps} {m.steps === 1 ? 'step' : 'steps'} here:
                        {m.firstMs !== undefined ? ` first word after ${seconds(m.firstMs)}${cur.offer.firstMs ? ` (listed ${seconds(cur.offer.firstMs)})` : ''}` : ''}
                        {m.speed !== undefined ? `${m.firstMs !== undefined ? ',' : ''} ${Math.round(m.speed)} tokens a second${cur.offer.speed ? ` (listed ${Math.round(cur.offer.speed)})` : ''}` : ''}
                        {m.cachedShare !== undefined ? `${m.firstMs !== undefined || m.speed !== undefined ? ',' : ''} ${percent(m.cachedShare)} of what it read at the lower price` : ''}. {state.why}
                      </span>
                    ) : (
                      <span>{state.why || 'No step of this chat has run here yet.'}</span>
                    )}
                  </div>
                  <div className="lab-offer-by muted small">
                    {view.by === 'owner' ? (
                      <>
                        You chose this provider for this chat.{' '}
                        <button className="link" disabled={busy} onClick={() => void act(() => window.api.lab.pinOffer(sessionId, null))}>
                          Let the app choose again
                        </button>
                      </>
                    ) : (
                      'The app chose this provider.'
                    )}
                  </div>
                </div>
              ) : (
                <p className="small">{view.picking ? 'No provider is chosen yet: the app picks one at the chat’s next step.' : 'No provider is chosen: OpenRouter picks one for every request.'}</p>
              )}

              {best && cur && best !== cur && !asking && best.step < cur.step * 0.9 && (
                <div className="lab-offer-tip">
                  <span>
                    <b>{nameIn(best.offer, view.ranked)}</b> would cost about {smallMoney(best.step)} a step, where this one costs {smallMoney(cur.step)}.
                  </span>
                  <button className="btn small" disabled={busy} onClick={() => setAsking(best.offer.tag)}>
                    Change…
                  </button>
                </div>
              )}

              {target && (
                <div className="lab-offer-ask">
                  <p>
                    Change this chat to <b>{nameIn(target.offer, view.ranked)}</b>, which runs the model at {precisionText(target.offer.precision) === 'not stated' ? 'a precision it does not state' : precisionText(target.offer.precision)}?
                  </p>
                  <p className="small">
                    {target.switch > 0
                      ? `The change itself costs about ${smallMoney(target.switch)}, once: the new provider has not read this conversation, so its next step reads all ${Math.round(view.shape.read / 1000)}k tokens at its full price.`
                      : view.warm
                        ? 'The change itself costs nothing extra: this provider has no lower price for text it has just read.'
                        : 'The change itself costs nothing extra: the chat has been quiet long enough that the next step is read at the full price anywhere.'}{' '}
                    After that a step costs about {smallMoney(target.step)}
                    {cur ? `, where it costs ${smallMoney(cur.step)} now` : ''}.
                    {cur && target.step < cur.step && target.switch > 0 ? ` That pays for itself after about ${plural(Math.max(1, Math.ceil(target.switch / (cur.step - target.step))), 'step')}.` : ''}
                    {cur && target.step >= cur.step ? ' It does not make the chat cheaper.' : ''} It holds from the chat’s next step, and stays until you change it.
                  </p>
                  <div className="row gap-sm">
                    <button className="btn small primary" disabled={busy} onClick={() => void act(() => window.api.lab.pinOffer(sessionId, target.offer.tag))}>
                      Change to {target.offer.provider}
                    </button>
                    <button className="btn small ghost" disabled={busy} onClick={() => setAsking(undefined)}>
                      Stay
                    </button>
                  </div>
                </div>
              )}

              {others.length > 0 && (
                <>
                  <h4 className="lab-offers-h">Other providers that can be used ({others.length}), cheapest step first</h4>
                  {others.map((r) => (
                    <Row key={r.offer.tag} r={r} view={view} busy={busy} onUse={() => setAsking(r.offer.tag)} />
                  ))}
                </>
              )}
              {out.length > 0 && (
                <details className="fold">
                  <summary>
                    <span className="fold-title">Not used</span>
                    <span className="fold-summary">{out.length} providers, each with the reason</span>
                  </summary>
                  <div className="fold-body">
                    {out.map((r) => (
                      <Row key={r.offer.tag} r={r} view={view} busy={busy} />
                    ))}
                  </div>
                </details>
              )}
            </>
          )}
        </div>
        <footer className="modal-foot">
          <span className="muted small lab-offers-foot">
            {view && !view.error
              ? `Prices are for a million tokens. A step here reads about ${Math.round(view.shape.read / 1000)}k tokens. ${
                  view.floor ? `Lowest precision allowed for this model: ${view.floor}-bit.${view.maker ? ` ${view.maker.provider}, its maker, serves it at ${precisionText(view.maker.precision)}.` : ''}` : 'Any precision is allowed for this model.'
                }`
              : ''}
          </span>
          <button
            className="btn small"
            onClick={() => {
              onClose()
              openSettings('lab')
            }}
          >
            Limits…
          </button>
        </footer>
      </div>
    </div>
  )
}
