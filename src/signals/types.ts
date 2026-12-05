export type TriggerKind =
  | 'repeated_failure'
  | 'stall'
  | 'missing_referent'
  | 'ambiguity'
  | 'low_confidence'
  | 'scope_creep'
  | 'destructive'
  | 'budget'
  | 'fetch_docs'
  | 'model_asked';

export interface AskTrigger {
  kind: TriggerKind;
  summary: string;
  tried: string[];
  options: string[];
  default: string;
}

/** `text` is the human's answer, or the automatic reply when `auto` is true. `choice` is set when an option was picked. */
export interface AskAnswer {
  text: string;
  choice?: string;
  auto: boolean;
}
