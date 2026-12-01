// Tests for the date helpers.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { istToday, shiftDay, rangeDates, istDayOf, relativeDay, businessDayOf, businessToday, businessDayStart, businessDayEnd } from './dates'

describe('dates (IST)', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('istToday uses India time, not UTC', () => {

    vi.setSystemTime(new Date('2026-11-17T20:00:00Z'))
    expect(istToday()).toBe('2026-11-18')

    vi.setSystemTime(new Date('2026-11-17T18:29:00Z'))
    expect(istToday()).toBe('2026-11-17')
  })

  it('shiftDay crosses month and year boundaries', () => {
    expect(shiftDay('2026-11-30', 1)).toBe('2026-12-01')
    expect(shiftDay('2027-01-01', -1)).toBe('2026-12-31')
    expect(shiftDay('2028-02-28', 1)).toBe('2028-02-29')
  })

  it('rangeDates presets', () => {
    vi.setSystemTime(new Date('2026-11-17T06:00:00Z'))
    expect(rangeDates('today')).toEqual({ from: '2026-11-17', to: '2026-11-17' })
    expect(rangeDates('yesterday')).toEqual({ from: '2026-11-16', to: '2026-11-16' })
    expect(rangeDates('7d')).toEqual({ from: '2026-11-11', to: '2026-11-17' })
    expect(rangeDates('30d')).toEqual({ from: '2026-10-19', to: '2026-11-17' })
  })

  it('business day start/end strings', () => {
    expect(businessDayStart('2026-11-17')).toBe('2026-11-17T06:00:00+05:30')
    expect(businessDayEnd('2026-11-17')).toBe('2026-11-18T00:29:59.999Z')
  })

  it('istDayOf converts a UTC timestamp to its IST day', () => {
    expect(istDayOf('2026-11-16T19:00:00Z')).toBe('2026-11-17')
    expect(istDayOf('2026-11-16T18:00:00Z')).toBe('2026-11-16')
  })

  it('relativeDay', () => {
    vi.setSystemTime(new Date('2026-11-17T06:00:00Z'))
    expect(relativeDay('2026-11-17')).toBe('Today')
    expect(relativeDay('2026-11-16')).toBe('Yesterday')
    expect(relativeDay('2026-11-15')).toBeNull()
  })

  const boundaries: [string, string][] = [
    ['2026-11-17T18:29:00Z', '2026-11-17'],
    ['2026-11-17T18:30:00Z', '2026-11-17'],
    ['2026-11-18T00:29:00Z', '2026-11-17'],
    ['2026-11-18T00:30:00Z', '2026-11-18'],
    ['2026-12-31T23:00:00Z', '2026-12-31'],
  ]

  it('businessDayOf: recordings before 06:00 IST belong to the previous day', () => {
    for (const [ts, day] of boundaries) expect(businessDayOf(ts)).toBe(day)
  })

  it('businessToday follows the business day', () => {
    for (const [ts, day] of boundaries) {
      vi.setSystemTime(new Date(ts))
      expect(businessToday()).toBe(day)
    }
  })

  it('after midnight IST the presets still point at the running event day', () => {
    vi.setSystemTime(new Date('2026-11-17T19:30:00Z')) // 01:00 IST on 18 Nov
    expect(rangeDates('today')).toEqual({ from: '2026-11-17', to: '2026-11-17' })
    expect(rangeDates('yesterday')).toEqual({ from: '2026-11-16', to: '2026-11-16' })
    expect(relativeDay('2026-11-17')).toBe('Today')
    expect(istToday()).toBe('2026-11-18')
  })
})
