// Server function that turns a submitted recording into separate issues with summaries, and sends the notifications.
import { createClient } from 'jsr:@supabase/supabase-js@2'
import webpush from 'npm:web-push@3.6.7'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const GEMINI_KEY = Deno.env.get('GEMINI_API_KEY') ?? ''
const GEMINI_MODEL = Deno.env.get('GEMINI_MODEL') || 'gemini-3.5-flash-lite'

const GEMINI_FALLBACK_MODEL = Deno.env.get('GEMINI_FALLBACK_MODEL') || ''
const geminiUrl = (model: string) => `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`
const GEMINI_TIMEOUT_MS = 25_000
const MAX_ATTEMPTS = 12
const MAX_ISSUES = 10
// Events run until 4-5am: recordings 00:00-05:59 IST belong to the previous day. Mirrors src/utils/dates.ts and business_day() in SQL.
const BUSINESS_DAY_CUTOFF_HOURS = 6
const businessDayOf = (ts: string) => new Date(Date.parse(ts) + (5.5 - BUSINESS_DAY_CUTOFF_HOURS) * 3600_000).toISOString().slice(0, 10)
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CRON_SECRET = Deno.env.get('CRON_SECRET') ?? ''

const VAPID_PUBLIC = Deno.env.get('VAPID_PUBLIC_KEY') ?? ''
const VAPID_PRIVATE = Deno.env.get('VAPID_PRIVATE_KEY') ?? ''

function cleanSubject(raw: string): string {
  let s = raw.trim().replace(/^["'<]+|["'>]+$/g, '')
  if (!/^https:\/\//i.test(s)) {
    s = s.replace(/^mail\s*to\s*:?\s*/i, '').replace(/\s+/g, '')
    if (/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(s)) s = 'mailto:' + s
  }
  const okMail = /^mailto:[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(s) && !/\.local$/i.test(s)
  const okUrl = /^https:\/\/[^\s]+$/i.test(s)
  return okMail || okUrl ? s : SUPABASE_URL
}
const VAPID_SUBJECT = cleanSubject(Deno.env.get('VAPID_SUBJECT') ?? '')
const PUSH_READY = Boolean(VAPID_PUBLIC && VAPID_PRIVATE)

const WHAPI_TOKEN = Deno.env.get('WHAPI_API_TOKEN') ?? ''
const APP_URL = (Deno.env.get('APP_URL') ?? '').replace(/\/?$/, '/')
if (PUSH_READY) webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC, VAPID_PRIVATE)
const CRON_RETRIES_PER_RUN = 20
const CALENDAR_DOWN = 'The Event Calendar could not be reached.'
const CRON_TIME_BUDGET_MS = 90_000

const allowedOrigins = (Deno.env.get('ALLOWED_ORIGINS') ?? '')
  .split(',').map((o) => o.trim()).filter(Boolean)

function corsHeaders(origin: string | null): Record<string, string> {
  const allow = allowedOrigins.length === 0
    ? '*'
    : (origin && allowedOrigins.includes(origin) ? origin : allowedOrigins[0])
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  }
}
const cleanReason = (v: unknown): string | null => {
  const cp = Array.from(String(v ?? '').replace(/\s+/g, ' ').trim()).slice(0, 500)
  return cp.length >= 3 ? cp.join('') : null
}

function reply(origin: string | null, status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders(origin), 'Content-Type': 'application/json' } })
}

type Db = ReturnType<typeof createClient>

// --- BEGIN mirror of src/utils/transcriptFix.ts ---
export interface FixToken { s: string; k: string; start: number; end: number }
export interface DiffPart { op: 'eq' | 'del' | 'ins'; text: string }
export interface Suggestion { from: string; to: string; before: string; after: string }
export interface FixRule { id: number | string; from: string; to: string; scope: 'food' | 'always' }
export interface AppliedFix { id: number | string; from: string; to: string; count: number }
export interface EditIssueLite { category: string; item?: string | null; summary?: string | null }
export interface EditNotice { kind: 'none' | 'new' | 'changed'; title: string; body: string }

const FIX_WORD = /[\p{L}\p{M}\p{N}‌‍]+/gu
const fixKey = (t: string) => t.normalize('NFKC').replace(/[‌‍]/g, '').toLowerCase()

function fixTokens(text: string): FixToken[] {
  const out: FixToken[] = []
  for (const m of text.normalize('NFC').matchAll(FIX_WORD)) {
    out.push({ s: m[0], k: fixKey(m[0]), start: m.index!, end: m.index! + m[0].length })
  }
  return out
}

interface FixSeg { eq: boolean; a: FixToken[]; b: FixToken[]; aStart: number; bStart: number }

function fixSegments(at: FixToken[], bt: FixToken[]): FixSeg[] {
  const n = at.length, m = bt.length
  const same = n === m && at.every((t, i) => t.k === bt[i].k)
  if (same) return n ? [{ eq: true, a: at, b: bt, aStart: 0, bStart: 0 }] : []
  if (n > 800 || m > 800) return [{ eq: false, a: at, b: bt, aStart: 0, bStart: 0 }]
  const w = m + 1
  const dp = new Uint16Array((n + 1) * w)
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * w + j] = at[i].k === bt[j].k ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1])
    }
  }
  const segs: FixSeg[] = []
  let i = 0, j = 0
  let cur: FixSeg | null = null
  const open = (eq: boolean) => {
    if (!cur || cur.eq !== eq) { cur = { eq, a: [], b: [], aStart: i, bStart: j }; segs.push(cur) }
    return cur
  }
  while (i < n || j < m) {
    if (i < n && j < m && at[i].k === bt[j].k) {
      const c = open(true); c.a.push(at[i]); c.b.push(bt[j]); i++; j++
    } else if (i < n && (j >= m || dp[(i + 1) * w + j] >= dp[i * w + j + 1])) {
      open(false).a.push(at[i]); i++
    } else {
      open(false).b.push(bt[j]); j++
    }
  }
  return segs
}

export function wordDiff(a: string, b: string): DiffPart[] {
  const out: DiffPart[] = []
  for (const g of fixSegments(fixTokens(a), fixTokens(b))) {
    if (g.eq) out.push({ op: 'eq', text: g.a.map((t) => t.s).join(' ') })
    else {
      if (g.a.length) out.push({ op: 'del', text: g.a.map((t) => t.s).join(' ') })
      if (g.b.length) out.push({ op: 'ins', text: g.b.map((t) => t.s).join(' ') })
    }
  }
  return out
}

const FIX_STOP = new Set(['hai', 'tha', 'the', 'a', 'and', 'ka', 'ki', 'ke', 'ko', 'se', 'mein', 'है', 'था', 'का', 'की', 'के', 'को', 'से', 'में'])
const fixDigits = (ts: FixToken[]) => ts.every((t) => /^\p{N}+$/u.test(t.k))

export function suggestCorrections(oldText: string, newText: string): Suggestion[] {
  const at = fixTokens(oldText), bt = fixTokens(newText)
  const segs = fixSegments(at, bt)
  const changed = segs.reduce((n, g) => n + (g.eq ? 0 : g.a.length), 0)
  if (at.length > 6 && changed > at.length / 2) return []
  const out: Suggestion[] = []
  const seen = new Set<string>()
  const ctx = (ts: FixToken[], from: number, to: number) => ts.slice(Math.max(0, from - 5), to + 5).map((t) => t.s).join(' ')
  for (const g of segs) {
    if (g.eq || g.a.length < 1 || g.a.length > 3 || g.b.length < 1 || g.b.length > 3) continue
    const from = g.a.map((t) => t.k).join(' ')
    const to = g.b.map((t) => t.s).join(' ')
    const toKey = g.b.map((t) => t.k).join(' ')
    if (from === toKey) continue
    if (fixDigits(g.a) || fixDigits(g.b)) continue
    if (g.a.some((t) => Array.from(t.k).length < 2)) continue
    if (from.length > 60 || to.length > 60) continue
    if (g.a.every((t) => FIX_STOP.has(t.k)) && g.b.every((t) => FIX_STOP.has(t.k))) continue
    const id = from + '|' + toKey
    if (seen.has(id)) continue
    seen.add(id)
    out.push({ from, to, before: ctx(at, g.aStart, g.aStart + g.a.length), after: ctx(bt, g.bStart, g.bStart + g.b.length) })
    if (out.length >= 5) break
  }
  return out
}

export const FOOD_WORDS: ReadonlySet<string> = new Set(['food', 'khana', 'khaana', 'खाना', 'dish', 'dishes', 'starter', 'starters', 'snack', 'snacks',
  'counter', 'live', 'buffet', 'menu', 'plate', 'platter', 'chutney', 'sauce', 'salad', 'dessert', 'sweet', 'taste', 'swad', 'स्वाद', 'namak', 'नमक',
  'mirch', 'मिर्च', 'spicy', 'salty', 'oily', 'thanda', 'ठंडा', 'garam', 'गरम', 'kaccha', 'कच्चा', 'baasi', 'बासी', 'stale', 'bland', 'raw',
  'served', 'serve', 'refill', 'refilled', 'khatam', 'ख़त्म', 'खत्म'].map(fixKey))

export function applyCorrections(text: string, rules: FixRule[], extraFood?: Set<string>): { text: string; applied: AppliedFix[] } {
  if (!rules.length || !text) return { text, applied: [] }
  const byFirst = new Map<string, { rule: FixRule; keys: string[] }[]>()
  for (const rule of rules) {
    const keys = fixTokens(rule.from).map((t) => t.k)
    if (!keys.length || !rule.to) continue
    const list = byFirst.get(keys[0]) ?? []
    list.push({ rule, keys })
    byFirst.set(keys[0], list)
  }
  for (const list of byFirst.values()) list.sort((x, y) => y.keys.length - x.keys.length)
  const base = text.normalize('NFC')
  const toks = fixTokens(base)
  const isFood = (k: string) => FOOD_WORDS.has(k) || Boolean(extraFood?.has(k))
  const counts = new Map<string, AppliedFix>()
  let out = ''
  let pos = 0
  let i = 0
  while (i < toks.length) {
    const cands = byFirst.get(toks[i].k)
    let hit: { rule: FixRule; keys: string[] } | null = null
    for (const c of cands ?? []) {
      if (i + c.keys.length > toks.length || !c.keys.every((k, n) => toks[i + n].k === k)) continue
      if (c.rule.scope === 'food') {
        let near = false
        for (let n = Math.max(0, i - 8); n < Math.min(toks.length, i + c.keys.length + 8) && !near; n++) {
          if (n >= i && n < i + c.keys.length) continue
          if (isFood(toks[n].k)) near = true
        }
        if (!near) continue
      }
      hit = c
      break
    }
    if (!hit) { i++; continue }
    const start = toks[i].start, end = toks[i + hit.keys.length - 1].end
    const span = base.slice(start, end)
    let rep = hit.rule.to
    if (span !== span.toLowerCase() && span === span.toUpperCase()) rep = rep.toUpperCase()
    else if (span.charAt(0) !== span.charAt(0).toLowerCase()) rep = rep.charAt(0).toUpperCase() + rep.slice(1)
    out += base.slice(pos, start) + rep
    pos = end
    const id = String(hit.rule.id)
    const prev = counts.get(id)
    if (prev) prev.count++
    else counts.set(id, { id: hit.rule.id, from: hit.rule.from, to: hit.rule.to, count: 1 })
    i += hit.keys.length
  }
  if (!counts.size) return { text, applied: [] }
  return { text: out + base.slice(pos), applied: [...counts.values()] }
}

const issueLabel = (x: EditIssueLite) => (x.item ? `${x.category}: ${x.item}` : x.category)
const issueKey = (x: EditIssueLite) => `${x.category}|${x.item ?? ''}`.toLowerCase()

