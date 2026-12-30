// Tests for reading simple spoken tasting reviews on the phone.
import { describe, expect, it } from 'vitest'
import { quickRead, ratingOf, stageFor } from './voiceTasting'

const dishes = [
  { name: 'Paneer Tikka Shashlik', section: 'Tandoori Snacks' },
  { name: 'Ananas Tikka', section: 'Tandoori Snacks' },
  { name: 'Gulab Jamun', section: 'Hot Desserts' },
  { name: 'Boondi Raita', section: 'Yogurt Station' },
  { name: 'Mixed Vegetable Raita', section: 'Yogurt Station' },
  { name: 'Aloo Tikki Chaat', section: 'Chaat' },
]

describe('ratingOf', () => {
  it('reads praise, so-so and problems', () => {
    expect(ratingOf('paneer tikka great')).toBe('great')
    expect(ratingOf('gulab jamun bahut badhiya tha')).toBe('great')
    expect(ratingOf('raita theek tha')).toBe('average')
    expect(ratingOf('naan thanda tha')).toBe('issue')
    expect(ratingOf('accha nahi tha')).toBe('issue')
    expect(ratingOf('पनीर अच्छा था')).toBe('great')
    expect(ratingOf('dal okay thi')).toBe('average')
    expect(ratingOf('raita theek thak')).toBe('average')
    expect(ratingOf('naan fine tha')).toBe('average')
    expect(ratingOf('दाल ओके थी')).toBe('average')
    expect(ratingOf('पनीर ठीक ठाक')).toBe('average')
    expect(ratingOf('दाल ठीक नहीं थी')).toBe('issue')
  })
})

describe('stageFor', () => {
  it('uses the kitchen rule', () => {
    expect(stageFor('Chaat', null, 'Ambria Exotica', null)).toBe('base')
    expect(stageFor('Tandoori Snacks', null, 'Ambria Exotica', null)).toBe('venue')
    expect(stageFor('Tandoori Snacks', null, 'Ambria Restro', null)).toBe('venue')
    expect(stageFor('Tandoori Snacks', 'Pushpanjali', 'Ambria Restro', null)).toBe('base')
    expect(stageFor('Chaat', null, 'Ambria Restro', 'base')).toBe('base')
    expect(stageFor('Hot Desserts Indian Desserts', null, 'Ambria Exotica', null)).toBe('base')
    expect(stageFor('Pastry European Desserts', null, 'Ambria Exotica', null)).toBe('base')
    expect(stageFor('Phera Menu Halwai & Savoury', null, 'Ambria Exotica', null)).toBe('base')
    expect(stageFor('Hot Desserts Indian Desserts', null, 'Ambria Pushpanjali', null)).toBe('venue')
  })
})

describe('quickRead', () => {
  it('marks simple reviews without the AI', () => {
    expect(quickRead('Paneer tikka great, gulab jamun theek tha', dishes, 'Ambria Restro')).toEqual([
      { dish: 'Paneer Tikka Shashlik', rating: 'great', stage: 'venue' },
      { dish: 'Gulab Jamun', rating: 'average', stage: 'venue' },
    ])
  })
  it('splits on aur and reads base', () => {
    expect(quickRead('boondi raita accha aur paneer tikka base mein badhiya', dishes, 'Ambria Restro')).toEqual([
      { dish: 'Boondi Raita', rating: 'great', stage: 'venue' },
      { dish: 'Paneer Tikka Shashlik', rating: 'great', stage: 'base' },
    ])
  })
  it('leaves unclear or problem reviews to the AI', () => {
    expect(quickRead('raita accha tha', dishes, 'Ambria Restro')).toBeNull()
    expect(quickRead('gulab jamun thanda tha', dishes, 'Ambria Restro')).toBeNull()
    expect(quickRead('sab kuch accha tha', dishes, 'Ambria Restro')).toBeNull()
    expect(quickRead('पनीर टिक्का अच्छा था', dishes, 'Ambria Restro')).toBeNull()
  })
})

describe('admin rating words', () => {
  it('uses the saved Great / Average words, in Hindi too, and falls back when none are saved', async () => {
    const { setRatingWords } = await import('./voiceTasting')
    setRatingWords({ great: ['zabardast', 'लाजवाब'], average: ['thik thak', 'चलेगा'] })
    expect(ratingOf('paneer zabardast tha')).toBe('great')
    expect(ratingOf('dal लाजवाब')).toBe('great')
    expect(ratingOf('raita thik   thak')).toBe('average')
    expect(ratingOf('naan चलेगा')).toBe('average')
    expect(ratingOf('paneer badhiya')).toBeNull()
    expect(ratingOf('paneer zabardast nahi tha')).toBe('issue')
    expect(ratingOf('zabardastt')).toBeNull()
    setRatingWords(null)
    expect(ratingOf('paneer badhiya')).toBe('great')
  })
})

describe('phrases that only sound like praise', () => {
  it('never marks Great when the praise is denied or hedged, so the AI decides', async () => {
    const { setRatingWords } = await import('./voiceTasting')
    setRatingWords(null)
    const dishes = [{ name: 'Dal Makhani', section: 'Indian Main Course' }] as never
    for (const s of ['aj dal achi nahi thi', 'आज दाल अच्छी नहीं थी', 'dal achi nhi thi', 'dal achi na thi', 'dal achi ho sakti thi', 'dal theek thi par thandi',
      'dal kuch khaas nahi', 'dal thodi theek thi', 'दाल अच्छी हो सकती थी', 'dal better ho sakti thi']) {
      expect(['great', 'average']).not.toContain(ratingOf(s))
      expect(quickRead(s, dishes, null)).toBeNull()
    }
    expect(quickRead('dal mast thi', dishes, null)?.[0].rating).toBe('great')
  })

  it('uses the saved Issue phrases', async () => {
    const { setRatingWords } = await import('./voiceTasting')
    setRatingWords({ great: ['mast'], average: ['theek'], issue: ['bas aisa hi'] })
    expect(ratingOf('paneer bas  aisa hi tha')).toBe('issue')
    expect(ratingOf('paneer mast tha')).toBe('great')
    setRatingWords(null)
  })
})
