import { Fragment, memo } from 'react'

const TOKEN = /(\*\*[^*\n]+\*\*|\*[^*\n]+\*|"[^"\n]*"|“[^”\n]*”)/g

function inline(line: string, key: string): React.ReactNode[] {
  return line.split(TOKEN).map((part, i) => {
    const k = `${key}-${i}`
    if (!part) return null
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) return <strong key={k}>{part.slice(2, -2)}</strong>
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) return <em key={k} className="rp-action">{part.slice(1, -1)}</em>
    if ((part.startsWith('"') && part.endsWith('"')) || (part.startsWith('“') && part.endsWith('”')))
      return <span key={k} className="rp-dialogue">{part}</span>
    return <Fragment key={k}>{part}</Fragment>
  })
}

/** Roleplay formatting: *actions* in italics, "dialogue" highlighted, paragraphs preserved. */
export default memo(function RichText({ text }: { text: string }): React.JSX.Element {
  const paragraphs = text.split(/\n{2,}/)
  return (
    <>
      {paragraphs.map((p, i) => (
        <p key={i}>
          {p.split('\n').map((line, j) => (
            <Fragment key={j}>
              {j > 0 && <br />}
              {inline(line, `${i}-${j}`)}
            </Fragment>
          ))}
        </p>
      ))}
    </>
  )
})
