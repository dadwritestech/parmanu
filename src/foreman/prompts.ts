export type Phase = 'understand' | 'plan' | 'step' | 'diagnose' | 'fix' | 'loose';

export const PHASE_RULES: Record<Phase, string> = {
  understand: `Find out what the task needs. Do not change anything yet.
- Use read, glob and grep to find the relevant files.
- Then call submit_understanding with: goal (one sentence), acceptance (checks that prove the task is done), relevant_files (existing files that matter), unknowns (questions only a human can answer; empty if none), verify_cmd (the command that runs the tests, if you found one), confidence (low, medium or high).`,
  plan: `Write a short todo list for the task. Your only tool is submit_plan.
- 1 to 7 items, in order. Use as few items as the work needs: if all the code goes in one file, write one item. The files are already read: no "read" or "investigate" items.
- Do not plan changes to files the notes say are already complete.
- files: existing files the item changes. new_files: files it creates. Every item that changes code must list at least one. done_when: how to tell the item is finished.
- At least one item must run or update the tests.`,
  step: `Do only the current step, then call done.
- Read before you edit. Make the smallest change that completes the step.
- Each successful edit or write runs the check for you and shows the result right after it. Read those failures and fix them; you do not need to run the check again with bash. Do not write your own test scripts.
- If an earlier attempt already made the change, check it and call done; do not edit again.
- In done, list only files you really changed, and set tests_passed to true only if you saw the tests pass. Both are checked.`,
  diagnose: `The last attempt at the step below failed. Find out why before anyone tries again. Do not change files.
- Start from the evidence: the failure report below, then the code. Use read, glob and grep.
- Name one root cause, not the symptom. "The test fails" is a symptom. "total() skips the last item because the loop stops at length - 1" is a cause.
- If the attempt ran out of turns, the cause is what it spent them on.
- Then call submit_diagnosis with: symptom, cause, evidence (text copied exactly from the failure report or a file that shows the cause), next_action (one concrete change that removes the cause; if the last attempt's approach did not work, a different one).`,
  fix: `All steps are finished, but the checks below fail. Fix them, then call done.
- Change the code, not the tests, unless the task asks for test changes.
- Run the check command with bash before you call done.`,
  loose: `Complete the task, then call done.
- Explore with read, glob and grep. Change files with edit or write. Run the tests with bash.
- In done, list only files you really changed, and set tests_passed to true only if you saw the tests pass. Both are checked.`,
};

export const GOAL_SAMPLE_PROMPT =
  'In one or two plain sentences, say what the goal of this task is and how to tell it is done. Do not call tools.';
