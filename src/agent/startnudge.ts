/**
 * The start reminder. On six large pull requests the 27B made its first change to the project after 12 to 22 minutes of
 * an hour, and once never: that run left six trial scripts and no fix. Three of the six were cut off by the clock. The
 * model cannot see the time, so the harness tells it.
 */

/** Shares of the run's time at which a project without a change is pointed out. */
export const START_AT = [1 / 6, 1 / 3, 1 / 2];

export const startMessage = (used: number, total: number) =>
  `TIME: ${used} of ${total} minutes are used and no file of the project has been changed yet (trial scripts do not count). When the time is up, only what is in the project's files counts.
If the task asks for a change, start it now: in your next reply, edit the real source file with the simplest version that could work, even if parts are still unclear. Then run it and correct it; that will answer your open questions faster than more reading. Tests, docs and the other parts the task asks for need time too.`;

/** ANU_START=1 turns the reminder on. */
export const startNudgeFromEnv = (env: Record<string, string | undefined>): boolean => env.ANU_START === '1';
