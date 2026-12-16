import { describe, expect, it, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync, statSync } from "node:fs";
import { runHook, installHook, commitMemory, blockOnlyChange, HOOK_SENTINEL, decisionsPath } from "../../src/install/hook.js";
import { renderHookScript } from "../../src/install/hook.js";
import { parseDecisions, renderDecisionRows } from "../../src/triage/triage.js";
import { renderBlock } from "../../src/agents/agents.js";
import type { DiscoveredSession } from "../../src/triage/discovery.js";
import type { LlmClient } from "../../src/core/summarizer.js";
import type { NormalizedTranscript } from "../../src/core/types.js";

const sh = (args: string[], cwd: string) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf-8" }).trim();

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "hook-"));
  sh(["init", "-q"], dir);
  sh(["config", "user.name", "Test"], dir);
  sh(["config", "user.email", "test@example.com"], dir);
  sh(["config", "commit.gpgsign", "false"], dir);
  writeFileSync(join(dir, "README.md"), "repo\n");
  sh(["add", "README.md"], dir);
  sh(["commit", "-q", "-m", "init"], dir);
  return dir;
}

const fakeLlm: LlmClient = async ({ user }) => ({
  text: `Name: test session\nsummary of ${user.length} chars`,
  usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120, cost: 0.0001 },
});

/**
 * A session that edited a file and is open around now — the repo's
 * commits land inside its window (git stores commit times in whole
 * seconds, so the window extends past the present) → keep.
 */
function workSession(id: string, editedPath = "src/a.ts"): DiscoveredSession {
  const now = Date.now();
  const t: NormalizedTranscript = {
    sessionId: id,
    agent: "pi",
    startedAt: new Date(now - 60_000).toISOString(),
    messages: [
      { role: "user", timestamp: now - 60_000, text: `do the work of ${id}` },
      {
        role: "assistant",
        timestamp: now - 30_000,
        toolCalls: [{ id: "c1", name: "edit", arguments: { path: editedPath } }],
      },
      { role: "assistant", timestamp: now + 60_000, text: "done" },
    ],
    spend: {
      usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 2 },
      costUsd: 0.2,
    },
  };
  return { ref: `test:${id}`, agent: "pi", sessionId: id, startedAt: t.startedAt, load: () => t };
}

/** A read-only session still open around now — triage verdict skip
 *  ("no file changes"). Timestamps sit after the install marker, like
 *  workSession's, so the marker doesn't change its verdict. */
function qaSession(id: string): DiscoveredSession {
  const s = workSession(id);
  const t = s.load();
  t.messages = [
    { role: "user", timestamp: Date.now() + 15_000, text: "what does X do?" },
    { role: "assistant", timestamp: Date.now() + 30_000, text: "it does Y" },
  ];
  return { ...s, load: () => t };
}

/** A session that ended days before any install marker — would be keep by
 *  the heuristics, but predates the tool's presence in the repo. */
function oldWorkSession(id: string): DiscoveredSession {
  const day = 24 * 3600_000;
  const t: NormalizedTranscript = {
    sessionId: id,
    agent: "pi",
    startedAt: new Date(Date.now() - 2 * day).toISOString(),
    messages: [
      { role: "user", timestamp: Date.now() - 2 * day, text: `old work of ${id}` },
      {
        role: "assistant",
        timestamp: Date.now() - 2 * day + 30_000,
        toolCalls: [{ id: "c1", name: "edit", arguments: { path: "src/a.ts" } }],
      },
      { role: "assistant", timestamp: Date.now() - day, text: "done" },
    ],
  };
  return { ref: `test:${id}`, agent: "pi", sessionId: id, startedAt: t.startedAt, load: () => t };
}

let repos: string[] = [];
const repo = () => {
  const r = makeRepo();
  repos.push(r);
  return r;
};

afterEach(() => {
  for (const r of repos) rmSync(r, { recursive: true, force: true });
  repos = [];
});

