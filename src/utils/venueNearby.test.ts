// Tests for picking the venue from the phone location and the function closest in time.
import { describe, expect, it } from 'vitest'
import { closestByTime, distanceM, fnbVenueFor, nearestSpot } from './venueNearby'
import type { VenueSpot } from '../services/venueService'

const spot = (id: string, lat: number | null, lng: number | null, aliases: string[] = [], radius = 150): VenueSpot =>
  ({ id, venue_name: id, latitude: lat, longitude: lng, radius_m: radius, aliases })

describe('distanceM', () => {
  it('measures metres between two points', () => {
    expect(Math.round(distanceM(28.5, 77, 28.501, 77))).toBe(111)
  })
})

describe('nearestSpot', () => {
  it('picks the closest venue inside its radius and skips unset ones', () => {
    const spots = [spot('Pushpanjali', 28.5, 77), spot('Exotica', 28.5005, 77), spot('Unset', null, null)]
    expect(nearestSpot(28.50045, 77, 10, spots)?.id).toBe('Exotica')
    expect(nearestSpot(28.6, 77, 10, spots)).toBeNull()
  })
})

describe('fnbVenueFor', () => {
  it('matches the F&B venue name by name or alias', () => {
    expect(fnbVenueFor(spot('Pushpanjali', 1, 1), ['Ambria Exotica', 'Ambria Pushpanjali'])).toBe('Ambria Pushpanjali')
    expect(fnbVenueFor(spot('AR', 1, 1, ['Restro']), ['Restro-Rooftop'])).toBe('Restro-Rooftop')
    expect(fnbVenueFor(spot('Manaktala', 1, 1), ['Ambria Exotica'])).toBeNull()
  })
})

describe('closestByTime', () => {
  it('picks the function nearest now, across midnight too', () => {
    const fns = [{ time: '12:30' }, { time: '19:00' }, { time: '00:30' }]
    expect(closestByTime(fns, 18 * 60)?.time).toBe('19:00')
    expect(closestByTime(fns, 23 * 60 + 40)?.time).toBe('00:30')
  })
})
