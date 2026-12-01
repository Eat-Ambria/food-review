// Date helpers in India time for the date filters.
// Events run until 4-5am, so a recording made 00:00-05:59 IST belongs to the PREVIOUS "business day".
// Cutoff mirrored in supabase business_day(), process-issue and event-calendar.
export type RangeKey = 'today' | 'yesterday' | '7d' | '30d' | 'custom'

export const BUSINESS_DAY_CUTOFF_HOURS = 6
export const IST_OFFSET_MS = 5.5 * 3600_000

// Calendar date in India. Display only; use businessToday() for filtering and grouping.
export const istToday = (): string => new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10)

// Calendar date in India of a timestamp. Display only; use businessDayOf() for grouping.
export const istDayOf = (ts: string) => new Date(new Date(ts).getTime() + IST_OFFSET_MS).toISOString().slice(0, 10)

export const businessDayOf = (ts: string | number): string =>
  new Date(new Date(ts).getTime() + IST_OFFSET_MS - BUSINESS_DAY_CUTOFF_HOURS * 3600_000).toISOString().slice(0, 10)

export const businessToday = (): string => businessDayOf(Date.now())

export const shiftDay = (iso: string, days: number): string => {
  const d = new Date(iso + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

export const businessDayStart = (iso: string) => `${iso}T${String(BUSINESS_DAY_CUTOFF_HOURS).padStart(2, '0')}:00:00+05:30`
export const businessDayEnd = (iso: string) => new Date(Date.parse(businessDayStart(shiftDay(iso, 1))) - 1).toISOString()

export function rangeDates(r: Exclude<RangeKey, 'custom'>): { from: string; to: string } {
  const t = businessToday()
  if (r === 'today') return { from: t, to: t }
  if (r === 'yesterday') return { from: shiftDay(t, -1), to: shiftDay(t, -1) }
  if (r === '7d') return { from: shiftDay(t, -6), to: t }
  return { from: shiftDay(t, -29), to: t }
}

export const relativeDay = (iso: string): string | null => {
  const t = businessToday()
  return iso === t ? 'Today' : iso === shiftDay(t, -1) ? 'Yesterday' : null
}

export const dayMonth = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
}

export const fullDate = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })
}
