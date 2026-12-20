/**
 * The numbers of the server's events (server/events.ts) and how a page reads them (renderer/src/eventnumbers.ts):
 * a page that heard every event misses nothing, a lossy event is no gap, and a page that lost its stream
 * for a while, or whose stream was cut by a server that restarted, learns that it missed something
 * from the next frame it hears, the new stream's hello included. Made-up pages, no server, no data.
 *
 * Run: node --import tsx scripts/eventnumberstest.ts
 */
import { readNumber, type Heard } from '../src/renderer/src/eventnumbers'

let failed = 0
let passed = 0
function check(what: string, ok: boolean, detail?: unknown): void {
  if (ok) passed++
  else failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${JSON.stringify(detail)?.slice(0, 800)}`}`)
}

/** A made-up page: the stream as the browser hands it over (id, channel), read as api.ts reads it. */
class Page {
  heard: Heard | undefined
  missed = 0
  got: string[] = []
  private buffer = ''
  private lastId = ''
  constructor(public name: string) {}
  /** What the server wrote to this page's stream, split into frames as a browser does. */
  write = (text: string): boolean => {
    this.buffer += text
    let end: number
    while ((end = this.buffer.indexOf('\n\n')) >= 0) {
      const block = this.buffer.slice(0, end)
      this.buffer = this.buffer.slice(end + 2)
      let data: string | undefined
      for (const line of block.split('\n')) {
        // a browser keeps the last id until a frame brings another
        if (line.startsWith('id: ')) this.lastId = line.slice(4)
        else if (line.startsWith('data: ')) data = line.slice(6)
      }
      if (data === undefined) continue
      const { channel } = JSON.parse(data) as { channel: string }
      const r = readNumber(this.heard, channel, this.lastId)
      this.heard = r.heard
      if (r.missed) this.missed++
      if (channel !== 'hello' && channel !== 'tick') this.got.push(channel)
    }
    return true
  }
  /** A fresh stream: a browser starts it without the last id. */
  open(events: typeof import('../src/server/events')): () => void {
    this.buffer = ''
    this.lastId = ''
    const closers: (() => void)[] = []
    events.addClient({ writeHead: () => undefined, write: this.write, on: (_: string, fn: () => void) => closers.push(fn), writableLength: 0 } as never)
    return () => closers.forEach((fn) => fn())
  }
}

async function main(): Promise<void> {
  // the pure reading first
  check('a first frame with a number misses nothing', readNumber(undefined, 'hello', 'abc.5').missed === false)
  check('one more than the last misses nothing', readNumber({ server: 'abc', seq: 5 }, 'lab:item', 'abc.6').missed === false)
  check('two more than the last missed one', readNumber({ server: 'abc', seq: 5 }, 'lab:item', 'abc.7').missed === true)
  check('a lossy event repeats the last number: no gap', readNumber({ server: 'abc', seq: 5 }, 'lab:progress', 'abc.5').missed === false)
  check('a lossy event before any number: nothing known, nothing missed', readNumber(undefined, 'lab:progress', '').missed === false && readNumber(undefined, 'lab:progress', '').heard === undefined)
  check('a hello or tick where the page stands misses nothing', readNumber({ server: 'abc', seq: 5 }, 'hello', 'abc.5').missed === false && readNumber({ server: 'abc', seq: 5 }, 'tick', 'abc.5').missed === false)
  check('a hello or tick further on missed some', readNumber({ server: 'abc', seq: 5 }, 'hello', 'abc.8').missed === true && readNumber({ server: 'abc', seq: 5 }, 'tick', 'abc.6').missed === true)
  check('another run of the server: missed, whatever the number', readNumber({ server: 'abc', seq: 5 }, 'hello', 'def.0').missed === true && readNumber({ server: 'abc', seq: 5 }, 'lab:item', 'def.6').missed === true)
  check('an id that is not a number (an old server) is let be', readNumber({ server: 'abc', seq: 5 }, 'lab:item', 'x').missed === false)

  const events = await import('../src/server/events')

  // a page that hears everything
  const a = new Page('a')
  const closeA = a.open(events)
  events.broadcast('lab:item', { n: 1 })
  events.broadcast('lab:progress', { fraction: 0.5 })
  events.broadcast('lab:trial', { n: 2 })
  events.broadcast('lab:stream', { text: 'x' })
  events.broadcast('lab:item', { n: 3 })
  check('a page that hears every frame misses nothing, the lossy ones between them included', a.missed === 0 && a.got.join() === 'lab:item,lab:progress,lab:trial,lab:stream,lab:item', { missed: a.missed, got: a.got })

  // a page whose stream goes away while the trial goes on (the phone slept), then opens a fresh one
  closeA()
  events.broadcast('lab:trial', { n: 4 })
  events.broadcast('lab:trial', { n: 5 })
  events.broadcast('lab:progress', { fraction: 0.2 })
  a.open(events)
  check("the fresh stream's hello tells it that it missed something", a.missed === 1, a.missed)

  // a page that went away and came back with nothing missed: no needless reading
  const b = new Page('b')
  const closeB = b.open(events)
  closeB()
  events.broadcast('lab:progress', { fraction: 0.4 })
  b.open(events)
  check('away while only lossy frames went by: the hello says nothing was missed', b.missed === 0, b.missed)

  // a page that comes back after a restart of the server: the run's name differs
  const c = new Page('c')
  c.heard = { server: 'someotherrun', seq: b.heard!.seq }
  c.open(events)
  check('a hello from another run of the server: missed', c.missed === 1, c.missed)

  // the numbers go on while nobody listens
  const before = b.heard!.seq
  const d = new Page('d')
  d.heard = { ...b.heard! }
  events.broadcast('chat', { id: 'x' })
  d.open(events)
  check('an event broadcast with no page connected still counts', d.heard!.seq === before + 1 && d.missed === 1, { before, after: d.heard })

  console.log(`\n${failed ? `${failed} FAILED, ` : ''}${failed ? `${passed} passed` : `all ${passed} passed`}`)
  process.exitCode = failed ? 1 : 0
}

void main()