export function editNotice(oldIssues: EditIssueLite[], newIssues: EditIssueLite[]): EditNotice {
  const none: EditNotice = { kind: 'none', title: '', body: '' }
  if (!newIssues.length) return none
  const oldKeys = new Set(oldIssues.map(issueKey))
  const fresh = newIssues.map((x, i) => ({ x, i })).filter(({ x }) => !oldKeys.has(issueKey(x)))
  if (oldIssues.length && !fresh.length) return none
  const list = oldIssues.length ? fresh : newIssues.map((x, i) => ({ x, i }))
  const first = list[0]
  const was = oldIssues[first.i]
  const body = `${issueLabel(first.x)}: ${(first.x.summary ?? '').slice(0, 120)}`
    + (was && issueKey(was) !== issueKey(first.x) ? ` (was ${issueLabel(was)})` : '')
    + (list.length > 1 ? ` (+${list.length - 1} more)` : '')
  if (!oldIssues.length) {
    return { kind: 'new', title: list.length === 1 ? 'New issue' : `${list.length} new issues`, body }
  }
  return { kind: 'changed', title: list.length === 1 ? 'Issue corrected' : `${list.length} issues corrected`, body }
}
// --- END mirror ---

const SYSTEM_PROMPT = `You are an event operations issue extraction and summarization assistant for a banquet and events company in India.
You receive a complaint transcript recorded by staff. It may be Hindi, English or Hinglish (Hindi words in Devanagari, English words in Latin).
The company is called "Ambria" (venues like "Ambria Pushpanjali"). Speech-to-text often mishears it as "Embrya", "Embria", "Ambriya",
"एम्ब्रिया" or "अम्ब्रिया": always write it as "Ambria" in English fields.

Your task: find the operational issues in the transcript and return them as JSON.

Rules:
- Keep the whole complaint as ONE entry by default. Do NOT split it by department, by cause, or into problem and follow-up
  (e.g. "dustbins bhare rehte hain, service ne handle nahi kiya, baar-baar push karna padta hai" = ONE entry).
- Split ONLY when the recording names two or more DIFFERENT dishes or drinks: then one entry per dish or drink,
  each with that dish as "item" (e.g. "dal thandi thi aur paneer mein namak zyada tha" = two entries, "Dal Makhani" and "Paneer").
  This also applies when several dishes share ONE problem in one sentence: give every dish its own entry with the same problem
  (e.g. "spanakopita aur cheese balls dono late aaye" = two entries, "Spanakopita" and "Cheese Balls"). Never leave out a dish that was named.
- The SAME dish with several problems stays ONE entry that mentions all of them
  (e.g. "dal makhani thandi thi aur namak zyada tha" = one entry, item "Dal Makhani").
- Problems at DIFFERENT venues are separate entries.
- When there is one entry, pick the department of the main problem; the "summary" can mention the rest.
- Never invent or assume details that are not in the transcript. If something (like location) is not said, use null.
- "category" MUST be exactly one of the category names provided. If none fits, use the "catch_all" department.
- Anything about a DRINK (tea, coffee, mocktail, juice, water, soft drink, ice, bar), including its taste, smell,
  temperature, quality or something found in it, goes to "Beverage" when it is in the list, otherwise "F&B Service"; never "Kitchen".
  "Kitchen" is only for food.
- Anything about FRUITS (fruit counter, fruit setup or display, cut fruits, imported or Indian fruits), including how the setup looks,
  quality, freshness or quantity, goes to "Fruits", never "Decor" or "Kitchen".
- Food production and handling goes to "Kitchen": too much or too little food sent or made, wrong quantity, food stored back,
  freezer or cold storage, leftovers and wastage, late food from the kitchen, even when no dish is named.
- "description": one short, factual English sentence describing the problem.
- "item": the MAIN thing the problem is about: the dish, drink, object, service or area. This is the most
  important field, so fill it whenever anything is named.
    • Use the MOST SPECIFIC thing said: "dal makhani thandi thi" → "Dal Makhani" (not "Food");
      "paneer tikka mein namak" → "Paneer Tikka"; "welcome drink" → "Welcome Drink".
    • Write it as a short name of 1-4 words in Title Case, in English or Roman-script Hindi for dish names
      ("Gulab Jamun", "Chole Bhature", "Mocktail", "AC", "Washroom", "Sound System", "Valet Parking", "Waiter Service").
    • Translate plain Hindi words: khana → "Food", paani → "Water", pankha → "Fan", bijli/light → "Power" or "Lights",
      kursi → "Chairs", plate → "Plates", gaadi → "Parking".
    • Only the thing, never the problem: "Cold Dal" ✗ → "Dal Makhani"; "Dirty Washroom" ✗ → "Washroom".
    • If only a general thing is said ("khana acha nahi tha"), use the general word ("Food"). null ONLY if no thing at all is identifiable.
- "menu_dishes_mentioned" lists dishes from OUR MENU that were said (staff may say them a little differently, e.g. "gold coin" = "Golden Coin").
  These are FOOD or DRINKS, never venues, halls, people or objects. Use the menu name as "item", and use "Kitchen" for food
  or "Beverage" (else "F&B Service") for drinks (sections like Mocktails, Shakes, Juices, Aerated Drinks, Tea, Coffee), or "Fruits" for fruits (section Fruit Counter),
  unless the problem is clearly about something else.
- "menu" lists our dish names. Speech-to-text often mishears food words as sound-alike ordinary words (tips for dips, source for sauce, stater for starter).
  When such a word is used while talking about food, counters, taste, quantity or refills and it sounds like a dish in "menu" or a "meant" word in "known_mishearings",
  treat it as that food: use the food name as "item" and "Kitchen" (or "Beverage", else "F&B Service", for drinks). Do NOT do this when the sentence is clearly about people,
  service or money (e.g. "waiter ne tips maangi" is service). Keep "original_text" the exact transcript words.
- "venue_mentioned": the venue name exactly as said for THIS problem (e.g. "Pushpanjali", "AM", "Manaktala"), else null. Never a dish name. Keep the whole phrase: "Ambria restaurant" stays "Ambria restaurant", never just "Ambria".
- "location": the specific place mentioned (e.g. "Banquet Hall", "Washroom", "Amber Lawn"), else null.
- "original_text": the exact words from the transcript that describe this issue (copy, do not translate).
- "food_safety": true ONLY when the problem is about food or drink being unsafe or unfit to eat: something found in it
  (hair, insect, glass, stone, plastic), stale, spoiled, smelly or undercooked food, fungus, or people falling ill
  (vomiting, food poisoning, allergy). false for everything else, including venue or hall names that contain such words
  ("Glass House" is a venue, not glass in food), broken glassware or decor, washroom or room smells, AC, service and delays.
- "summary": concise professional English for the person who must fix it, naming the item. Maximum two lines (about 30 words). Keep important venue, location, department and event context that was said. No assumptions.
- Text like [guest] or [phone] is a placeholder for removed private data; keep it as is if needed.
- If the transcript contains no operational issue at all, return an empty "issues" list.
- Praise is NOT an issue (e.g. "chhole bahut achhe the", "service was great"). Put each praise in "compliments" instead:
  "item" (what was praised, Title Case, or null), "venue_mentioned" (or null), "original_text" (exact words) and
  "summary" (one short English sentence, e.g. "Guests liked the Chole."). Return an empty "compliments" list if there is none.
Return valid JSON only, in exactly this shape:
{"issues":[{"category":"<one of the names>","item":"..." or null,"venue_mentioned":"..." or null,"description":"...","location":"..." or null,"original_text":"...","food_safety":true or false,"summary":"..."}],
 "compliments":[{"item":"..." or null,"venue_mentioned":"..." or null,"original_text":"...","summary":"..."}]}`

function issueSchema(categoryNames: string[]) {
  return {
    type: 'object',
    properties: {
      issues: {
        type: 'array',
        maxItems: MAX_ISSUES,
        items: {
          type: 'object',
          properties: {
            category: { type: 'string', enum: categoryNames },
            item: { type: ['string', 'null'] },
            venue_mentioned: { type: ['string', 'null'] },
            description: { type: 'string' },
            location: { type: ['string', 'null'] },
            original_text: { type: 'string' },
            food_safety: { type: 'boolean' },
            summary: { type: 'string' },
          },
          required: ['category', 'item', 'venue_mentioned', 'description', 'location', 'original_text', 'food_safety', 'summary'],
        },
      },
      compliments: {
        type: 'array',
        maxItems: MAX_ISSUES,
        items: {
          type: 'object',
          properties: {
            item: { type: ['string', 'null'] },
            venue_mentioned: { type: ['string', 'null'] },
            original_text: { type: 'string' },
            summary: { type: 'string' },
          },
          required: ['item', 'venue_mentioned', 'original_text', 'summary'],
        },
      },
    },
    required: ['issues', 'compliments'],
  }
}

interface ExtractedIssue {
  category: string; item: string | null; venue_mentioned: string | null
  description: string; location: string | null; original_text: string; summary: string; food_safety: boolean
}

class AiError extends Error { retryable: boolean; constructor(m: string, r: boolean) { super(m); this.retryable = r } }

async function callGemini(db: Db, payload: string, categoryNames: string[], submissionId: string, userId: string | null, model: string = GEMINI_MODEL): Promise<{ issues: ExtractedIssue[]; compliments: Compliment[]; usage: unknown; model: string }> {
  const base = {
    systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
    contents: [{ role: 'user', parts: [{ text: payload }] }],
  }
  const configs: Record<string, unknown>[] = [
    { responseMimeType: 'application/json', responseJsonSchema: issueSchema(categoryNames), maxOutputTokens: 4096, thinkingConfig: { thinkingLevel: 'low' } },
    { responseMimeType: 'application/json', responseJsonSchema: issueSchema(categoryNames), maxOutputTokens: 4096 },
    { responseMimeType: 'application/json', maxOutputTokens: 4096 },
  ]

  let lastErr: AiError | null = null
  for (const generationConfig of configs) {
    const started = Date.now()
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), GEMINI_TIMEOUT_MS)
    let status = 0
    let body: Record<string, unknown> = {}
    let netErr: string | null = null
    try {
      const res = await fetch(geminiUrl(model), {
        method: 'POST',
        headers: { 'x-goog-api-key': GEMINI_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...base, generationConfig }),
        signal: ctrl.signal,
      })
      status = res.status
      body = await res.json().catch(() => ({}))
    } catch (e) {
      netErr = (e as Error).name === 'AbortError' ? 'Gemini timed out' : `Network error: ${(e as Error).message}`
    } finally {
      clearTimeout(timer)
    }

    const errMsg = (body.error as { message?: string; status?: string } | undefined)
    const usage = body.usageMetadata ?? null
    const text = ((body.candidates as { content?: { parts?: { text?: string }[] }; finishReason?: string }[] | undefined)?.[0]
      ?.content?.parts ?? []).map((p) => p.text ?? '').join('')
    const finish = (body.candidates as { finishReason?: string }[] | undefined)?.[0]?.finishReason

    inBackground(db.from('api_usage_log').insert({
      provider: 'gemini', operation: 'extract_and_summarize', model,
      ok: !netErr && status === 200 && Boolean(text), http_status: status || null, latency_ms: Date.now() - started,

      usage: { ...(usage as object ?? {}), model_version: (body.modelVersion as string) ?? null,
               finish_reason: finish ?? null, schema_mode: 'responseJsonSchema' in generationConfig, thinking_low: 'thinkingConfig' in generationConfig },
      error: netErr ?? (status !== 200 ? `${errMsg?.status ?? status}: ${errMsg?.message ?? ''}`.slice(0, 500) : null),
      submission_id: submissionId, user_id: userId,
    }).then(() => { }))

    if (netErr) throw new AiError(netErr, true)

    if (status === 400 && /responseJsonSchema|response_json_schema|thinking|Unknown name|Invalid JSON payload/i.test(errMsg?.message ?? '')) {
      lastErr = new AiError(`Gemini rejected the request: ${errMsg?.message ?? ''}`, false)
      continue
    }
    if (status === 429) throw new AiError('Gemini rate limit reached', true)
    if (status === 401 || status === 403) throw new AiError('Gemini key is invalid or not allowed for this model (check GEMINI_API_KEY / GEMINI_MODEL)', false)
    if (status === 404) throw new AiError(`Gemini model "${model}" was not found (check GEMINI_MODEL / GEMINI_FALLBACK_MODEL)`, false)
    if (status >= 500) throw new AiError(`Gemini server error ${status}`, true)
    if (status !== 200) throw new AiError(`Gemini error ${status}: ${errMsg?.message ?? ''}`, false)
    if (!text) throw new AiError(`Gemini returned no text (finish reason: ${finish ?? 'unknown'})`, finish !== 'SAFETY')

    return { issues: validateIssues(text, categoryNames), compliments: readCompliments(text), usage, model }
  }
  throw lastErr ?? new AiError('Gemini request failed', true)
}

