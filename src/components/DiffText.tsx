// Shows a word-by-word comparison: removed words struck through, added words highlighted.
import { wordDiff } from '../utils/transcriptFix'

export function DiffText({ before, after, className = '' }: { before: string; after: string; className?: string }) {
  return (
    <p className={`whitespace-pre-wrap text-sm leading-relaxed ${className}`}>
      {wordDiff(before, after).map((p, i) => (
        <span key={i}>
          {i > 0 && ' '}
          {p.op === 'eq' ? p.text
            : p.op === 'del' ? <del className="rounded bg-danger-soft px-0.5 text-danger">{p.text}</del>
            : <ins className="rounded bg-accent-soft px-0.5 text-ink no-underline">{p.text}</ins>}
        </span>
      ))}
    </p>
  )
}
