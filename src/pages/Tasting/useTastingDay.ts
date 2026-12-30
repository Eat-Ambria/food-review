// Loads one day's functions and the live shared ratings, and saves a rating with an instant tick that undoes itself on failure.
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  cachedTastingDay, fetchRatings, fetchTastingDay, prefetchTastingDay, rateDish, ratingKey, syncRatingWords, watchRatings,
  type Rating, type Stage, type TastingFunction, type TastingRating,
} from '../../services/tastingService'
import { shiftDay } from '../../utils/dates'

export type RateFn = (fn: TastingFunction, dish: string, stage: Stage, rating: Rating | null, note?: string | null) => Promise<void>

export function useTastingDay(date: string, onError: (message: string) => void, prefetch = true) {
  const [functions, setFunctions] = useState<TastingFunction[]>(() => cachedTastingDay(date) ?? [])
  const [ratings, setRatings] = useState<Map<string, TastingRating>>(new Map())
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const seq = useRef(0)
  const pending = useRef(new Map<string, TastingRating | null>())
  const ratingsRef = useRef(ratings)
  ratingsRef.current = ratings
  const errorRef = useRef(onError)
  errorRef.current = onError

  const loadRatings = useCallback(async (d: string) => {
    try {
      const rows = await fetchRatings(d)
      const next = new Map(rows.map((r) => [ratingKey(r.fnb_event_id, r.dish_name, r.stage), r]))
      for (const [k, v] of pending.current) { if (v) next.set(k, v); else next.delete(k) }
      setRatings(next)
    } catch (e) { errorRef.current((e as Error).message) }
  }, [])

  const load = useCallback(async (d: string) => {
    const my = ++seq.current
    const cached = cachedTastingDay(d)
    setFunctions(cached ?? []); setLoading(!cached); setError(null)
    try {
      const [fns] = await Promise.all([fetchTastingDay(d), loadRatings(d)])
      if (my === seq.current) setFunctions(fns)
      if (prefetch) { prefetchTastingDay(shiftDay(d, 1)); prefetchTastingDay(shiftDay(d, -1)) }
    } catch (e) {
      if (my !== seq.current) return
      if (cached) errorRef.current((e as Error).message)
      else { setFunctions([]); setError((e as Error).message) }
    } finally {
      if (my === seq.current) setLoading(false)
    }
  }, [loadRatings, prefetch])

  useEffect(() => { void load(date) }, [date, load])
  useEffect(() => { void syncRatingWords() }, [])

  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined
    const stop = watchRatings(date, () => { clearTimeout(t); t = setTimeout(() => void loadRatings(date), 250) })
    return () => { clearTimeout(t); stop() }
  }, [date, loadRatings])

  const rate: RateFn = useCallback(async (fn, dish, stage, rating, note) => {
    const key = ratingKey(fn.id, dish, stage)
    const before = ratingsRef.current.get(key)
    const mine: TastingRating | null = rating
      ? { fnb_event_id: fn.id, dish_name: dish, stage, rating, note: rating === 'issue' ? note ?? null : null, rated_by_name: 'You', rated_at: new Date().toISOString() }
      : null
    pending.current.set(key, mine)
    setRatings((m) => { const n = new Map(m); if (mine) n.set(key, mine); else n.delete(key); return n })
    try {
      await rateDish(fn, dish, stage, rating, note)
      if (pending.current.get(key) === mine) setTimeout(() => { if (pending.current.get(key) === mine) pending.current.delete(key) }, 3000)
    } catch (e) {
      if (pending.current.get(key) === mine) pending.current.delete(key)
      setRatings((m) => { const n = new Map(m); if (before) n.set(key, before); else n.delete(key); return n })
      errorRef.current((e as Error).message)
    }
  }, [])

  return { functions, ratings, loading, error, reload: () => void load(date), rate }
}
