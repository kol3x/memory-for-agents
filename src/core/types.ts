/**
 * Runtime-agnostic core types. Everything downstream of the adapter only
 * knows this shape; adding a new agent = adding a new adapter.
 */

export interface ToolCall {
  id: string;
  name: string;
  arguments: unknown;
}

export type NormalizedRole = "user" | "assistant" | "tool";

export interface NormalizedMessage {
  role: NormalizedRole;
  timestamp?: number | undefined;
  /** true when the message sits on an abandoned session-tree branch (pi
   * rewinds): excluded from summary input, counted separately in triage */
  branched?: boolean | undefined;
  /** user/assistant plain text */
  text?: string | undefined;
  /** assistant: thinking blocks (kept out of summary input by default) */
  thinking?: string | undefined;
  /** assistant: tool invocations */
  toolCalls?: ToolCall[];
  /** tool result message */
  toolName?: string | undefined;
  toolCallId?: string | undefined;
  toolOutput?: string | undefined;
  toolError?: boolean;
}

export interface SessionUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
}

export interface SessionSpend {
  usage: SessionUsage;
  /** cumulative USD across the session */
  costUsd: number;
}

export interface NormalizedTranscript {
  sessionId: string;
  /** e.g. "pi" — set by the adapter */
  agent?: string | undefined;
  cwd?: string | undefined;
  startedAt?: string | undefined;
  /** every model used in the session, first-seen order ("a, b") */
  model?: string | undefined;
  spend?: SessionSpend | undefined;
  messages: NormalizedMessage[];
}

/** usage of a single LLM call (e.g. the summarization call) */
export interface LlmUsage {
  inputTokens?: number | undefined;
  outputTokens?: number | undefined;
  totalTokens?: number | undefined;
  /** USD */
  cost?: number | undefined;
}

export type PipelineStepName = "transcript" | "input" | "prompt" | "llm-response" | "name";

export interface PipelineStep {
  name: PipelineStepName;
  content: string;
}

export interface PipelineResult {
  /** human-readable name, from the model's Name: line when present */
  name?: string | undefined;
  summary: string;
  /** shaped no-tools input that was fed to the summarizer */
  input: string;
  sessionId: string;
  agent?: string | undefined;
  messageCount: number;
  /** usage/cost of the summarization call itself */
  usage?: LlmUsage | undefined;
  steps: PipelineStep[];
}
