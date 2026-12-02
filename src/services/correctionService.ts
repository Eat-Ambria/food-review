// Admin-only access to learned word fixes and the transcript edit history (protected by admin row-level security).
import { supabase } from '../lib/supabase'

export interface CorrectionRule {
  id: number; from_text: string; to_text: string; status: 'suggested' | 'approved' | 'rejected' | 'disabled'
  scope: 'food' | 'always'; stt_hint: boolean; suggested_count: number; suggested_by: string[]
  reverted_count: number; applied_count: number; examples: { edit_id?: number; before?: string; after?: string }[]
  created_at: string; last_suggested_at: string | null
}

export interface HistoryIssue { category?: string | null; item?: string | null; summary?: string | null }

export interface TranscriptEditRow {
  id: number; created_at: string; submission_id: string; actor_name: string | null; actor_roles: string[]; actor_is_owner: boolean
  recorded_by_name: string | null; note: string | null; old_transcript: string; new_transcript: string
  old_issues: HistoryIssue[] | null; new_issues: HistoryIssue[] | null
  notify_kind: 'none' | 'new' | 'changed' | 'superseded' | null; finished_at: string | null
}

export async function fetchCorrectionRules(): Promise<CorrectionRule[]> {
  const { data, error } = await supabase.from('correction_rules').select('*').order('suggested_count', { ascending: false }).order('created_at', { ascending: false }).limit(500)
  if (error) throw new Error('Could not load word fixes. ' + error.message)
  return (data ?? []) as CorrectionRule[]
}

export async function updateCorrectionRule(id: number, patch: { status?: CorrectionRule['status']; scope?: CorrectionRule['scope']; stt_hint?: boolean }): Promise<void> {
  const { error } = await supabase.from('correction_rules').update(patch).eq('id', id)
  if (error) throw new Error('Could not save. ' + error.message)
}

export async function addCorrectionRule(from: string, to: string, scope: CorrectionRule['scope']): Promise<void> {
  const { error } = await supabase.from('correction_rules').insert({ from_text: from, to_text: to, scope, status: 'approved' })
  if (error) throw new Error(error.code === '23505' ? 'That fix already exists.' : 'Could not add. ' + error.message)
}

export async function deleteCorrectionRule(id: number): Promise<void> {
  const { error } = await supabase.from('correction_rules').delete().eq('id', id)
  if (error) throw new Error('Could not delete. ' + error.message)
}

export async function fetchTranscriptEdits(limit = 200): Promise<TranscriptEditRow[]> {
  const { data, error } = await supabase.from('transcript_edits')
    .select('id, created_at, submission_id, actor_name, actor_roles, actor_is_owner, recorded_by_name, note, old_transcript, new_transcript, old_issues, new_issues, notify_kind, finished_at')
    .order('created_at', { ascending: false }).limit(limit)
  if (error) throw new Error('Could not load the edit history. ' + error.message)
  return (data ?? []) as TranscriptEditRow[]
}
