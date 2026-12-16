import { describe, expect, it } from "vitest";
import { runPipeline } from "../../src/core/pipeline.js";
import { makeTranscript } from "../helpers.js";

const stubLlm = async (opts: { system: string; user: string }) => ({
  text: `Name: session summary layer\nSUMMARY OF INPUT (${opts.user.length} chars)`,
});

describe("pipeline", () => {
  it("runs end-to-end with stub LLM and records the llm step", async () => {
    const r = await runPipeline(makeTranscript(), { llm: stubLlm });
    expect(r.name).toBe("session summary layer");
    expect(r.input).toContain("[user] Add a login endpoint");
    expect(r.summary).toContain("SUMMARY OF INPUT");
    expect(r.summary).not.toMatch(/^Name:/);
    expect(r.sessionId).toBe("test-session-001");
    expect(r.agent).toBe("test");
    expect(r.messageCount).toBe(8);
    expect(r.steps.map((s) => s.name)).toEqual(["llm-response"]);
  });

  it("debug mode captures every step", async () => {
    const r = await runPipeline(makeTranscript(), { llm: stubLlm, debug: true });
    expect(r.steps.map((s) => s.name)).toEqual([
      "transcript", "input", "prompt", "llm-response", "name",
    ]);
    const step = r.steps.find((s) => s.name === "input");
    expect(step).toBeDefined();
    expect(step!.content).not.toContain("[tool result");
    expect(step!.content).toContain("[user] Yes, go ahead");
  });
});
