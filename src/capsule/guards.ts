import type { ToolCall } from '../llm/types';

export class StallDetector {
  private sigs: string[] = [];
  private noCall = 0;

  constructor(
    private maxRepeat = 3,
    private maxNoCall = 3,
  ) {}

  /** Returns why the capsule is stalled, or null. */
  record(call: ToolCall | null, output: string, madeEdit: boolean): string | null {
    if (madeEdit) {
      this.sigs = [];
      this.noCall = 0;
      return null;
    }
    if (call === null) {
      this.noCall++;
      return this.noCall >= this.maxNoCall ? `${this.noCall} replies without a tool call` : null;
    }
    this.noCall = 0;
    this.sigs.push(`${call.name}|${JSON.stringify(call.args)}|${Bun.hash(output)}`);
    const tail = this.sigs.slice(-this.maxRepeat);
    if (tail.length === this.maxRepeat && tail.every((s) => s === tail[0])) {
      return `called ${call.name} with the same arguments ${this.maxRepeat} times and got the same result`;
    }
    return null;
  }
}
