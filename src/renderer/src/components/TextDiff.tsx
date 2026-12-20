import { useMemo } from 'react'
import { changedShare, diffWords } from '../diff'

/** Above this share of a text changed, the marks are everywhere and say nothing: the two texts are shown whole, one after the other. */
const MOSTLY_REWRITTEN = 0.6

/**
 * A rewrite of a text shown as one text: what was added is marked green, what was removed stays in
 * its place, red and struck through, and everything else reads as it is. A text that was mostly
 * rewritten (or is too long to compare) is shown as before and after instead.
 */
export default function TextDiff({ before, after }: { before: string; after: string }): React.JSX.Element {
  const parts = useMemo(() => diffWords(before, after), [before, after])
  if (!parts || changedShare(parts) > MOSTLY_REWRITTEN)
    return (
      <div className="revise-diff">
        <div>
          <div className="revise-diff-label">Before</div>
          <div className="revise-before">{before}</div>
        </div>
        <div>
          <div className="revise-diff-label">After</div>
          <div className="revise-after">{after}</div>
        </div>
      </div>
    )
  const added = parts.filter((p) => p.kind === 'add').length
  const removed = parts.filter((p) => p.kind === 'del').length
  return (
    <div className="diff">
      <div className="diff-text">
        {parts.map((p, i) =>
          p.kind === 'same' ? (
            <span key={i}>{p.text}</span>
          ) : p.kind === 'add' ? (
            <ins key={i} className="diff-add">
              {p.text}
            </ins>
          ) : (
            <del key={i} className="diff-del">
              {p.text}
            </del>
          )
        )}
      </div>
      <div className="diff-legend">
        {added > 0 && (
          <span>
            <ins className="diff-add">added</ins> {added} {added === 1 ? 'place' : 'places'}
          </span>
        )}
        {removed > 0 && (
          <span>
            <del className="diff-del">removed</del> {removed} {removed === 1 ? 'place' : 'places'}
          </span>
        )}
      </div>
    </div>
  )
}
