import { randomBytes } from 'node:crypto'
import type { ServerResponse } from 'node:http'

/**
 * Server → browser push over Server-Sent Events: chat updates, streamed text, image progress and
 * live preview frames, ComfyUI status. Every connected device receives every event.
 *
 * Every event that is not lossy (below) carries a number, one more than the last, as the SSE id
 * `<server>.<number>`: the server is a random name for this run of the server. A page knows the last
 * number it was given, and so knows when it missed one (api.ts): a phone that put the page to sleep
 * and woke it, a connection that dropped and came back, a server that restarted. It then reads again
 * what it shows. A stream that opens says where the numbers stand (hello), and so does a tick every
 * 20 seconds, which also tells a page that its stream is still alive.
 *
 * A frame is a plain SSE message whose data is {"channel": ..., "payload": ...}, never a named event:
 * a browser hears a named event only if the page listens for that name, and a page that does not
 * listen for every channel would not see every number go by.
 */

const clients = new Set<ServerResponse>()

/**
 * Channels whose frames are superseded by the next one (streamed text so far, preview frames,
 * progress). A device that is not reading (a locked phone) skips them instead of queueing megabytes
 * in memory; it catches up from the next frame or the next full chat update. They carry no number of
 * their own: missing one is no loss.
 */
const LOSSY = new Set(['chat:stream', 'image:preview', 'image:progress', 'video:progress', 'video:preview', 'charimg:progress', 'comfy:status', 'lab:stream', 'lab:progress'])
const BACKLOG_LIMIT = 512 * 1024

/** This run of the server: a page that hears another name missed everything in between. */
const SERVER = randomBytes(4).toString('hex')
let seq = 0
const where = (): string => `id: ${SERVER}.${seq}\n`
const frameOf = (channel: string, payload: unknown): string => `data: ${JSON.stringify({ channel, payload })}\n\n`

export function broadcast(channel: string, payload: unknown): void {
  const lossy = LOSSY.has(channel)
  // counted with nobody listening too: a page that comes back later learns it missed this
  if (!lossy) seq++
  if (!clients.size) return
  const frame = `${lossy ? '' : where()}${frameOf(channel, payload)}`
  for (const res of clients) {
    if (lossy && res.writableLength > BACKLOG_LIMIT) continue
    res.write(frame)
  }
}

export function addClient(res: ServerResponse): void {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  })
  res.write(`retry: 2000\n\n${where()}${frameOf('hello', {})}`)
  clients.add(res)
  res.on('close', () => clients.delete(res))
}

export const clientCount = (): number => clients.size

// where the numbers stand, every 20 seconds: keeps idle connections (and any proxies) from timing out,
// tells a page its stream is alive, and that it missed an event if it did
setInterval(() => {
  const tick = `${where()}${frameOf('tick', {})}`
  for (const res of clients) res.write(tick)
}, 20_000).unref()
