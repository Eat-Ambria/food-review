// Food tasting: one day's functions and dishes from the F&B app, and the shared live ratings.
import { FunctionsHttpError } from '@supabase/supabase-js'
import { supabase } from '../lib/supabase'
import { setRatingWords } from '../utils/voiceTasting'

export type Stage = 'base' | 'venue'
export type Rating = 'great' | 'average' | 'issue'

export interface TastingDish { name: string; section: string; group?: string }
export interface TastingFunction {
  id: string; date: string; time: string | null; guest: string | null; venue: string; pax: number | string | null
  type: string | null; menu_name: string | null; shift: string | null; fp_ready: boolean; dishes: TastingDish[]; error?: boolean
}
export interface TastingRating {
  fnb_event_id: string; dish_name: string; stage: Stage; rating: Rating; note: string | null; rated_by_name: string | null; rated_at: string
}

const DAY_KEY = 'tasting-days'
const days = new Map<string, TastingFunction[]>()
const inFlight = new Map<string, Promise<TastingFunction[]>>()

function stored(): Record<string, TastingFunction[]> {
  try { return JSON.parse(localStorage.getItem(DAY_KEY) ?? '{}') as Record<string, TastingFunction[]> } catch { return {} }
}

export function cachedTastingDay(date: string): TastingFunction[] | null {
  return days.get(date) ?? stored()[date] ?? null
}

function remember(date: string, fns: TastingFunction[]) {
  days.set(date, fns)
  try {
    const all = { ...stored(), [date]: fns }
    const keep = Object.keys(all).sort().reverse().slice(0, 4)
    localStorage.setItem(DAY_KEY, JSON.stringify(Object.fromEntries(keep.map((k) => [k, all[k]]))))
  } catch { }
}

export function fetchTastingDay(date: string): Promise<TastingFunction[]> {
  const running = inFlight.get(date)
  if (running) return running
  const p = loadDay(date).then((fns) => { remember(date, fns); return fns }).finally(() => inFlight.delete(date))
  inFlight.set(date, p)
  return p
}

export function prefetchTastingDay(date: string) {
  if (!days.has(date)) fetchTastingDay(date).catch(() => { })
}

async function loadDay(date: string): Promise<TastingFunction[]> {
  const { data, error } = await supabase.functions.invoke('food-tasting', { body: { action: 'day', date } })
  if (error) {
    let message = navigator.onLine ? 'Could not reach the F&B app.' : 'You are offline.'
    if (error instanceof FunctionsHttpError) {
      if (error.context.status === 404) message = 'Food tasting is not set up on the server yet.'
      try { message = (await error.context.json())?.error ?? message } catch { }
    }
    throw new Error(message)
  }
  return ((data as { functions?: TastingFunction[] }).functions ?? [])
}

export async function fetchRatings(date: string): Promise<TastingRating[]> {
  const { data, error } = await supabase.from('tasting_ratings')
    .select('fnb_event_id, dish_name, stage, rating, note, rated_by_name, rated_at').eq('event_date', date)
  if (error) throw new Error('Ratings could not be loaded. ' + error.message)
  return (data ?? []) as TastingRating[]
}

export async function rateDish(fn: TastingFunction, dish: string, stage: Stage, rating: Rating | null, note?: string | null): Promise<void> {
  const { error } = await supabase.rpc('rate_dish', {
    p_event_id: fn.id, p_date: fn.date, p_dish: dish, p_stage: stage, p_rating: rating, p_note: note ?? null,
    p_venue: fn.venue, p_guest: fn.guest, p_time: fn.time, p_shift: fn.shift,
  })
  if (error) throw new Error(error.message.includes('not_allowed') ? 'Your account cannot rate dishes yet. Ask an admin.' : 'The rating could not be saved. Try again.')
}

export const ratingKey = (eventId: string, dish: string, stage: Stage) => `${eventId}|${dish}|${stage}`

export function watchRatings(date: string, onChange: () => void): () => void {
  const channel = supabase.channel(`tasting-${date}-${Math.random().toString(36).slice(2, 8)}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'tasting_ratings', filter: `event_date=eq.${date}` }, onChange)
    .subscribe()
  return () => { void supabase.removeChannel(channel) }
}

export interface VoiceRating { dish: string; rating: Rating; stage: Stage; note: string | null }

export async function readVoiceReview(fn: TastingFunction, transcript: string): Promise<VoiceRating[]> {
  const { data, error } = await supabase.functions.invoke('food-tasting', {
    body: { action: 'voice', transcript, venue: fn.venue, dishes: fn.dishes },
  })
  if (error) {
    let message = navigator.onLine ? 'The review could not be read. Try again.' : 'You are offline.'
    if (error instanceof FunctionsHttpError) {
      try { message = (await error.context.json())?.error ?? message } catch { }
    }
    throw new Error(message)
  }
  return ((data as { ratings?: VoiceRating[] }).ratings ?? [])
}

export interface TastingWord { id: string; rating: Rating; word: string }
const WORDS_KEY = 'tasting-words'

export async function listTastingWords(): Promise<TastingWord[]> {
  const { data, error } = await supabase.from('tasting_words').select('id, rating, word').order('created_at')
  if (error) throw new Error(/tasting_words/.test(error.message) ? 'Run migration 47 first to edit these words.' : error.message)
  return (data ?? []) as TastingWord[]
}

export async function addTastingWord(rating: Rating, word: string): Promise<void> {
  const { error } = await supabase.from('tasting_words').insert({ rating, word: word.trim().replace(/\s+/g, ' ') })
  if (error && error.code !== '23505') throw new Error('Could not add. ' + error.message)
}

export async function removeTastingWord(id: string): Promise<void> {
  const { error } = await supabase.from('tasting_words').delete().eq('id', id)
  if (error) throw new Error('Could not remove. ' + error.message)
}

function applyWords(list: TastingWord[]) {
  setRatingWords(list.length ? { great: list.filter((w) => w.rating === 'great').map((w) => w.word), average: list.filter((w) => w.rating === 'average').map((w) => w.word), issue: list.filter((w) => w.rating === 'issue').map((w) => w.word) } : null)
}

export async function syncRatingWords(): Promise<void> {
  try { applyWords(JSON.parse(localStorage.getItem(WORDS_KEY) ?? '[]') as TastingWord[]) } catch { }
  try {
    const list = await listTastingWords()
    applyWords(list)
    try { localStorage.setItem(WORDS_KEY, JSON.stringify(list)) } catch { }
  } catch { }
}