async function callGeminiWithRetry(db: Db, payload: string, categoryNames: string[], submissionId: string, userId: string | null) {
  const waits = [2000, 5000]
  let last: unknown = null
  for (let attempt = 0; attempt <= waits.length; attempt++) {
    try { return await callGemini(db, payload, categoryNames, submissionId, userId, GEMINI_MODEL) } catch (e) {
      last = e
      if (!(e instanceof AiError) || !e.retryable || attempt === waits.length) break
      await new Promise((r) => setTimeout(r, waits[attempt] * (0.6 + Math.random() * 0.8)))
    }
  }
  if (GEMINI_FALLBACK_MODEL && GEMINI_FALLBACK_MODEL !== GEMINI_MODEL && last instanceof AiError && last.retryable) {
    return await callGemini(db, payload, categoryNames, submissionId, userId, GEMINI_FALLBACK_MODEL)
  }
  throw last
}

const BRAND_RE = /\b[ae]mb(?:e)?r[iy]{1,2}a\b|एम्ब्रिया|अम्ब्रिया|एंब्रिया|अंब्रिया/gi
const fixBrand = (t: string) => t.replace(BRAND_RE, 'Ambria')

interface Compliment { item: string | null; venue_mentioned: string | null; original_text: string; summary: string }

function readCompliments(text: string): Compliment[] {
  try {
    const list = (JSON.parse(text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '')) as { compliments?: unknown }).compliments
    if (!Array.isArray(list)) return []
    const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
    return list.slice(0, MAX_ISSUES).map((raw) => {
      const r = raw as Record<string, unknown>
      return {
        item: tidyItem(str(r.item)),
        venue_mentioned: fixBrand(str(r.venue_mentioned)).slice(0, 80) || null,
        original_text: str(r.original_text).slice(0, 1000),
        summary: fixBrand(str(r.summary)).slice(0, 400),
      }
    }).filter((c) => c.summary)
  } catch { return [] }
}

function tidyItem(raw: string): string | null {
  const t = raw.replace(/\s+/g, ' ').replace(/^["'`]+|["'`.]+$/g, '').trim().slice(0, 60)
  if (!t || /^(null|none|n\/a|-)$/i.test(t)) return null
  return t.split(' ').map((w) => (w.length <= 3 && w === w.toUpperCase()) || /[A-Z]/.test(w.slice(1)) ? w : w.charAt(0).toUpperCase() + w.slice(1)).join(' ')
}

const catchAll = (names: string[]) => names.find((n) => n === 'Other') ?? names.find((n) => n === 'F&B Service') ?? names[0] ?? 'Other'

function validateIssues(text: string, categoryNames: string[]): ExtractedIssue[] {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '')
  let parsed: unknown
  try { parsed = JSON.parse(cleaned) } catch { throw new AiError('Gemini reply was not valid JSON', true) }
  const list = (parsed as { issues?: unknown }).issues
  if (!Array.isArray(list)) throw new AiError('Gemini reply had no "issues" list', true)
  const allowed = new Map(categoryNames.map((n) => [n.toLowerCase(), n]))
  const fallback = catchAll(categoryNames)
  return list.slice(0, MAX_ISSUES).map((raw, i) => {
    const r = raw as Record<string, unknown>
    const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
    const description = str(r.description)
    const summary = str(r.summary).slice(0, 400)
    if (!description || !summary) throw new AiError(`Issue ${i + 1} is missing a description or summary`, true)
    return {

      category: allowed.get(str(r.category).toLowerCase()) ?? fallback,
      item: tidyItem(str(r.item)),
      venue_mentioned: fixBrand(str(r.venue_mentioned)).slice(0, 80) || null,
      description: fixBrand(description).slice(0, 500),
      location: fixBrand(str(r.location)) || null,
      original_text: str(r.original_text).slice(0, 1000),
      summary: fixBrand(summary),
      food_safety: r.food_safety !== false,
    }
  })
}

const NOT_A_NAME = new Set(['and', 'the', 'mr', 'mrs', 'ms', 'miss', 'dr', 'shri', 'smt', 'ji', 'family', 'party', 'birthday', 'wedding',
  'reception', 'engagement', 'anniversary', 'function', 'event', 'golden', 'silver', 'with', 'from', 'wala', 'wale', 'group', 'team', 'ltd',
  'dal', 'veg', 'pav', 'tea', 'ice', 'hot', 'red', 'new', 'old', 'mrs'])
function redact(text: string, guestNames: (string | null | undefined)[]): string {
  let out = text.replace(/(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}\b/g, '[phone]')
  const tokens = new Set<string>()
  for (const g of guestNames) for (const t of (g ?? '').split(/[^A-Za-z]+/)) if (t.length >= 3 && !NOT_A_NAME.has(t.toLowerCase())) tokens.add(t)
  for (const t of tokens) out = out.replace(new RegExp(`\\b${t}\\b`, 'gi'), '[guest]')
  return out
}

async function matchEvent(transcript: string, hintDate: string | null = null, recordedAt: string | null = null): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/event-calendar`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'match', transcript, hint_date: hintDate, recorded_at: recordedAt }),
    })
    if (!res.ok) return { status: 'calendar_error', reasons: [`Event Calendar error ${res.status}`] }
    return await res.json()
  } catch (e) {
    return { status: 'calendar_error', reasons: [`Event Calendar unreachable: ${(e as Error).message}`] }
  }
}

const NON_WORD = /[^\p{L}\p{M}\p{N}]+/gu
const norm = (t: string) => t.normalize('NFKC').toLowerCase().replace(NON_WORD, ' ').trim()
const BRAND_WORDS = new Set(['ambria', 'embrya', 'embria', 'ambriya', 'andria'])
type VenueRow = { id: string; venue_name: string; aliases: { alias: string }[] }
function resolveVenue(said: string | null, venues: VenueRow[]): string | null {
  if (!said) return null
  const n = norm(said)
  if (!n) return null
  const names = (v: VenueRow) => [v.venue_name, ...v.aliases.map((a) => a.alias)].map(norm)
  const exact = venues.filter((v) => names(v).includes(n))
  if (exact.length === 1) return exact[0].id

  const specific = venues.filter((v) => names(v).some((x) => x.length >= 4 && !BRAND_WORDS.has(x) && (' ' + n + ' ').includes(' ' + x + ' ')))
  return specific.length === 1 ? specific[0].id : null
}

interface DishRow { name: string; name_hi: string | null; section: string | null }
interface DishEntry { dish: DishRow; forms: string[][] }

const WORD = /[\p{L}\p{M}\p{N}]+/gu
const dishWords = (t: string) => [...t.normalize('NFKC').toLowerCase().matchAll(WORD)].map((m) => m[0])

function dishEntries(rows: DishRow[]): DishEntry[] {
  return rows.map((dish) => {
    const forms = new Map<string, string[]>()
    for (const raw of [dish.name, dish.name_hi]) {
      if (!raw) continue
      for (const v of [raw, raw.split('(')[0]]) {
        const w = dishWords(v)
        if (w.length && w.join(' ').length >= 3) forms.set(w.join(' '), w)
      }
    }
    return { dish, forms: [...forms.values()] }
  })
}

const same = (a: string, b: string) =>
  a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)))

function findDishes(text: string, entries: DishEntry[]): { dishes: DishRow[]; stripped: string; words: Set<string> } {
  const norm = text.normalize('NFKC')
  const toks = [...norm.matchAll(WORD)].map((m) => ({ w: m[0].toLowerCase(), start: m.index!, end: m.index! + m[0].length }))
  const hits = new Map<string, DishRow>()
  const ranges: [number, number][] = []
  const matched = new Set<string>()
  for (const { dish, forms } of entries) {
    for (const f of forms) {
      if (f.length === 1) {
        if (toks.some((t) => t.w === f[0])) hits.set(dish.name, dish)
        continue
      }
      for (let i = 0; i + f.length <= toks.length; i++) {
        if (f.every((w, k) => same(w, toks[i + k].w))) {
          hits.set(dish.name, dish)
          ranges.push([toks[i].start, toks[i + f.length - 1].end])
          for (let k = 0; k < f.length; k++) matched.add(toks[i + k].w)
        }
      }
    }
  }
  ranges.sort((a, b) => a[0] - b[0])
  let stripped = ''
  let pos = 0
  for (const [s, e] of ranges) {
    if (e <= pos) continue
    stripped += norm.slice(pos, Math.max(pos, s)) + ' '
    pos = e
  }
  stripped += norm.slice(pos)
  return { dishes: [...hits.values()], stripped: stripped.replace(/\s{2,}/g, ' ').trim(), words: matched }
}

function isDishWord(said: string | null | undefined, matched: Set<string>): boolean {
  const w = dishWords(said ?? '')
  return w.length > 0 && w.every((x) => matched.has(x) || [...matched].some((d) => same(d, x)))
}

const SOUNDS_LIKE_AMBRIA = /^(?:[ae]m?b+e?r[iy]{1,2}[aeo]?|[ae]mbr[aeo]|an?dr[iy]{1,2}[ae]|एम्ब्रियो|एम्ब्रिया|अम्ब्रिया|अम्ब्रियो|एंब्रियो|एंब्रिया|अंब्रिया|अंब्रियो|एम्ब्रिओ|एंब्रिओ|एम्ब्रिय|अम्ब्रिय|एंड्रिया|अंड्रिया|एन्ड्रिया|अन्ड्रिया)$/i

let venueWordCache: { at: number; words: Set<string> } | null = null
async function loadVenueWords(db: Db): Promise<Set<string>> {
  if (venueWordCache && Date.now() - venueWordCache.at < 5 * 60_000) return venueWordCache.words
  const { data, error } = await db.from('venues').select('venue_name, aliases:venue_aliases(alias)')
  if (error) return venueWordCache?.words ?? new Set()
  const words = new Set<string>()
  for (const v of data ?? []) {
    for (const n of [v.venue_name as string, ...((v.aliases as { alias: string }[] | null) ?? []).map((a) => a.alias)]) {
      for (const w of dishWords(n ?? '')) if (w.length >= 4 && !SOUNDS_LIKE_AMBRIA.test(w)) words.add(w)
    }
  }
  venueWordCache = { at: Date.now(), words }
  return words
}

function fixVenueBrand(text: string, venueWords: Set<string>): string {
  if (!venueWords.size) return text
  const toks = [...text.normalize('NFKC').matchAll(WORD)].map((m) => ({ w: m[0], start: m.index!, end: m.index! + m[0].length }))
  let out = ''
  let pos = 0
  const norm = text.normalize('NFKC')
  for (let i = 0; i + 1 < toks.length; i++) {
    const t = toks[i]
    if (t.w.toLowerCase() === 'ambria' || !SOUNDS_LIKE_AMBRIA.test(t.w) || !venueWords.has(toks[i + 1].w.toLowerCase())) continue
    out += norm.slice(pos, t.start) + 'Ambria'
    pos = t.end
  }
  return pos ? out + norm.slice(pos) : text
}

let dishCache: { at: number; list: DishEntry[] } | null = null
async function loadDishes(db: Db): Promise<DishEntry[]> {
  if (dishCache && Date.now() - dishCache.at < 5 * 60_000) return dishCache.list
  const { data, error } = await db.from('dishes').select('name, name_hi, section').eq('is_active', true).limit(5000)
  if (error) return dishCache?.list ?? []
  dishCache = { at: Date.now(), list: dishEntries((data ?? []) as DishRow[]) }
  return dishCache.list
}

let menuNameCache: { at: number; list: string[] } | null = null
async function loadMenuNames(db: Db): Promise<string[]> {
  if (menuNameCache && Date.now() - menuNameCache.at < 5 * 60_000) return menuNameCache.list
  const { data, error } = await db.from('dishes').select('name').eq('is_active', true).order('name', { ascending: true }).limit(300)
  if (error) return menuNameCache?.list ?? []
  menuNameCache = { at: Date.now(), list: [...new Set((data ?? []).map((d) => String(d.name ?? '').trim()).filter(Boolean))].slice(0, 300) }
  return menuNameCache.list
}

let rulesCache: { at: number; list: (FixRule & { from_text: string; to_text: string })[] } | null = null
async function loadRules(db: Db): Promise<(FixRule & { from_text: string; to_text: string })[]> {
  if (rulesCache && Date.now() - rulesCache.at < 5 * 60_000) return rulesCache.list
  const { data, error } = await db.from('correction_rules').select('id, from_text, to_text, scope').eq('status', 'approved').limit(300)
  if (error) return rulesCache?.list ?? []
  rulesCache = { at: Date.now(), list: (data ?? []).map((r) => ({
    id: r.id as number, from: r.from_text as string, to: r.to_text as string, scope: r.scope === 'always' ? 'always' as const : 'food' as const,
    from_text: r.from_text as string, to_text: r.to_text as string })) }
  return rulesCache.list
}

const GENERIC_DISH_WORDS = new Set(['water', 'special', 'masala', 'fried', 'fry', 'sweet', 'sauce', 'plain', 'mixed', 'mix', 'green', 'white',
  'black', 'hot', 'cold', 'cream', 'butter', 'spicy', 'tandoori', 'paneer', 'chicken', 'style', 'fresh', 'roast', 'roasted', 'grilled',
  'curry', 'gravy', 'platter', 'regular', 'house', 'combo', 'soup', 'salad', 'rice', 'dal', 'bread'])
const foodTokens = (menu: DishEntry[]): Set<string> => {
  const out = new Set<string>()
  for (const e of menu) for (const f of e.forms) for (const w of f) {
    if (w.length >= 5 && !GENERIC_DISH_WORDS.has(fixKey(w))) out.add(fixKey(w))
  }
  return out
}

type EdgeRuntimeLike = { waitUntil(p: Promise<unknown>): void }
function inBackground(p: Promise<unknown>) {
  const rt = (globalThis as unknown as { EdgeRuntime?: EdgeRuntimeLike }).EdgeRuntime
  const safe = p.catch((e) => console.error('background task failed', e))
  if (rt?.waitUntil) rt.waitUntil(safe)
}

const FNB_URL = (Deno.env.get('FNB_FUNCTIONS_URL') ?? 'https://ozibklsaweqizzyfwqmm.supabase.co/functions/v1').replace(/\/+$/, '')
const FNB_KEY = Deno.env.get('FNB_ANON_KEY') ?? ''
const EXOTICA_SECTIONS = /chaat|halwai|indian\s*desserts?|european\s*desserts?/i
type TasteRating = 'great' | 'average' | 'issue'
type TasteFn = { id: string; date: string; time: string | null; guest: string | null; venue: string | null; hall: string | null; venueKey: string | null; dishes: { name: string; section: string }[] }

function venueKey(name: string | null | undefined): string | null {
  const s = String(name ?? '').toLowerCase()
  if (/pushpanjali/.test(s)) return 'pushpanjali'
  if (/exotica/.test(s)) return 'exotica'
  if (/manaktala/.test(s)) return 'manaktala'
  if (/restro|restaurant|cafe/.test(s)) return 'restro'
  return null
}

function kitchenOf(section: string): 'exotica' | 'pushpanjali' {
  return EXOTICA_SECTIONS.test(section) ? 'exotica' : 'pushpanjali'
}

function tasteTargets(fns: TasteFn[], dish: string, section: string, atVenue: string, recordedMin: number | null, picked: TasteFn | null = null): { fn: TasteFn; stage: 'base' | 'venue' }[] {
  const has = fns.filter((f) => f.dishes.some((d) => d.name === dish))
  if (kitchenOf(section) === atVenue) return has.map((fn) => ({ fn, stage: 'base' as const }))
  const here = has.filter((f) => f.venueKey === atVenue && (!picked || f.id === picked.id))
  if (here.length <= 1 || recordedMin === null) return here.map((fn) => ({ fn, stage: 'venue' as const }))
  const gap = (f: TasteFn) => { const m = minutesOf(f.time); if (m === null) return 9999; const d = Math.abs(m - recordedMin); return Math.min(d, 1440 - d) }
  return [{ fn: [...here].sort((a, b) => gap(a) - gap(b))[0], stage: 'venue' }]
}

function minutesOf(t: string | null | undefined): number | null {
  const m = String(t ?? '').trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i)
  if (!m) return null
  let h = Number(m[1]) % 24
  const ap = m[3]?.toLowerCase()
  if (ap === 'pm' && h < 12) h += 12
  if (ap === 'am' && h === 12) h = 0
  return h * 60 + Number(m[2] ?? 0)
}

function fnbIsoDay(raw: string | null | undefined): string | null {
  const s = String(raw ?? '').trim()
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (m) return `${m[1]}-${m[2]}-${m[3]}`
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/)
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`
  return null
}

