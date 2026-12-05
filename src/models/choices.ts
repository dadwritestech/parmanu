import type { LocalModel } from './local';
import type { Registry } from './registry';

/** One line of the model picker / --list-models: ref is what /model and --model take. */
export interface ModelChoice {
  ref: string;
  label: string;
}

/** The server's models (loaded first, as listLocal sorts them), local models.json entries, then each provider's models. */
export function choicesFrom(reg: Registry, local: LocalModel[]): ModelChoice[] {
  const out: ModelChoice[] = local.map((m) => ({ ref: m.id, label: m.loaded ? `${m.id}  ● loaded` : m.id }));
  for (const m of reg.providers.local?.models ?? [])
    if (!out.some((c) => c.ref === m.id)) out.push({ ref: m.id, label: m.name ? `${m.id}  ${m.name}` : m.id });
  for (const name of Object.keys(reg.providers)
    .filter((n) => n !== 'local')
    .sort())
    for (const m of reg.providers[name]!.models) {
      const ref = `${name}/${m.id}`;
      out.push({ ref, label: m.name ? `${ref}  ${m.name}` : ref });
    }
  return out;
}

export function filterChoices(choices: ModelChoice[], query: string): ModelChoice[] {
  const q = query.trim().toLowerCase();
  return q ? choices.filter((c) => c.label.toLowerCase().includes(q)) : choices;
}
