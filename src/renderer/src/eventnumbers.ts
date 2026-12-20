/**
 * The numbers of the server's events (server/events.ts): every event that is not lossy carries one
 * more than the last, as the SSE id `<server>.<number>`, where the server is a random name for one run
 * of it. A stream that opens says where they stand (hello), and so does a tick every 20 seconds; a
 * lossy event carries no number of its own and repeats the last. A page that keeps the last number it
 * heard knows when it missed one.
 */

export interface Heard {
  /** The run of the server. */
  server: string
  seq: number
}

/** A frame of the stream read for its number: where the numbers stand after it, and whether an event was missed before it. */
export function readNumber(heard: Heard | undefined, channel: string, lastEventId: string): { heard: Heard | undefined; missed: boolean } {
  const m = /^(\w+)\.(\d+)$/.exec(lastEventId)
  if (!m) return { heard, missed: false }
  const at: Heard = { server: m[1], seq: Number(m[2]) }
  if (!heard) return { heard: at, missed: false }
  if (at.server !== heard.server) return { heard: at, missed: true }
  // a hello or a tick says where they stand now, and an event without a number of its own repeats the
  // last: either is what this page heard last, unless it missed some; an event of its own is one more
  const stands = channel === 'hello' || channel === 'tick' || at.seq === heard.seq
  return { heard: at, missed: at.seq !== (stands ? heard.seq : heard.seq + 1) }
}
