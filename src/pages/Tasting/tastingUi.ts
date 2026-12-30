// Shared labels and small formatters for the Food tasting table on the Tasting and Record pages.
import type { Rating, Stage, TastingFunction } from '../../services/tastingService'

export const STAGES: { key: Stage; label: string }[] = [{ key: 'base', label: 'Base' }, { key: 'venue', label: 'Venue' }]

export type Filter = 'all' | Rating | 'todo'
export const FILTERS: { key: Filter; label: string; on: string }[] = [
  { key: 'all', label: 'All', on: 'border-ink bg-ink text-white' },
  { key: 'great', label: 'Great', on: 'border-ok bg-ok text-white' },
  { key: 'average', label: 'Average', on: 'border-warn bg-warn text-white' },
  { key: 'issue', label: 'Issue', on: 'border-danger bg-danger text-white' },
  { key: 'todo', label: 'Not rated', on: 'border-ink bg-ink text-white' },
]

export const RATINGS: { key: Rating; label: string; short: string; on: string; off: string }[] = [
  { key: 'great', label: 'Great', short: 'Great', on: 'bg-ok text-white border-ok', off: 'border-ok/25 text-ok hover:bg-ok-soft' },
  { key: 'average', label: 'Average', short: 'Avg', on: 'bg-warn text-white border-warn', off: 'border-warn/25 text-warn hover:bg-warn-soft' },
  { key: 'issue', label: 'Issue', short: 'Issue', on: 'bg-danger text-white border-danger', off: 'border-danger/25 text-danger hover:bg-danger-soft' },
]

export const timeOf = (ts: string) => new Date(ts).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })
export const paxOf = (p: TastingFunction['pax']) => { const n = Number(p); return Number.isFinite(n) && n > 0 ? n : 0 }
export const menuLabel = (f: TastingFunction) => f.menu_name?.trim() || 'Custom menu'

export function niceName(n: string | null) {
  const s = (n ?? '').trim()
  return s && s === s.toUpperCase() && /[A-Z]/.test(s) ? s.toLowerCase().replace(/(^|[\s/(-])(\p{L})/gu, (_, p: string, c: string) => p + c.toUpperCase()) : s
}

export function clock(t: string | null) {
  const m = String(t ?? '').trim().match(/^(\d{1,2}):(\d{2})/)
  if (!m) return { time: t || '', ap: '' }
  const h = Number(m[1])
  return { time: `${h % 12 || 12}:${m[2]}`, ap: h < 12 ? 'am' : 'pm' }
}

export const isReady = (fn: TastingFunction) => fn.fp_ready && !fn.error && fn.dishes.length > 0
