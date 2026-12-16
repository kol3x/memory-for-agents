import { describe, expect, it, beforeAll } from "vitest";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { runBackfill, summarizeSession } from "../../src/triage/backfill.js";
import { updateRepoMemory } from "../../src/repo/repo.js";
import type { DiscoveredSession } from "../../src/triage/discovery.js";
import type { LlmClient } from "../../src/core/summarizer.js";
import type { NormalizedTranscript } from "../../src/core/types.js";

let cwd: string;

beforeAll(() => {
  cwd = mkdtempSync(join(tmpdir(), "backfill-"));
});

const fakeLlm: LlmClient = async ({ user }) => ({
  text: `Name: test session\n${user.slice(0, 50)}`,
  usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120, cost: 0.0001 },
});

function fakeSession(
  id: string,
  over: Partial<DiscoveredSession> = {},
): DiscoveredSession {
  const t: NormalizedTranscript = {
    sessionId: id,
    agent: "pi",
    startedAt: "2026-06-01T10:00:00Z",
    messages: [
      { role: "user", timestamp: 1, text: `first message of ${id}` },
      { role: "assistant", timestamp: 2, text: "reply" },
    ],
    spend: {
      usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 2 },
      costUsd: 0.5,
    },
  };
  return {
    ref: `test:${id}`,
    agent: "pi",
    sessionId: id,
    startedAt: "2026-06-01T10:00:00Z",
    load: () => t,
    ...over,
  };
}

