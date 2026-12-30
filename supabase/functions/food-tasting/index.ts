// Food tasting: reads one day's functions and menus from the F&B app (read only) and turns a spoken review into dish ratings, for Admin and POC.
import { createClient } from 'jsr:@supabase/supabase-js@2'

type DenoLike = { env: { get(k: string): string | undefined }; serve(h: (r: Request) => Response | Promise<Response>): void }
const deno = (globalThis as unknown as { Deno?: DenoLike }).Deno
const denoEnv = (k: string) => deno?.env.get(k)

const SUPABASE_URL = denoEnv('SUPABASE_URL')!
const SERVICE_KEY = denoEnv('SUPABASE_SERVICE_ROLE_KEY')!
const FNB_URL = (denoEnv('FNB_FUNCTIONS_URL') ?? 'https://ozibklsaweqizzyfwqmm.supabase.co/functions/v1').replace(/\/+$/, '')
const FNB_KEY = denoEnv('FNB_ANON_KEY') ?? ''
const GEMINI_KEY = denoEnv('GEMINI_API_KEY') ?? ''
const GEMINI_MODEL = denoEnv('GEMINI_MODEL') || 'gemini-3.5-flash-lite'
const EXOTICA_SECTIONS = /chaat|halwai|indian\s*desserts?|european\s*desserts?/i

export function venueKey(name: string | null | undefined): string | null {
  const s = String(name ?? '').toLowerCase()
  if (/pushpanjali/.test(s)) return 'pushpanjali'
  if (/exotica/.test(s)) return 'exotica'
  if (/manaktala/.test(s)) return 'manaktala'
  if (/restro|restaurant|cafe/.test(s)) return 'restro'
  return null
}

export function stageFor(section: string, place: string | null, fnVenue: string | null, said: string | null): 'base' | 'venue' {
  if (said === 'base' || said === 'venue') return said
  const at = venueKey(place) ?? venueKey(fnVenue)
  return at && (EXOTICA_SECTIONS.test(section) ? 'exotica' : 'pushpanjali') === at ? 'base' : 'venue'
}

const VOICE_PROMPT = `You read a short food tasting review spoken by staff at a banquet company in India (Hindi, English or Hinglish).
You get the transcript and "dishes", the exact dish names of ONE function's menu.
Return every dish from "dishes" that the speaker judged, with:
- "dish": the EXACT name from "dishes" (staff say it a little differently, e.g. "dal" = "Dal-E-Ambria (Chef's Special)" when that is the only dal, "paneer tikka" = "Paneer Tikka Shashlik"). Skip a dish you cannot match to exactly one name. When the words said are exactly one name and also sit inside longer names, pick the exact one ("gulab jamun" = "Gulab Jamun", not "Kala Mini Gulab Jamun"). A dish said in Hindi script is the same dish ("गुलाब जामुन" = "Gulab Jamun", "दाल मखनी" = "Dal Makhani").
- "rating": "great" for praise (accha, badhiya, perfect, great, mast), "average" for so-so or just okay (theek, thik tha, theek thak, ok, okay, fine, normal, average, chalega, so so), "issue" for any problem (thanda, namak zyada, kachha, late, kam, bekar). A great or average word said with a "no" (nahi, nhi, na, not, mat), or as could-be-better (ho sakta tha, aur accha ho sakta tha, kuch khaas nahi, maza nahi aaya, not good), is "issue", never "great" or "average": "dal achi nahi thi" = issue "Not good".
- "stage": "base" when the speaker says base or base kitchen for that dish, "venue" when they say venue or site, else null.
- "place": a venue named for that dish (e.g. "Exotica", "Pushpanjali", "Restro"), else null.
- "note": for "issue" only, one short English phrase of the problem (e.g. "Too salty"), else null.
Never invent a dish or rating that was not said.
Return valid JSON only, in exactly this shape:
{"ratings":[{"dish":"...","rating":"great" or "average" or "issue","stage":"base" or "venue" or null,"place":"..." or null,"note":"..." or null}]}`

let wordsCache: { at: number; text: string } | null = null
async function ratingWordsNote(db: ReturnType<typeof createClient>): Promise<string> {
  if (wordsCache && Date.now() - wordsCache.at < 60_000) return wordsCache.text
  let text = ''
  try {
    const { data } = await db.from('tasting_words').select('rating, word')
    const rows = (data ?? []) as { rating: string; word: string }[]
    const of = (r: string) => rows.filter((x) => x.rating === r).map((x) => x.word).join(', ')
    if (rows.length) text = `\nThis company's own words: count as "great": ${of('great')}. Count as "average": ${of('average')}.${rows.some((x) => x.rating === 'issue') ? ` Count as "issue": ${of('issue')}.` : ''}`
  } catch { }
  wordsCache = { at: Date.now(), text }
  return text
}

