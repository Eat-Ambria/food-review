// One function's dishes with search, rating filter and Great / Average / Issue at Base and Venue.
import { Fragment, useCallback, useMemo, useState, type ReactNode } from 'react'
import { Button } from '../../components/ui/Button'
import { inputClass, SearchInput } from '../../components/ui/Field'
import { ratingKey, type Rating, type Stage, type TastingFunction, type TastingRating } from '../../services/tastingService'
import { FILTERS, RATINGS, STAGES, timeOf, type Filter } from './tastingUi'
import type { RateFn } from './useTastingDay'
import { NoteMic } from './NoteMic'

export function DishTable({ fn, ratings, onRate, tools, below, sticky = false }: {
  fn: TastingFunction; ratings: Map<string, TastingRating>; onRate: RateFn
  tools?: ReactNode; below?: ReactNode; sticky?: boolean
}) {
  const [noteFor, setNoteFor] = useState<{ dish: string; stage: Stage } | null>(null)
  const [note, setNote] = useState('')
  const [micError, setMicError] = useState('')
  const [query, setQuery] = useState('')
  const [show, setShow] = useState<Filter>('all')
  const fits = useCallback((dish: string, f: Filter) => {
    if (f === 'all') return true
    const got = STAGES.map((s) => ratings.get(ratingKey(fn.id, dish, s.key))?.rating)
    return f === 'todo' ? got.some((g) => !g) : got.includes(f)
  }, [fn.id, ratings])
  const counts = useMemo(() => Object.fromEntries(FILTERS.map((f) => [f.key, fn.dishes.filter((d) => fits(d.name, f.key)).length])) as Record<Filter, number>,
    [fn.dishes, fits])
  const sections = useMemo(() => {
    const q = query.trim().toLowerCase()
    const m = new Map<string, string[]>()
    for (const d of fn.dishes) {
      if (q && !d.name.toLowerCase().includes(q) && !d.section.toLowerCase().includes(q)) continue
      if (!fits(d.name, show)) continue
      m.set(d.section, [...(m.get(d.section) ?? []), d.name])
    }
    return [...m.entries()]
  }, [fn.dishes, query, show, fits])

  const pick = (dish: string, stage: Stage, r: Rating) => {
    const cur = ratings.get(ratingKey(fn.id, dish, stage))
    if (cur?.rating === r) { if (noteFor?.dish === dish && noteFor.stage === stage) setNoteFor(null); void onRate(fn, dish, stage, null); return }
    if (r === 'issue') { setNote(''); setMicError(''); setNoteFor({ dish, stage }); return }
    if (noteFor?.dish === dish && noteFor.stage === stage) setNoteFor(null)
    void onRate(fn, dish, stage, r)
  }
  const editNote = (dish: string, stage: Stage) => { setMicError(''); setNote(ratings.get(ratingKey(fn.id, dish, stage))?.note ?? ''); setNoteFor({ dish, stage }) }
  const saveNote = () => { if (!noteFor) return; void onRate(fn, noteFor.dish, noteFor.stage, 'issue', note.trim() || null); setNoteFor(null) }

  const cell = (dish: string, stage: Stage, label: string) => {
    const r = ratings.get(ratingKey(fn.id, dish, stage))
    return (
      <>
        <div role="group" aria-label={`${dish}, ${label}`} className="grid grid-cols-3 gap-1">
          {RATINGS.map((o) => (
            <button key={o.key} type="button" aria-pressed={r?.rating === o.key} onClick={() => pick(dish, stage, o.key)}
              className={`flex h-9 items-center justify-center gap-1.5 rounded-md border px-0.5 text-xs font-semibold sm:h-8
                ${r?.rating === o.key ? `${o.on} shadow-sm` : r ? 'border-line bg-surface text-faint hover:text-muted' : `${o.off} bg-surface`}`}>
              <span className="sm:hidden">{o.short}</span><span className="max-sm:hidden">{o.label}</span>
            </button>
          ))}
        </div>
        {r && <p className="mt-1.5 text-center text-xs leading-snug text-muted"><span className="font-semibold text-ink/80">{r.rated_by_name ?? 'Someone'}</span>, {timeOf(r.rated_at)}</p>}
        {r?.rating === 'issue' && !(noteFor?.dish === dish && noteFor.stage === stage) && (
          <button type="button" onClick={() => editNote(dish, stage)}
            className="mt-1 block w-full rounded-md bg-danger-soft px-2 py-1 text-left text-xs leading-snug text-danger">
            {r.note || 'Add a note'}
          </button>
        )}
      </>
    )
  }

  return (
    <>
      <div className={`grid grid-cols-[1fr_auto] gap-2 bg-surface pb-2 ${sticky ? 'sticky top-0 z-20' : ''}`}>
        <SearchInput value={query} onChange={setQuery} placeholder="Search a dish" label="Search a dish" className={tools ? '' : 'col-span-2'} />
        {tools}
        <div role="radiogroup" aria-label="Show dishes" className="col-span-2 flex gap-1.5 overflow-x-auto">
          {FILTERS.map((f) => (
            <button key={f.key} type="button" role="radio" aria-checked={show === f.key} onClick={() => setShow(f.key)}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold
                ${show === f.key ? f.on : 'border-line bg-surface text-muted hover:text-ink'}`}>
              {f.label}<span className={`tabular-nums ${show === f.key ? 'opacity-80' : 'text-faint'}`}>{counts[f.key]}</span>
            </button>
          ))}
        </div>
      </div>
      {below}
      {sections.length === 0 && <p className="py-8 text-center text-sm text-muted">{query.trim() ? `No dish matches "${query.trim()}".` : 'No dish here yet.'}</p>}
      <table className={`w-full border-separate border-spacing-0 text-sm ${sections.length === 0 ? 'hidden' : ''}`}>
        <colgroup><col /><col className="sm:w-[15.5rem]" /><col className="sm:w-[15.5rem]" /></colgroup>
        <thead className={`z-10 bg-surface max-sm:hidden ${sticky ? 'sticky top-[5.125rem]' : ''}`}>
          <tr>
            <th scope="col" className="border-b border-line-strong py-2.5 pl-1 pr-3 text-left align-bottom text-[13px] font-bold text-ink">Dish</th>
            {STAGES.map((s) => {
              const done = fn.dishes.filter((d) => ratings.has(ratingKey(fn.id, d.name, s.key))).length
              return (
                <th key={s.key} scope="col" className={`border-b border-line-strong px-2 py-2 text-center ${s.key === 'venue' ? 'border-l border-l-line' : ''}`}>
                  <span className="block text-[13px] font-bold text-ink">{s.label}</span>
                  <span className={`block text-[11px] font-medium tabular-nums ${done === fn.dishes.length ? 'text-ok' : 'text-faint'}`}>{done}/{fn.dishes.length} rated</span>
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody>
          {sections.map(([section, dishes]) => (
            <Fragment key={section}>
              <tr>
                <th colSpan={3} scope="colgroup" className="px-0 pb-1.5 pt-4 text-left">
                  <div className="flex items-center gap-2 rounded-lg bg-navy-800/[0.06] px-2.5 py-1.5 ring-1 ring-inset ring-navy-800/10">
                    <span aria-hidden="true" className="h-4 w-1 shrink-0 rounded-full bg-navy-800" />
                    <span className="text-[13px] font-bold text-navy-800">{section}</span>
                    <span className="ml-auto text-xs font-medium text-muted">{dishes.length} {dishes.length === 1 ? 'dish' : 'dishes'}</span>
                  </div>
                </th>
              </tr>
              {dishes.map((dish) => (
                <Fragment key={dish}>
                  <tr className="transition-colors hover:bg-subtle/60">
                    <th scope="row" className="border-b border-line pb-3 pl-1 pr-3 pt-4 text-left align-top text-[14px] font-medium leading-snug text-ink max-sm:border-b-0 max-sm:pb-1.5 max-sm:pt-3">{dish}</th>
                    {STAGES.map((s) => (
                      <td key={s.key} className={`border-b border-line px-2.5 py-2.5 align-top max-sm:hidden ${s.key === 'venue' ? 'border-l border-l-line' : ''}`}>
                        {cell(dish, s.key, s.label)}
                      </td>
                    ))}
                  </tr>
                  <tr className="sm:hidden">
                    <td colSpan={3} className="border-b border-line px-1 pb-3">
                      <div className="grid grid-cols-2 gap-2.5">
                        {STAGES.map((s) => (
                          <div key={s.key}>
                            <p className="mb-1 text-[11px] font-semibold text-muted">{s.label}</p>
                            {cell(dish, s.key, s.label)}
                          </div>
                        ))}
                      </div>
                    </td>
                  </tr>
                  {noteFor?.dish === dish && (
                    <tr>
                      <td colSpan={3} className="border-b border-line bg-danger-soft/50 px-2 py-3">
                        <label className="text-xs font-semibold text-danger" htmlFor="tasting-note">
                          What is wrong with {dish} at the {noteFor.stage === 'base' ? 'base kitchen' : 'venue'}?
                        </label>
                        <textarea id="tasting-note" autoFocus rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)}
                          placeholder="For example: too salty, served cold" className={inputClass('md', 'mt-1.5 resize-none')} />
                        {micError && <p role="alert" className="mt-1.5 text-xs font-medium text-danger">{micError}</p>}
                        <div className="mt-2 flex items-center justify-end gap-2">
                          <span className="mr-auto">
                            <NoteMic onError={setMicError}
                              onText={(t) => { setMicError(''); setNote((n) => (n.trim() ? `${n.trim()} ${t}` : t).slice(0, 300)) }} />
                          </span>
                          <Button size="sm" variant="ghost" onClick={() => setNoteFor(null)}>Cancel</Button>
                          <Button size="sm" variant="danger" onClick={saveNote}>Save issue</Button>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </Fragment>
          ))}
        </tbody>
      </table>
    </>
  )
}
