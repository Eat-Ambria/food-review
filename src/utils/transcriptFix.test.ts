import { describe, it, expect } from 'vitest'
import { applyCorrections, suggestCorrections, wordDiff, editNotice, FOOD_WORDS, type FixRule } from './transcriptFix'

const r = (id: number, from: string, to: string, scope: 'food' | 'always' = 'always'): FixRule => ({ id, from, to, scope })

describe('applyCorrections', () => {
  it('returns the same string with no rules', () => {
    const t = 'waiter ko tips di'
    expect(applyCorrections(t, []).text).toBe(t)
  })
  it('matches whole words only', () => {
    const rules = [r(1, 'tips', 'dips')]
    expect(applyCorrections('tipsy stips', rules).text).toBe('tipsy stips')
    expect(applyCorrections('tips', rules).text).toBe('dips')
  })
  it('food scope needs a food word nearby', () => {
    const rules = [r(1, 'tips', 'dips', 'food')]
    expect(applyCorrections('tips ki counter khatam', rules).text).toBe('dips ki counter khatam')
    expect(applyCorrections('waiter ko tips di', rules).text).toBe('waiter ko tips di')
  })
  it('food scope can use extra food words', () => {
    expect(applyCorrections('waiter ko tips di', [r(1, 'tips', 'dips', 'food')], new Set(['waiter'])).text).toBe('waiter ko dips di')
  })
  it('always scope applies anywhere', () => {
    expect(applyCorrections('waiter ko tips di', [r(1, 'tips', 'dips')]).text).toBe('waiter ko dips di')
  })
  it('handles multi-word rules and longest wins', () => {
    const rules = [r(1, 'gold', 'Golden'), r(2, 'gold coin', 'Golden Coin')]
    expect(applyCorrections('gold coin was cold', rules).text).toBe('Golden Coin was cold')
  })
  it('does not chain', () => {
    expect(applyCorrections('a', [r(1, 'a', 'b'), r(2, 'b', 'c')]).text).toBe('b')
  })
  it('preserves case', () => {
    const rules = [r(1, 'tips', 'dips')]
    expect(applyCorrections('Tips mile', rules).text).toBe('Dips mile')
    expect(applyCorrections('TIPS mile', rules).text).toBe('DIPS mile')
  })
  it('works for Devanagari, whole word only', () => {
    const rules = [r(1, 'टिप्स', 'डिप्स')]
    expect(applyCorrections('टिप्स खत्म', rules).text).toBe('डिप्स खत्म')
    expect(applyCorrections('टिप्सी', rules).text).toBe('टिप्सी')
  })
  it('treats nukta forms as equal', () => {
    const rules = [r(1, 'क़ीमा', 'keema')]
    expect(applyCorrections('क़ीमा', rules).text).toBe('keema')
    expect(applyCorrections('क़ीमा', rules).text).toBe('keema')
  })
  it('does not split on ZWJ', () => {
    expect(applyCorrections('क‍प', [r(1, 'क', 'x')]).text).toBe('क‍प')
  })
  it('keeps punctuation and counts', () => {
    const res = applyCorrections('tips, tips. other tips!', [r(7, 'tips', 'dips')])
    expect(res.text).toBe('dips, dips. other dips!')
    expect(res.applied).toEqual([{ id: 7, from: 'tips', to: 'dips', count: 3 }])
  })
  it('exports food words', () => { expect(FOOD_WORDS.has('khana')).toBe(true) })
})

describe('suggestCorrections', () => {
  it('suggests tips -> dips with context', () => {
    const s = suggestCorrections('waiter ne tips ki counter khali tha', 'waiter ne dips ki counter khali tha')
    expect(s).toHaveLength(1)
    expect(s[0].from).toBe('tips')
    expect(s[0].to).toBe('dips')
    expect(s[0].before).toContain('tips')
    expect(s[0].after).toContain('dips')
  })
  it('ignores pure insertions and deletions', () => {
    expect(suggestCorrections('one two three', 'one two three four')).toEqual([])
    expect(suggestCorrections('one two three four', 'one two three')).toEqual([])
  })
  it('returns nothing for a full rewrite', () => {
    expect(suggestCorrections('a1 b2 c3 d4 e5 f6 g7 h8', 'x1 y2 z3 w4 v5 u6 t7 s8')).toEqual([])
  })
  it('skips numbers, stopwords and short words', () => {
    expect(suggestCorrections('ek 5 plate aaya aur dal thi', 'ek 6 plate aaya aur dal thi')).toEqual([])
    expect(suggestCorrections('khana accha tha yaar bahut', 'khana accha hai yaar bahut')).toEqual([])
    expect(suggestCorrections('khana x tha yaar bahut accha', 'khana yz tha yaar bahut accha')).toEqual([])
  })
  it('caps at 5', () => {
    const o = 'aa1 xx bb1 xx cc1 xx dd1 xx ee1 xx ff1 xx gg1 xx hh1 xx ii1 xx jj1 xx kk1 xx'
    const n = 'aa2 xx bb2 xx cc2 xx dd2 xx ee2 xx ff2 xx gg2 xx hh2 xx ii2 xx jj2 xx kk2 xx'
    expect(suggestCorrections(o, n).length).toBeLessThanOrEqual(5)
  })
  it('allows Hindi to Latin', () => {
    const s = suggestCorrections('aaj टिप्स khatam hai bhai bohot jaldi', 'aaj dips khatam hai bhai bohot jaldi')
    expect(s[0]?.to).toBe('dips')
  })
  it('does not crash on huge input', () => {
    const big = Array.from({ length: 900 }, (_, i) => 'w' + i).join(' ')
    expect(() => suggestCorrections(big, big + ' extra')).not.toThrow()
    expect(suggestCorrections(big, big.replace('w5 ', 'q5 '))).toEqual([])
  })
})

describe('wordDiff', () => {
  it('groups changes', () => {
    expect(wordDiff('a b c', 'a x c')).toEqual([
      { op: 'eq', text: 'a' }, { op: 'del', text: 'b' }, { op: 'ins', text: 'x' }, { op: 'eq', text: 'c' },
    ])
  })
  it('handles identical and huge input', () => {
    expect(wordDiff('a b', 'a b')).toEqual([{ op: 'eq', text: 'a b' }])
    const big = Array.from({ length: 900 }, (_, i) => 'w' + i).join(' ')
    expect(wordDiff(big, big + ' z').map((p) => p.op)).toEqual(['del', 'ins'])
  })
})

describe('editNotice', () => {
  const kd = { category: 'Kitchen', item: 'Dips', summary: 'Dips ran out' }
  const ft = { category: 'F&B Service', item: 'Tips', summary: 'Waiter asked for tips' }
  it('none when nothing new', () => {
    expect(editNotice([], []).kind).toBe('none')
    expect(editNotice([kd], [kd]).kind).toBe('none')
  })
  it('new when old was empty', () => {
    expect(editNotice([], [kd]).kind).toBe('new')
  })
  it('changed with was-label', () => {
    const n = editNotice([ft], [kd])
    expect(n.kind).toBe('changed')
    expect(n.title).toBe('Issue corrected')
    expect(n.body).toBe('Kitchen: Dips: Dips ran out (was F&B Service: Tips)')
  })
  it('counts several', () => {
    const n = editNotice([ft], [kd, { category: 'Beverage', item: 'Tea', summary: 's' }])
    expect(n.title).toBe('2 issues corrected')
    expect(n.body.endsWith('(+1 more)')).toBe(true)
  })
})
