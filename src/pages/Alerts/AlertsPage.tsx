// Admin page to manage the serious-issue keywords and the food tasting rating words.
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { supabase } from '../../lib/supabase'
import { listVenues } from '../../services/venueService'
import { placeNames, placesContaining } from '../../utils/seriousMatch'
import { Button } from '../../components/ui/Button'
import { inputClass } from '../../components/ui/Field'
import { Alert, Card, PageHeader, SectionHeader } from '../../components/ui/Layout'
import { Icon } from '../../components/Icon'
import { TastingWordsCard } from './TastingWordsCard'

interface Keyword { id: string; keyword: string }

const SUGGESTIONS = ['food poisoning', 'ulti', 'aag', 'injury']

export function AlertsPage() {
  const [keywords, setKeywords] = useState<Keyword[]>([])
  const [newKw, setNewKw] = useState('')
  const [places, setPlaces] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    const { data, error: e } = await supabase.from('alert_keywords').select('id, keyword').order('created_at')
    if (e) setError('Could not load keywords. ' + e.message)
    else setKeywords((data ?? []) as Keyword[])
    try { setPlaces(placeNames(await listVenues(true))) } catch { }
  }, [])
  useEffect(() => { void load() }, [load])

  const add = async (kw: string) => {
    const clean = kw.trim().replace(/\s+/g, ' ')
    if (clean.length < 2) return
    setError(null)
    const { error: e } = await supabase.from('alert_keywords').insert({ keyword: clean })
    if (e && e.code !== '23505') setError('Could not add. ' + e.message)
    setNewKw('')
    void load()
  }
  const remove = async (id: string) => {
    await supabase.from('alert_keywords').delete().eq('id', id)
    void load()
  }
  const onSubmit = (e: FormEvent) => { e.preventDefault(); void add(newKw) }

  const have = new Set(keywords.map((k) => k.keyword.toLowerCase()))
  const clashes = keywords.map((k) => ({ k, in: placesContaining(k.keyword, places) })).filter((c) => c.in.length > 0)
  const clashOf = new Map(clashes.map((c) => [c.k.id, c.in]))
  const newClash = placesContaining(newKw, places)

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Serious alerts"
        description={<>If a complaint about food or drink being unsafe (something in it, stale, spoiled, people falling ill) contains any of these words, it is marked <b className="font-semibold text-danger">Serious</b> and every POC gets a WhatsApp message straight away. Venue, lawn and hall names are ignored, so &ldquo;Glass House&rdquo; does not count as &ldquo;glass&rdquo;.</>} />

      {error && <Alert tone="danger" className="mb-4">{error}</Alert>}

      <div className="space-y-4">

        <Card as="section" className="p-5 md:p-6">
          <SectionHeader title={<>Keywords{keywords.length > 0 && <span className="ml-2 font-semibold text-muted">{keywords.length}</span>}</>}
            description={<>Add both spellings, e.g. <b className="text-ink">aag</b> and <b className="text-ink">आग</b>. Whole words only: &ldquo;aag&rdquo; does not match &ldquo;aage&rdquo;.</>} />
          <div className="mt-4 flex flex-wrap gap-1.5">
            {keywords.length === 0 && <p className="text-sm text-muted">No keywords yet, so nothing is treated as serious.</p>}
            {keywords.map((k) => (
              <span key={k.id} title={clashOf.has(k.id) ? `Also part of: ${clashOf.get(k.id)!.join(', ')}` : undefined}
                className={`inline-flex items-center gap-0.5 rounded-full py-1 pl-3 pr-1 text-[13px] font-semibold ${clashOf.has(k.id) ? 'bg-warn-soft text-warn' : 'bg-danger-soft text-danger'}`}>
                {clashOf.has(k.id) && <Icon name="alert" className="mr-1 size-3.5" />}
                {k.keyword}
                <button type="button" onClick={() => void remove(k.id)} aria-label={`Remove ${k.keyword}`} className="rounded-full p-0.5 transition-colors hover:bg-danger/15">
                  <Icon name="x" className="size-3.5" />
                </button>
              </span>
            ))}
          </div>
          <form onSubmit={onSubmit} className="mt-4 flex gap-2">
            <input value={newKw} onChange={(e) => setNewKw(e.target.value)} placeholder="Add a word or phrase…" maxLength={60} aria-label="New keyword"
              className={inputClass('md', 'flex-1')} />
            <Button type="submit" disabled={newKw.trim().length < 2}><Icon name="plus" />Add</Button>
          </form>
          {newClash.length > 0 && (
            <p className="mt-2 text-xs text-warn">&ldquo;{newKw.trim()}&rdquo; is also part of {newClash.join(', ')}. Mentions of the venue are ignored, so only real food problems will count.</p>
          )}
          {clashes.length > 0 && (
            <Alert tone="warn" className="mt-4">
              {clashes.map((c) => <span key={c.k.id} className="block"><b>{c.k.keyword}</b> is also part of {c.in.join(', ')}.</span>)}
              <span className="mt-1 block text-xs">The venue name itself never makes a complaint serious. If the venue has a short name that is the same word, remove that keyword or rename the alias.</span>
            </Alert>
          )}
          {SUGGESTIONS.some((s) => !have.has(s.toLowerCase())) && (
            <div className="mt-5 border-t border-line pt-4">
              <p className="text-xs font-semibold text-muted">Suggestions (tap to add)</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {SUGGESTIONS.filter((s) => !have.has(s.toLowerCase())).map((s) => (
                  <button type="button" key={s} onClick={() => void add(s)}
                    className="inline-flex items-center gap-1 rounded-full border border-dashed border-line-strong px-2.5 py-1 text-xs font-medium text-muted transition-colors hover:border-danger/40 hover:bg-danger-soft hover:text-danger">
                    <Icon name="plus" className="size-3" />{s}
                  </button>
                ))}
              </div>
            </div>
          )}
        </Card>

        <TastingWordsCard />

      </div>
    </div>
  )
}
