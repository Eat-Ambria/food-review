// Admin card to edit the words and phrases that mark a dish Great, Average or Issue in a spoken food tasting review.
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { addTastingWord, listTastingWords, removeTastingWord, syncRatingWords, type TastingWord } from '../../services/tastingService'
import { Button } from '../../components/ui/Button'
import { inputClass } from '../../components/ui/Field'
import { Alert, Card, SectionHeader } from '../../components/ui/Layout'
import { Icon } from '../../components/Icon'

type Kind = 'great' | 'average' | 'issue'
const KINDS: { key: Kind; title: string; hint: string; chip: string; hover: string }[] = [
  { key: 'great', title: 'Great', hint: 'e.g. badhiya, mast', chip: 'bg-ok-soft text-ok', hover: 'hover:bg-ok/15' },
  { key: 'average', title: 'Average', hint: 'e.g. theek, chalega', chip: 'bg-warn-soft text-warn', hover: 'hover:bg-warn/15' },
  { key: 'issue', title: 'Issue', hint: 'e.g. achi nahi, kuch khaas nahi', chip: 'bg-danger-soft text-danger', hover: 'hover:bg-danger/15' },
]

function WordGroup({ kind, words, onAdd, onRemove }: {
  kind: (typeof KINDS)[number]; words: TastingWord[]; onAdd: (k: Kind, w: string) => Promise<void>; onRemove: (id: string) => void
}) {
  const [text, setText] = useState('')
  const submit = async (e: FormEvent) => { e.preventDefault(); if (text.trim().length < 2) return; await onAdd(kind.key, text); setText('') }
  return (
    <div>
      <p className="text-sm font-semibold text-ink">{kind.title}<span className="ml-2 font-semibold text-muted">{words.length}</span></p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {words.length === 0 && <p className="text-sm text-muted">No words yet.</p>}
        {words.map((w) => (
          <span key={w.id} className={`inline-flex items-center gap-0.5 rounded-full py-1 pl-3 pr-1 text-[13px] font-semibold ${kind.chip}`}>
            {w.word}
            <button type="button" onClick={() => onRemove(w.id)} aria-label={`Remove ${w.word}`} className={`rounded-full p-0.5 transition-colors ${kind.hover}`}>
              <Icon name="x" className="size-3.5" />
            </button>
          </span>
        ))}
      </div>
      <form onSubmit={(e) => void submit(e)} className="mt-3 flex gap-2">
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder={`Add ${kind.key === 'great' ? 'a' : 'an'} ${kind.title} word or phrase, ${kind.hint}`} maxLength={40}
          aria-label={`New ${kind.title} word or phrase`} className={inputClass('md', 'flex-1')} />
        <Button type="submit" variant="secondary" disabled={text.trim().length < 2}><Icon name="plus" />Add</Button>
      </form>
    </div>
  )
}

export function TastingWordsCard() {
  const [words, setWords] = useState<TastingWord[]>([])
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try { setWords(await listTastingWords()); setError(null) } catch (e) { setError((e as Error).message) }
    void syncRatingWords()
  }, [])
  useEffect(() => { void load() }, [load])

  const add = async (k: Kind, w: string) => {
    try { await addTastingWord(k, w) } catch (e) { setError((e as Error).message) }
    await load()
  }
  const remove = async (id: string) => {
    try { await removeTastingWord(id) } catch (e) { setError((e as Error).message) }
    await load()
  }

  return (
    <Card as="section" className="p-5 md:p-6">
      <SectionHeader title="Food tasting words"
        description={<>When staff say one of these after a dish name, the dish is marked Great, Average or Issue. Add both spellings, e.g. <b className="text-ink">theek</b> and <b className="text-ink">ठीक</b>. A Great or Average word said with &ldquo;nahi&rdquo;, &ldquo;ho sakta tha&rdquo; or &ldquo;par&rdquo; is never marked Great; it goes to the AI, which marks it an Issue when it is one.</>} />
      {error && <Alert tone="danger" className="mt-4">{error}</Alert>}
      <div className="mt-4 space-y-6">
        {KINDS.map((k) => (
          <WordGroup key={k.key} kind={k} words={words.filter((w) => w.rating === k.key)} onAdd={add} onRemove={(id) => void remove(id)} />
        ))}
      </div>
    </Card>
  )
}
