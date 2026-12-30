// Admin page to manage venues and the other names people use for them.
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { addAlias, defaultAliases, importFromCalendar, listVenueSpots, listVenues, parseCoords, removeAlias, saveVenue, saveVenueSpot, type VenueSpot } from '../../services/venueService'
import { fetchCalendarCategories } from '../../services/eventCalendarService'
import type { CalendarCategory, Venue } from '../../types/events'
import { Button } from '../../components/ui/Button'
import { Badge } from '../../components/ui/Badge'
import { Modal } from '../../components/ui/Modal'
import { ChoiceRow, TextField, inputClass } from '../../components/ui/Field'
import { Alert, Card, EmptyState, PageHeader, Skeleton } from '../../components/ui/Layout'
import { Toast, useToast } from '../../components/ui/Toast'
import { Icon } from '../../components/Icon'

function AliasAdder({ venueId, onAdded, onError }: { venueId: string; onAdded: () => void; onError: (m: string) => void }) {
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!value.trim() || busy) return
    setBusy(true)
    try { await addAlias(venueId, value); setValue(''); onAdded() } catch (err) { onError((err as Error).message) }
    setBusy(false)
  }
  return (
    <form onSubmit={submit} className="flex gap-2">
      <input value={value} onChange={(e) => setValue(e.target.value)} placeholder="Add a name people use…" maxLength={60}
        aria-label="New alias"
        className={inputClass('md', 'h-9 flex-1')} />
      <Button type="submit" variant="secondary" loading={busy} className="h-9">{!busy && <Icon name="plus" />}Add</Button>
    </form>
  )
}

const NOT_PLACES = new Set(['villa', 'add', 'ac', 'aee', 'tender', 'ws'])

function LocationEditor({ spot, onSaved, onError }: { spot: VenueSpot; onSaved: () => void; onError: (m: string) => void }) {
  const has = spot.latitude !== null && spot.longitude !== null
  const [text, setText] = useState(has ? `${spot.latitude}, ${spot.longitude}` : '')
  const [radius, setRadius] = useState(String(spot.radius_m))
  const [busy, setBusy] = useState(false)
  const parsed = parseCoords(text)
  const changed = text !== (has ? `${spot.latitude}, ${spot.longitude}` : '') || radius !== String(spot.radius_m)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy || (text.trim() && !parsed)) return
    setBusy(true)
    try { await saveVenueSpot(spot.id, text.trim() ? parsed : null, Number(radius) || 150); onSaved() } catch (err) { onError((err as Error).message) }
    setBusy(false)
  }
  return (
    <form onSubmit={submit} className="mt-5 border-t border-line pt-4">
      <p className="text-[13px] font-semibold text-ink/70">Location <span className="font-normal text-faint">picks this venue on the Record page</span></p>
      <div className="mt-2.5 grid grid-cols-[1fr_6.5rem_auto] gap-2">
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste from Google Maps, e.g. 28.5355, 77.0510"
          aria-label="Coordinates" className={inputClass('md', `h-9 ${text.trim() && !parsed ? 'border-danger' : ''}`)} />
        <label className="relative">
          <span className="sr-only">Radius in metres</span>
          <input value={radius} onChange={(e) => setRadius(e.target.value.replace(/\D/g, '').slice(0, 4))} inputMode="numeric"
            className={inputClass('md', 'h-9 pr-7 tabular-nums')} />
          <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-faint">m</span>
        </label>
        <Button type="submit" variant="secondary" loading={busy} disabled={!changed || Boolean(text.trim() && !parsed)} className="h-9">Save</Button>
      </div>
      <p className="mt-1.5 text-xs text-muted">
        {text.trim() && !parsed ? (/goo\.gl|maps\.app/i.test(text)
            ? 'A share link has no numbers. On the map, right-click the venue and click the numbers at the top to copy them.'
            : 'Paste the two numbers Google Maps shows, latitude then longitude.')
          : has ? <>Set. Phones within {spot.radius_m} m pick this venue. <a className="font-semibold text-accent underline-offset-2 hover:underline" target="_blank" rel="noreferrer" href={`https://www.google.com/maps?q=${spot.latitude},${spot.longitude}`}>Check on map</a></>
          : 'Not set. In Google Maps, right-click the venue and click the numbers to copy them.'}
      </p>
    </form>
  )
}

