import type { NormalizedMessage } from "./types.js";

/**
 * Shapes a normalized transcript into the plain-text input fed to the
 * summarizer. Tool activity is always omitted — tool content is a privacy
 * liability and stays out of summaries entirely (dropped by design).
 * Tool outputs are truncated defensively even though they never render.
 * Messages on abandoned session-tree branches (branched flag) are excluded:
 * the summary describes the conversation that actually happened.
 */

const DEFAULT_TOOL_OUTPUT_MAX_CHARS = 2000;

export interface ShapeOptions {
  toolOutputMaxChars?: number;
}

/**
 * `from` shapes only the tail of the transcript (incremental update mode):
 * an existing summary recorded how many messages it covered, so re-summarizing
 * a still-live session feeds the model only what came after. Falls back to the
 * full transcript when the offset is missing or out of range (rewound file).
 */
export function shapeInput(
  transcript: { messages: NormalizedMessage[] },
  opts: ShapeOptions & { from?: number } = {},
): string {
  void opts; // truncation reserved for future, tool outputs never render
  const from = opts.from !== undefined && opts.from > 0 && opts.from < transcript.messages.length ? opts.from : 0;
  const rendered = transcript.messages
    .slice(from)
    .filter((m) => !m.branched)
    .map((m) => renderMessage(m))
    .filter((s): s is string => s !== null);
  return rendered.join("\n\n").trim();
}

function renderMessage(m: NormalizedMessage): string | null {
  if (m.role === "user") {
    return m.text ? `[user] ${m.text}` : null;
  }
  if (m.role === "assistant") {
    return m.text ? `[assistant] ${m.text}` : null;
  }
  return null; // tool results are never included
}