async function fnbCall<T>(body: unknown): Promise<T> {
  const res = await fetch(`${FNB_URL}/public-fp-view`, {
    method: 'POST',
    headers: { apikey: FNB_KEY, Authorization: `Bearer ${FNB_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  })
  if (!res.ok) throw new Error(`F&B app error ${res.status}`)
  return await res.json() as T
}

type FnbDetailLite = {
  event?: { lms_raw?: { address1?: string | null } | null }
  ok: boolean
  items?: { dish_name: string; ordering?: number | null }[]
  placements?: { dish_name: string; catalogue_section_id: string | null }[]
  sections?: { id: string; name: string; parent_section_id?: string | null; sop_category_hint?: string | null }[]
  menuPackage?: { dishes?: string[] } | null
  dishSectionLinks?: { dish_name: string; section_id: string; sort_order: number | null }[]
}

function fnbDishes(d: FnbDetailLite): { name: string; section: string }[] {
  const secById = new Map((d.sections ?? []).map((s) => [s.id, s]))
  const placed = new Map((d.placements ?? []).map((p) => [p.dish_name, p.catalogue_section_id]))
  const linked = new Map<string, string>()
  for (const l of [...(d.dishSectionLinks ?? [])].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))) if (!linked.has(l.dish_name)) linked.set(l.dish_name, l.section_id)
  const names = d.items?.length ? d.items.map((i) => i.dish_name) : (d.menuPackage?.dishes ?? [])
  return [...new Set(names.filter(Boolean))].map((name) => {
    const id = placed.get(name) ?? linked.get(name) ?? null
    const sec = id ? secById.get(id) : undefined
    const parent = sec?.parent_section_id ? secById.get(sec.parent_section_id) : undefined
    return { name, section: [sec?.name || 'Extras', parent?.name, sec?.sop_category_hint, parent?.sop_category_hint].filter(Boolean).join(' ') }
  })
}

async function fnbDay(day: string): Promise<TasteFn[]> {
  const list = await fnbCall<{ ok: boolean; events?: { id: string; date: string | null; time: string | null; guest: string | null; venue: string | null }[]; fpStatus?: { event_id: string; sent_to_kitchen: boolean }[] }>({ action: 'list' })
  if (!list.ok) return []
  const ready = new Set((list.fpStatus ?? []).filter((f) => f.sent_to_kitchen).map((f) => f.event_id))
  const evs = (list.events ?? []).filter((e) => ready.has(e.id) && fnbIsoDay(e.date) === day).slice(0, 60)
  const out = await Promise.all(evs.map(async (e) => {
    try {
      const d = await fnbCall<FnbDetailLite>({ action: 'detail', event_id: e.id })
      return d.ok ? { id: e.id, date: day, time: e.time, guest: e.guest, venue: e.venue, hall: d.event?.lms_raw?.address1?.trim() || null, venueKey: venueKey(e.venue), dishes: fnbDishes(d) } : null
    } catch { return null }
  }))
  return out.filter((f): f is TasteFn => Boolean(f && f.dishes.length))
}

const TASTE_PROMPT = `You read a short food tasting note recorded by staff at a banquet company in India (Hindi, English or Hinglish).
You get the transcript and "dishes", the exact dish names on today's menus.
Return every dish from "dishes" that the speaker judged, with:
- "dish": the EXACT name from "dishes" (staff may say it a little differently, e.g. "dal" = "Dal-E-Ambria (Chef's Special)" when that is the only dal). Skip a dish you cannot match to exactly one name. When the words said are exactly one name and also sit inside longer names, pick the exact one ("gulab jamun" = "Gulab Jamun", not "Kala Mini Gulab Jamun"). A dish said in Hindi script is the same dish ("गुलाब जामुन" = "Gulab Jamun", "दाल मखनी" = "Dal Makhani").
- "rating": "great" for praise (accha, badhiya, perfect, great, mast), "average" for so-so or just okay (theek, thik tha, theek thak, ok, okay, fine, normal, average, chalega, so so), "issue" for any problem (thanda, namak zyada, kachha, late, kam, bekar). A great or average word said with a "no" (nahi, nhi, na, not, mat), or as could-be-better (ho sakta tha, aur accha ho sakta tha, kuch khaas nahi, maza nahi aaya, not good), is "issue", never "great" or "average": "dal achi nahi thi" = issue "Not good".
- "venue_mentioned": the venue said for that dish (e.g. "Exotica", "Pushpanjali", "Restro"), else null.
- "function_ref": when the speaker names WHICH function (by the hall like "Aura" or "Valencia" (the "hall" field), by the host or guest name like "bhawna wala", "isha ka function", or by its time like "12 baje wala", "shaam wala"), the "ref" of that function from "functions", else null.
- "note": for "issue" only, one short English phrase of the problem (e.g. "Too salty"), else null.
Never invent a dish or rating that was not said. Return {"ratings": []} when nothing was judged.
Return valid JSON only, in exactly this shape:
{"ratings":[{"dish":"...","rating":"great" or "average" or "issue","venue_mentioned":"..." or null,"function_ref":"F1" or null,"note":"..." or null}]}`

let wordsCache: { at: number; text: string } | null = null
async function ratingWordsNote(db: Db): Promise<string> {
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

async function readTasting(db: Db, transcript: string, dishNames: string[], functions: { ref: string; guest: string | null; venue: string | null; hall: string | null; time: string | null }[], submissionId: string, userId: string | null) {
  const started = Date.now()
  const words = await ratingWordsNote(db)
  const ask = (generationConfig: Record<string, unknown>) => fetch(geminiUrl(GEMINI_MODEL), {
    method: 'POST',
    headers: { 'x-goog-api-key': GEMINI_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: TASTE_PROMPT + words }] },
      contents: [{ role: 'user', parts: [{ text: JSON.stringify({ dishes: dishNames, functions, transcript }) }] }],
      generationConfig,
    }),
    signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
  })
  let res = await ask({ responseMimeType: 'application/json', maxOutputTokens: 4096, thinkingConfig: { thinkingLevel: 'low' } })
  if (res.status === 400) res = await ask({ responseMimeType: 'application/json', maxOutputTokens: 4096 })
  const body = await res.json().catch(() => ({})) as Record<string, unknown>
  inBackground(db.from('api_usage_log').insert({
    provider: 'gemini', operation: 'tasting', model: GEMINI_MODEL, ok: res.status === 200, http_status: res.status,
    latency_ms: Date.now() - started, usage: body.usageMetadata ?? null, error: res.status === 200 ? null : String(res.status),
    submission_id: submissionId, user_id: userId,
  }).then(() => { }))
  if (res.status !== 200) { console.log(`tasting ${submissionId}: Gemini error ${res.status} ${JSON.stringify(body.error ?? '').slice(0, 300)}`); return [] }
  const text = ((body.candidates as { content?: { parts?: { text?: string }[] } }[] | undefined)?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('')
  try {
    const parsed = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, "")) as { ratings?: { dish: string; rating: TasteRating; venue_mentioned: string | null; note: string | null; function_ref?: string | null }[] }
    return (parsed.ratings ?? []).filter((r) => r && dishNames.includes(r.dish) && ['great', 'average', 'issue'].includes(r.rating))
  } catch { console.log(`tasting ${submissionId}: Gemini reply was not JSON: ${text.slice(0, 200)}`); return [] }
}

const TASTE_STOP = new Set(['with', 'and', 'the', 'special', 'chef', 'chefs', 'ambria', 'fresh', 'mix', 'mixed', 'veg', 'served', 'live', 'counter'])
function mentionsAnyDish(transcript: string, dishNames: string[]): boolean {
  if (/[\u0900-\u097F]/.test(transcript)) return true
  const said = new Set(transcript.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
  return dishNames.some((n) => (n.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).some((w) => w.length >= 3 && !TASTE_STOP.has(w) && said.has(w)))
}

type PickedFn = { id: string; date: string; venue: string; guest: string | null; time: string | null }

export function withPicked(text: string, picked: PickedFn | null, venueWords: Set<string>): string {
  if (!picked) return text
  const low = text.toLowerCase()
  if ([...venueWords].some((w) => low.includes(w))) return text
  return `${picked.venue} ${picked.guest ?? ''} ${text}`.replace(/\s+/g, ' ').trim()
}

async function recordTasting(db: Db, submissionId: string, userId: string | null, transcript: string,
  mainVenue: string | null, venues: VenueRow[], day: string, recordedAt: string, pickedId: string | null = null) {
  const log = (m: string) => console.log(`tasting ${submissionId}: ${m}`)
  if (!FNB_KEY || !GEMINI_KEY || !transcript) { log('skipped, FNB_ANON_KEY or GEMINI_API_KEY missing'); return }
  log(`started for ${day}, venue ${mainVenue ?? 'not known'}`)
  const fns = await fnbDay(day)
  if (!fns.length) { log(`no F&B functions with FP sent to kitchen on ${day}`); return }
  const sectionOf = new Map<string, string>()
  for (const f of fns) for (const d of f.dishes) if (!sectionOf.has(d.name)) sectionOf.set(d.name, d.section)
  const dishNames = [...sectionOf.keys()]
  if (!mentionsAnyDish(transcript, dishNames)) { log('no menu dish named'); return }
  const ratings = await readTasting(db, transcript, dishNames, fns.map((f, i) => ({ ref: `F${i + 1}`, guest: f.guest, venue: f.venue, hall: f.hall, time: f.time })), submissionId, userId)
  if (!ratings.length) { log('AI found no dish rating'); return }
  const byId = new Map(venues.map((v) => [v.id, v.venue_name]))
  const { data: me } = userId ? await db.from('app_users').select('name').eq('id', userId).maybeSingle() : { data: null }
  const istMin = (() => { const d = new Date(Date.parse(recordedAt) + 5.5 * 3600_000); return d.getUTCHours() * 60 + d.getUTCMinutes() })()
  const rows = new Map<string, Record<string, unknown>>()
  for (const r of ratings) {
    const said = r.venue_mentioned ? resolveVenue(r.venue_mentioned, venues) : null
    const picked = (r.function_ref ? fns[Number(String(r.function_ref).replace(/\D/g, '')) - 1] ?? null : null)
      ?? (pickedId && !r.venue_mentioned ? fns.find((f) => f.id === pickedId) ?? null : null)
    const at = venueKey(said ? byId.get(said) : null) ?? venueKey(r.venue_mentioned) ?? picked?.venueKey ?? venueKey(mainVenue)
    const dishVenues = [...new Set(fns.filter((f) => f.dishes.some((d) => d.name === r.dish)).map((f) => f.venueKey).filter(Boolean))] as string[]
    const where = at ?? (dishVenues.length === 1 ? dishVenues[0] : null)
    if (!where) { log(`${r.dish}: venue not known`); continue }
    for (const t of tasteTargets(fns, r.dish, sectionOf.get(r.dish) ?? 'Extras', where, istMin, picked)) {
      rows.set(`${t.fn.id}|${r.dish}|${t.stage}`, {
        fnb_event_id: t.fn.id, event_date: t.fn.date, dish_name: r.dish, stage: t.stage, rating: r.rating,
        note: r.rating === 'issue' ? (r.note ?? '').trim().slice(0, 300) || null : null,
        rated_by: userId, rated_by_name: (me as { name?: string } | null)?.name ?? null, rated_at: new Date().toISOString(),
      })
    }
  }
  if (!rows.size) { log('no function matched'); return }
  const { error } = await db.from('tasting_ratings').upsert([...rows.values()], { onConflict: 'fnb_event_id,dish_name,stage' })
  if (error) console.error('saving tasting ratings failed', error.message)
  else log(`saved ${rows.size} rating(s) on ${day}`)
}

type EditCtx = { editId: number; notice: EditNotice; oldHadIssues: boolean }
async function notifyAfterSave(db: Db, submissionId: string, issues: ExtractedIssue[], edit?: EditCtx) {

  let seriousKeywords: string[] = []
  const seriousIdx: number[] = []
  try {
    const [menu, match] = await Promise.all([loadDishes(db), loadSeriousMatcher(db)])
    const all = new Set<string>()
    const perIssue = issues.map((it, i) => {
      const kws = it.food_safety
        ? match([it.item, it.description, it.summary, it.original_text].map((t) => (t ? findDishes(t, menu).stripped : t)))
        : []
      if (kws.length) { seriousIdx.push(i); kws.forEach((k) => all.add(k)) }
      return kws
    })
    seriousKeywords = [...all]
    await db.from('submissions').update({ is_serious: seriousKeywords.length > 0, serious_keywords: seriousKeywords.length ? seriousKeywords : null }).eq('id', submissionId)
    const failedFlags = (await Promise.all(perIssue.map((kws, i) => db.from('issues')
      .update({ is_serious: kws.length > 0, serious_keywords: kws.length ? kws : null })
      .eq('submission_id', submissionId).eq('issue_index', i)))).filter((r) => r.error)
    if (failedFlags.length) {
      await db.from('job_errors').insert({ job: 'serious-check', entity_type: 'submission', entity_id: submissionId, message: `Saving serious flag failed: ${failedFlags[0].error!.message}`.slice(0, 500) })
    }
  } catch (e) {
    await db.from('job_errors').insert({ job: 'serious-check', entity_type: 'submission', entity_id: submissionId, message: (e as Error).message.slice(0, 500) })
  }
  if (!issues.length) return
  try {

    if (seriousKeywords.length) await queueSeriousWhatsApp(db, submissionId, seriousKeywords, seriousIdx)
    if (!edit?.oldHadIssues) {
      const { error: enqErr } = await db.rpc('enqueue_new_issue_notifications', { p_submission_id: submissionId })
      if (enqErr) throw new Error(`Queueing notifications failed: ${enqErr.message}`)
    } else if (edit.notice.kind === 'changed') {
      const { error: enqErr } = await db.rpc('enqueue_edit_notifications', {
        p_submission_id: submissionId, p_edit_id: edit.editId, p_title: edit.notice.title, p_body: edit.notice.body })
      if (enqErr) throw new Error(`Queueing notifications failed: ${enqErr.message}`)
    }
  } catch (e) {
    await db.from('job_errors').insert({ job: 'notify', entity_type: 'submission', entity_id: submissionId, message: (e as Error).message.slice(0, 500) })
    return
  }

  inBackground(Promise.all([
    sendPendingPushes(db, 50),
    seriousKeywords.length ? sendPendingWhatsApp(db, 50) : Promise.resolve(),
  ]).catch((e) => db.from('job_errors').insert({ job: 'notify', entity_type: 'submission', entity_id: submissionId, message: (e as Error).message.slice(0, 500) })))
}

async function processSubmission(db: Db, submissionId: string, actorId: string | null) {

  const staleBefore = new Date(Date.now() - 3 * 60_000).toISOString()
  const claimCols = 'id, submitted_by, created_at, transcription_meta, reviewed_transcript, attempt_count, event_match, chosen_calendar_event_id, extraction, processing_error'
  const tryClaim = (cols: string) => db.from('submissions')
    .update({ processing_status: 'processing', locked_at: new Date().toISOString() })
    .eq('id', submissionId)
    .in('processing_status', ['submitted', 'processing', 'failed', 'needs_review'])
    .or(`locked_at.is.null,locked_at.lt.${staleBefore}`)
    .select(cols)
    .maybeSingle()
  let claimRes = await tryClaim(`${claimCols}, pending_edit_id`)
  if (claimRes.error && /pending_edit_id|PGRST204|42703/i.test(`${claimRes.error.message ?? ''} ${claimRes.error.code ?? ''}`)) {
    // Migration not applied yet: claim without the edit column so recordings keep processing.
    claimRes = await tryClaim(claimCols)
  }
  const claimed = claimRes.data as (Record<string, unknown> & { attempt_count?: number; created_at?: string; pending_edit_id?: number | null }) | null
  if (!claimed) return { claimed: false }

  const attempt = (claimed.attempt_count ?? 0) + 1
  if (!actorId && attempt > MAX_ATTEMPTS + 2) {
    await db.from('submissions').update({ processing_status: 'failed', processing_error: 'Stopped after too many tries. Ask an admin to retry.',
      next_attempt_at: null, locked_at: null }).eq('id', submissionId)
    return { claimed: true, status: 'failed', error: 'Too many tries', will_retry: false }
  }
  await db.from('submissions').update({ attempt_count: attempt }).eq('id', submissionId)
  const metaAt = (claimed.transcription_meta as { recorded_at?: string } | null)?.recorded_at
  const createdMs = Date.parse(claimed.created_at as string)
  const recordedAt = metaAt && !Number.isNaN(Date.parse(metaAt)) && Date.parse(metaAt) <= createdMs + 60_000
    && Date.parse(metaAt) >= createdMs - 7 * 86_400_000 ? metaAt : claimed.created_at as string
  const rawPick = (claimed.transcription_meta as { tasting_fn?: PickedFn } | null)?.tasting_fn
  const picked = rawPick && typeof rawPick.id === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(String(rawPick.date)) && typeof rawPick.venue === 'string' ? rawPick : null
  try {

    const venueWords = await loadVenueWords(db)
    const fixedText = fixVenueBrand(claimed.reviewed_transcript as string, venueWords)
    if (fixedText !== claimed.reviewed_transcript) {
      await db.from('submissions').update({ reviewed_transcript: fixedText }).eq('id', submissionId)
      claimed.reviewed_transcript = fixedText
    }
    const menu = await loadDishes(db)
    const said = findDishes(claimed.reviewed_transcript, menu)
    const [matched, { data: cats }, { data: venueRows }] = await Promise.all([
      matchEvent(withPicked(said.stripped || claimed.reviewed_transcript, picked, venueWords), null, recordedAt),
      db.from('issue_categories').select('id, name, description').eq('is_active', true).order('sort_order'),
      db.from('venues').select('id, venue_name, aliases:venue_aliases(alias)').eq('is_active', true),
    ])
    let match = matched ?? { status: 'calendar_error', reasons: [] }

    const chosen = claimed.chosen_calendar_event_id as string | null
    if (match.status !== 'matched' && chosen) {
      if (chosen === 'none') {
        match = { ...match, status: 'none_by_recorder', reasons: ['The recorder said it was none of the bookings found.'] }
      } else {
        const pick = ((match.candidates as Record<string, unknown>[]) ?? []).find((c) => c.calendar_event_id === chosen)
        if (pick) match = { ...match, status: 'matched', event: pick, date: pick.date, chosen_by_recorder: true,
                            reasons: ['Chosen by the recorder from the bookings found for that day.'] }
      }
    }
    const prior = claimed.event_match as Record<string, unknown> | null
    if (match.status !== 'matched' && prior?.status === 'matched' && prior.chosen_by_admin && prior.event) match = prior
    const ev = (match.status === 'matched' ? match.event : null) as Record<string, string | null> | null

    const categories = cats ?? []
    if (!categories.length) categories.push({ id: null, name: 'Other', description: 'Anything else' })
    const names = categories.map((c) => c.name)

    if (!GEMINI_KEY) throw new AiError('GEMINI_API_KEY secret is missing', false)
    const guestNames = [ev?.guest_name]
    const [menuNames, rules] = await Promise.all([loadMenuNames(db), loadRules(db)])
    const payload = JSON.stringify({
      categories: categories.map((c) => ({ name: c.name, covers: c.description })),
      catch_all: catchAll(names),
      event_context: ev ? {
        date: ev.date, venue: ev.venue_name, area: ev.sub_venue, function: ev.function_name, shift: ev.shift,
      } : null,
      menu_dishes_mentioned: said.dishes.slice(0, 15).map((d) => ({ name: d.name, section: d.section })),
      menu: menuNames,
      known_mishearings: rules.slice(0, 50).map((r) => ({ heard: r.from_text, meant: r.to_text })),
      transcript: redact(claimed.reviewed_transcript, guestNames),
    })
    const earlier = claimed.extraction as { model?: string; issues?: ExtractedIssue[]; compliments?: Compliment[] } | null
    const reuse = !actorId && String(claimed.processing_error ?? '').startsWith(CALENDAR_DOWN) && Array.isArray(earlier?.issues)
    const { issues, compliments, model: usedModel } = reuse
      ? { issues: earlier!.issues!, compliments: earlier!.compliments ?? [], model: earlier!.model ?? 'previous' }
      : await callGeminiWithRetry(db, payload, names, submissionId, actorId ?? claimed.submitted_by)

    const venues = (venueRows ?? []) as VenueRow[]
    const venueName = new Map(venues.map((v) => [v.id, v.venue_name]))
    const mainVenueId = (ev?.venue_id as string) ?? ((match.venue as { id?: string } | null)?.id ?? null)
    const mainDate = (ev?.date as string) ?? (match.date as string | null) ?? null
    const savedDate = match.status === 'matched' ? ((ev?.date as string) ?? (match.date as string | null) ?? null) : null
    const eventInfo =(e: Record<string, unknown>) => ({
      calendar_event_id: e.calendar_event_id, date: e.date, guest_name: e.guest_name,
      function_name: e.function_name, shift: e.shift, sub_venue: e.sub_venue, title: e.title,
    })

    const perIssue: { venue_id: string | null; event: Record<string, unknown> | null; match_status: string }[] =
      await Promise.all(issues.map(async (it) => {
        const named = isDishWord(it.venue_mentioned, said.words) ? null : it.venue_mentioned
        const venueSaid = named && mainVenueId && BRAND_WORDS.has(norm(named)) ? null : named
        const place = resolveVenue(venueSaid, venues)
        if (place === mainVenueId || (!place && !venueSaid)) {
          return { venue_id: mainVenueId, event: ev, match_status: String(match.status ?? 'unknown') }
        }

        const m = await matchEvent(venueSaid + ' ' + findDishes(it.original_text, menu).stripped, mainDate, recordedAt)
        if (!place && (!m || m.status === 'calendar_error' || m.status === 'calendar_paused')) {
          return { venue_id: mainVenueId, event: ev, match_status: String(match.status ?? 'unknown') }
        }
        const e = (m?.status === 'matched' ? m.event : null) as Record<string, unknown> | null
        const found = (e?.venue_id as string | undefined) ?? place ?? (m?.venue as { id?: string } | null)?.id ?? null
        return { venue_id: found, event: e, match_status: String(m?.status ?? 'unknown') }
      }))

    const catId = new Map(categories.map((c) => [c.name, c.id]))
    if (issues.length) {
      const { error: insErr } = await db.from('issues').upsert(issues.map((it, i) => ({
        submission_id: submissionId,
        issue_index: i,
        category_id: catId.get(it.category) ?? null,
        category_raw: it.category,
        item: it.item,
        venue_id: perIssue[i].venue_id,
        calendar_event_id: (perIssue[i].event?.calendar_event_id as string) ?? null,
        event_info: perIssue[i].event
          ? { ...eventInfo(perIssue[i].event!), match_status: perIssue[i].match_status }
          : { match_status: perIssue[i].match_status },
        description: it.description,
        location: it.location,
        original_text: it.original_text,
        ai_summary: it.summary,
        summary_status: 'done',
      })), { onConflict: 'submission_id,issue_index' })
      if (insErr) throw new Error(`Saving issues failed: ${insErr.message}`)
    }

    await db.from('compliments').delete().eq('submission_id', submissionId)
    if (compliments.length) {
      const { error: cErr } = await db.from('compliments').insert(compliments.map((c) => ({
        submission_id: submissionId,
        item: c.item,
        venue_id: resolveVenue(isDishWord(c.venue_mentioned, said.words) ? null : c.venue_mentioned, venues) ?? mainVenueId,
        event_day: savedDate ?? businessDayOf(claimed.created_at as string),
        summary: c.summary,
        original_text: c.original_text,
      })))
      if (cErr) console.error('saving compliments failed', cErr)
    }

    await db.from('issues').delete().eq('submission_id', submissionId).gte('issue_index', issues.length)

    const found = issues.length > 0 || compliments.length > 0
    const calendarDown = match.status === 'calendar_error' && attempt < MAX_ATTEMPTS
    const status = calendarDown ? 'failed' : found ? 'pending_assignment' : 'needs_review'
    const { error: upErr } = await db.from('submissions').update({
      processing_status: status,
      processing_error: calendarDown ? `${CALENDAR_DOWN} The event will be matched again shortly.`
        : found ? null : 'No clear issue found in the transcript',
      attempt_count: attempt,
      next_attempt_at: calendarDown ? new Date(Date.now() + Math.min(60, 2 ** attempt) * 60_000).toISOString() : null,
      locked_at: null,
      event_match: match,
      event_date: savedDate,
      venue_id: (ev?.venue_id as string) ?? ((match.venue as { id?: string } | null)?.id ?? null),
      calendar_event_id: (ev?.calendar_event_id as string) ?? null,
      guest_name: (ev?.guest_name as string) ?? null,
      function_name: (ev?.function_name as string) ?? null,
      extraction: { model: usedModel, issues, compliments, processed_at: new Date().toISOString() },

      issue_data: {
        event_date: savedDate,
        venue: (ev?.venue_name as string) ?? ((match.venue as { name?: string } | null)?.name ?? null),
        guest_name: (ev?.guest_name as string) ?? null,
        function_name: (ev?.function_name as string) ?? null,
        issues: issues.map((it, i) => ({
          category: it.category,
          item: it.item,
          venue: perIssue[i].venue_id ? venueName.get(perIssue[i].venue_id!) ?? null : null,
          guest_name: (perIssue[i].event?.guest_name as string) ?? null,
          function_name: (perIssue[i].event?.function_name as string) ?? null,
          description: it.description,
          location: it.location,
          summary: it.summary,
        })),
      },
    }).eq('id', submissionId)
    if (upErr) throw new Error(`Saving submission failed: ${upErr.message}`)
    if (!calendarDown) {
      inBackground(recordTasting(db, submissionId, (claimed.submitted_by as string) ?? null, claimed.reviewed_transcript as string,
        picked?.venue ?? (mainVenueId ? venueName.get(mainVenueId) ?? null : null), venues,
        picked?.date ?? savedDate ?? businessDayOf(recordedAt), recordedAt, picked?.id ?? null))
    }

    let edit: EditCtx | undefined
    let current = true
    const editId = claimed.pending_edit_id as number | null
    // Calendar down: leave pending_edit_id set; the cron retry re-claims this row and finishes the edit then.
    if (editId && !calendarDown) {
      try {
        const { data: fin, error: finErr } = await db.rpc('transcript_edit_finish', {
          p_edit_id: editId, p_submission_id: submissionId, p_new_issues: issues, p_new_compliments: compliments,
          p_notify_kind: 'none' })
        if (finErr) throw new Error(`transcript_edit_finish failed: ${finErr.message}`)
        const f = fin as { current?: boolean; old_issues?: EditIssueLite[] } | null
        current = f?.current !== false
        const oldIssues = (f?.old_issues ?? []).map((o) => ({ category: String((o as Record<string, unknown>).category ?? 'Other'),
          item: ((o as Record<string, unknown>).item as string | null) ?? null, summary: ((o as Record<string, unknown>).summary as string | null) ?? null }))
        const notice = editNotice(oldIssues, issues.map((i) => ({ category: i.category, item: i.item, summary: i.summary })))
        edit = { editId, notice, oldHadIssues: oldIssues.length > 0 }
        if (current) await db.from('transcript_edits').update({ notify_kind: notice.kind }).eq('id', editId)
      } catch (e) {
        // Finish failed: no notification for this edit; pending_edit_id stays set so the retry re-claims it.
        current = false
        console.error('transcript_edit_finish failed', e)
        await db.from('job_errors').insert({
          job: 'process-issue', entity_type: 'submission', entity_id: submissionId,
          message: String((e as Error).message ?? e).slice(0, 500), details: { edit_id: editId },
        })
      }
    }
    if (current && !(editId && calendarDown)) inBackground(notifyAfterSave(db, submissionId, issues, edit))

    return { claimed: true, status, issues, event: match }
  } catch (e) {
    const retryable = e instanceof AiError ? e.retryable : true
    const giveUp = !retryable || attempt >= MAX_ATTEMPTS
    const msg = (e as Error).message
    await db.from('submissions').update({
      processing_status: 'failed',
      processing_error: msg.slice(0, 500),
      attempt_count: attempt,

      next_attempt_at: giveUp ? null : new Date(Date.now() + Math.min(60, 2 ** attempt) * 60_000).toISOString(),
      locked_at: null,
    }).eq('id', submissionId)
    await db.from('job_errors').insert({
      job: 'process-issue', entity_type: 'submission', entity_id: submissionId, message: msg.slice(0, 500),
      details: { attempt, retryable, will_retry: !giveUp },
    })
    return { claimed: true, status: 'failed', error: msg, will_retry: !giveUp }
  }
}

async function releaseStuck(db: Db, channel: string) {
  const stale = new Date(Date.now() - 5 * 60_000).toISOString()
  await db.from('notification_queue').update({ status: 'pending', locked_at: null })
    .eq('channel', channel).eq('status', 'processing').lt('locked_at', stale)
}

async function sendPendingPushes(db: Db, limit = 100, deadline = Infinity) {
  if (!PUSH_READY) return { skipped: 'VAPID keys not set' }
  const now = new Date().toISOString()
  await releaseStuck(db, 'push')
  const { data: due } = await db.from('notification_queue').select('id')
    .eq('channel', 'push').in('status', ['pending', 'failed']).lte('next_attempt_at', now)
    .order('created_at').limit(limit)
  if (!due?.length) return { sent: 0 }

  const { data: jobs } = await db.from('notification_queue')
    .update({ status: 'processing', locked_at: now })
    .in('id', due.map((d) => d.id)).in('status', ['pending', 'failed'])
    .select('id, recipient_user_id, payload, retry_count, max_retries')
  let sent = 0, failed = 0, removed = 0
  for (const job of jobs ?? []) {
    if (Date.now() > deadline) {
      const left = (jobs ?? []).slice((jobs ?? []).indexOf(job)).map((j) => j.id)
      if (left.length) await db.from('notification_queue').update({ status: 'pending', locked_at: null }).in('id', left)
      break
    }
    const { data: subs } = await db.from('push_subscriptions').select('id, endpoint, p256dh, auth').eq('user_id', job.recipient_user_id)
    if (!subs?.length) {
      await db.from('notification_queue').update({ status: 'sent', processed_at: now, last_error: 'no devices', locked_at: null }).eq('id', job.id)
      continue
    }
    const body = JSON.stringify(job.payload)
    const results = await Promise.allSettled(subs.map((sub) =>
      webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, body,
        { TTL: 6 * 3600, urgency: 'high', topic: String((job.payload as { tag?: string }).tag ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || undefined })))
    let delivered = 0
    const errors: string[] = []
    for (const [i, r] of results.entries()) {
      if (r.status === 'fulfilled') {
        delivered++
        await db.from('push_subscriptions').update({ last_used_at: now, failures: 0 }).eq('id', subs[i].id)
      } else {
        const code = (r.reason as { statusCode?: number })?.statusCode
        errors.push(`${code ?? 'error'}: ${String((r.reason as { body?: string })?.body ?? (r.reason as Error)?.message ?? '').slice(0, 120)}`)
        if (code === 404 || code === 410) { await db.from('push_subscriptions').delete().eq('id', subs[i].id); removed++ }
      }
    }
    if (delivered > 0) {
      sent++
      await db.from('notification_queue').update({ status: 'sent', processed_at: now, locked_at: null, last_error: errors.join(' | ') || null }).eq('id', job.id)
    } else {
      failed++
      const retry = (job.retry_count ?? 0) + 1
      await db.from('notification_queue').update({
        status: 'failed', retry_count: retry, locked_at: null, last_error: errors.join(' | ').slice(0, 500),
        next_attempt_at: new Date(Date.now() + Math.min(60, 2 ** retry) * 60_000).toISOString(),

        ...(retry >= (job.max_retries ?? 5) ? { next_attempt_at: '9999-12-31T00:00:00Z' } : {}),
      }).eq('id', job.id)
    }
  }
  return { sent, failed, removed_devices: removed }
}

const padNorm = (t: string) => ' ' + t.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim() + ' '

async function loadSeriousMatcher(db: Db): Promise<(texts: (string | null | undefined)[]) => string[]> {
  const [{ data, error }, { data: venues }] = await Promise.all([
    db.from('alert_keywords').select('keyword, keyword_normalized'),
    db.from('venues').select('venue_name, sub_venues, aliases:venue_aliases(alias)'),
  ])
  if (error) throw new Error(`Loading serious keywords failed: ${error.message}`)
  const places = (venues ?? []).flatMap((v) => [v.venue_name as string, ...((v.sub_venues as string[] | null) ?? []),
    ...((v.aliases as { alias: string }[] | null) ?? []).map((a) => a.alias)])
    .map((p) => padNorm(p ?? '').trim()).filter((p) => p.includes(' ')).sort((a, b) => b.length - a.length)
  const keywords = (data ?? []).map((k) => ({ keyword: k.keyword as string, kw: padNorm(k.keyword_normalized as string).trim() }))
  return (texts) => {
    if (!keywords.length || !texts.some(Boolean)) return []
    let hay = padNorm(texts.filter(Boolean).join(' \n '))
    for (const p of places) hay = hay.split(' ' + p + ' ').join(' ')
    return keywords.filter((k) => k.kw && hay.includes(' ' + k.kw + ' ')).map((k) => k.keyword)
  }
}

function waNumber(raw: string | null | undefined): string | null {
  let d = String(raw ?? '').replace(/\D/g, '')
  if (d.startsWith('00')) d = d.slice(2)
  if (d.length === 13 && d.startsWith('910')) d = '91' + d.slice(3)
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1)
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2)
  return d.length === 10 && /^[6-9]/.test(d) ? '91' + d : null
}

async function whapiSend(to: string, body: string): Promise<{ ok: boolean; error?: string }> {
  if (!WHAPI_TOKEN) return { ok: false, error: 'WHAPI_API_TOKEN secret is missing' }
  try {
    const res = await fetch('https://gate.whapi.cloud/messages/text', {
      method: 'POST',
      headers: { Authorization: `Bearer ${WHAPI_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: to.includes('@') ? to : to + '@s.whatsapp.net', body }),
      signal: AbortSignal.timeout(15_000),
    })
    if (res.ok) return { ok: true }
    return { ok: false, error: `Whapi ${res.status}: ${(await res.text()).slice(0, 200)}` }
  } catch (e) {
    return { ok: false, error: `Whapi unreachable: ${(e as Error).message}` }
  }
}

