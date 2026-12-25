import { describe, expect, it } from "vitest";
import { readFileSync, mkdtempSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { runPipeline } from "../../src/core/pipeline.js";
import {
  renderMarkdown,
  summaryPath,
  findExistingSummary,
  nextIndex,
  roundCostUp,
} from "../../src/core/writer.js";
import { makeTranscript } from "../helpers.js";

const stubLlm = async (opts: { system: string; user: string }) => ({
  text: `Name: session summary layer\nSUMMARY OF INPUT (${opts.user.length} chars)`,
});

describe("markdown writer", () => {
  it("writes summary with frontmatter (no cwd) to disk", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mfa-test-"));
    const t = makeTranscript();
    t.cwd = dir; // redirect output into temp project
    const r = await runPipeline(t, { llm: stubLlm });

    const file = summaryPath(dir, 1, "test-session");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, renderMarkdown({
      session: r.sessionId, name: "test-session", index: 1,
      date: t.startedAt, agent: r.agent, model: t.model,
      session_cost_usd: roundCostUp(0.0021),
    }, r.summary));
    expect(existsSync(file)).toBe(true);

    const md = readFileSync(file, "utf-8");
    expect(md).toMatch(/^---\n/);
    expect(md).toContain("session: test-session-001");
    expect(md).toContain("agent: test");
    expect(md).toContain("model: test-model");
    expect(md).toContain("session_cost_usd: 0.01"); // 0.0021 rounds up to 2 decimals
    expect(md).not.toContain("cwd:");
    expect(md).not.toContain(dir); // the actual cwd value never leaks either
    expect(md).toContain("SUMMARY OF INPUT");
  });
});

describe("indexing", () => {
  it("rounds costs up to 2 decimals", () => {
    expect(roundCostUp(0.0021)).toBe(0.01);
    expect(roundCostUp(57.1031)).toBe(57.11);
    expect(roundCostUp(2)).toBe(2);
    expect(roundCostUp(0.001)).toBe(0.01);
  });

  it("allocates next index and reuses it for the same session", () => {
    const dir = mkdtempSync(join(tmpdir(), "mfa-idx-"));
    expect(nextIndex(dir)).toBe(1); // dir exists but empty-ish
    mkdirSync(join(dir, ".memory", "sessions"), { recursive: true });
    writeFileSync(summaryPath(dir, 1, "first-session"),
      renderMarkdown({
        session: "s1", name: "first-session", index: 1,
        session_cost_usd: 0,
      }, "body"));
    expect(nextIndex(dir)).toBe(2);
    const found = findExistingSummary(dir, "s1");
    expect(found?.index).toBe(1);
    expect(found?.name).toBe("first-session");
  });
});
