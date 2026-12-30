// Reads and edits venues and their other names.
import { supabase } from '../lib/supabase'
import type { CalendarCategory, Venue } from '../types/events'

export async function listVenues(includeInactive = false): Promise<Venue[]> {
  let q = supabase.from('venues')
    .select('id, venue_name, calendar_venue_id, sub_venues, is_active, sort_order, aliases:venue_aliases(id, venue_id, alias, alias_normalized)')
    .order('sort_order').order('venue_name')
  if (!includeInactive) q = q.eq('is_active', true)
  const { data, error } = await q
  if (error) throw new Error('Could not load venues. ' + error.message)
  return (data ?? []) as Venue[]
}

export async function saveVenue(v: { id?: string; venue_name: string; calendar_venue_id: string | null; sub_venues: string[]; is_active: boolean }): Promise<string> {
  const row = { venue_name: v.venue_name.trim(), calendar_venue_id: v.calendar_venue_id || null, sub_venues: v.sub_venues, is_active: v.is_active }
  const { data, error } = v.id
    ? await supabase.from('venues').update(row).eq('id', v.id).select('id').single()
    : await supabase.from('venues').insert(row).select('id').single()
  if (error) {
    if (error.code === '23505') throw new Error('A venue with this name or calendar link already exists.')
    throw new Error('Could not save venue. ' + error.message)
  }
  return data.id as string
}

export async function addAlias(venueId: string, alias: string): Promise<void> {
  const clean = alias.trim().replace(/\s+/g, ' ')
  if (!clean) return
  const { error } = await supabase.from('venue_aliases').insert({ venue_id: venueId, alias: clean })
  if (error && error.code !== '23505') throw new Error('Could not add alias. ' + error.message)
}

export async function removeAlias(aliasId: string): Promise<void> {
  const { error } = await supabase.from('venue_aliases').delete().eq('id', aliasId)
  if (error) throw new Error('Could not remove alias. ' + error.message)
}

const UNSAFE_SHORT_CODES = new Set(['ac', 'am', 'pm', 'tv', 'ok', 'no', 'hi', 'ws'])

export function defaultAliases(c: CalendarCategory): string[] {
  const out = new Set<string>([c.name])
  if (c.short_code && c.short_code.length <= 6 && !UNSAFE_SHORT_CODES.has(c.short_code.toLowerCase())) out.add(c.short_code)
  const stripped = c.name.replace(/^ambria\s+/i, '').trim()

  const everyday = ['events', 'event', 'decor', 'design', 'services', 'cuisine', 'tender', 'villa', 'wedding services']
  if (stripped && stripped.toLowerCase() !== c.name.toLowerCase() && !everyday.includes(stripped.toLowerCase())) out.add(stripped)
  return [...out]
}

export async function importFromCalendar(categories: CalendarCategory[]): Promise<{ created: number; updated: number }> {
  const existing = await listVenues(true)
  let created = 0
  let updated = 0
  for (const [i, c] of categories.entries()) {
    const subs = (c.sub_venues ?? []).filter((s) => s && !/^full venue$/i.test(s))

    const match = existing.find((v) => v.calendar_venue_id === c.venue_id)
      ?? existing.find((v) => !v.calendar_venue_id && v.venue_name.trim().toLowerCase() === c.name.trim().toLowerCase())
    if (match) {
      const { error } = await supabase.from('venues').update({ sub_venues: subs, calendar_venue_id: c.venue_id }).eq('id', match.id)
      if (error) throw new Error(`Could not update ${c.name}. ${error.message}`)
      updated++
      if (!match.calendar_venue_id) for (const a of defaultAliases(c)) await addAlias(match.id, a)
    } else {
      const { data, error } = await supabase.from('venues')
        .insert({ venue_name: c.name, calendar_venue_id: c.venue_id, sub_venues: subs, sort_order: i })
        .select('id').single()
      if (error) throw new Error(`Could not create ${c.name}. ${error.message}`)
      created++
      for (const a of defaultAliases(c)) await addAlias(data.id, a)
    }
  }
  return { created, updated }
}

export interface VenueSpot { id: string; venue_name: string; latitude: number | null; longitude: number | null; radius_m: number; aliases: string[] }

export async function listVenueSpots(): Promise<VenueSpot[]> {
  const { data, error } = await supabase.from('venues')
    .select('id, venue_name, latitude, longitude, radius_m, aliases:venue_aliases(alias)').eq('is_active', true)
  if (error) return []
  return (data ?? []).map((v) => ({
    id: v.id as string, venue_name: v.venue_name as string, latitude: v.latitude as number | null, longitude: v.longitude as number | null,
    radius_m: (v.radius_m as number | null) ?? 150, aliases: ((v.aliases as { alias: string }[] | null) ?? []).map((a) => a.alias),
  }))
}

export function parseCoords(text: string): { lat: number; lng: number } | null {
  const dms = [...text.matchAll(/(\d{1,3})\s*°\s*(\d{1,2})\s*['′]\s*(\d{1,2}(?:\.\d+)?)\s*(?:["″]|'')?\s*([NSEW])/gi)]
  if (dms.length === 2) {
    const deg = (x: RegExpMatchArray) => (Number(x[1]) + Number(x[2]) / 60 + Number(x[3]) / 3600) * (/[SW]/i.test(x[4]) ? -1 : 1)
    const ns = dms.find((x) => /[NS]/i.test(x[4]))
    const ew = dms.find((x) => /[EW]/i.test(x[4]))
    if (ns && ew) return { lat: Math.round(deg(ns) * 1e6) / 1e6, lng: Math.round(deg(ew) * 1e6) / 1e6 }
  }
  const m = text.match(/(-?\d{1,2}(?:\.\d+)?)\s*°?\s*([NS])?\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)\s*°?\s*([EW])?/i)
  if (!m) return null
  const lat = Number(m[1]) * (/s/i.test(m[2] ?? '') ? -1 : 1)
  const lng = Number(m[3]) * (/w/i.test(m[4] ?? '') ? -1 : 1)
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null
}

export async function saveVenueSpot(id: string, spot: { lat: number; lng: number } | null, radius: number): Promise<void> {
  const { data, error } = await supabase.from('venues')
    .update({ latitude: spot?.lat ?? null, longitude: spot?.lng ?? null, radius_m: Math.round(Math.min(5000, Math.max(20, radius))) }).eq('id', id).select('id')
  if (error) throw new Error(/latitude|radius_m/.test(error.message) ? 'Run migration 46 first to save venue locations.' : 'Could not save the location. ' + error.message)
  if (!data?.length) throw new Error('Not saved. Only an admin can change a venue location.')
}
