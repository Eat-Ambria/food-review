// Dashboard section: which dishes had problems between two dates, and what each problem was.
import { useEffect, useMemo, useState } from 'react'
import { fetchIssues, type FeedIssue } from '../../services/issueService'
import { Alert, Skeleton } from '../../components/ui/Layout'
import { FilterSelect, SearchInput, inputClass } from '../../components/ui/Field'
import { Badge } from '../../components/ui/Badge'
import { Button } from '../../components/ui/Button'
import { Modal } from '../../components/ui/Modal'
import { Icon } from '../../components/Icon'
import { CategoryChip } from '../../components/CategoryChip'
import { itemKey } from '../../utils/itemGroups'
import { displayItem } from '../../utils/itemName'
import { personName } from '../../utils/personName'
import { businessToday, dayMonth, fullDate, rangeDates, type RangeKey } from '../../utils/dates'

const FOOD_DEPTS = new Set(['Kitchen', 'Beverage', 'Fruits'])

interface DishRow { key: string; name: string; issues: FeedIssue[]; serious: number; venues: string[] }

export function DishIssues() {
  const [range, setRange] = useState<RangeKey>('7d')
  const [from, setFrom] = useState(() => rangeDates('7d').from)
  const [to, setTo] = useState(() => rangeDates('7d').to)
  const [rows, setRows] = useState<FeedIssue[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const [shown, setShown] = useState(false)

  const pickRange = (r: RangeKey) => {
    setRange(r)
    if (r !== 'custom') { const d = rangeDates(r); setFrom(d.from); setTo(d.to) }
  }
  const openPopup = () => {
    if (range !== 'custom') { const d = rangeDates(range); setFrom(d.from); setTo(d.to) }
    setShown(true)
  }

  useEffect(() => {
    if (!shown || !from || !to) return
    let gone = false
    const [lo, hi] = from <= to ? [from, to] : [to, from]
    setLoading(true)
    setError(null)
    fetchIssues({ from: lo, to: hi })
      .then((r) => { if (!gone) setRows(r) })
      .catch((e) => { if (!gone) { setRows([]); setError((e as Error).message) } })
      .finally(() => { if (!gone) setLoading(false) })
    return () => { gone = true }
  }, [shown, from, to])

  const dishes = useMemo<DishRow[]>(() => {
    const m = new Map<string, FeedIssue[]>()
    for (const r of rows) {
      if (!r.item || !FOOD_DEPTS.has(r.category)) continue
      const k = itemKey(r.item)
      m.set(k, [...(m.get(k) ?? []), r])
    }
    const q = query.trim().toLowerCase()
    return [...m.entries()]
      .map(([key, list]) => ({
        key,
        name: displayItem(list[0].item),
        issues: [...list].sort((a, b) => b.created_at.localeCompare(a.created_at)),
        serious: list.filter((r) => r.is_serious).length,
        venues: [...new Set(list.map((r) => r.venue_name ?? 'Venue not identified'))],
      }))
      .filter((d) => !q || d.name.toLowerCase().includes(q))
      .sort((a, b) => b.issues.length - a.issues.length || a.name.localeCompare(b.name))
  }, [rows, query])

  const total = dishes.reduce((n, d) => n + d.issues.length, 0)
  const today = businessToday()
  const label = (r: RangeKey) => r === 'today' ? 'Today' : r === 'yesterday' ? 'Yesterday' : r === '7d' ? 'Last 7 days' : r === '30d' ? 'Last 30 days' : 'Custom dates'
  const span = from === to ? fullDate(from) : `${dayMonth(from <= to ? from : to)} – ${dayMonth(from <= to ? to : from)}`

  return (
    <>
      <Button variant="secondary" onClick={openPopup}>
        <Icon name="utensils" className="size-4" /><span className="sm:hidden">Dishes</span><span className="max-sm:hidden">Dish problems</span>
      </Button>

      <Modal open={shown} title="Dish problems" size="lg" onClose={() => { setShown(false); setOpen(null) }}
        description={<>{span}. Food, drinks and fruits that had a complaint, most first. Tap a dish to see what went wrong.</>}
        footer={<Button onClick={() => { setShown(false); setOpen(null) }}>Close</Button>}>
        <div className="sticky top-0 z-10 bg-surface pb-3">
          <div className="flex items-center gap-2">
            <FilterSelect label="Dates" value={range} onChange={(e) => pickRange(e.target.value as RangeKey)} className="w-36! shrink-0 sm:w-44!">
              {(['today', 'yesterday', '7d', '30d', 'custom'] as const).map((r) => <option key={r} value={r}>{label(r)}</option>)}
            </FilterSelect>
            <SearchInput value={query} onChange={setQuery} placeholder="Find a dish" label="Find a dish" className="min-w-0 flex-1" />
          </div>
          {range === 'custom' && (
            <div className="mt-2 grid grid-cols-2 gap-2 sm:flex">
              <label className="text-xs font-semibold text-muted sm:flex sm:items-center sm:gap-2">From
                <input type="date" value={from} max={today} onChange={(e) => { if (e.target.value) setFrom(e.target.value) }} className={inputClass('md', 'mt-1 sm:mt-0 sm:w-40')} />
              </label>
              <label className="text-xs font-semibold text-muted sm:flex sm:items-center sm:gap-2">To
                <input type="date" value={to} max={today} onChange={(e) => { if (e.target.value) setTo(e.target.value) }} className={inputClass('md', 'mt-1 sm:mt-0 sm:w-40')} />
              </label>
            </div>
          )}
        </div>

        {error && <Alert tone="danger" className="mb-3">{error}</Alert>}

        <div className="overflow-hidden rounded-xl border border-line">
          {loading ? (
            <div className="space-y-3 p-5">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-5 w-full" />)}</div>
          ) : dishes.length === 0 ? (
            <p className="p-5 text-[15px] text-muted">{query ? 'No dish matches this search for these dates.' : 'No dish had a complaint on these dates.'}</p>
          ) : (
            <>
              <p className="border-b border-line px-5 py-3 text-sm text-muted">
                <b className="text-ink">{dishes.length}</b> dish{dishes.length === 1 ? '' : 'es'}, <b className="text-ink">{total}</b> complaint{total === 1 ? '' : 's'}
              </p>
              <ul className="divide-y divide-line">
                {dishes.map((d) => {
                  const isOpen = open === d.key
                  return (
                    <li key={d.key}>
                      <button type="button" onClick={() => setOpen(isOpen ? null : d.key)} aria-expanded={isOpen}
                        className="flex w-full items-center gap-3 px-5 py-3.5 text-left transition-colors hover:bg-ink/[0.03] focus-visible:bg-ink/[0.04] focus-visible:outline-none">
                        <Icon name="utensils" className="size-4 shrink-0 text-orange-700" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-semibold">{d.name}</span>
                          <span className="block truncate text-xs text-muted">{d.venues.join(', ')}</span>
                        </span>
                        {d.serious > 0 && <Badge tone="solid-danger"><Icon name="alert" />{d.serious}</Badge>}
                        <span className="shrink-0 rounded-full bg-ink/[0.07] px-2.5 py-0.5 text-sm font-semibold tabular-nums">{d.issues.length}</span>
                        <Icon name="chevron" className={`size-4 shrink-0 text-faint transition-transform ${isOpen ? 'rotate-180' : ''}`} />
                      </button>
                      {isOpen && (
                        <ul className="space-y-3 bg-subtle/60 px-5 py-4">
                          {d.issues.map((r) => (
                            <li key={r.issue_id} className="border-l-2 border-orange-200 pl-3">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <CategoryChip name={r.category} />
                                {r.is_serious && <Badge tone="danger"><Icon name="alert" />Serious</Badge>}
                                <span className="ml-auto text-xs tabular-nums text-faint">{fullDate(r.event_day)}</span>
                              </div>
                              <p className="mt-1.5 text-sm leading-relaxed text-ink/85">{r.summary ?? r.description}</p>
                              <p className="mt-1 text-xs text-muted">
                                {[r.venue_name ?? 'Venue not identified', [r.guest_name, r.function_name].filter(Boolean).join(' - '), r.shift, personName(r.recorded_by)].filter(Boolean).join('  |  ')}
                              </p>
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  )
                })}
              </ul>
            </>
          )}
        </div>
        </Modal>
    </>
  )
}