async function queueSeriousWhatsApp(db: Db, submissionId: string, keywords: string[], seriousIdx: number[]) {
  const { data: sub } = await db.from('submissions')
    .select('id, submitted_by, created_at, guest_name, function_name, venue:venues(venue_name), recorder:app_users!submissions_submitted_by_fkey(name, mobile_number)')
    .eq('id', submissionId).maybeSingle()
  if (!sub) return 0
  const { data: issues } = await db.from('issues')
    .select('issue_index, category_raw, item, ai_summary, venue:venues(venue_name)')
    .eq('submission_id', submissionId).in('issue_index', seriousIdx).order('issue_index')

  const venueNames = [...new Set([(sub.venue as { venue_name?: string } | null)?.venue_name,
    ...(issues ?? []).map((i) => (i.venue as { venue_name?: string } | null)?.venue_name)].filter(Boolean))]
  const when = new Date(sub.created_at as string).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })
  const lines = [
    `🚨 *Serious issue*${venueNames.length ? ' — ' + venueNames.join(', ') : ''}`,
    [sub.guest_name, sub.function_name].filter(Boolean).join(' · ') || null,
    `Keyword: ${keywords.join(', ')}`,
    '',
    ...(issues ?? []).map((i, n) => `${n + 1}. *${i.category_raw ?? 'Other'}*${i.item ? ' · ' + i.item : ''}: ${i.ai_summary ?? ''}`),
    '',
    `Recorded by ${((sub.recorder as { name?: string } | null)?.name ?? '').replace(/\./g, ' ').replace(/\s+/g, ' ').trim() || 'staff'} · ${when}`,
    waNumber((sub.recorder as { mobile_number?: string } | null)?.mobile_number) ? `Call recorder: +${waNumber((sub.recorder as { mobile_number?: string } | null)?.mobile_number)}` : null,
    APP_URL ? `Open: ${APP_URL}issues` : null,
  ].filter((l) => l !== null) as string[]
  const body = lines.join('\n')

  const { data: pocs } = await db.from('app_users').select('id, mobile_number')
    .eq('is_active', true).contains('roles', ['poc']).neq('id', sub.submitted_by)
  let queued = 0
  for (const u of pocs ?? []) {
    const to = waNumber(u.mobile_number)
    if (!to) continue
    const { error } = await db.from('notification_queue').upsert({
      recipient_user_id: u.id, channel: 'whatsapp', notification_type: 'serious_issue',
      payload: { to, body }, dedupe_key: `serious:${submissionId}:${u.id}:whatsapp`,
    }, { onConflict: 'dedupe_key', ignoreDuplicates: true })
    if (!error) queued++
  }
  return queued
}

