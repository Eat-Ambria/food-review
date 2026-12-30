// Picks the Record page venue only from the phone location (or a tap) and the function nearest now.
import { useEffect, useMemo, useState } from 'react'
import { listVenueSpots, type VenueSpot } from '../../services/venueService'
import type { TastingFunction } from '../../services/tastingService'
import { closestByTime, distanceM, fnbVenueFor, nearestSpot } from '../../utils/venueNearby'
import { isReady } from '../Tasting/tastingUi'

const istNow = () => { const d = new Date(Date.now() + 330 * 60_000); return d.getUTCHours() * 60 + d.getUTCMinutes() }

export function usePickedFunction(functions: TastingFunction[]) {
  const venues = useMemo(() => [...new Set(functions.map((f) => f.venue).filter(Boolean))].sort(), [functions])
  const [venue, setVenueState] = useState<string | null>(null)
  const [fnId, setFnId] = useState<string | null>(null)
  const [near, setNear] = useState<VenueSpot | null>(null)
  const [locating, setLocating] = useState(false)
  const [byHand, setByHand] = useState(false)
  const [where, setWhere] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    void listVenueSpots().then((spots) => {
      if (!alive) return
      const placed = spots.filter((s) => s.latitude !== null && s.longitude !== null)
      if (!placed.length) { setWhere('No venue has a location saved yet.'); return }
      if (!navigator.geolocation) { setWhere('This browser cannot share its location.'); return }
      setLocating(true)
      navigator.geolocation.getCurrentPosition(
        (p) => {
          if (!alive) return
          const { latitude: lat, longitude: lng, accuracy } = p.coords
          const spot = nearestSpot(lat, lng, accuracy, spots)
          const closest = placed.map((s) => ({ s, d: distanceM(lat, lng, s.latitude!, s.longitude!) })).sort((a, b) => a.d - b.d)[0]
          setNear(spot)
          setWhere(spot ? null : `Not inside any venue range. Nearest is ${closest.s.venue_name}, ${Math.round(closest.d)} m away (range ${closest.s.radius_m} m).`)
          setLocating(false)
        },
        (e) => { if (alive) { setWhere(e.code === 1 ? 'Location is blocked. Allow it in the browser to pick your venue by itself.' : 'Could not get your location.'); setLocating(false) } },
        { enableHighAccuracy: true, timeout: 10_000, maximumAge: 0 },
      )
    })
    return () => { alive = false }
  }, [])

  const nearVenue = near ? fnbVenueFor(near, venues) : null
  const status = near && !nearVenue ? `You are at ${near.venue_name}, but it has no function today.` : where
  const shown = byHand && venue && venues.includes(venue) ? venue : nearVenue

  const fns = useMemo(() => functions.filter((f) => f.venue === shown).sort((a, b) => String(a.time ?? '').localeCompare(String(b.time ?? ''))), [functions, shown])
  const fallback = useMemo(() => closestByTime(fns.filter(isReady), istNow()) ?? closestByTime(fns, istNow()), [fns])
  const picked = fnId === '' ? null : fns.find((f) => f.id === fnId) ?? fallback

  const setVenue = (v: string) => { setByHand(true); setVenueState(v); setFnId(null) }
  const clearVenue = () => { setByHand(true); setVenueState(null); setFnId(null) }
  return { venues, venue: shown, nearVenue, locating, status, fns, picked, setVenue, clearVenue, setFnId }
}

export type PickedState = ReturnType<typeof usePickedFunction>