describe("installHook", () => {
  it("writes an executable post-commit script and points core.hooksPath at it", () => {
    const r = repo();
    const first = installHook(r);
    expect(first.hook).toBe("created");
    expect(first.hooksPath).toBe("set");
    expect(first.installMarker).toBe("created");
    // install moment recorded — sessions ending before it default to skip
    expect(readFileSync(decisionsPath(r), "utf-8")).toContain("# installed: ");
    const file = join(r, ".githooks", "post-commit");
    expect(statSync(file).mode & 0o111).toBeTruthy();
    expect(readFileSync(file, "utf-8")).toBe(renderHookScript());
    expect(readFileSync(file, "utf-8")).toContain(`${HOOK_SENTINEL}" ] && exit 0`);
    expect(sh(["config", "--get", "core.hooksPath"], r)).toBe(".githooks");
    // the script embeds local machine paths → gitignored, never committed
    expect(readFileSync(join(r, ".gitignore"), "utf-8")).toContain(".githooks/post-commit");
    expect(sh(["check-ignore", "-q", ".githooks/post-commit"], r)).toBe("");

    expect(installHook(r)).toEqual({ hook: "unchanged", hooksPath: "unchanged", installMarker: "existing" });
  });

  it("replaces a hand-edited script (tool-owned) and reports an updated hooksPath", () => {
    const r = repo();
    const file = join(r, ".githooks", "post-commit");
    installHook(r);
    writeFileSync(file, "#!/bin/sh\necho tampered\n");
    sh(["config", "core.hooksPath", "elsewhere"], r);
    expect(installHook(r)).toEqual({ hook: "updated", hooksPath: "updated", installMarker: "existing" });
    expect(readFileSync(file, "utf-8")).toContain("exec");
  });
});

