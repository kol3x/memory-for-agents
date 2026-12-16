import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  updateRepoMemory,
  readRepoMemory,
  buildRepoPrompt,
  hashSession,
  type RepoUpdateResult,
} from "../src/repo/repo.js";
import type { LlmResponse } from "../src/core/summarizer.js";

function fakeLlm(responses: string[], calls: { system: string; user: string }[] = []): any {
  let i = 0;
  return async (opts: { system: string; user: string }) => {
    calls.push(opts);
    return { text: responses[i++] ?? "no more canned responses" } satisfies LlmResponse;
  };
}

function makeRepo(): string {
  const cwd = mkdtempSync(join(tmpdir(), "repo-memory-"));
  mkdirSync(join(cwd, ".memory", "sessions"), { recursive: true });
  return cwd;
}

function sessionFile(
  cwd: string,
  index: number,
  name: string,
  body: string,
  cost = 0.1,
  field = "session_cost_usd",
): void {
  writeFileSync(
    join(cwd, ".memory", "sessions", `${index}-${name}.md`),
    `---\nsession: s-${index}\nname: ${name}\nindex: ${index}\n${field}: ${cost}\n---\n\n${body}\n`,
  );
}

describe("repo memory update", () => {
  it("incorporates all sessions; cost = sum of session costs", async () => {
    const cwd = makeRepo();
    sessionFile(cwd, 1, "first", "Built the session summary layer.", 0.22);
    sessionFile(cwd, 2, "second", "Added the repo memory layer.", 0.08);

    const calls: { system: string; user: string }[] = [];
    const llm = fakeLlm(["Chose plan 2 for auto-loading."], calls);
    const result = await updateRepoMemory({ cwd, llm });

    expect(result?.included.map((s) => s.index)).toEqual([1, 2]);
    expect(calls).toHaveLength(1);
    expect(calls[0].user).toContain("Built the session summary layer.");
    expect(calls[0].user).toContain("Added the repo memory layer.");

    const md = readFileSync(join(cwd, ".memory", "repo.md"), "utf-8");
    expect(md).toMatch(/sessions: 1:[0-9a-f]{8}:0.22, 2:[0-9a-f]{8}:0.08/);
    expect(md).toContain("sessions_cost_usd: 0.3"); // 0.22 + 0.08
    expect(md).not.toMatch(/^cost_usd:/m); // old ambiguous name gone
    expect(md).toContain("Chose plan 2 for auto-loading.");
    expect(md.startsWith("---\nupdated: ")).toBe(true);
  });

  it("uses the previous repo memory as context and only sends changed sessions", async () => {
    const cwd = makeRepo();
    sessionFile(cwd, 1, "first", "old session", 0.22);
    sessionFile(cwd, 2, "second", "old session 2", 0.08);
    await updateRepoMemory({ cwd, llm: fakeLlm(["Memory v1."]) });

    // session 2 regenerated with new content and a new cost — must be
    // re-incorporated and its cost contribution replaced, not re-added
    sessionFile(cwd, 2, "second", "old session 2 — REGENERATED with new findings", 0.15);
    sessionFile(cwd, 3, "third", "New session about auto-loading.", 0.05);

    const calls: { system: string; user: string }[] = [];
    const llm = fakeLlm(["Memory v2."], calls);
    const result = await updateRepoMemory({ cwd, llm });

    expect(result?.included.map((s) => s.index)).toEqual([2, 3]);
    expect(calls[0].user).toContain("Memory v1.");
    expect(calls[0].user).toContain("REGENERATED");
    expect(calls[0].user).toContain("New session about auto-loading.");
    expect(calls[0].user).not.toContain("old session 2\n"); // unchanged session not sent

    const memory = readRepoMemory(cwd);
    expect(memory?.costUsd).toBe(0.42); // 0.22 + 0.15 (replaced) + 0.05
    expect(memory?.body).toBe("Memory v2.");
    expect(memory?.sessions.get(2)?.cost).toBe(0.15);
    expect(memory?.sessions.get(1)?.hash).toBe(hashSession(
      readFileSync(join(cwd, ".memory", "sessions", "1-first.md"), "utf-8"),
    ));
  });

  it("returns null when nothing changed since the last update", async () => {
    const cwd = makeRepo();
    sessionFile(cwd, 1, "first", "body");
    await updateRepoMemory({ cwd, llm: fakeLlm(["Memory."]) });
    const calls: { system: string; user: string }[] = [];
    const result = await updateRepoMemory({ cwd, llm: fakeLlm(["x"], calls) });
    expect(result).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("strips frontmatter from session bodies sent to the model", async () => {
    const cwd = makeRepo();
    sessionFile(cwd, 1, "first", "Just the body.");
    const calls: { system: string; user: string }[] = [];
    await updateRepoMemory({ cwd, llm: fakeLlm(["x"], calls) });
    expect(calls[0].user).not.toContain("session: s-1");
    expect(calls[0].user).not.toContain("cost_usd");
  });

  it("tracks content hashes — same index, new content is unprocessed", async () => {
    const cwd = makeRepo();
    sessionFile(cwd, 1, "first", "v1 content");
    await updateRepoMemory({ cwd, llm: fakeLlm(["M1"]) });

    sessionFile(cwd, 1, "first", "v2 content", 0.3);
    const calls: { system: string; user: string }[] = [];
    const result = await updateRepoMemory({ cwd, llm: fakeLlm(["M2"], calls) });
    expect(result?.included.map((s) => s.index)).toEqual([1]);
    expect(calls[0].user).toContain("v2 content");

    const memory = readRepoMemory(cwd);
    expect(memory?.costUsd).toBe(0.3); // replaced, not accumulated
  });



  it("migrates legacy entries without costs by re-incorporating them — even with matching hash", async () => {
    const cwd = makeRepo();
    sessionFile(cwd, 1, "first", "body", 0.25);
    const hash = hashSession(readFileSync(join(cwd, ".memory", "sessions", "1-first.md"), "utf-8"));
    writeFileSync(
      join(cwd, ".memory", "repo.md"),
      `---\nupdated: t\nsessions: 1:${hash}\ncost_usd: 0.01\n---\n\nOld memory.\n`,
    );
    const calls: { system: string; user: string }[] = [];
    const result = await updateRepoMemory({ cwd, llm: fakeLlm(["New memory."], calls) });

    expect(result?.included.map((s) => s.index)).toEqual([1]); // no recorded cost → re-incorporate
    const memory = readRepoMemory(cwd);
    expect(memory?.costUsd).toBe(0.25); // ledger rebuilt from session costs
    expect(memory?.sessions.get(1)?.cost).toBe(0.25);
  });

  it("drops sessions whose summary file was deleted — ledger, cost, and body", async () => {
    const cwd = makeRepo();
    sessionFile(cwd, 1, "first", "body one", 0.22);
    sessionFile(cwd, 2, "second", "local setup details", 0.01);
    const llm1 = fakeLlm(["Memory with both."]);
    await updateRepoMemory({ cwd, llm: llm1 });

    // summary 2 deleted (pinned skip after a false-positive keep)
    const { rmSync } = await import("node:fs");
    rmSync(join(cwd, ".memory", "sessions", "2-second.md"));
    const calls: { system: string; user: string }[] = [];
    const result = await updateRepoMemory({ cwd, llm: fakeLlm(["Memory without 2."], calls) });

    expect(result?.dropped).toEqual([2]);
    expect(calls).toHaveLength(1);
    expect(calls[0].user).toContain("Session 2 was removed from memory");
    expect(calls[0].user).toContain("Memory with both.");
    const memory = readRepoMemory(cwd);
    expect(memory?.sessions.has(2)).toBe(false);
    expect(memory?.costUsd).toBe(0.22); // 2's cost left the total
    const md = readFileSync(join(cwd, ".memory", "repo.md"), "utf-8");
    expect(md).toContain("Memory without 2.");
  });

  it("deleting nothing is still a no-op", async () => {
    const cwd = makeRepo();
    sessionFile(cwd, 1, "first", "body one", 0.22);
    const llm1 = fakeLlm(["Memory."]);
    await updateRepoMemory({ cwd, llm: llm1 });
    const llm2 = fakeLlm(["should not be called"]);
    expect(await updateRepoMemory({ cwd, llm: llm2 })).toBeNull();
  });
});

describe("repo prompt", () => {
  it("carries the privacy and succinctness rules, no Name line", () => {
    const { system, user } = buildRepoPrompt({
      existingBody: "prev",
      sessions: ["s1"],
    });
    expect(system).toContain("succinct and direct");
    expect(user).toContain("Never include private data");
    expect(user).toContain("keep it succinct");
    expect(user).not.toContain("Name:");
  });
});

describe("ephemeral history bake (per-session ledger)", () => {
  it("merges historical digests once, tracks them per session", async () => {
    const cwd = makeRepo();
    sessionFile(cwd, 1, "first", "Built the session summary layer.", 0.22);

    const calls: { system: string; user: string }[] = [];
    const llm = fakeLlm(["Memory with history."], calls);
    const result = await updateRepoMemory({
      cwd,
      llm,
      history: {
        entries: [{ key: "pi:s1", sha: "a1b2c3d4", cost: 1.234, body: "Pre-install work: built the exporter." }],
      },
    });

    expect(result?.historyBaked).toBe(true);
    expect(calls[0].user).toContain("Pre-install work: built the exporter.");
    expect(calls[0].user).toMatch(/not stored as files/);

    const md = readFileSync(join(cwd, ".memory", "repo.md"), "utf-8");
    expect(md).toContain("history: 1:1.23");
    expect(md).toContain("history_sessions: pi:s1:a1b2c3d4:1.23");
    // sessions_cost_usd = ledger sessions + history sessions
    expect(md).toContain("sessions_cost_usd: 1.45"); // 0.22 + 1.234
    // the historical sessions have NO per-session summary ledger entries
    expect(md).toMatch(/sessions: 1:[0-9a-f]{8}:0.22\n/);
    expect(md).not.toMatch(/sessions:.*2:/);
  });

  it("unchanged history entries are a free no-op; normal updates preserve the ledger", async () => {
    const cwd = makeRepo();
    sessionFile(cwd, 1, "first", "old session", 0.22);
    const entry = { key: "pi:s1", sha: "b1b2b3b4", cost: 0.5, body: "Historical digest." };
    await updateRepoMemory({
      cwd,
      llm: fakeLlm(["Memory v1."]),
      history: { entries: [entry] },
    });

    // unchanged everything → true no-op even though history was passed again
    const calls: { system: string; user: string }[] = [];
    const again = await updateRepoMemory({
      cwd,
      llm: fakeLlm(["should not be called"], calls),
      history: { entries: [entry] },
    });
    expect(again).toBeNull();
    expect(calls).toHaveLength(0);

    // a normal summary change rides on top; history ledger and cost survive
    sessionFile(cwd, 2, "second", "New live session.", 0.1);
    const result = await updateRepoMemory({ cwd, llm: fakeLlm(["Memory v2."]) });
    expect(result?.historyBaked).toBe(false);
    const md = readFileSync(join(cwd, ".memory", "repo.md"), "utf-8");
    expect(md).toContain("history: 1:0.5");
    expect(md).toContain("sessions_cost_usd: 0.82"); // 0.22 + 0.1 + 0.5
  });

  it("a changed transcript fingerprint re-bakes only that session", async () => {
    const cwd = makeRepo();
    sessionFile(cwd, 1, "first", "old session", 0.22);
    await updateRepoMemory({
      cwd,
      llm: fakeLlm(["Memory v1."]),
      history: { entries: [{ key: "pi:s1", sha: "c1c2c3c4", cost: 0.5, body: "Old digest." }] },
    });
    const calls: { system: string; user: string }[] = [];
    const result = await updateRepoMemory({
      cwd,
      llm: fakeLlm(["Memory v2."], calls),
      history: {
        entries: [{ key: "pi:s1", sha: "d1d2d3d4", cost: 0.9, body: "New digest with more detail." }],
      },
    });
    expect(result?.historyBaked).toBe(true);
    expect(calls[0].user).toContain("New digest with more detail.");
    expect(calls[0].user).not.toContain("Old digest.");
    const md = readFileSync(join(cwd, ".memory", "repo.md"), "utf-8");
    expect(md).toContain("history: 1:0.9");
    expect(md).toContain("history_sessions: pi:s1:d1d2d3d4:0.9");
    expect(md).toContain("sessions_cost_usd: 1.12"); // 0.22 + 0.9, old 0.5 replaced
  });

  it("adding a second history session digests only the new one", async () => {
    const cwd = makeRepo();
    await updateRepoMemory({
      cwd,
      llm: fakeLlm(["Memory v1."]),
      history: { entries: [{ key: "pi:s1", sha: "a1a1a1a1", cost: 0.5, body: "First digest." }] },
    });
    const calls: { system: string; user: string }[] = [];
    await updateRepoMemory({
      cwd,
      llm: fakeLlm(["Memory v2."], calls),
      history: {
        entries: [
          { key: "pi:s1", sha: "a1a1a1a1", cost: 0.5 }, // unchanged — no body
          { key: "pi:s2", sha: "b2b2b2b2", cost: 0.3, body: "Second digest." },
        ],
      },
    });
    expect(calls[0].user).toContain("Second digest.");
    expect(calls[0].user).not.toContain("First digest.");
    const md = readFileSync(join(cwd, ".memory", "repo.md"), "utf-8");
    expect(md).toContain("history: 2:0.8");
    expect(md).toMatch(/history_sessions: pi:s1:a1a1a1a1:0.5, pi:s2:b2b2b2b2:0.3/);
  });

  it("a history entry removed from the set is dropped from the body", async () => {
    const cwd = makeRepo();
    await updateRepoMemory({
      cwd,
      llm: fakeLlm(["Memory v1."]),
      history: { entries: [{ key: "pi:s1", sha: "e1e1e1e1", cost: 0.5, body: "Historical digest." }] },
    });
    const calls: { system: string; user: string }[] = [];
    const result = await updateRepoMemory({
      cwd,
      llm: fakeLlm(["Memory v2."], calls),
      history: { entries: [] },
    });
    expect(result?.historyBaked).toBe(true);
    expect(calls[0].user).toContain("no longer part of the memory");
    const md = readFileSync(join(cwd, ".memory", "repo.md"), "utf-8");
    expect(md).not.toContain("history:");
    expect(md).not.toContain("Historical digest.");
  });

  it("drop handling of summary files preserves the history ledger", async () => {
    const cwd = makeRepo();
    sessionFile(cwd, 1, "first", "old session", 0.22);
    await updateRepoMemory({
      cwd,
      llm: fakeLlm(["Memory v1."]),
      history: { entries: [{ key: "pi:s1", sha: "e1e1e1e1", cost: 0.5, body: "Historical digest." }] },
    });
    // delete the only summary file: the summary ledger entry drops, history stays
    rmSync(join(cwd, ".memory", "sessions", "1-first.md"));
    const calls: { system: string; user: string }[] = [];
    const result = await updateRepoMemory({ cwd, llm: fakeLlm(["Memory v2."], calls) });
    expect(result?.dropped).toEqual([1]);
    expect(calls[0].user).not.toContain("Historical digest.");
    const md = readFileSync(join(cwd, ".memory", "repo.md"), "utf-8");
    expect(md).toContain("history: 1:0.5");
    expect(md).toContain("sessions_cost_usd: 0.5"); // 0 ledger + 0.5 history
  });

  it("readRepoMemory parses the history ledger back", async () => {
    const cwd = makeRepo();
    await updateRepoMemory({
      cwd,
      llm: fakeLlm(["Memory v1."]),
      history: { entries: [{ key: "pi:s1", sha: "a1a1a1a1", cost: 0.5, body: "d" }] },
    });
    const mem = readRepoMemory(cwd);
    expect(mem?.history.get("pi:s1")).toEqual({ hash: "a1a1a1a1", cost: 0.5 });
  });
});
