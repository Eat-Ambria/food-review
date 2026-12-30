// Food tasting: each venue's functions for a day, and a live Base / Venue rating for every dish.
import { useMemo, useState } from 'react'
import { Icon } from '../../components/Icon'
import { Button } from '../../components/ui/Button'
import { Alert, Card, EmptyState, ListSkeleton, PageHeader } from '../../components/ui/Layout'
import { Modal } from '../../components/ui/Modal'
import { DatePicker } from '../../components/ui/DatePicker'
import { Toast, useToast } from '../../components/ui/Toast'
import { useBarTitle } from '../../layouts/barTitle'
import { VoiceReview, VoiceStatusBox, type VoiceStatus } from './VoiceReview'
import { DishTable } from './DishTable'
import { clock, isReady, menuLabel, niceName, paxOf, STAGES } from './tastingUi'
import { useTastingDay, type RateFn } from './useTastingDay'
import { ratingKey, type TastingFunction, type TastingRating } from '../../services/tastingService'
import { businessToday, fullDate, shiftDay } from '../../utils/dates'

export function TastingPage() {
  useBarTitle('Food tasting')
  const [date, setDate] = useState(businessToday)
  const [openId, setOpenId] = useState<string | null>(null)
  const [toast, showToast, hideToast] = useToast()
  const { functions, ratings, loading, error, reload, rate } = useTastingDay(date, (m) => showToast(m, 'error'))

  const venues = useMemo(() => {
    const m = new Map<string, TastingFunction[]>()
    for (const f of functions) m.set(f.venue || 'Other', [...(m.get(f.venue || 'Other') ?? []), f])
    return [...m.entries()]
  }, [functions])
  const totalPax = functions.reduce((s, f) => s + paxOf(f.pax), 0)
  const open = functions.find((f) => f.id === openId) ?? null

  const today = businessToday()

  return (
    <div className="mx-auto w-full max-w-4xl">
      <PageHeader title="Food tasting"
        description="Pick a function to rate every dish at the base kitchen and at the venue. Everyone sees the ratings as they are made."
        actions={(
          <div className="flex items-center gap-1.5">
            <Button variant="secondary" size="sm" aria-label="Previous day" onClick={() => setDate((d) => shiftDay(d, -1))}>
              <Icon name="chevronRight" className="size-4 rotate-180" />
            </Button>
            <DatePicker value={date} onChange={setDate} today={today} />
            <Button variant="secondary" size="sm" aria-label="Next day" onClick={() => setDate((d) => shiftDay(d, 1))}>
              <Icon name="chevronRight" className="size-4" />
            </Button>
            {date !== today && <Button variant="ghost" size="sm" onClick={() => setDate(today)}>Today</Button>}
          </div>
        )} />

      <div className="mb-6 flex flex-wrap items-center gap-x-5 gap-y-2.5 border-b border-line pb-5">
        <p className="font-serif text-2xl">{fullDate(date)}</p>
        {!loading && !error && (
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            {([['pin', venues.length, venues.length === 1 ? 'venue' : 'venues'], ['calendar', functions.length, functions.length === 1 ? 'function' : 'functions'], ['users', totalPax.toLocaleString('en-IN'), 'pax']] as const).map(([icon, n, word]) => (
              <span key={word} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-1 text-muted">
                <Icon name={icon} className="size-3.5" /><b className="font-semibold text-ink">{n}</b> {word}
              </span>
            ))}
          </div>
        )}
      </div>

      {error && <Alert className="mb-5" action={<Button size="sm" variant="secondary" onClick={reload}>Try again</Button>}>{error}</Alert>}

      {loading ? <ListSkeleton rows={4} label="Loading functions" /> : !error && functions.length === 0 ? (
        <EmptyState icon="calendar" title="No functions on this day" description="The F&B app has no functions booked for this date. Pick another day." />
      ) : (
        <div className="space-y-6">
          {venues.map(([venue, fns]) => (
            <section key={venue} aria-label={venue}>
              <div className="mb-2 flex items-baseline justify-between gap-3 px-1">
                <h2 className="inline-flex items-center gap-2 text-[17px] font-bold tracking-tight"><Icon name="pin" className="size-4 text-marigold" />{venue}</h2>
                <span className="text-sm text-muted">{fns.length} {fns.length === 1 ? 'function' : 'functions'}, {fns.reduce((s, f) => s + paxOf(f.pax), 0).toLocaleString('en-IN')} pax</span>
              </div>
              <Card className="divide-y divide-line overflow-hidden">
                {fns.map((f) => <FunctionRow key={f.id} fn={f} ratings={ratings} onOpen={() => setOpenId(f.id)} />)}
              </Card>
            </section>
          ))}
        </div>
      )}

      {open && <DishSheet fn={open} ratings={ratings} onRate={rate} onClose={() => setOpenId(null)} />}
      <Toast toast={toast} onClose={hideToast} />
    </div>
  )
}

