// Finds the venue the phone is at from saved venue locations, and the F&B venue name that goes with it.
import type { VenueSpot } from '../services/venueService'

export function distanceM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const r = (d: number) => (d * Math.PI) / 180
  const a = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lng2 - lng1) / 2) ** 2
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(a)))
}

export function nearestSpot(lat: number, lng: number, accuracy: number, spots: VenueSpot[]): VenueSpot | null {
  let best: { s: VenueSpot; d: number } | null = null
  for (const s of spots) {
    if (s.latitude === null || s.longitude === null) continue
    const d = distanceM(lat, lng, s.latitude, s.longitude)
    if (d > s.radius_m + Math.min(Math.max(accuracy, 0), 75)) continue
    if (!best || d < best.d) best = { s, d }
  }
  return best?.s ?? null
}

const norm = (s: string) => s.toLowerCase().replace(/ambria|[^\p{L}\p{M}]/gu, '')

export function fnbVenueFor(spot: VenueSpot, fnbVenues: string[]): string | null {
  const names = [spot.venue_name, ...spot.aliases].map(norm).filter((n) => n.length >= 3)
  return fnbVenues.find((v) => { const n = norm(v); return n.length >= 3 && names.some((c) => n.includes(c) || c.includes(n)) }) ?? null
}

export function closestByTime<T extends { time: string | null }>(items: T[], nowMin: number): T | null {
  let best: { it: T; gap: number } | null = null
  for (const it of items) {
    const m = String(it.time ?? '').match(/^(\d{1,2}):(\d{2})/)
    if (!m) continue
    const d = Math.abs(Number(m[1]) * 60 + Number(m[2]) - nowMin)
    const gap = Math.min(d, 1440 - d)
    if (!best || gap < best.gap) best = { it, gap }
  }
  return best?.it ?? items[0] ?? null
}
