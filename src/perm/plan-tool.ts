import type { Tool } from '../tools/types';
import type { Mode, Permissions } from './policy';

/** The user's answer to a plan: go ahead in a mode, or stay in plan mode with their feedback. */
export type PlanAnswer = { go: Mode } | { keep: string };

/**
 * exit_plan_mode: in plan mode the model calls it with its plan; the user approves it (plan mode ends, the chat goes
 * back to the mode it came from, or to another the user picks) or keeps plan mode on with feedback.
 */
export function exitPlanTool(perms: Permissions, approve: ((plan: string) => Promise<PlanAnswer>) | undefined, changed: () => void): Tool {
  return {
    readOnly: true,
    schema: {
      name: 'exit_plan_mode',
      description:
        'Plan mode only: when your research is done, present your plan for the user to approve. Files and commands stay blocked until they do.',
      parameters: {
        type: 'object',
        properties: { plan: { type: 'string', description: 'The plan, in markdown: what you will change, where, and how you will check it.' } },
        required: ['plan'],
      },
    },
    async run(args) {
      if (perms.mode !== 'plan') return 'Plan mode is not on: go ahead with the work.';
      const plan = typeof args.plan === 'string' ? args.plan.trim() : '';
      if (!plan) return 'Put the plan in the "plan" argument.';
      if (!approve) return 'Nobody can approve a plan here; stay in plan mode and give the plan in your answer.';
      const a = await approve(plan);
      if ('keep' in a) {
        return `The user kept plan mode on.${a.keep ? ` Their feedback: ${a.keep}` : ''} Revise the plan and call exit_plan_mode again.`;
      }
      perms.setMode(a.go);
      changed();
      return `The user approved the plan. Plan mode is off (mode: ${a.go}); carry the plan out now.`;
    },
  };
}
