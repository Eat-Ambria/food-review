// Pure word-fix logic. Mirrored verbatim into supabase/functions/process-issue/index.ts (drift test): edit both together.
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