async function sendPendingWhatsApp(db: Db, limit = 50, deadline = Infinity) {
  if (!WHAPI_TOKEN) return { skipped: 'WHAPI_API_TOKEN not set' }
  const now = new Date().toISOString()
  await releaseStuck(db, 'whatsapp')
  const { data: due } = await db.from('notification_queue').select('id')
    .eq('channel', 'whatsapp').in('status', ['pending', 'failed']).lte('next_attempt_at', now)
    .order('created_at').limit(limit)
  if (!due?.length) return { sent: 0 }
  const { data: jobs } = await db.from('notification_queue')
    .update({ status: 'processing', locked_at: now })
    .in('id', due.map((d) => d.id)).in('status', ['pending', 'failed'])
    .select('id, payload, retry_count, max_retries')
  let sent = 0, failed = 0
  for (const job of jobs ?? []) {
    if (Date.now() > deadline) {
      const left = (jobs ?? []).slice((jobs ?? []).indexOf(job)).map((j) => j.id)
      if (left.length) await db.from('notification_queue').update({ status: 'pending', locked_at: null }).in('id', left)
      break
    }
    const { to, body } = job.payload as { to: string; body: string }
    const r = await whapiSend(to, body)
    if (r.ok) {
      sent++
      await db.from('notification_queue').update({ status: 'sent', processed_at: new Date().toISOString(), locked_at: null, last_error: null }).eq('id', job.id)
    } else {
      failed++
      const retry = (job.retry_count ?? 0) + 1
      const outage = /Whapi (402|429|5\d\d)|unreachable/.test(r.error ?? '')
      const giveUp = outage ? retry >= 48 : retry >= (job.max_retries ?? 5)
      if (outage && retry === 1) {
        await db.from('job_errors').insert({ job: 'whatsapp', entity_type: 'notification', entity_id: job.id, message: (r.error ?? '').slice(0, 500) })
      }
      await db.from('notification_queue').update({
        status: 'failed', retry_count: retry, locked_at: null, last_error: r.error?.slice(0, 500),
        next_attempt_at: giveUp ? '9999-12-31T00:00:00Z'
          : new Date(Date.now() + (outage ? 30 : Math.min(30, 2 ** retry)) * 60_000).toISOString(),
      }).eq('id', job.id)
    }
    await new Promise((res) => setTimeout(res, 1000))
  }
  return { sent, failed }
}

