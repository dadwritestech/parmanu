import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildWorkingSet } from '../brief/workingset';
import { runCapsule } from '../capsule/capsule';
import { keywordsOf } from '../context/files';
import { changedFiles } from '../git/git';
import type { ToolSchema } from '../llm/types';
import { READ_ONLY_TOOLS } from '../tools/index';
import { itemText, type TodoItem } from './phases';
import { brief, budgetFor, type RunState, workingSetTokens } from './shared';

export interface Diagnosis {
  symptom: string;
  cause: string;
  evidence: string;
  next_action: string;
}

const str = { type: 'string' };

export const SUBMIT_DIAGNOSIS: ToolSchema = {
  name: 'submit_diagnosis',
  description: 'Submit why the last attempt failed. evidence must be copied exactly from the failure report or a file.',
  parameters: {
    type: 'object',
    properties: { symptom: str, cause: str, evidence: str, next_action: str },
    required: ['symptom', 'cause', 'evidence', 'next_action'],
  },
};

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

export function parseDiagnosis(a: Record<string, unknown> | undefined): Diagnosis {
  return { symptom: text(a?.symptom), cause: text(a?.cause), evidence: text(a?.evidence), next_action: text(a?.next_action) };
}

const squash = (t: string) => t.replace(/\s+/g, ' ').trim();

/** A diagnosis must rest on something the run really saw: the failure report, a tool output, or a file. */
export function evidenceProblem(evidence: string, sources: string[]): string | null {
  const e = squash(evidence);
  if (e.length < 8) return 'evidence must quote at least 8 characters of real output or code';
  if (sources.some((s) => squash(s).includes(e))) return null;
  return 'evidence must be copied exactly from the failure report, a tool output or a file; this text appears in none of them';
}

export const diagnosisText = (d: Diagnosis) =>
  [
    'Diagnosis of the last attempt:',
    `- Symptom: ${d.symptom}`,
    `- Cause: ${d.cause}`,
    `- Evidence: "${d.evidence}"`,
    `- Do next: ${d.next_action}`,
  ].join('\n');

/**
 * After a failed attempt, a short read-only capsule names the root cause before anyone tries again.
 * Returns null when it cannot give a grounded diagnosis in time; the retry then goes ahead without one.
 */
export async function diagnose(s: RunState, item: TodoItem, failure: string): Promise<Diagnosis | null> {
  const { root, ledger } = s.deps;
  const label = `diagnose ${item.id}`;
  const files = [...new Set([...item.files, ...item.new_files, ...changedFiles(root, s.base), ...s.references])];
  const sources = () => [
    failure,
    ...ledger.ofType('tool_call').filter((e) => e.label === label).map((e) => String(e.output ?? '')),
    ...files.map((f) => join(root, f)).filter((p) => existsSync(p)).map((p) => readFileSync(p, 'utf8')),
  ];
  const r = await runCapsule({
    llm: s.deps.llm,
    brief: brief(s, 'diagnose', {
      item: itemText(item, failure),
      workingSet: buildWorkingSet(root, files, keywordsOf(item.text), workingSetTokens(s)),
    }),
    tools: READ_ONLY_TOOLS,
    finish: SUBMIT_DIAGNOSIS,
    ctx: s.ctx,
    budget: budgetFor(s, 4),
    label,
    validateFinish: (a) => {
      const d = parseDiagnosis(a);
      if (!d.cause || !d.next_action) return 'cause and next_action must not be empty';
      return evidenceProblem(d.evidence, sources());
    },
    finishOnLastTurn: true,
  });
  if (r.status !== 'finished') return null;
  const d = parseDiagnosis(r.finishArgs);
  ledger.append('diagnosis', { id: item.id, ...d });
  return d;
}