describe("runHook", () => {
  it("skips under the hook's own commit sentinel", async () => {
    const r = repo();
    process.env[HOOK_SENTINEL] = "1";
    try {
      const res = await runHook(r, { sessions: [workSession("s1")], llm: fakeLlm });
      expect(res.skipped).toMatch(/memory commit/);
      expect(existsSync(join(r, ".memory"))).toBe(false);
    } finally {
      delete process.env[HOOK_SENTINEL];
    }
  });

  it("dry run lists keep + stale sessions and writes nothing", async () => {
    const r = repo();
    const lines: string[] = [];
    const res = await runHook(r, { sessions: [workSession("w"), qaSession("q")], dryRun: true, log: (l) => lines.push(l) });
    expect(res.stale.map((s) => s.sessionId)).toEqual(["w"]);
    expect(lines.join("\n")).toMatch(/2 sessions: 1 keep, 1 skip/);
    expect(existsSync(decisionsPath(r))).toBe(false);
    // a dry run writes nothing — not even the install marker
    expect(existsSync(join(r, ".memory"))).toBe(false);
    expect(sh(["status", "--porcelain"], r)).toBe("");
  });

  it("writes the install marker on first touch and keeps pre-marker sessions off the repo", async () => {
    const r = repo();
    // a commit inside the old session's window, backdated so it lands there
    // (the session predates the marker but did real, landed work)
    const day = 24 * 3600_000;
    const oldDate = new Date(Date.now() - 1.5 * day).toISOString();
    execFileSync("git", ["-C", r, "commit", "-q", "--allow-empty", "-m", "old code"], {
      env: { ...process.env, GIT_AUTHOR_DATE: oldDate, GIT_COMMITTER_DATE: oldDate },
    });
    const sessions = [oldWorkSession("old"), workSession("w")];
    const res = await runHook(r, { sessions, llm: fakeLlm });
    expect(res.notes.some((n) => n.startsWith("install marker written"))).toBe(true);
    // only the post-marker session is summarized; the old one stays off
    expect(res.summarized.map((s) => s.index)).toEqual([1]);
    const rows = parseDecisions(readFileSync(decisionsPath(r), "utf-8"));
    expect(rows.find((x) => x.key === "pi:old")).toEqual({
      key: "pi:old",
      verdict: "keep",
      reason: "predates install (repo memory only)",
      manual: false,
    });
    // repo-only keeps never get hook summaries — --backfill bakes them
    // the decisions ledger (with its install-marker header) rides in the memory commit
    expect(res.committed).toContain(join(".memory", "triage", "decisions.tsv"));
    expect(sh(["status", "--porcelain", "--", ".memory"], r)).toBe("");

    // rerun: marker exists, verdicts stable, nothing to do. The run-1 memory
    // commit landed inside w's session window, so its reason count changed →
    // the ledger rides along with the next memory commit (never a commit of its own)
    const again = await runHook(r, { sessions, llm: fakeLlm });
    expect(again.notes).toEqual(["triage decisions updated — committed with the next memory update"]);
    expect(again.commitSha).toBeUndefined();
  });

  it("writes the decisions ledger without a commit when nothing needs a summary", async () => {
    const r = repo();
    const res = await runHook(r, { sessions: [qaSession("q")], llm: fakeLlm });
    const rows = parseDecisions(readFileSync(decisionsPath(r), "utf-8"));
    expect(rows).toEqual([{ key: "pi:q", verdict: "skip", reason: "no file changes (reads/Q&A only)", manual: false }]);
    // the first-touch install marker waits for the next real memory commit
    expect(res.commitSha).toBeUndefined();
    expect(res.notes.some((n) => n.includes("install marker"))).toBe(true);
    expect(sh(["rev-list", "--count", "HEAD"], r)).toBe("1");
    // and a rerun is a true no-op
    const again = await runHook(r, { sessions: [qaSession("q")], llm: fakeLlm });
    expect(again.notes).toEqual([]);
    expect(again.commitSha).toBeUndefined();
  });

  it("summarizes stale keep sessions and commits only tool-owned files", async () => {
    const r = repo();
    sh(["commit", "-q", "--allow-empty", "-m", "code"], r); // a commit inside the work session's window
    const res = await runHook(r, { sessions: [workSession("w"), qaSession("q")], llm: fakeLlm });

    expect(res.summarized).toHaveLength(1);
    expect(res.failed).toEqual([]);
    expect(res.commitSha).toMatch(/^[0-9a-f]{7,}$/);
    expect(res.committed).toEqual([
      join(".memory", "sessions", "1-test-session.md"),
      join(".memory", "repo.md"),
      "AGENTS.md",
      ".gitignore", // the managed local-artifacts block, block-only → committed
      join(".memory", "triage", "decisions.tsv"), // first-touch marker + verdicts ride along
    ]);
    expect(res.withheld).toEqual([]);

    // the memory commit: trailer, memory paths only, nothing else swept in
    const body = sh(["log", "-1", "--format=%B"], r);
    expect(body).toMatch(/^Memory: session 1 summary, repo update, agent sync$/m);
    expect(body).toContain("Memory-Update: post-commit");
    const files = sh(["diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"], r).split("\n").map((p) => p.replace(/"/g, ""));
    expect(files.sort()).toEqual(res.committed.map((p) => relative(r, join(r, p))).sort());
    expect(sh(["status", "--porcelain"], r)).toBe("");
    expect(existsSync(join(r, ".memory", "inputs"))).toBe(false); // inputs are debug-mode only
    expect(readFileSync(join(r, ".gitignore"), "utf-8")).toContain(".githooks/post-commit");

    // summary carries the transcript fingerprint; rerun on the same transcripts → up to date, no commit
    const md = readFileSync(join(r, ".memory", "sessions", "1-test-session.md"), "utf-8");
    expect(md).toMatch(/^source_sha: [0-9a-f]{12}$/m);
    expect(md).toContain("session_cost_usd: 0.2");
    const same = [workSession("w"), qaSession("q")];
    await runHook(r, { sessions: same, llm: fakeLlm });
    const again = await runHook(r, { sessions: same, llm: fakeLlm });
    expect(again.commitSha).toBeUndefined();
    expect(again.stale).toEqual([]);
    expect(again.summarized).toEqual([]);
    expect(again.commitSha).toBeUndefined();
  });

  it("re-summarizes a session whose transcript changed since its summary", async () => {
    const r = repo();
    sh(["commit", "-q", "--allow-empty", "-m", "code"], r);
    const s = workSession("w");
    await runHook(r, { sessions: [s], llm: fakeLlm });
    expect(sh(["rev-list", "--count", "HEAD"], r)).toBe("3"); // init, code, memory

    // session continues: a new message lands
    s.load().messages.push({ role: "user", timestamp: Date.now(), text: "also do Z" });
    const res = await runHook(r, { sessions: [s], llm: fakeLlm });
    expect(res.summarized).toHaveLength(1);
    expect(res.summarized[0]!.index).toBe(1); // same file, not a fork
    expect(existsSync(join(r, ".memory", "sessions", "2-test-session.md"))).toBe(false);
    expect(sh(["rev-list", "--count", "HEAD"], r)).toBe("4");
  });

  it("leaves user edits in AGENTS.md alone and stages only the managed block otherwise", async () => {
    const r = repo();
    sh(["commit", "-q", "--allow-empty", "-m", "code"], r);
    // AGENTS.md at HEAD with user content + stale block
    writeFileSync(
      join(r, "AGENTS.md"),
      `# Rules\n\nbe nice.\n\n${renderBlock("old body", "2026-01-01T00:00:00Z")}`,
    );
    sh(["add", "AGENTS.md"], r);
    sh(["commit", "-q", "-m", "agents"], r);

    const res = await runHook(r, { sessions: [workSession("w")], llm: fakeLlm });
    expect(res.withheld).toEqual([]);
    expect(res.committed).toContain("AGENTS.md");
    const after = readFileSync(join(r, "AGENTS.md"), "utf-8");
    expect(after).toContain("be nice.");
    expect(after).toContain("updated:");

    // now the user has an uncommitted edit in the same file → withheld
    writeFileSync(join(r, "AGENTS.md"), after.replace("be nice.", "be kind."));
    const res2 = await runHook(r, { sessions: [workSession("w2", "src/b.ts")], llm: fakeLlm });
    expect(res2.withheld).toEqual(["AGENTS.md"]);
    expect(res2.committed).not.toContain("AGENTS.md");
    expect(readFileSync(join(r, "AGENTS.md"), "utf-8")).toContain("be kind."); // untouched in the tree
  });

  it("never sweeps other staged or dirty user files into the memory commit", async () => {
    const r = repo();
    sh(["commit", "-q", "--allow-empty", "-m", "code"], r);
    writeFileSync(join(r, "notes.txt"), "staged\n");
    sh(["add", "notes.txt"], r);
    writeFileSync(join(r, "dirty.txt"), "unstaged\n");
    await runHook(r, { sessions: [workSession("w")], llm: fakeLlm });
    const files = sh(["diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"], r).split("\n");
    expect(files.some((f) => f.includes("notes") || f.includes("dirty"))).toBe(false);
    expect(sh(["diff", "--cached", "--name-only"], r)).toBe("notes.txt"); // still staged
    expect(existsSync(join(r, "dirty.txt"))).toBe(true);
  });

  it("honours pinned (manual) rows over machine verdicts and keeps them verbatim", async () => {
    const r = repo();
    sh(["commit", "-q", "--allow-empty", "-m", "code"], r);
    mkdirSync(join(r, ".memory", "triage"), { recursive: true });
    writeFileSync(
      decisionsPath(r),
      renderDecisionRows([
        { key: "pi:w", verdict: "skip", reason: "private setup session", manual: true },
        { key: "pi:q", verdict: "keep", reason: "why not", manual: true },
        { key: "pi:gone", verdict: "skip", reason: "private setup session", manual: true },
      ]),
    );
    const res = await runHook(r, { sessions: [workSession("w"), qaSession("q")], llm: fakeLlm });
    // machine keep (w) pinned to skip → not summarized; machine skip (q) pinned keep → summarized
    expect(res.stale.map((s) => s.sessionId)).toEqual(["q"]);
    expect(res.summarized).toHaveLength(1);
    const rows = parseDecisions(readFileSync(decisionsPath(r), "utf-8"));
    expect(rows.find((x) => x.key === "pi:w")).toEqual({
      key: "pi:w",
      verdict: "skip",
      reason: "private setup session",
      manual: true,
    });
    // a manual row for a session that is no longer discovered survives
    expect(rows.find((x) => x.key === "pi:gone")).toEqual({
      key: "pi:gone",
      verdict: "skip",
      reason: "private setup session",
      manual: true,
    });
  });

  it("retracts the summary of a session pinned to manual skip and drops it from repo memory", async () => {
    const r = repo();
    sh(["commit", "-q", "--allow-empty", "-m", "code"], r);
    // session w gets summarized first (machine keep)
    const s = workSession("w");
    await runHook(r, { sessions: [s], llm: fakeLlm });
    const summary = join(r, ".memory", "sessions", "1-test-session.md");
    expect(existsSync(summary)).toBe(true);
    expect(readFileSync(join(r, ".memory", "repo.md"), "utf-8")).toContain("sessions:");

    // user pins the session to skip → the summary is deleted and the drop
    // reaches repo.md (ledger row + cost) in the same hook run
    mkdirSync(join(r, ".memory", "triage"), { recursive: true });
    writeFileSync(
      decisionsPath(r),
      renderDecisionRows([{ key: "pi:w", verdict: "skip", reason: "false positive", manual: true }]),
    );
    const res = await runHook(r, { sessions: [s], llm: fakeLlm });
    expect(res.retracted).toEqual([{ index: 1, name: "test-session" }]);
    expect(existsSync(summary)).toBe(false);
    expect(res.commitSha).toBeDefined();
    const files = sh(["diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"], r);
    expect(files).toContain(".memory/sessions/1-test-session.md"); // staged as deletion
    expect(files).toContain(".memory/repo.md");
    expect(sh(["log", "-1", "--format=%s"], r)).toMatch(/session 1 retracted/);
    expect(readFileSync(join(r, ".memory", "repo.md"), "utf-8")).not.toContain("1-test-session");
    expect(sh(["status", "--porcelain", "--", ".memory"], r)).toBe("");

    // idempotent: rerun is a no-op (nothing to retract, nothing recreated)
    const again = await runHook(r, { sessions: [s], llm: fakeLlm });
    expect(again.retracted).toEqual([]);
    expect(again.summarized).toEqual([]);
    expect(again.commitSha).toBeUndefined();
    expect(existsSync(summary)).toBe(false);
  });

  it("a run killed after the retraction still gets its repo drop on the next run", async () => {
    const r = repo();
    sh(["commit", "-q", "--allow-empty", "-m", "code"], r);
    const s = workSession("w");
    await runHook(r, { sessions: [s], llm: fakeLlm });
    // killed-run state: summary deleted and the deletion committed, but the
    // repo update never ran — repo.md's ledger still lists the session
    const summary = join(r, ".memory", "sessions", "1-test-session.md");
    rmSync(summary);
    sh(["add", ".memory/sessions/1-test-session.md"], r);
    sh(["commit", "-q", "-m", "Memory: interrupted"], r);
    mkdirSync(join(r, ".memory", "triage"), { recursive: true });
    writeFileSync(
      decisionsPath(r),
      renderDecisionRows([{ key: "pi:w", verdict: "skip", reason: "false positive", manual: true }]),
    );
    expect(readFileSync(join(r, ".memory", "repo.md"), "utf-8")).toMatch(/^sessions: .*/m);

    const res = await runHook(r, { sessions: [s], llm: fakeLlm });
    expect(res.summarized).toEqual([]);
    expect(res.commitSha).toBeDefined(); // the drop alone justifies a commit
    const md = readFileSync(join(r, ".memory", "repo.md"), "utf-8");
    expect(md).not.toMatch(/^sessions: .*\b1:/m); // ledger row gone
    expect(sh(["status", "--porcelain", "--", ".memory"], r)).toBe("");
  });

  it("dry run reports a would-be retraction and deletes nothing", async () => {
    const r = repo();
    sh(["commit", "-q", "--allow-empty", "-m", "code"], r);
    const s = workSession("w");
    await runHook(r, { sessions: [s], llm: fakeLlm });
    const summary = join(r, ".memory", "sessions", "1-test-session.md");
    mkdirSync(join(r, ".memory", "triage"), { recursive: true });
    writeFileSync(
      decisionsPath(r),
      renderDecisionRows([{ key: "pi:w", verdict: "skip", reason: "false positive", manual: true }]),
    );
    const res = await runHook(r, { sessions: [s], llm: fakeLlm, dryRun: true });
    expect(res.notes.some((n) => /would retract summary 1-test-session/.test(n))).toBe(true);
    expect(res.retracted).toEqual([]);
    expect(existsSync(summary)).toBe(true);
  });

  it("a machine (unpinned) skip never retracts an existing summary", async () => {
    const r = repo();
    sh(["commit", "-q", "--allow-empty", "-m", "code"], r);
    const s = workSession("w");
    await runHook(r, { sessions: [s], llm: fakeLlm });
    const summary = join(r, ".memory", "sessions", "1-test-session.md");
    // strip the pin: same skip verdict, but machine-derived
    writeFileSync(
      decisionsPath(r),
      renderDecisionRows([{ key: "pi:w", verdict: "skip", reason: "no file changes", manual: false }]),
    );
    const res = await runHook(r, { sessions: [s], llm: fakeLlm });
    expect(res.retracted).toEqual([]);
    expect(existsSync(summary)).toBe(true);
  });

  it("sweeps tool-owned files left dirty by an interrupted earlier run", async () => {
    const r = repo();
    sh(["commit", "-q", "--allow-empty", "-m", "code"], r);
    // simulate a killed run: a summary file written but never committed
    mkdirSync(join(r, ".memory", "sessions"), { recursive: true });
    writeFileSync(join(r, ".memory", "sessions", "1-orphan.md"), "---\nsession: orphan\n---\n\nbody\n");
    const res = await runHook(r, { sessions: [qaSession("q")], llm: fakeLlm });
    expect(res.commitSha).toBeDefined();
    const files = sh(["diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"], r);
    expect(files).toContain(".memory/sessions/1-orphan.md");
    expect(sh(["status", "--porcelain", "--", ".memory"], r)).toBe("");
  });

  it("without an API key: ledger refreshes, nothing summarized or committed", async () => {
    const r = repo();
    sh(["commit", "-q", "--allow-empty", "-m", "code"], r);
    const res = await runHook(r, { sessions: [workSession("w")] });
    expect(res.stale).toHaveLength(1);
    expect(res.summarized).toEqual([]);
    expect(res.notes.some((n) => /no API key is stored/.test(n))).toBe(true);
    expect(existsSync(decisionsPath(r))).toBe(true);
    expect(sh(["rev-list", "--count", "HEAD"], r)).toBe("2");
  });

  it("the installed script fires on a real commit, exits 0, and does not recurse", async () => {
    const r = repo();
    installHook(r);
    writeFileSync(join(r, "README.md"), "more\n");
    sh(["add", "README.md"], r);
    // no -q: --quiet would swallow the hook's output
    const out = execFileSync("git", ["-C", r, "commit", "-m", "user commit"], {
      encoding: "utf-8",
      env: { ...process.env, GIT_EDITOR: "true" },
    });
    // no sessions for this repo → a silent no-op; exactly one commit, no ledger
    expect(out).not.toMatch(/memory:/);
    // setup wrote the install-marker header; with no sessions the hook itself does nothing
    expect(existsSync(join(r, ".memory", "triage", "installed"))).toBe(false);
    expect(existsSync(decisionsPath(r))).toBe(true);
    expect(sh(["rev-list", "--count", "HEAD"], r)).toBe("2");
    expect(sh(["log", "-1", "--format=%s"], r)).toBe("user commit");
  }, 20_000);
});

describe("blockOnlyChange", () => {
  it("is true only when the non-block content equals HEAD", () => {
    const r = repo();
    writeFileSync(join(r, "AGENTS.md"), "user\n" + renderBlock("old", "t"));
    sh(["add", "AGENTS.md"], r);
    sh(["commit", "-q", "-m", "a"], r);
    const strip = (c: string) => c.replace(/<!-- memory-for-agents:begin[\s\S]*?end -->\n?/g, "");
    writeFileSync(join(r, "AGENTS.md"), "user\n" + renderBlock("new", "t2"));
    expect(blockOnlyChange(r, "AGENTS.md", strip)).toBe(true);
    writeFileSync(join(r, "AGENTS.md"), "user edited\n" + renderBlock("new", "t2"));
    expect(blockOnlyChange(r, "AGENTS.md", strip)).toBe(false);
    writeFileSync(join(r, "CLAUDE.md"), renderBlock("new", "t2"));
    expect(blockOnlyChange(r, "CLAUDE.md", (c) => c)).toBe(false); // new, not block-only
    expect(blockOnlyChange(r, "missing.md", (c) => c)).toBe(false);
  });
});

describe("commitMemory", () => {
  it("refuses an empty path list", () => {
    const r = repo();
    expect(() => commitMemory(r, [], "x")).toThrow(/nothing to commit/);
  });
});