async function runCron(db: Db) {
  const { data: runId } = await db.rpc('job_start', { p_job: 'issue-desk-cron' })
  if (!runId) return { skipped: true, reason: 'previous run still going' }

  const started = Date.now()
  const stats: Record<string, unknown> = { retried: 0, retried_ok: 0, audio_deleted: 0 }
  let ok = true
  try {

    const now = new Date().toISOString()
    const stuckBefore = new Date(Date.now() - 3 * 60_000).toISOString()
    const { data: due } = await db.from('submissions').select('id')
      .or(`and(processing_status.eq.failed,next_attempt_at.lte.${now}),and(processing_status.in.(submitted,processing),created_at.lt.${stuckBefore})`)
      .order('created_at').limit(CRON_RETRIES_PER_RUN)
    for (const row of due ?? []) {
      if (Date.now() - started > CRON_TIME_BUDGET_MS) break
      const r = await processSubmission(db, row.id, null)
      stats.retried = (stats.retried as number) + (r.claimed ? 1 : 0)
      if (r.claimed && r.status !== 'failed') stats.retried_ok = (stats.retried_ok as number) + 1
    }

    const { data: expired } = await db.from('submissions').select('id, audio_path')
      .lt('audio_expires_at', new Date().toISOString()).is('audio_deleted_at', null).not('audio_path', 'is', null).limit(100)
    if (expired?.length) {
      const { error: rmErr } = await db.storage.from('recordings').remove(expired.map((e) => e.audio_path as string))
      if (rmErr) throw new Error(`Audio cleanup failed: ${rmErr.message}`)
      await db.from('submissions').update({ audio_deleted_at: new Date().toISOString() }).in('id', expired.map((e) => e.id))
      stats.audio_deleted = expired.length
    }

    stats.push = await sendPendingPushes(db, 100, started + CRON_TIME_BUDGET_MS + 15_000)
    stats.whatsapp = await sendPendingWhatsApp(db, 30, started + CRON_TIME_BUDGET_MS + 25_000)

    const { data: cleaned } = await db.rpc('maintenance_cleanup')
    stats.cleanup = cleaned ?? null
  } catch (e) {
    ok = false
    stats.error = (e as Error).message
    await db.from('job_errors').insert({ job: 'cron', message: (e as Error).message.slice(0, 500), details: stats })
  }
  stats.duration_ms = Date.now() - started
  await db.rpc('job_finish', { p_id: runId, p_ok: ok, p_stats: stats })
  return { ok, ...stats }
}