function Progress({ label, done, total }: { label: string; done: number; total: number }) {
  const full = total > 0 && done === total
  return (
    <div className="flex items-center gap-2.5 text-xs">
      <span className="w-11 font-semibold text-muted">{label}</span>
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-ink/[0.07]">
        <div className={`h-full rounded-full ${full ? 'bg-ok' : 'bg-navy-800'}`} style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
      </div>
      <span className={`w-14 text-right tabular-nums ${full ? 'font-semibold text-ok' : 'text-ink/70'}`}>{done}/{total}</span>
    </div>
  )
}

function Status({ fn, counts, issues }: { fn: TastingFunction; counts: number[]; issues: number }) {
  const total = fn.dishes.length
  if (counts[0] === total && counts[1] === total) {
    return <span className="inline-flex items-center gap-1.5 rounded-full bg-ok-soft px-2.5 py-1 text-xs font-semibold text-ok"><Icon name="checkCircle" className="size-3.5" />All rated</span>
  }
  if (counts[0] + counts[1] === 0) {
    return <span className="inline-flex items-center rounded-full bg-ink/[0.05] px-2.5 py-1 text-xs font-semibold text-muted">Not started, {total} dishes</span>
  }
  return (
    <div className="w-full space-y-1.5">
      <Progress label="Base" done={counts[0]} total={total} />
      <Progress label="Venue" done={counts[1]} total={total} />
      {issues > 0 && <p className="text-right text-xs font-semibold text-danger">{issues} {issues === 1 ? 'issue' : 'issues'}</p>}
    </div>
  )
}

function FunctionRow({ fn, ratings, onOpen }: { fn: TastingFunction; ratings: Map<string, TastingRating>; onOpen: () => void }) {
  const ready = isReady(fn)
  const counts = STAGES.map((s) => fn.dishes.filter((d) => ratings.has(ratingKey(fn.id, d.name, s.key))).length)
  const issues = fn.dishes.reduce((n, d) => n + STAGES.filter((s) => ratings.get(ratingKey(fn.id, d.name, s.key))?.rating === 'issue').length, 0)
  const t = clock(fn.time)
  const pax = paxOf(fn.pax)
  return (
    <button type="button" onClick={onOpen} disabled={!ready}
      className="group grid w-full grid-cols-[auto_1fr_auto] items-center gap-x-3.5 gap-y-3 px-4 py-4 text-left transition-colors enabled:hover:bg-subtle/60 disabled:cursor-default sm:grid-cols-[auto_1fr_15rem_auto] sm:gap-x-5 sm:px-5">
      <div className={`flex w-14 flex-col items-center justify-center rounded-xl py-2 ${ready ? 'bg-navy-800/[0.07] text-navy-800' : 'bg-ink/[0.04] text-faint'}`}>
        <span className="text-[15px] font-bold leading-none tabular-nums">{t.time || '--'}</span>
        <span className="mt-1 text-[10px] font-semibold uppercase leading-none">{t.ap || fn.shift || ''}</span>
      </div>
      <div className="min-w-0">
        <p className={`truncate text-[15px] font-semibold ${ready ? 'text-ink' : 'text-ink/60'}`}>{niceName(fn.guest) || 'Function'}</p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[13px] text-muted">
          {ready && <span className="inline-flex min-w-0 items-center gap-1"><Icon name="utensils" className="size-3.5 shrink-0" /><span className="truncate font-medium text-ink/80">{menuLabel(fn)}</span></span>}
          {pax > 0 && <span className="inline-flex items-center gap-1"><Icon name="users" className="size-3.5" />{pax.toLocaleString('en-IN')} pax</span>}
        </p>
      </div>
      <div className="col-span-3 col-start-1 row-start-2 flex justify-start sm:col-span-1 sm:col-start-3 sm:row-start-1 sm:justify-end">
        {ready ? <Status fn={fn} counts={counts} issues={issues} /> : (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-warn-soft px-2.5 py-1 text-xs font-semibold text-warn">
            <Icon name="clock" className="size-3.5" />{fn.error ? 'Dishes could not load' : fn.fp_ready ? 'No dishes in FP' : 'FP not sent to kitchen yet'}
          </span>
        )}
      </div>
      <Icon name="chevronRight" className={`col-start-3 row-start-1 size-4 text-faint transition-transform group-hover:translate-x-0.5 sm:col-start-4 ${ready ? '' : 'invisible'}`} />
    </button>
  )
}

function DishSheet({ fn, ratings, onRate, onClose }: {
  fn: TastingFunction; ratings: Map<string, TastingRating>; onClose: () => void; onRate: RateFn
}) {
  const [voice, setVoice] = useState<VoiceStatus>(null)
  const details = [fn.venue, fn.time || fn.shift, paxOf(fn.pax) ? `${paxOf(fn.pax)} pax` : null, `Menu: ${menuLabel(fn)}`].filter(Boolean).join(', ')
  return (
    <Modal open size="xl" title={fn.guest || 'Function'} description={details} onClose={onClose}>
      <DishTable fn={fn} ratings={ratings} onRate={onRate} sticky
        tools={<VoiceReview fn={fn} onRate={onRate} onStatus={setVoice} />} below={<VoiceStatusBox status={voice} />} />
    </Modal>
  )
}
