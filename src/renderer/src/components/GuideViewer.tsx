import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, BookOpen, X } from 'lucide-react'
import { newTo } from '../../../shared/onboarding'
import { errorText } from '../lib'
import { useStore } from '../store'
import { guideParts, parseInline, parseMarkdown, type Block, type GuidePart, type Inline } from '../markdown'

/**
 * The setup guides: what Scene Chat needs but does not install (docs/guides/*.md). The same Markdown
 * files are read on GitHub and here, so they are written in plain Markdown with folds as
 * <details><summary>…</summary>…</details>, read by the app's Markdown reader (markdown.ts, guideParts). Folds start
 * open for an owner new to models.
 */

export interface GuideInfo {
  slug: string
  title: string
  group: 'Before you start' | 'Optional services' | 'Other devices' | 'On this PC'
}

/** Every guide, as Settings → Help & guides lists them. The slugs are the file names in docs/guides. */
export const GUIDES: GuideInfo[] = [
  { slug: 'nodejs', title: 'Install Node.js', group: 'Before you start' },
  { slug: 'comfyui', title: 'Install ComfyUI', group: 'Before you start' },
  { slug: 'openrouter', title: 'Get an OpenRouter key', group: 'Before you start' },
  { slug: 'local-models', title: 'Use a model server on this PC', group: 'Before you start' },
  { slug: 'elevenlabs', title: 'Get an ElevenLabs key', group: 'Optional services' },
  { slug: 'civitai', title: 'Get a Civitai token', group: 'Optional services' },
  { slug: 'phone-at-home', title: 'Open Scene Chat on your phone', group: 'Other devices' },
  { slug: 'phone-notifications', title: 'Notifications on your phone', group: 'Other devices' },
  { slug: 'tailscale', title: 'Reach Scene Chat away from home', group: 'Other devices' },
  { slug: 'start-with-windows', title: 'Start Scene Chat with Windows', group: 'On this PC' }
]

export const guideTitle = (slug: string): string => GUIDES.find((g) => g.slug === slug)?.title ?? (slug === 'recommendations' ? 'What has worked well' : 'Guide')

/** The Settings sections by the labels the guides write them with (**Settings → Story models**). */
const SECTION_BY_LABEL: Record<string, string> = {
  Writing: 'writing',
  'Story models': 'models',
  'Public & private': 'private',
  You: 'persona',
  Pictures: 'images',
  Video: 'video',
  'Voice & sound': 'voice',
  Presets: 'presets',
  Lab: 'lab',
  'Accounts & connections': 'connections',
  'Phone & other devices': 'devices',
  Notifications: 'notify',
  'Help & guides': 'help'
}

interface Actions {
  guide: (slug: string) => void
  settings: (section: string) => void
}

