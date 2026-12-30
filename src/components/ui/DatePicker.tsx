// Date button with a calendar pop-over in the app's own style.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Icon } from '../Icon'

const WEEK = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']
const MONTH = (y: number, m: number) => new Date(Date.UTC(y, m, 1)).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const iso = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10)
const label = (v: string) => new Date(`${v}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

type Props = {
  value: string; onChange: (v: string) => void; today: string; ariaLabel?: string
  min?: string; max?: string; align?: 'center' | 'start' | 'end'; className?: string; text?: ReactNode; buttonClass?: string
}
const POP = { center: 'left-1/2 -translate-x-1/2', start: 'left-0', end: 'right-0' }

export function DatePicker({ value, onChange, today, ariaLabel = 'Date', min, max, align = 'center', className = '', text, buttonClass }: Props) {
  const [open, setOpen] = useState(false)
  const [view, setView] = useState(() => ({ y: Number(value.slice(0, 4)), m: Number(value.slice(5, 7)) - 1 }))
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey) }
  }, [open])

  const toggle = () => {
    if (!open) setView({ y: Number(value.slice(0, 4)), m: Number(value.slice(5, 7)) - 1 })
    setOpen((o) => !o)
  }
  const shift = (n: number) => setView((v) => { const d = new Date(Date.UTC(v.y, v.m + n, 1)); return { y: d.getUTCFullYear(), m: d.getUTCMonth() } })
  const choose = (v: string) => { onChange(v); setOpen(false) }
  const allowed = (v: string) => (!min || v >= min) && (!max || v <= max)
  const yesterday = iso(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1, Number(today.slice(8, 10)) - 1)
  const canPrev = !min || iso(view.y, view.m, 0) >= min
  const canNext = !max || iso(view.y, view.m + 1, 1) <= max

  const lead = (new Date(Date.UTC(view.y, view.m, 1)).getUTCDay() + 6) % 7
  const days = new Date(Date.UTC(view.y, view.m + 1, 0)).getUTCDate()
  const cells = Array.from({ length: Math.ceil((lead + days) / 7) * 7 }, (_, i) => i - lead + 1)

  return (
    <div ref={box} className={`relative ${className}`}>
      <button type="button" onClick={toggle} aria-haspopup="dialog" aria-expanded={open} aria-label={`${ariaLabel}: ${label(value)}`}
        className={buttonClass ?? `flex h-10 w-full items-center gap-2 rounded-lg border bg-surface px-3 text-sm font-semibold text-ink shadow-sm transition-colors hover:bg-subtle ${open ? 'border-navy-800 ring-2 ring-navy-800/10' : 'border-line-strong'}`}>
        <Icon name="calendar" className="size-4 text-muted" />
        <span className="truncate whitespace-nowrap">{text ?? label(value)}</span>
      </button>
      {open && (
        <div role="dialog" aria-label="Choose a date"
          className={`absolute top-full z-40 mt-2 w-[18.5rem] rounded-2xl border border-line bg-surface p-3 shadow-pop ${POP[align]}`}>
          <div className="mb-2 flex items-center justify-between">
            <button type="button" onClick={() => shift(-1)} aria-label="Previous month" disabled={!canPrev}
              className="flex size-8 items-center justify-center rounded-lg text-muted hover:bg-subtle hover:text-ink disabled:pointer-events-none disabled:opacity-30">
              <Icon name="chevronRight" className="size-4 rotate-180" />
            </button>
            <p className="font-serif text-lg">{MONTH(view.y, view.m)}</p>
            <button type="button" onClick={() => shift(1)} aria-label="Next month" disabled={!canNext}
              className="flex size-8 items-center justify-center rounded-lg text-muted hover:bg-subtle hover:text-ink disabled:pointer-events-none disabled:opacity-30">
              <Icon name="chevronRight" className="size-4" />
            </button>
          </div>
          <div className="grid grid-cols-7 gap-0.5 text-center">
            {WEEK.map((w) => <span key={w} className="pb-1 text-[11px] font-semibold text-faint">{w}</span>)}
            {cells.map((d, i) => {
              if (d < 1 || d > days) return <span key={i} />
              const v = iso(view.y, view.m, d)
              const sel = v === value
              const now = v === today
              const ok = allowed(v)
              return (
                <button key={i} type="button" onClick={() => choose(v)} aria-pressed={sel} aria-label={label(v)} disabled={!ok}
                  className={`relative flex h-9 items-center justify-center rounded-lg text-sm tabular-nums transition-colors disabled:cursor-not-allowed disabled:text-faint/50 disabled:hover:bg-transparent
                    ${sel ? 'bg-navy-800 font-bold text-white' : now ? 'font-bold text-navy-800 ring-1 ring-inset ring-marigold hover:bg-accent-soft' : 'text-ink hover:bg-subtle'}`}>
                  {d}
                  {now && !sel && <span aria-hidden="true" className="absolute bottom-1 size-1 rounded-full bg-marigold" />}
                </button>
              )
            })}
          </div>
          <div className="mt-2 flex justify-between border-t border-line pt-2">
            <button type="button" onClick={() => choose(today)} disabled={!allowed(today)}
              className="rounded-lg px-2.5 py-1.5 text-sm font-semibold text-navy-800 hover:bg-subtle disabled:pointer-events-none disabled:opacity-30">Today</button>
            <button type="button" onClick={() => choose(yesterday)} disabled={!allowed(yesterday)}
              className="rounded-lg px-2.5 py-1.5 text-sm font-semibold text-muted hover:bg-subtle hover:text-ink disabled:pointer-events-none disabled:opacity-30">Yesterday</button>
          </div>
        </div>
      )}
    </div>
  )
}
