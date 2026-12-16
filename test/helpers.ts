import type { NormalizedTranscript } from "../src/core/types.js";

/**
 * Agent-agnostic transcript for pipeline/writer tests. Built as a literal —
 * no adapter involved; adapter-specific parsing has its own test files.
 * Shape mirrors a realistic coding session: user intent, tool activity,
 * assistant plan, confirmation, result, a failed tool call at the end.
 */
export function makeTranscript(): NormalizedTranscript {
  return {
    sessionId: "test-session-001",
    agent: "test",
    startedAt: "2026-11-25T10:00:00.000Z",
    model: "test-model",
    messages: [
      { role: "user", text: "Add a login endpoint to the API. Use JWT." },
      {
        role: "assistant",
        thinking: "I should look at the project structure first.",
        toolCalls: [
          { id: "call_a", name: "bash", arguments: { command: "ls src/" } },
          { id: "call_b", name: "read", arguments: { path: "src/server.ts" } },
        ],
      },
      { role: "tool", toolCallId: "call_a", toolName: "bash", toolOutput: "src/\nserver.ts\nauth.ts" },
      { role: "tool", toolCallId: "call_b", toolName: "read", toolOutput: "export const app = express();" },
      { role: "assistant", text: "I will use jsonwebtoken and add POST /login. Proceed?" },
      { role: "user", text: "Yes, go ahead. Also add rate limiting to it." },
      { role: "assistant", text: "Done. Added POST /login with JWT and rate limiting." },
      { role: "tool", toolCallId: "call_c", toolName: "bash", toolOutput: "exit 1: tests failed", toolError: true },
    ],
  };
}