/** The links a guide may hold: the web, and other guides (other.md, ../recommendations.md). */
const LOCAL = /^(?:\.\/)?(?:\.\.\/)?([a-z0-9-]+)\.md(?:#.*)?$/i
const guideHref = (href: string): boolean => /^(https?:\/\/|mailto:)/i.test(href) || LOCAL.test(href)

const plainText = (parts: Inline[]): string => parts.map((p) => (p.kind === 'text' || p.kind === 'code' ? p.text : plainText(p.children))).join('')

/** A line as React: a link to another guide opens it here, and a bold Settings path (**Settings → Story models**) opens that section. */
function inline(parts: Inline[], act: Actions, key: string): React.ReactNode[] {
  return parts.map((p, i) => {
    const k = `${key}.${i}`
    switch (p.kind) {
      case 'text':
        return p.text
      case 'code':
        return <code key={k}>{p.text}</code>
      case 'em':
        return <em key={k}>{inline(p.children, act, k)}</em>
      case 'del':
        return <del key={k}>{inline(p.children, act, k)}</del>
      case 'strong': {
        const path = plainText(p.children).match(/^Settings → ([^→]+?)(\s*→.*)?$/)
        const section = path && SECTION_BY_LABEL[path[1].trim()]
        return section ? (
          <button key={k} className="link-btn guide-settings" onClick={() => act.settings(section)} title="Open this in Settings">
            <strong>{inline(p.children, act, k)}</strong>
          </button>
        ) : (
          <strong key={k}>{inline(p.children, act, k)}</strong>
        )
      }
      case 'link': {
        const local = p.href.match(LOCAL)
        if (local) {
          const slug = local[1].toLowerCase() === 'readme' ? 'index' : local[1].toLowerCase()
          return (
            <button key={k} className="link-btn" onClick={() => act.guide(slug)}>
              {inline(p.children, act, k)}
            </button>
          )
        }
        return (
          <a key={k} href={p.href} target="_blank" rel="noreferrer">
            {inline(p.children, act, k)}
          </a>
        )
      }
    }
  })
}

const line = (text: string, act: Actions, key: string): React.ReactNode[] => inline(parseInline(text, guideHref), act, key)

function Blocks({ blocks, act, k }: { blocks: Block[]; act: Actions; k: string }): React.JSX.Element {
  return (
    <>
      {blocks.map((b, i) => {
        const key = `${k}.${i}`
        switch (b.kind) {
          case 'h': {
            const H = `h${Math.min(b.level + 1, 5)}` as 'h2' | 'h3' | 'h4' | 'h5'
            return <H key={key}>{line(b.text, act, key)}</H>
          }
          case 'p':
            return <p key={key}>{line(b.text, act, key)}</p>
          case 'code':
            return <pre key={key}>{b.text}</pre>
          case 'hr':
            return <hr key={key} />
          case 'quote':
            return (
              <blockquote key={key}>
                <Blocks blocks={b.blocks} act={act} k={key} />
              </blockquote>
            )
          case 'list': {
            const items = b.items.map((it, j) => (
              <li key={j}>{it.blocks.length === 1 && it.blocks[0].kind === 'p' ? line(it.blocks[0].text, act, `${key}.${j}`) : <Blocks blocks={it.blocks} act={act} k={`${key}.${j}`} />}</li>
            ))
            return b.ordered ? (
              <ol key={key} start={b.start}>
                {items}
              </ol>
            ) : (
              <ul key={key}>{items}</ul>
            )
          }
          case 'table':
            return (
              <div key={key} className="guide-table">
                <table>
                  <thead>
                    <tr>
                      {b.head.map((c, j) => (
                        <th key={j} style={{ textAlign: b.align[j] }}>
                          {line(c, act, `${key}.h${j}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((r, j) => (
                      <tr key={j}>
                        {r.map((c, n) => (
                          <td key={n} style={{ textAlign: b.align[n] }}>
                            {line(c, act, `${key}.${j}.${n}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
        }
      })}
    </>
  )
}

function Parts({ parts, act, open, k }: { parts: GuidePart[]; act: Actions; open: boolean; k: string }): React.JSX.Element {
  return (
    <>
      {parts.map((p, i) =>
        p.kind === 'md' ? (
          <Blocks key={`${k}.${i}`} blocks={parseMarkdown(p.text)} act={act} k={`${k}.${i}`} />
        ) : (
          <details key={`${k}.${i}`} open={open}>
            <summary>{line(p.summary, act, `${k}.${i}.s`)}</summary>
            <Parts parts={p.parts} act={act} open={open} k={`${k}.${i}`} />
          </details>
        )
      )}
    </>
  )
}

/** The guide viewer: the guide named by the store (guideOpen), over whatever is open, Settings included. */
export default function GuideViewer(): React.JSX.Element | null {
  const { guideOpen, onboarding, set, openSettings } = useStore()
  const [text, setText] = useState<{ slug: string; md?: string; error?: string }>()
  const [back, setBack] = useState<string[]>([])

  useEffect(() => {
    if (!guideOpen) {
      setBack([])
      return
    }
    let gone = false
    setText({ slug: guideOpen })
    window.api.guides
      .get(guideOpen)
      .then((md) => !gone && setText({ slug: guideOpen, md }))
      .catch((e) => !gone && setText({ slug: guideOpen, error: errorText(e) }))
    return () => {
      gone = true
    }
  }, [guideOpen])

  if (!guideOpen) return null
  const close = (): void => set({ guideOpen: undefined })
  const act: Actions = {
    guide: (slug) => {
      setBack([...back, guideOpen])
      set({ guideOpen: slug })
    },
    settings: (section) => {
      close()
      openSettings(section)
    }
  }
  const guide = text?.md ? guideParts(text.md) : undefined
  const title = guide?.title ?? guideTitle(guideOpen)

  return createPortal(
    <div className="choice-backdrop guide-backdrop" onClick={(e) => e.target === e.currentTarget && close()}>
      <div className="guide" role="dialog" aria-modal="true" aria-label={title ?? 'Guide'}>
        <header className="guide-head">
          {back.length > 0 ? (
            <button
              className="icon-btn ghost"
              aria-label="Back"
              onClick={() => {
                const prev = back[back.length - 1]
                setBack(back.slice(0, -1))
                set({ guideOpen: prev })
              }}
            >
              <ArrowLeft size={18} />
            </button>
          ) : (
            <BookOpen size={18} className="guide-icon" />
          )}
          <h2>{title}</h2>
          <button className="icon-btn ghost" aria-label="Close" onClick={close}>
            <X size={18} />
          </button>
        </header>
        <div className="guide-body">
          {text?.error ? <p className="muted">{text.error}</p> : !text?.md ? <p className="muted">Loading…</p> : <Parts parts={guide!.parts} act={act} open={newTo(onboarding, 'models')} k="g" />}
        </div>
      </div>
    </div>,
    document.body
  )
}