async function voiceRatings(db: ReturnType<typeof createClient>, userId: string, transcript: string, dishes: string[]) {
  const words = await ratingWordsNote(db)
  const ask = (generationConfig: Record<string, unknown>) => fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`, {
    method: 'POST',
    headers: { 'x-goog-api-key': GEMINI_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: VOICE_PROMPT + words }] },
      contents: [{ role: 'user', parts: [{ text: JSON.stringify({ dishes, transcript }) }] }],
      generationConfig,
    }),
    signal: AbortSignal.timeout(25_000),
  })
  const started = Date.now()
  let res = await ask({ responseMimeType: 'application/json', maxOutputTokens: 2048, thinkingConfig: { thinkingLevel: 'minimal' } })
  if (res.status === 400) res = await ask({ responseMimeType: 'application/json', maxOutputTokens: 2048 })
  const body = await res.json().catch(() => ({})) as Record<string, unknown>
  await db.from('api_usage_log').insert({
    provider: 'gemini', operation: 'tasting_voice', model: GEMINI_MODEL, ok: res.status === 200, http_status: res.status,
    latency_ms: Date.now() - started, usage: body.usageMetadata ?? null, error: res.status === 200 ? null : JSON.stringify(body.error ?? res.status).slice(0, 500),
    user_id: userId,
  })
  if (res.status !== 200) throw new Error(`Gemini error ${res.status}`)
  const text = ((body.candidates as { content?: { parts?: { text?: string }[] } }[] | undefined)?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('')
  const parsed = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, '')) as { ratings?: { dish: string; rating: string; stage: string | null; place: string | null; note: string | null }[] }
  return (parsed.ratings ?? []).filter((r) => r && dishes.includes(r.dish) && ['great', 'average', 'issue'].includes(r.rating))
}

const allowedOrigins = (denoEnv('ALLOWED_ORIGINS') ?? '').split(',').map((o) => o.trim()).filter(Boolean)
function corsHeaders(origin: string | null): Record<string, string> {
  const allow = allowedOrigins.length === 0 ? '*' : (origin && allowedOrigins.includes(origin) ? origin : allowedOrigins[0])
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  }
}
const reply = (origin: string | null, status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders(origin), 'Content-Type': 'application/json' } })

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

type FnbEvent = { id: string; date: string | null; time: string | null; guest: string | null; venue: string | null; pax: number | string | null }
type FnbDetail = {
  ok: boolean; reason?: string
  event?: { type?: string | null; menu_package?: string | null; pax?: number | string | null; lms_raw?: { fiscd_session?: string; chcd_session?: string } | null }
  items?: { dish_name: string; is_addon?: boolean; ordering?: number | null }[]
  placements?: { dish_name: string; catalogue_section_id: string | null }[]
  sections?: { id: string; name: string; sort_order: number | null; parent_section_id?: string | null; sop_category_hint?: string | null }[]
  menuPackage?: { dishes?: string[] } | null
  dishSectionLinks?: { dish_name: string; section_id: string; sort_order: number | null }[]
}

export function isoDay(raw: string | null | undefined): string | null {
  const s = String(raw ?? '').trim()
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (m) return `${m[1]}-${m[2]}-${m[3]}`
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/)
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`
  return null
}

export function menuOf(d: FnbDetail): { name: string; section: string; group: string }[] {
  const secById = new Map((d.sections ?? []).map((s) => [s.id, s]))
  const placed = new Map((d.placements ?? []).map((p) => [p.dish_name, p.catalogue_section_id]))
  const linked = new Map<string, string>()
  for (const l of [...(d.dishSectionLinks ?? [])].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))) {
    if (!linked.has(l.dish_name)) linked.set(l.dish_name, l.section_id)
  }
  const items = d.items?.length
    ? [...d.items].sort((a, b) => (a.ordering ?? 0) - (b.ordering ?? 0)).map((i) => i.dish_name)
    : (d.menuPackage?.dishes ?? [])
  const seen = new Set<string>()
  const rows = items.filter((n) => n && !seen.has(n) && seen.add(n)).map((name, i) => {
    const secId = placed.get(name) ?? linked.get(name) ?? null
    const sec = secId ? secById.get(secId) : undefined
    const parent = sec?.parent_section_id ? secById.get(sec.parent_section_id) : undefined
    const group = [parent?.name, sec?.sop_category_hint, parent?.sop_category_hint].filter(Boolean).join(' ')
    return { name, section: sec?.name ?? 'Extras', group, order: sec?.sort_order ?? 9999, i }
  })
  rows.sort((a, b) => a.order - b.order || a.i - b.i)
  return rows.map(({ name, section, group }) => ({ name, section, group }))
}

