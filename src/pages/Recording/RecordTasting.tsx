// Record page venue and function picker: the venue comes from the phone location, the function nearest now is picked, and its FP is shown to tick.
import { Icon } from '../../components/Icon'
import { clock, isReady, niceName } from '../Tasting/tastingUi'
import type { PickedState } from './usePickedFunction'

export function TastingPicker({ state, loading }: { state: PickedState; loading: boolean }) {
  const { venues, venue, nearVenue, locating, status, fns, picked, setVenue, clearVenue, setFnId } = state
  if (loading && !venues.length) return <div className="mx-auto mb-4 h-[5.5rem] max-w-[51rem] animate-pulse rounded-2xl bg-white/60" aria-label="Loading functions" />
  if (!venues.length) return null
  return (
    <section aria-label="Venue and function" className="mx-auto mb-4 max-w-[51rem] rounded-2xl border border-white/90 bg-white/80 px-4 py-3.5 shadow-float backdrop-blur-sm">
      <div className="flex items-center gap-2 overflow-x-auto pb-0.5">
        <Icon name="pin" className="size-4 shrink-0 text-marigold" />
        {venues.map((v) => (
          <button key={v} type="button" aria-pressed={venue === v} onClick={() => (venue === v ? clearVenue() : setVenue(v))}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-[13px] font-semibold
              ${venue === v ? 'border-navy-800 bg-navy-800 text-white' : 'border-line bg-surface text-ink/80 hover:text-ink'}`}>
            {v}
            {v === nearVenue && <span className={`rounded-full px-1.5 text-[10px] font-bold ${venue === v ? 'bg-white/20' : 'bg-ok-soft text-ok'}`}>Near you</span>}
          </button>
        ))}
        {locating && <span className="shrink-0 text-xs text-faint">Finding your venue…</span>}
      </div>
      {status && !locating && <p className="mt-2 text-xs text-muted">{status}</p>}
      {!venue ? (
        <p className="mt-2.5 text-sm text-muted">Pick your venue to see its functions and dishes, or just record and say the venue.</p>
      ) : (
        <div role="tablist" aria-label="Functions" className="mt-2.5 flex gap-2 overflow-x-auto pb-0.5">
          {fns.map((f) => {
            const t = clock(f.time)
            const on = picked?.id === f.id
            return (
              <button key={f.id} type="button" role="tab" aria-selected={on} onClick={() => setFnId(on ? '' : f.id)}
                className={`flex shrink-0 items-center gap-2 rounded-xl border px-3 py-2 text-left
                  ${on ? 'border-marigold bg-accent-soft ring-1 ring-marigold' : 'border-line bg-surface hover:bg-subtle/60'}`}>
                <span className={`text-[13px] font-bold tabular-nums ${on ? 'text-ink' : 'text-ink/80'}`}>{t.time}<span className="ml-0.5 text-[10px] font-semibold uppercase">{t.ap}</span></span>
                <span className="max-w-[11rem] truncate text-[13px] font-medium text-ink/80">{niceName(f.guest) || 'Function'}</span>
                {!isReady(f) && <span className="rounded-full bg-warn-soft px-1.5 text-[10px] font-bold text-warn">No FP</span>}
              </button>
            )
          })}
        </div>
      )}
    </section>
  )
}