describe("summarizeSession update mode", () => {
  it("feeds the existing summary body only — never its frontmatter", async () => {
    const dir = mkdtempSync(join(tmpdir(), "update-"));
    try {
      mkdirSync(join(dir, ".memory", "sessions"), { recursive: true });
      writeFileSync(
        join(dir, ".memory", "sessions", "1-old-name.md"),
        "---\nsession: up\nname: old-name\nindex: 1\nsession_cost_usd: 0.1\nsource_sha: deadbeefcafe\n---\n\nold body text\n",
      );
      let prompt = "";
      const llm: LlmClient = async ({ user }) => {
        prompt = user;
        return { text: "Name: new-name\nupdated body" };
      };
      const r = await summarizeSession(fakeSession("up"), dir, { llm });
      expect(prompt).toContain("old body text");
      expect(prompt).not.toContain("session_cost_usd");
      expect(prompt).not.toContain("source_sha");
      // index/name reused, file has exactly one frontmatter block
      expect(r.index).toBe(1);
      expect(r.name).toBe("old-name");
      const md = readFileSync(join(dir, ".memory", "sessions", "1-old-name.md"), "utf-8");
      expect(md.match(/^---$/gm)).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("runBackfill", () => {
  it("routes history sessions ephemerally: bodies collected, nothing written", async () => {
    const dir = mkdtempSync(join(tmpdir(), "backfill-hist-"));
    try {
      const result = await runBackfill([fakeSession("h1"), fakeSession("h2")], dir, {
        llm: fakeLlm,
        route: (s) => (s.sessionId === "h2" ? "history" : "summary"),
      });
      // h1 → committed summary; h2 → ephemeral digest only
      expect(result.summarized).toBe(1);
      expect(result.historyCount).toBe(1);
      expect(result.history?.fresh).toBe(1);
      expect(result.history?.entries).toHaveLength(1);
      expect(result.history?.entries[0]!.key).toBe("pi:h2");
      expect(result.history?.entries[0]!.sha).toMatch(/^[0-9a-f]{12}$/);
      expect(result.history?.entries[0]!.body).toBeTruthy();
      expect(result.history?.entries[0]!.cost).toBeGreaterThan(0);
      expect(existsSync(join(dir, ".memory", "sessions", "1-test-session.md"))).toBe(true);
      expect(existsSync(join(dir, ".memory", "sessions", "2-test-session.md"))).toBe(false);
      // no shaped inputs at all (input files are debug-mode only)
      expect(existsSync(join(dir, ".memory", "inputs"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a history-routed session that already has a summary is skipped, not re-digested", async () => {
    const dir = mkdtempSync(join(tmpdir(), "backfill-hist2-"));
    try {
      mkdirSync(join(dir, ".memory", "sessions"), { recursive: true });
      writeFileSync(
        join(dir, ".memory", "sessions", "1-old.md"),
        "---\nsession: h1\nname: old\nindex: 1\nsession_cost_usd: 0.1\n---\n\nold body\n",
      );
      const result = await runBackfill([fakeSession("h1")], dir, { llm: fakeLlm, route: () => "history" });
      expect(result.historyCount).toBe(0);
      expect(result.history).toBeUndefined();
      expect(result.skippedExisting).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a rerun with an unchanged transcript skips the history LLM call", async () => {
    const dir = mkdtempSync(join(tmpdir(), "backfill-hist3-"));
    try {
      // seed the ledger by baking once (the CLI chains the repo update after the run)
      const first = await runBackfill([fakeSession("h1")], dir, { llm: fakeLlm, route: () => "history" });
      expect(first.historyCount).toBe(1);
      const bakeLlm: LlmClient = async () => ({ text: "Memory v1." });
      await updateRepoMemory({ cwd: dir, llm: bakeLlm, history: { entries: first.history!.entries } });
      const costAfterFirst = first.llmCostUsd;

      const calls = 0;
      const countingLlm: LlmClient = async () => {
        void calls;
        return { text: "Name: x\nshould not be called" };
      };
      const second = await runBackfill([fakeSession("h1")], dir, { llm: countingLlm, route: () => "history" });
      expect(second.historyCount).toBe(0);
      expect(second.historyUnchanged).toBe(1);
      expect(second.llmCostUsd).toBe(0);
      expect(second.llmCostUsd).toBeLessThan(costAfterFirst || 1);
      // the ledger entry survives with its recorded digest cost
      expect(second.history?.entries[0]!.cost).toBe(first.history!.entries[0]!.cost);
      expect(second.history?.entries[0]!.body).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("summarizes sessions, skips existing, allocates chronological indices", async () => {
    const sessions = [fakeSession("a"), fakeSession("b"), fakeSession("c")];
    const res = await runBackfill(sessions, cwd, { llm: fakeLlm, concurrency: 3 });

    expect(res.summarized).toBe(3);
    expect(res.failed).toBe(0);
    expect(res.llmCostUsd).toBeCloseTo(0.0003, 6);

    // files exist with chronological indices
    const files = execFileSync("ls", [join(cwd, ".memory", "sessions")], { encoding: "utf-8" })
      .trim()
      .split("\n")
      .sort();
    expect(files).toHaveLength(3);
    expect(files[0]).toMatch(/^1-/);
    expect(files[2]).toMatch(/^3-/);

    // frontmatter + cost rounding
    const md = readFileSync(join(cwd, ".memory", "sessions", files[0]!), "utf-8");
    expect(md).toContain("session: a");
    expect(md).toContain("session_cost_usd: 0.5");
    // shaped inputs are debug-only — never written in normal backfill runs
    expect(existsSync(join(cwd, ".memory", "inputs"))).toBe(false);

    // rerun: everything skipped as existing
    const res2 = await runBackfill(sessions, cwd, { llm: fakeLlm });
    expect(res2.summarized).toBe(0);
    expect(res2.skippedExisting).toBe(3);
  });

  it("limit processes only the first N sessions", async () => {
    const cwd2 = mkdtempSync(join(tmpdir(), "backfill-"));
    try {
      const sessions = [fakeSession("x"), fakeSession("y"), fakeSession("z")];
      const res = await runBackfill(sessions, cwd2, { llm: fakeLlm, limit: 1 });
      expect(res.summarized).toBe(1);
      const files = execFileSync("ls", [join(cwd2, ".memory", "sessions")], { encoding: "utf-8" });
      expect(files.trim().split("\n")).toHaveLength(1);
    } finally {
      rmSync(cwd2, { recursive: true, force: true });
    }
  });

  it("reports per-session failures without aborting the run", async () => {
    const cwd3 = mkdtempSync(join(tmpdir(), "backfill-"));
    try {
      const badLlm: LlmClient = async ({ user }) => {
        if (user.includes("bad")) throw new Error("LLM down");
        return { text: "Name: ok\nsummary text" };
      };
      const sessions = [fakeSession("bad"), fakeSession("good")];
      const res = await runBackfill(sessions, cwd3, { llm: badLlm, concurrency: 2 });
      expect(res.summarized).toBe(1);
      expect(res.failed).toBe(1);
      const files = execFileSync("ls", [join(cwd3, ".memory", "sessions")], { encoding: "utf-8" });
      expect(files.trim().split("\n")).toHaveLength(1);
    } finally {
      rmSync(cwd3, { recursive: true, force: true });
    }
  });
});
