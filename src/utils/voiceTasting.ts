// Reads simple spoken reviews ("paneer tikka great, dal theek") on the phone so ticks land without waiting for the AI.
import type { Rating, Stage, TastingDish } from '../services/tastingService'

const EXOTICA_SECTIONS = /chaat|halwai|indian\s*desserts?|european\s*desserts?/i
const STOP = new Set(['with', 'and', 'the', 'special', 'chef', 'chefs', 'ambria', 'fresh', 'mix', 'mixed', 'veg', 'served', 'live', 'counter', 'style', 'aur'])
const NEGATIVE = /\b(nahi|nahin|nhi|nai|na|not|no|never|mat)\b|नहीं|नही|नई|ना|मत/
const UNSURE = /\b(ho\s+sakt[aie]|could|should|better|but|par|lekin|magar|thoda|thodi|zara|kuch|khaas|khas|maza|swad)\b|हो सकत|लेकिन|मगर|थोड़ा|थोड़ी|कुछ|ख़ास|खास|मज़ा|मजा|स्वाद/
const GREAT = /\b(great|accha|achha|acha|achchha|achhi|acchi|achi|badhiya|badiya|perfect|mast|excellent|best|superb|awesome|tasty)\b|अच्छा|अच्छी|अच्छे|बढ़िया|बढ़िया|परफेक्ट|ग्रेट|मस्त/
const AVERAGE = /\b(average|avg|theek|thik|thek|theekthak|thikthak|ok|okay|okk|oky|okey|fine|decent|medium|chalega|chal jayega|kaam chalau|normal|so so|thik thak|theek thak)\b|ठीक|ठिक|एवरेज|ओके|ओक|ओकै|फाइन|नॉर्मल|नार्मल|चलेगा|चल जाएगा|सो सो/
const ISSUE = /\b(issue|problem|thanda|thandi|namak|kam|zyada|jyada|kachha|kaccha|late|bekar|bad|kharab|cold|salty|hard|oily)\b|ठंडा|ठंडी|नमक|ज्यादा|ज़्यादा|कच्चा|बेकार|खराब|इशू|प्रॉब्लम/

export interface QuickRating { dish: string; rating: Rating; stage: Stage }

let custom: { great: RegExp; average: RegExp; issue: RegExp | null } | null = null
const anyOf = (list: string[]) => {
  const ws = list.map((w) => w.trim().toLowerCase()).filter((w) => w.length >= 2).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'))
  return ws.length ? new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${ws.join('|')})(?![\\p{L}\\p{M}\\p{N}])`, 'u') : null
}

export function setRatingWords(words: { great: string[]; average: string[]; issue?: string[] } | null) {
  const great = words ? anyOf(words.great) : null
  const average = words ? anyOf(words.average) : null
  custom = great && average ? { great, average, issue: anyOf(words?.issue ?? []) } : null
}

export function venueKey(name: string | null | undefined): string | null {
  const s = String(name ?? '').toLowerCase()
  if (/pushpanjali|पुष्पांजलि/.test(s)) return 'pushpanjali'
  if (/exotica|एक्सोटिका/.test(s)) return 'exotica'
  if (/manaktala/.test(s)) return 'manaktala'
  if (/restro|restaurant|cafe|रेस्ट्रो/.test(s)) return 'restro'
  return null
}

export function stageFor(section: string, place: string | null, fnVenue: string | null, said: string | null): Stage {
  if (said === 'base' || said === 'venue') return said
  const at = venueKey(place) ?? venueKey(fnVenue)
  return at && (EXOTICA_SECTIONS.test(section) ? 'exotica' : 'pushpanjali') === at ? 'base' : 'venue'
}

const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []

export function ratingOf(clause: string): Rating | null {
  const s = clause.toLowerCase()
  if (ISSUE.test(s) || custom?.issue?.test(s)) return 'issue'
  const neg = NEGATIVE.test(s) || UNSURE.test(s)
  if ((custom?.great ?? GREAT).test(s)) return neg ? 'issue' : 'great'
  if ((custom?.average ?? AVERAGE).test(s)) return neg ? 'issue' : 'average'
  return null
}

function dishIn(clause: string, dishes: TastingDish[]): TastingDish | null {
  const said = new Set(words(clause))
  let best: TastingDish | null = null
  let bestScore = 0
  let tie = false
  for (const d of dishes) {
    const key = words(d.name).filter((w) => w.length >= 3 && !STOP.has(w))
    if (!key.length) continue
    const hit = key.filter((w) => said.has(w)).length
    if (!hit) continue
    const score = hit / key.length + hit
    if (score > bestScore) { best = d; bestScore = score; tie = false } else if (score === bestScore) tie = true
  }
  return tie ? null : best
}

export function quickRead(transcript: string, dishes: TastingDish[], fnVenue: string | null): QuickRating[] | null {
  const clauses = transcript.split(/[,.;!?।\n]|\b(?:aur|and|phir|then)\b|और|फिर/i).map((c) => c.trim()).filter((c) => words(c).length)
  if (!clauses.length) return null
  const out = new Map<string, QuickRating>()
  for (const c of clauses) {
    const dish = dishIn(c, dishes)
    const rating = ratingOf(c)
    if (!dish && !rating && words(c).length <= 2) continue
    if (!dish || !rating || rating === 'issue') return null
    const lc = c.toLowerCase()
    const said = /\bbase\b|बेस/.test(lc) ? 'base' : /\bvenue\b|वेन्यू/.test(lc) ? 'venue' : null
    out.set(dish.name, { dish: dish.name, rating, stage: stageFor(`${dish.section} ${dish.group ?? ''}`, venueKey(c) ? c : null, fnVenue, said) })
  }
  return out.size ? [...out.values()] : null
}