async function fnb<T>(body: unknown): Promise<T> {
  const res = await fetch(`${FNB_URL}/public-fp-view`, {
    method: 'POST',
    headers: { apikey: FNB_KEY, Authorization: `Bearer ${FNB_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  })
  if (!res.ok) throw new Error(`F&B app error ${res.status}`)
  return await res.json() as T
}

let listCache: { at: number; value: Promise<{ ok: boolean; events?: FnbEvent[]; fpStatus?: { event_id: string; sent_to_kitchen: boolean }[] }> } | null = null
function fnbList() {
  if (listCache && Date.now() - listCache.at < 60_000) return listCache.value
  const value = fnb<{ ok: boolean; events?: FnbEvent[]; fpStatus?: { event_id: string; sent_to_kitchen: boolean }[] }>({ action: 'list' })
  listCache = { at: Date.now(), value }
  value.catch(() => { listCache = null })
  return value
}

const detailCache = new Map<string, { at: number; value: Promise<FnbDetail> }>()
function fnbDetail(id: string) {
  const hit = detailCache.get(id)
  if (hit && Date.now() - hit.at < 120_000) return hit.value
  if (detailCache.size > 300) detailCache.clear()
  const value = fnb<FnbDetail>({ action: 'detail', event_id: id })
  detailCache.set(id, { at: Date.now(), value })
  value.then((d) => { if (!d.ok) detailCache.delete(id) }, () => detailCache.delete(id))
  return value
}

deno?.serve(async (req: Request) => {
  const origin = req.headers.get('origin')
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders(origin) })
  if (req.method !== 'POST') return reply(origin, 405, { error: 'Method not allowed' })

  if (!FNB_KEY) return reply(origin, 503, { error: 'The F&B app is not connected yet (FNB_ANON_KEY secret is missing).', code: 'not_configured' })
  let body: Record<string, unknown> = {}
  try { body = await req.json() } catch { return reply(origin, 400, { error: 'Invalid request.' }) }
  const early = body.action === 'day' ? fnbList() : null
  early?.catch(() => { })

  const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } })
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '')
  const { data: caller } = await db.auth.getUser(token)
  if (!caller?.user) return reply(origin, 401, { error: 'Please sign in again.' })
  const { data: me } = await db.from('app_users').select('id, roles, is_active').eq('id', caller.user.id).maybeSingle()
  if (!me?.is_active) return reply(origin, 403, { error: 'Your account is not active.' })

  try {
    if (body.action === 'day') {
      const date = String(body.date ?? '')
      if (!DATE_RE.test(date)) return reply(origin, 400, { error: 'Invalid date.' })
      const list = await (early ?? fnbList())
      if (!list.ok) throw new Error('F&B app did not return the functions.')
      const ready = new Set((list.fpStatus ?? []).filter((f) => f.sent_to_kitchen).map((f) => f.event_id))
      const day = (list.events ?? []).filter((e) => isoDay(e.date) === date).slice(0, 60)
      const functions = await Promise.all(day.map(async (e) => {
        const base = { id: e.id, date, time: e.time, guest: e.guest, venue: e.venue || 'Venue not set', pax: e.pax }
        if (!ready.has(e.id)) return { ...base, type: null, menu_name: null, shift: null, fp_ready: false, dishes: [] }
        try {
          const d = await fnbDetail(e.id)
          if (!d.ok) return { ...base, type: null, menu_name: null, shift: null, fp_ready: false, dishes: [] }
          return {
            ...base, pax: d.event?.pax ?? e.pax, type: d.event?.type ?? null, menu_name: d.event?.menu_package ?? null,
            shift: d.event?.lms_raw?.fiscd_session ?? d.event?.lms_raw?.chcd_session ?? null, fp_ready: true, dishes: menuOf(d),
          }
        } catch {
          return { ...base, type: null, menu_name: null, shift: null, fp_ready: false, dishes: [], error: true }
        }
      }))
      functions.sort((a, b) => String(a.venue).localeCompare(String(b.venue)) || String(a.time ?? '').localeCompare(String(b.time ?? '')))
      return reply(origin, 200, { date, functions })
    }
    if (body.action === 'voice') {
      if (!GEMINI_KEY) return reply(origin, 503, { error: 'The AI is not set up (GEMINI_API_KEY secret is missing).' })
      const transcript = String(body.transcript ?? '').trim().slice(0, 4000)
      const fnVenue = String(body.venue ?? '')
      const dishes = (Array.isArray(body.dishes) ? body.dishes : []).slice(0, 300)
        .map((d) => ({ name: String((d as { name?: unknown }).name ?? ''), section: `${String((d as { section?: unknown }).section ?? '')} ${String((d as { group?: unknown }).group ?? '')}` }))
        .filter((d) => d.name)
      if (!transcript || !dishes.length) return reply(origin, 400, { error: 'Nothing to read.' })
      const section = new Map(dishes.map((d) => [d.name, d.section]))
      try {
        const found = await voiceRatings(db, me.id, transcript, dishes.map((d) => d.name))
        return reply(origin, 200, {
          ratings: found.map((r) => ({
            dish: r.dish, rating: r.rating, stage: stageFor(section.get(r.dish) ?? '', r.place, fnVenue, r.stage),
            note: r.rating === 'issue' ? String(r.note ?? '').trim().slice(0, 300) || null : null,
          })),
        })
      } catch (e) {
        console.error('tasting voice failed', (e as Error).message)
        return reply(origin, 502, { error: 'The AI could not read the review. Try again.' })
      }
    }
    return reply(origin, 400, { error: 'Unknown action.' })
  } catch (e) {
    console.error('food-tasting failed', (e as Error).message)
    return reply(origin, 502, { error: 'Could not reach the F&B app. Try again in a minute.', retryable: true })
  }
})
