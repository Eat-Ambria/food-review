// Admin page: approve or reject word fixes learned from edits, manage the rules, and review the edit history.
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import {
  addCorrectionRule, deleteCorrectionRule, fetchCorrectionRules, fetchTranscriptEdits, updateCorrectionRule,
  type CorrectionRule, type TranscriptEditRow,
} from '../../services/correctionService'
import { applyCorrections } from '../../utils/transcriptFix'
import { Alert, Card, EmptyState, ListSkeleton, PageHeader, SectionHeader, Segmented, Switch } from '../../components/ui/Layout'
import { Badge } from '../../components/ui/Badge'
import { Button } from '../../components/ui/Button'
import { Modal } from '../../components/ui/Modal'
import { inputClass } from '../../components/ui/Field'
import { CategoryChip } from '../../components/CategoryChip'
import { DiffText } from '../../components/DiffText'
import { personName } from '../../utils/personName'

type Tab = 'suggested' | 'rules' | 'history'
type Scope = CorrectionRule['scope']
const stamp = (iso: string) => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })
const SCOPES = [['food', 'Food talk only'], ['always', 'Everywhere']] as const

function levenshtein(a: string, b: string): number {
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0]
    dp[0] = i
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j]
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1))
      prev = tmp
    }
  }
  return dp[b.length]
}
const script = (s: string) => (/[ऀ-ॿ]/.test(s) ? 'dev' : 'latn')
function looksAlike(a: string, b: string) {
  const x = a.toLowerCase(), y = b.toLowerCase()
  if (script(x) !== script(y)) return false
  return levenshtein(x, y) / Math.max(x.length, y.length, 1) <= 0.5
}

function Arrow({ r }: { r: CorrectionRule }) {
  return <span className="text-sm font-bold">{r.from_text} <span className="font-normal text-muted">→</span> {r.to_text}</span>
}

