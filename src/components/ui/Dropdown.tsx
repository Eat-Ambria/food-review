// Dropdown list in the app's own style; takes the same <option> children and onChange as a normal select.
import { Children, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '../Icon'

type Opt = { value: string; label: string; disabled: boolean }

function readOptions(children: ReactNode): Opt[] {
  const out: Opt[] = []
  Children.forEach(children, (c) => {
    if (!isValidElement(c)) return
    const p = c.props as { value?: unknown; children?: ReactNode; disabled?: boolean }
    if (c.type === 'option') {
      const label = Children.toArray(p.children).map((x) => (typeof x === 'string' || typeof x === 'number' ? String(x) : '')).join('')
      out.push({ value: String(p.value ?? label), label, disabled: Boolean(p.disabled) })
    } else if (p.children) out.push(...readOptions(p.children))
  })
  return out
}

export function Dropdown({ value, onChange, children, label, id, className = '', buttonClass = '', disabled }: {
  value: string | number | readonly string[] | undefined
  onChange?: (e: ChangeEvent<HTMLSelectElement>) => void
  children: ReactNode; label: string; id?: string; className?: string; buttonClass?: string; disabled?: boolean
}) {
  const opts = readOptions(children)
  const current = String(value ?? '')
  const chosen = opts.find((o) => o.value === current)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [pos, setPos] = useState<{ top: number; left: number; width: number; up: boolean; max: number } | null>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const listId = useId()

  const place = () => {
    const r = btn.current?.getBoundingClientRect()
    if (!r) return
    const below = window.innerHeight - r.bottom - 12
    const above = r.top - 12
    const up = below < 220 && above > below
    const width = Math.max(r.width, 200)
    const left = Math.min(Math.max(8, r.left), window.innerWidth - width - 8)
    setPos({ top: up ? r.top - 6 : r.bottom + 6, left, width, up, max: Math.min(320, up ? above : below) })
  }

  useLayoutEffect(() => { if (open) place() }, [open])

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      if (!btn.current?.contains(e.target as Node) && !list.current?.contains(e.target as Node)) setOpen(false)
    }
    const onMove = () => place()
    document.addEventListener('pointerdown', onDown)
    window.addEventListener('resize', onMove)
    window.addEventListener('scroll', onMove, true)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      window.removeEventListener('resize', onMove)
      window.removeEventListener('scroll', onMove, true)
    }
  }, [open])

  useEffect(() => {
    if (open) list.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [open, active])

  const show = () => { if (disabled) return; setActive(Math.max(0, opts.findIndex((o) => o.value === current))); setOpen(true) }
  const pick = (o: Opt) => {
    if (o.disabled) return
    setOpen(false)
    btn.current?.focus()
    if (o.value !== current) onChange?.({ target: { value: o.value }, currentTarget: { value: o.value } } as unknown as ChangeEvent<HTMLSelectElement>)
  }
  const step = (from: number, dir: number) => {
    for (let i = 1; i <= opts.length; i++) { const n = (from + dir * i + opts.length) % opts.length; if (!opts[n].disabled) return n }
    return from
  }
  const onKey = (e: React.KeyboardEvent) => {
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); show() }
      return
    }
    if (e.key === 'Escape' || e.key === 'Tab') { setOpen(false); return }
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => step(a, 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => step(a, -1)) }
    else if (e.key === 'Home') { e.preventDefault(); setActive(step(-1, 1)) }
    else if (e.key === 'End') { e.preventDefault(); setActive(step(opts.length, -1)) }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (opts[active]) pick(opts[active]) }
    else if (e.key.length === 1) {
      const k = e.key.toLowerCase()
      const n = opts.findIndex((o, i) => i > active && o.label.toLowerCase().startsWith(k))
      const m = n >= 0 ? n : opts.findIndex((o) => o.label.toLowerCase().startsWith(k))
      if (m >= 0) setActive(m)
    }
  }

  return (
    <div className={`relative min-w-0 ${className}`}>
      <button ref={btn} id={id} type="button" disabled={disabled} onClick={() => (open ? setOpen(false) : show())} onKeyDown={onKey}
        aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined} aria-label={`${label}: ${chosen?.label ?? ''}`}
        className={`flex w-full min-w-0 items-center justify-between gap-2 rounded-lg border bg-surface text-left text-ink outline-none transition-[border-color,box-shadow]
          hover:border-line-strong focus-visible:border-ink/45 focus-visible:ring-[3px] focus-visible:ring-ink/[0.06] disabled:cursor-default disabled:bg-subtle disabled:text-muted
          ${open ? 'border-ink/45 ring-[3px] ring-ink/[0.06]' : 'border-line'} ${buttonClass}`}>
        <span className="truncate">{chosen?.label ?? ''}</span>
        <Icon name="chevron" className={`size-4 shrink-0 text-muted transition-transform duration-150 ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && pos && createPortal(
        <ul ref={list} id={listId} role="listbox" aria-label={label} tabIndex={-1}
          style={{ position: 'fixed', left: pos.left, width: pos.width, maxHeight: pos.max, ...(pos.up ? { bottom: window.innerHeight - pos.top } : { top: pos.top }) }}
          className="fade-in z-[80] overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-pop">
          {opts.map((o, i) => {
            const sel = o.value === current
            return (
              <li key={`${o.value}-${i}`} data-i={i} role="option" aria-selected={sel} aria-disabled={o.disabled || undefined}
                onPointerEnter={() => setActive(i)} onClick={() => pick(o)}
                className={`flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-sm
                  ${o.disabled ? 'cursor-default text-faint' : i === active ? 'bg-subtle text-ink' : 'text-ink'} ${sel ? 'font-semibold' : ''}`}>
                <span className="min-w-0 flex-1 truncate">{o.label}</span>
                {sel && <Icon name="check" className="size-4 shrink-0 text-navy-800" />}
              </li>
            )
          })}
        </ul>,
        document.body,
      )}
    </div>
  )
}