export function VenuesPage() {
  const [venues, setVenues] = useState<Venue[]>([])
  const shown = venues.filter((v) => !NOT_PLACES.has(v.calendar_venue_id ?? ''))
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [toast, showToast, hideToast] = useToast()

  const [importOpen, setImportOpen] = useState(false)
  const [categories, setCategories] = useState<CalendarCategory[]>([])
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [importBusy, setImportBusy] = useState(false)
  const [importError, setImportError] = useState<string | null>(null)
  const [importLoading, setImportLoading] = useState(false)

  const [addOpen, setAddOpen] = useState(false)
  const [newName, setNewName] = useState('')

  const [spots, setSpots] = useState<Map<string, VenueSpot>>(new Map())
  const loadSpots = useCallback(async () => { setSpots(new Map((await listVenueSpots()).map((s) => [s.id, s]))) }, [])
  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try { setVenues(await listVenues(true)) } catch (e) { setError((e as Error).message) }
    await loadSpots()
    setLoading(false)
  }, [loadSpots])
  useEffect(() => { void load() }, [load])

  const openImport = async () => {
    setImportOpen(true)
    setImportError(null)
    setCategories([])
    setImportLoading(true)
    try {
      const cats = (await fetchCalendarCategories()).filter((c) => c.is_active)
      setCategories(cats)

      setPicked(new Set(cats.filter((c) => c.category_type === 'venue').map((c) => c.venue_id)))
    } catch (e) {
      setImportError((e as Error).message)
    }
    setImportLoading(false)
  }

  const runImport = async () => {
    setImportBusy(true)
    setImportError(null)
    try {
      const res = await importFromCalendar(categories.filter((c) => picked.has(c.venue_id)))
      setImportOpen(false)
      showToast(`Imported: ${res.created} new, ${res.updated} refreshed.`)
      await load()
    } catch (e) {
      setImportError((e as Error).message)
      await load()
    }
    setImportBusy(false)
  }

  const [savingId, setSavingId] = useState<string | null>(null)
  const toggleActive = async (v: Venue) => {
    if (savingId) return
    setSavingId(v.id)
    try {
      await saveVenue({ id: v.id, venue_name: v.venue_name, calendar_venue_id: v.calendar_venue_id, sub_venues: v.sub_venues, is_active: !v.is_active })
      await load()
    } catch (e) { showToast((e as Error).message, 'error') }
    setSavingId(null)
  }

  const createVenue = async (e: FormEvent) => {
    e.preventDefault()
    if (!newName.trim() || savingId) return
    setSavingId('new')
    try {
      await saveVenue({ venue_name: newName, calendar_venue_id: null, sub_venues: [], is_active: true })
      setAddOpen(false)
      setNewName('')
      await load()
    } catch (err) { showToast((err as Error).message, 'error') }
    setSavingId(null)
  }

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Venues"
        description="Every name people use for a venue. The app uses these to recognise the venue in a recording and find the event in the Calendar."
        actions={<>
          <Button variant="secondary" onClick={() => setAddOpen(true)}><Icon name="plus" />Add venue</Button>
          <Button onClick={() => void openImport()}><Icon name="download" />Import from Calendar</Button>
        </>} />

      <p className="text-sm text-muted">
        Add the Hindi name too, like <b className="font-semibold text-ink">पुष्पांजलि</b> or <b className="font-semibold text-ink">मानकटाला</b>, so venues are found when staff say them in Hindi.
      </p>

      {error && <Alert tone="danger" className="mt-4" action={<Button size="sm" variant="secondary" onClick={() => void load()}>Retry</Button>}>{error}</Alert>}

      <div className="mt-6">
        {loading ? (
          <div className="grid gap-4 md:grid-cols-2">
            {[0, 1, 2, 3].map((i) => (
              <Card key={i} className="space-y-4 p-5">
                <Skeleton className="h-5 w-1/2" />
                <div className="flex gap-1.5"><Skeleton className="h-7 w-16 rounded-full" /><Skeleton className="h-7 w-20 rounded-full" /><Skeleton className="h-7 w-14 rounded-full" /></div>
                <Skeleton className="h-9 w-full" />
              </Card>
            ))}
          </div>
        ) : shown.length === 0 ? (
          <EmptyState icon="pin" title="No venues yet"
            description="Import from the Event Calendar to bring in AP, AM, AE, AR and the others, with their usual names."
            action={<Button onClick={() => void openImport()}><Icon name="download" />Import from Calendar</Button>} />
        ) : (
          <ul className="grid gap-4 md:grid-cols-2">
            {shown.map((v) => (
              <Card as="li" key={v.id} className={`flex flex-col p-5 ${v.is_active ? '' : 'bg-subtle'}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className={`truncate font-serif text-[1.7rem] font-medium leading-tight tracking-[-0.015em] ${v.is_active ? 'text-ink' : 'text-muted'}`}>{v.venue_name}</p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {v.calendar_venue_id
                        ? <Badge tone="ok" dot>Calendar: {v.calendar_venue_id}</Badge>
                        : <Badge tone="warn" dot>Not linked to Calendar</Badge>}
                      {!v.is_active && <Badge>Inactive</Badge>}
                    </div>
                  </div>
                  <Button variant="ghost" size="sm" loading={savingId === v.id} disabled={Boolean(savingId)} onClick={() => void toggleActive(v)}>
                    {v.is_active ? 'Deactivate' : 'Activate'}
                  </Button>
                </div>

                <p className="mt-5 text-[13px] font-semibold text-ink/70">Names people use</p>
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {v.aliases.length === 0 && <span className="text-sm text-faint">None yet</span>}
                  {v.aliases.map((a) => (
                    <span key={a.id} className="inline-flex items-center gap-0.5 rounded-full bg-ink/[0.05] py-1 pl-3 pr-1 text-[13.5px] font-medium text-ink/90">
                      {a.alias}
                      <button type="button" onClick={() => void removeAlias(a.id).then(load).catch((e) => showToast((e as Error).message, 'error'))}
                        aria-label={`Remove ${a.alias}`} className="rounded-full p-0.5 text-faint transition-colors hover:bg-ink/10 hover:text-ink">
                        <Icon name="x" className="size-3.5" />
                      </button>
                    </span>
                  ))}
                </div>
                <div className="mt-3">
                  <AliasAdder venueId={v.id} onAdded={() => void load()} onError={(m) => showToast(m, 'error')} />
                </div>

                {spots.get(v.id) && (
                  <LocationEditor key={`${spots.get(v.id)!.latitude},${spots.get(v.id)!.longitude},${spots.get(v.id)!.radius_m}`} spot={spots.get(v.id)!}
                    onSaved={() => { showToast(`Location saved for ${v.venue_name}.`); void loadSpots() }} onError={(m) => showToast(m, 'error')} />
                )}

                {v.sub_venues.length > 0 && (
                  <div className="mt-5 border-t border-line pt-4">
                    <p className="text-[13px] font-semibold text-ink/70">Lawns and halls <span className="font-normal text-faint">from Calendar</span></p>
                    <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1.5 text-[13.5px] text-ink/80">
                      {v.sub_venues.map((s, i) => (
                        <li key={`${i}-${s}`} className="flex items-center gap-1.5 whitespace-nowrap"><span aria-hidden="true" className="size-1.5 rounded-full bg-marigold/70" />{s}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </Card>
            ))}
          </ul>
        )}
      </div>

      <Modal open={importOpen} title="Import venues from Calendar" onClose={() => setImportOpen(false)}
        description="Safe to run again: existing venues are refreshed, not duplicated."
        footer={<>
          <Button variant="secondary" onClick={() => setImportOpen(false)}>Cancel</Button>
          <Button loading={importBusy} disabled={!picked.size} onClick={() => void runImport()}>Import {picked.size}</Button>
        </>}>
        {importError && <Alert tone="danger" className="mb-3">{importError}</Alert>}
        {!importError && !importLoading && categories.length === 0 && (
          <p className="text-sm text-muted">No active venues were found in the Event Calendar.</p>
        )}
        {!importError && importLoading && (
          <div className="space-y-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-14 w-full rounded-lg" />)}</div>
        )}
        <div className="space-y-2">
          {categories.map((c) => (
            <ChoiceRow key={c.venue_id} checked={picked.has(c.venue_id)}
              onChange={() => setPicked((p) => { const n = new Set(p); if (n.has(c.venue_id)) n.delete(c.venue_id); else n.add(c.venue_id); return n })}
              title={<>{c.name} <span className="font-medium text-muted">({c.venue_id})</span></>}
              description={<>Names: {defaultAliases(c).join(', ')}</>} />
          ))}
        </div>
      </Modal>

      <Modal open={addOpen} title="Add venue" onClose={() => setAddOpen(false)}
        footer={<>
          <Button variant="secondary" onClick={() => setAddOpen(false)}>Cancel</Button>
          <Button type="submit" form="add-venue" loading={savingId === 'new'}>Add venue</Button>
        </>}>
        <form id="add-venue" onSubmit={createVenue} className="space-y-3">
          <TextField label="Venue name" value={newName} onChange={(e) => setNewName(e.target.value)} autoFocus maxLength={80} />
          <Alert tone="warn">Venues added by hand are not linked to the Calendar, so their events can&rsquo;t be matched. Prefer Import from Calendar.</Alert>
        </form>
      </Modal>

      <Toast toast={toast} onClose={hideToast} />
    </div>
  )
}