function SuggestedRow({ r, busy, onApprove, onReject }: { r: CorrectionRule; busy: boolean; onApprove: (scope: Scope, hint: boolean) => void; onReject: () => void }) {
  const [scope, setScope] = useState<Scope>('food')
  const [hint, setHint] = useState(true)
  const people = r.suggested_by?.length ?? 0
  return (
    <li className="p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Arrow r={r} />
        <Badge>{r.suggested_count}×</Badge>
        <span className="text-xs text-muted">by {people} {people === 1 ? 'person' : 'people'}</span>
        {looksAlike(r.from_text, r.to_text) && <Badge tone="ok">looks alike</Badge>}
      </div>
      {r.examples?.length > 0 && (
        <ul className="mt-2 space-y-1">
          {r.examples.slice(0, 3).map((e, i) => (
            <li key={i} className="text-xs text-ink/75"><span className="text-danger">{e.before}</span> → <span className="font-semibold">{e.after}</span></li>
          ))}
        </ul>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <Segmented value={scope} onChange={setScope} options={SCOPES} label="Where to apply" />
        <label className="flex items-center gap-2 text-sm"><Switch checked={hint} onChange={() => setHint(!hint)} label="Use as speech hint" />Use as speech hint</label>
        <div className="ml-auto flex gap-2">
          <Button size="sm" variant="secondary" disabled={busy} onClick={onReject}>Reject</Button>
          <Button size="sm" loading={busy} onClick={() => onApprove(scope, hint)}>Approve</Button>
        </div>
      </div>
    </li>
  )
}

function RuleRow({ r, busy, onPatch, onDelete }: { r: CorrectionRule; busy: boolean; onPatch: (p: Parameters<typeof updateCorrectionRule>[1]) => void; onDelete: () => void }) {
  const disabled = r.status === 'disabled'
  return (
    <li className="p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Arrow r={r} />
        {disabled && <Badge>disabled</Badge>}
        <span className="text-xs text-muted">applied {r.applied_count}×</span>
        {r.reverted_count >= 2 && <Badge tone="warn">{r.reverted_count} people undid this fix</Badge>}
        {r.reverted_count === 1 && <span className="text-xs text-muted">undone once</span>}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <Segmented value={r.scope} onChange={(scope) => onPatch({ scope })} options={SCOPES} label="Where to apply" />
        <label className="flex items-center gap-2 text-sm"><Switch checked={r.stt_hint} disabled={busy} onChange={() => onPatch({ stt_hint: !r.stt_hint })} label="Use as speech hint" />Speech hint</label>
        <div className="ml-auto flex gap-2">
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => onPatch({ status: disabled ? 'approved' : 'disabled' })}>{disabled ? 'Enable' : 'Disable'}</Button>
          <Button size="sm" variant="ghost" disabled={busy} className="hover:bg-danger-soft! hover:text-danger!" onClick={onDelete}>Delete</Button>
        </div>
      </div>
    </li>
  )
}

function HistoryRow({ e }: { e: TranscriptEditRow }) {
  const oldI = e.old_issues ?? [], newI = e.new_issues ?? []
  const notify = e.notify_kind === 'changed' ? 'POCs notified' : e.notify_kind === 'new' ? 'new issues notified' : e.notify_kind === 'superseded' ? 'superseded by a later edit' : e.finished_at ? 'no notification' : 'still checking'
  return (
    <li className="p-4">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <span className="text-xs text-muted">{stamp(e.created_at)}</span>
        <span className="text-xs text-muted">by <span className="font-semibold text-ink/80">{personName(e.actor_name) || 'Unknown'}</span></span>
        {e.actor_is_owner ? <Badge tone="accent">own recording</Badge> : <Badge>{(e.actor_roles ?? []).join(', ') || 'no role'}</Badge>}
        <Badge>{notify}</Badge>
      </div>
      {e.note && <p className="mt-2 text-sm font-bold">{e.note}</p>}
      <div className="mt-2 rounded-lg border border-line bg-surface px-3 py-2"><DiffText before={e.old_transcript} after={e.new_transcript} /></div>
      <div className="mt-2 grid gap-2 text-sm sm:grid-cols-2">
        {([['Before', oldI], ['After', newI]] as const).map(([label, list]) => (
          <div key={label}>
            <p className="text-xs font-semibold text-muted">{label}</p>
            {list.length === 0 ? <p className="text-xs text-muted">{label === 'After' && !e.finished_at ? 'Still checking' : 'No issues'}</p> : (
              <ul className="mt-1 space-y-1">
                {list.map((i, n) => (
                  <li key={n} className="flex flex-wrap items-center gap-1.5"><CategoryChip name={i.category} />{i.item && <span className="font-semibold">{i.item}</span>}</li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </div>
      <p className="mt-1.5 text-xs text-muted">Recording by {personName(e.recorded_by_name) || 'Unknown'}</p>
    </li>
  )
}

export function CorrectionsPage() {
  const [tab, setTab] = useState<Tab>('suggested')
  const [rules, setRules] = useState<CorrectionRule[] | null>(null)
  const [edits, setEdits] = useState<TranscriptEditRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<number | null>(null)
  const [toDelete, setToDelete] = useState<CorrectionRule | null>(null)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [newScope, setNewScope] = useState<Scope>('food')
  const [sample, setSample] = useState('')

  const load = useCallback(async () => {
    try { setRules(await fetchCorrectionRules()); setError(null) } catch (e) { setError((e as Error).message) }
  }, [])
  useEffect(() => { void load() }, [load])
  useEffect(() => {
    if (tab !== 'history' || edits) return
    fetchTranscriptEdits().then(setEdits).catch((e: Error) => setError(e.message))
  }, [tab, edits])

  const run = async (id: number | null, fn: () => Promise<void>) => {
    setBusyId(id)
    setError(null)
    try { await fn(); await load() } catch (e) { setError((e as Error).message) }
    setBusyId(null)
  }

  const suggested = useMemo(() => (rules ?? []).filter((r) => r.status === 'suggested').sort((a, b) => b.suggested_count - a.suggested_count), [rules])
  const active = useMemo(() => (rules ?? []).filter((r) => r.status === 'approved' || r.status === 'disabled'), [rules])
  const tried = useMemo(() => sample.trim()
    ? applyCorrections(sample, active.filter((r) => r.status === 'approved').map((r) => ({ id: r.id, from: r.from_text, to: r.to_text, scope: r.scope })))
    : null, [sample, active])

  const add = (e: FormEvent) => {
    e.preventDefault()
    if (from.trim().length < 2 || to.trim().length < 2) return
    void run(null, async () => { await addCorrectionRule(from.trim(), to.trim(), newScope); setFrom(''); setTo('') })
  }

  return (
    <div>
      <PageHeader title="Corrections" description="Word fixes learned from edited recordings. Approved fixes are applied to new recordings and sent to speech-to-text as hints." />
      <Segmented value={tab} onChange={setTab} label="Section" className="mb-4"
        options={[['suggested', `Suggested${suggested.length ? ` (${suggested.length})` : ''}`], ['rules', 'Rules'], ['history', 'Edit history']] as const} />
      {error && <Alert className="mb-4">{error}</Alert>}

      {tab === 'suggested' && (rules === null ? <ListSkeleton label="Loading word fixes" />
        : suggested.length === 0 ? <EmptyState icon="pencil" title="No suggestions" description="When people fix a word in a recording, the fix shows up here for you to approve." />
        : <Card as="div"><ul className="divide-y divide-line">{suggested.map((r) => (
            <SuggestedRow key={r.id} r={r} busy={busyId === r.id}
              onApprove={(scope, hint) => void run(r.id, () => updateCorrectionRule(r.id, { status: 'approved', scope, stt_hint: hint }))}
              onReject={() => void run(r.id, () => updateCorrectionRule(r.id, { status: 'rejected' }))} />
          ))}</ul></Card>)}

      {tab === 'rules' && (
        <div className="space-y-6">
          <Card as="div" className="p-4">
            <SectionHeader title="Add a rule" description="Replace a wrongly heard word with the right one." />
            <form onSubmit={add} className="mt-3 flex flex-wrap items-center gap-2">
              <input aria-label="Heard as" placeholder="Heard as (e.g. tips)" value={from} onChange={(e) => setFrom(e.target.value)} maxLength={60} className={inputClass('md', 'w-44')} />
              <span className="text-muted">→</span>
              <input aria-label="Should be" placeholder="Should be (e.g. dips)" value={to} onChange={(e) => setTo(e.target.value)} maxLength={60} className={inputClass('md', 'w-44')} />
              <Segmented value={newScope} onChange={setNewScope} options={SCOPES} label="Where to apply" />
              <Button type="submit" disabled={from.trim().length < 2 || to.trim().length < 2}>Add</Button>
            </form>
          </Card>
          <Card as="div" className="p-4">
            <SectionHeader title="Try it" description="Type a sentence to see what the approved rules would change." />
            <textarea aria-label="Sample sentence" value={sample} onChange={(e) => setSample(e.target.value)} rows={2} className={inputClass('md', 'mt-3 h-auto py-2.5')} />
            {tried && (
              <p className="mt-2 text-sm">
                {tried.applied.length === 0 ? <span className="text-muted">No rule applies.</span> : <><b>Result:</b> {tried.text}</>}
              </p>
            )}
          </Card>
          {rules === null ? <ListSkeleton label="Loading rules" />
            : active.length === 0 ? <EmptyState icon="pencil" title="No rules yet" description="Approved word fixes are listed here." />
            : <Card as="div"><ul className="divide-y divide-line">{active.map((r) => (
                <RuleRow key={r.id} r={r} busy={busyId === r.id}
                  onPatch={(p) => void run(r.id, () => updateCorrectionRule(r.id, p))} onDelete={() => setToDelete(r)} />
              ))}</ul></Card>}
        </div>
      )}

      {tab === 'history' && (edits === null ? (error ? null : <ListSkeleton label="Loading edit history" />)
        : edits.length === 0 ? <EmptyState icon="pencil" title="No edits yet" description="Edited recordings, with the original text, will be listed here." />
        : <Card as="div"><ul className="divide-y divide-line">{edits.map((e) => <HistoryRow key={e.id} e={e} />)}</ul></Card>)}

      <Modal open={!!toDelete} title="Delete this rule?" onClose={() => setToDelete(null)}
        footer={<>
          <Button variant="secondary" onClick={() => setToDelete(null)}>Cancel</Button>
          <Button variant="danger" onClick={() => { const r = toDelete; setToDelete(null); if (r) void run(r.id, () => deleteCorrectionRule(r.id)) }}>Delete</Button>
        </>}>
        <p className="text-sm text-muted">{toDelete && <><b className="text-ink">{toDelete.from_text} → {toDelete.to_text}</b> will stop being applied. Use Disable to keep it for later.</>}</p>
      </Modal>
    </div>
  )
}