const DUP_WINDOW_HOURS = 2
const DUP_THRESHOLD = 0.75
function wordSet(t: string): Set<string> {
  return new Set(t.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ').filter((w) => w.length > 1))
}
function similarity(a: string, b: string): number {
  const A = wordSet(a), B = wordSet(b)
  if (!A.size || !B.size) return 0
  let common = 0
  for (const w of A) if (B.has(w)) common++
  return common / (A.size + B.size - common)
}

Deno.serve(async (req) => {
  const origin = req.headers.get('origin')
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders(origin) })
  if (req.method !== 'POST') return reply(origin, 405, { error: 'Method not allowed' })

  const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } })

  const cronHeader = req.headers.get('x-cron-secret')
  if (cronHeader !== null) {
    if (!CRON_SECRET || cronHeader !== CRON_SECRET) return reply(origin, 401, { error: 'Bad cron secret.' })
    return reply(origin, 200, await runCron(db))
  }

  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '')

  let me: { id: string | null; roles: string[]; is_active: boolean } | null = null
  if (token && token === SERVICE_KEY) me = { id: null, roles: ['system'], is_active: true }
  else {
    const { data: caller } = await db.auth.getUser(token)
    if (!caller?.user) return reply(origin, 401, { error: 'Please sign in again.' })
    const { data: row } = await db.from('app_users').select('id, role, roles, is_active').eq('id', caller.user.id).maybeSingle()
    me = row ? { id: row.id, roles: row.roles ?? [row.role], is_active: row.is_active } : null
  }
  if (!me?.is_active) return reply(origin, 403, { error: 'Not allowed.' })

  let body: Record<string, unknown> = {}
  try { body = await req.json() } catch { return reply(origin, 400, { error: 'Invalid request.' }) }

  if (body.action === 'submit') {
    if (!me.roles.some((r) => r === 'recorder' || r === 'admin') || !me.id) return reply(origin, 403, { error: 'You are not allowed to submit issues.' })
    const clientId = String(body.client_submission_id ?? '')
    const transcript = fixVenueBrand(String(body.reviewed_transcript ?? '').trim(), await loadVenueWords(db))
    if (!UUID_RE.test(clientId)) return reply(origin, 400, { error: 'Invalid submission id.' })
    if (!transcript) return reply(origin, 400, { error: 'The transcript is empty.' })
    if (transcript.length > 5000) return reply(origin, 400, { error: 'The transcript is too long.' })
    const audioPath = body.audio_path ? String(body.audio_path) : null
    if (audioPath && !new RegExp(`^${me.id}/${clientId}\\.(webm|m4a|ogg|wav)$`).test(audioPath)) return reply(origin, 400, { error: 'Invalid audio path.' })

    const [rules, menuRows] = await Promise.all([loadRules(db), loadDishes(db)])
    const fixed = applyCorrections(transcript, rules, foodTokens(menuRows))
    const since = new Date(Date.now() - DUP_WINDOW_HOURS * 3600_000).toISOString()
    const [{ data: existing }, { data: recent }, { data: retention }] = await Promise.all([
      db.from('submissions').select('id, submitted_by, processing_status').eq('client_submission_id', clientId).maybeSingle(),
      db.from('submissions').select('id, created_at, reviewed_transcript, processing_status')
        .eq('submitted_by', me.id).gte('created_at', since).order('created_at', { ascending: false }).limit(20),
      db.from('app_settings').select('value').eq('key', 'audio_retention_days').maybeSingle(),
    ])
    let sub = existing
    if (sub && sub.submitted_by !== me.id) return reply(origin, 403, { error: 'Not allowed.' })
    if (!sub && body.allow_duplicate !== true) {

      const twin = (recent ?? []).find((r) => similarity(r.reviewed_transcript, fixed.text) >= DUP_THRESHOLD)
      if (twin) {
        const { data: twinIssues } = await db.from('issues').select('category_raw, item, ai_summary').eq('submission_id', twin.id).order('issue_index')
        return reply(origin, 409, {
          error: 'This looks like a complaint you already sent.',
          duplicate_of: { submission_id: twin.id, created_at: twin.created_at, status: twin.processing_status, issues: twinIssues ?? [] },
        })
      }
    }
    if (!sub) {
      const days = Number(retention?.value ?? 30)
      const { data: created, error } = await db.from('submissions').insert({
        client_submission_id: clientId,
        submitted_by: me.id,
        reviewed_transcript: fixed.text,
        raw_transcript: (body.raw_transcript ? String(body.raw_transcript) : transcript).slice(0, 5000),
        transcription_meta: {
          ...(typeof body.transcription_meta === 'object' && body.transcription_meta ? body.transcription_meta as Record<string, unknown> : {}),
          ...(fixed.applied.length ? { corrections: fixed.applied } : {}),
        },
        audio_path: audioPath,
        audio_mime: body.audio_mime ? String(body.audio_mime).slice(0, 50) : null,

        chosen_calendar_event_id: typeof body.chosen_calendar_event_id === 'string' ? body.chosen_calendar_event_id.slice(0, 64) : null,
        audio_duration_sec: Number(body.audio_duration_sec) || null,
        audio_expires_at: audioPath ? new Date(Date.now() + days * 86400_000).toISOString() : null,
        processing_status: 'submitted',
      }).select('id, submitted_by, processing_status').single()
      if (error?.code === '23505') {

        sub = (await db.from('submissions').select('id, submitted_by, processing_status').eq('client_submission_id', clientId).single()).data
      } else if (error || !created) {
        console.error('insert submission failed', error)
        return reply(origin, 500, { error: 'Could not save your submission. Please retry.', retryable: true })
      } else {
        sub = created
        if (fixed.applied.length) inBackground(db.rpc('correction_rules_bump_applied', { p_counts: fixed.applied.map((a) => ({ id: a.id, count: a.count })) }).then(() => { }))
      }
    }

    if (sub && ['pending_assignment', 'assigned', 'needs_review'].includes(sub.processing_status)) {
      const { data: issues } = await db.from('issues').select('category_raw, item, description, ai_summary, location, event_info, venue:venues(venue_name)').eq('submission_id', sub.id).order('issue_index')
      return reply(origin, 200, { submission_id: sub.id, status: sub.processing_status, issues: issues ?? [], already_submitted: true })
    }

    const result = await processSubmission(db, sub!.id, me.id)
    const { data: issues } = await db.from('issues').select('category_raw, item, description, ai_summary, location, event_info, venue:venues(venue_name)').eq('submission_id', sub!.id).order('issue_index')
    return reply(origin, 200, {
      submission_id: sub!.id,
      status: result.claimed ? result.status : 'processing',
      issues: issues ?? [],
      event: (result as { event?: unknown }).event ?? null,
      error: (result as { error?: string }).error ?? null,
      will_retry: (result as { will_retry?: boolean }).will_retry ?? false,
    })
  }

  if (body.action === 'whatsapp_test') {
    if (!me.roles.includes('admin')) return reply(origin, 403, { error: 'Only an admin can do this.' })
    const to = waNumber(String(body.to ?? ''))
    if (!to) return reply(origin, 400, { error: 'Enter a valid 10-digit Indian mobile number.' })
    const r = await whapiSend(to, '✅ Test from Ambria Awaaz: serious-issue alerts will arrive on this number.')
    return reply(origin, r.ok ? 200 : 502, r.ok ? { ok: true } : { error: r.error })
  }

  if (body.action === 'retry') {
    if (!me.roles.some((r) => r === 'admin' || r === 'system')) return reply(origin, 403, { error: 'Only an admin can retry.' })
    const id = String(body.submission_id ?? '')
    if (!UUID_RE.test(id)) return reply(origin, 400, { error: 'Invalid submission id.' })
    await db.from('submissions').update({ attempt_count: 0 }).eq('id', id)
    const result = await processSubmission(db, id, me.id)
    return reply(origin, 200, result)
  }

  if (body.action === 'edit_transcript') {
    if (!me.id) return reply(origin, 403, { error: 'Not allowed.' })
    const id = String(body.submission_id ?? '')
    if (!UUID_RE.test(id)) return reply(origin, 400, { error: 'Invalid submission id.' })
    const text = String(body.transcript ?? '').replace(/\r\n?/g, '\n').trim()
    if (!text) return reply(origin, 400, { error: 'The text is empty.' })
    if (text.length > 5000) return reply(origin, 400, { error: 'The text is too long.' })
    const expected = typeof body.expected_transcript === 'string' ? body.expected_transcript : null
    const note = body.note ? cleanReason(body.note) : null
    const suggestions = expected ? suggestCorrections(expected, text) : []
    const { data, error } = await db.rpc('edit_transcript_logged', {
      p_submission_id: id, p_actor: me.id, p_expected: expected, p_new_text: text, p_note: note, p_suggestions: suggestions })
    if (error) {
      const m = error.message ?? ''
      if (m.includes('not_allowed')) return reply(origin, 403, { error: 'You can only edit recordings you made.' })
      if (m.includes('not_found')) return reply(origin, 404, { error: 'This recording no longer exists.' })
      if (m.includes('unchanged')) return reply(origin, 400, { error: 'Nothing was changed.' })
      if (m.includes('stale')) return reply(origin, 409, { error: 'This text was changed by someone else. Close and open it again.' })
      if (m.includes('busy')) return reply(origin, 409, { error: 'This recording is being checked right now. Try again in a minute.' })
      if (m.includes('edit_limit')) return reply(origin, 429, { error: 'This recording has been edited too many times. Ask an admin.' })
      if (m.includes('rate_limited')) return reply(origin, 429, { error: 'You have made too many edits today.' })
      if (m.includes('too_long')) return reply(origin, 400, { error: 'The text is too long.' })
      if (m.includes('empty')) return reply(origin, 400, { error: 'The text is empty.' })
      console.error('edit failed', error)
      return reply(origin, 500, { error: 'Could not save the change.' })
    }
    const saved = data as { edit_id: number; previously_deleted?: number }
    const result = await processSubmission(db, id, me.id)
    const [{ data: issues }, { data: compliments }] = await Promise.all([
      db.from('issues').select('category_raw, item, description, ai_summary, location, event_info, venue:venues(venue_name)').eq('submission_id', id).order('issue_index'),
      db.from('compliments').select('item, summary, original_text').eq('submission_id', id).order('created_at'),
    ])
    return reply(origin, 200, {
      ok: true,
      edit_id: saved.edit_id,
      status: result.claimed ? result.status : 'processing',
      issues: issues ?? [],
      compliments: compliments ?? [],
      suggestions: suggestions.map(({ from, to }) => ({ from, to })),
      previously_deleted: saved.previously_deleted ?? 0,
      error: (result as { error?: string }).error ?? null,
      will_retry: (result as { will_retry?: boolean }).will_retry ?? false,
    })
  }

  if (body.action === 'delete_issue' || body.action === 'delete_submission' || body.action === 'delete_compliment') {
    if (!me.id) return reply(origin, 403, { error: 'Not allowed.' })
    const kind = body.action === 'delete_issue' ? 'issue' : body.action === 'delete_compliment' ? 'compliment' : 'submission'
    const reason = cleanReason(body.reason)
    if (!reason) return reply(origin, 400, { error: 'Please give a reason for deleting (at least 3 letters).' })
    const id = String((kind === 'issue' ? body.issue_id : kind === 'compliment' ? body.compliment_id : body.submission_id) ?? '')
    if (!UUID_RE.test(id)) return reply(origin, 400, { error: kind === 'issue' ? 'Invalid issue id.' : kind === 'compliment' ? 'Invalid feedback id.' : 'Invalid submission id.' })
    const { data, error } = kind === 'issue'
      ? await db.rpc('delete_issue_logged', { p_issue_id: id, p_actor: me.id, p_reason: reason })
      : kind === 'compliment'
        ? await db.rpc('delete_compliment_logged', { p_compliment_id: id, p_actor: me.id, p_reason: reason })
        : await db.rpc('delete_submission_logged', { p_submission_id: id, p_actor: me.id, p_reason: reason })
    if (error) {
      const m = error.message ?? ''
      if (m.includes('not_allowed')) return reply(origin, 403, { error: kind === 'issue' ? 'You can only delete issues you recorded.' : kind === 'compliment' ? 'You can only delete feedback you recorded.' : 'Only an admin can delete a whole recording.' })
      if (m.includes('not_found')) return reply(origin, 404, { error: kind === 'compliment' ? 'This feedback no longer exists.' : 'This issue no longer exists.' })
      if (m.includes('reason_required')) return reply(origin, 400, { error: 'Please give a reason for deleting (at least 3 letters).' })
      console.error('delete failed', error)
      return reply(origin, 500, { error: kind === 'issue' ? 'Could not delete the issue.' : kind === 'compliment' ? 'Could not delete the feedback.' : 'Could not delete the recording.' })
    }
    const res = data as { deleted: 'issue' | 'compliment' | 'recording' | 'none'; audio_path?: string | null }
    if (res.audio_path) {
      const { error: rmErr } = await db.storage.from('recordings').remove([res.audio_path])
      if (rmErr) console.error('audio delete failed', rmErr)
    }
    return reply(origin, 200, { ok: true, deleted: res.deleted === 'issue' || res.deleted === 'compliment' ? res.deleted : 'recording' })
  }

  return reply(origin, 400, { error: 'Unknown action.' })
})
