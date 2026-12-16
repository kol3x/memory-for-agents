import { readdirSync, readFileSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import type { LlmClient } from "../core/summarizer.js";
import { DEFAULT_SYSTEM_INSTRUCTION } from "../core/summarizer.js";
import { sessionsDir } from "../core/writer.js";

/**
 * Repo-layer memory: one file (<cwd>/.memory/repo.md) summarizing all session
 * summaries. Updated on every session-summary run: any session whose content
 * changed since the last repo update is re-incorporated, with the previous
 * repo memory as context. No prescribed structure; the model decides the
 * shape. Loaded verbatim into future agents' system prompts (via
 * agent-specific shims), so it must stay succinct and private.
 *
 * sessions_cost_usd is the sum of the incorporated sessions' own
 * session_cost_usd values — the cost of the work the sessions did, not the
 * cost of making the memory (naming is deliberate: the field was misread as
 * "cost of generating the repo memory" twice). A re-incorporated session
 * replaces its previous contribution.
 */

export interface SessionRef {
  hash: string;
  /** cost_usd as written in the session summary (rounded to 2 decimals);
   *  undefined marks a legacy entry predating per-session costs */
  cost?: number | undefined;
}

export interface RepoMemory {
  body: string;
  /** updated timestamp from the frontmatter (used for shim staleness) */
  updated?: string | undefined;
  /** index → session reference at last incorporation */
  sessions: Map<number, SessionRef>;
  /** sum of the incorporated sessions' session_cost_usd */
  costUsd: number;
  /** historical sessions baked ephemerally (no summary files exist), per session */
  history: Map<string, SessionRef>;
}

export function repoMemoryPath(cwd: string): string {
  return join(cwd, ".memory", "repo.md");
}

/** Short content hash identifying a version of a session summary. */
export function hashSession(content: string): string {
  return createHash("sha256").update(content).digest("hex").slice(0, 8);
}

export function readRepoMemory(cwd: string): RepoMemory | null {
  const path = repoMemoryPath(cwd);
  if (!existsSync(path)) return null;
  const content = readFileSync(path, "utf-8");
  const m = content.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m)
    return { body: content.trim(), sessions: new Map(), costUsd: 0, history: new Map() };
  const fm = m[1] ?? "";
  const updatedLine = fm.match(/^updated: (.+)$/m)?.[1];
  const sessionsLine = fm.match(/^sessions: (.+)$/m)?.[1];
  const costLine = fm.match(/^sessions_cost_usd: (.+)$/m)?.[1];
  const sessions = new Map<number, SessionRef>();
  if (sessionsLine) {
    for (const entry of sessionsLine.split(",")) {
      const e = entry.match(/^\s*(\d+):([0-9a-f]+)(?::(\d+(?:\.\d+)?))?\s*$/);
      if (e)
        sessions.set(Number(e[1]), {
          hash: e[2]!, // regex-matched group
          cost: e[3] === undefined ? undefined : Number(e[3]),
        });
    }
  }
  // history ledger: "<agent:sessionId>:<sha>:<cost>" — key contains colons,
  // so peel sha+cost off the right
  const history = new Map<string, SessionRef>();
  const historyLine = fm.match(/^history_sessions: (.+)$/m)?.[1];
  if (historyLine) {
    for (const entry of historyLine.split(",")) {
      const e = entry.match(/^\s*(.+):([0-9a-f]+):(\d+(?:\.\d+)?)\s*$/);
      if (e) history.set(e[1]!.trim(), { hash: e[2]!, cost: Number(e[3]) }); // regex-matched groups
    }
  }
  return {
    body: m[2]!.trim(), // regex-matched group
    updated: updatedLine,
    sessions,
    costUsd: costLine ? Number(costLine) || 0 : 0,
    history,
  };
}

export interface SessionBody {
  index: number;
  hash: string;
  /** session_cost_usd from the session summary frontmatter */
  cost: number;
  body: string;
}

/** All session summaries, index-sorted, frontmatter stripped, with hash + cost. */
export function collectSessionBodies(cwd: string): SessionBody[] {
  const dir = sessionsDir(cwd);
  if (!existsSync(dir)) return [];
  const out: SessionBody[] = [];
  for (const file of readdirSync(dir).sort()) {
    const m = file.match(/^(\d+)-(.+)\.md$/);
    if (!m) continue;
    let content: string;
    try {
      content = readFileSync(join(dir, file), "utf-8");
    } catch {
      continue;
    }
    const fm = content.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "";
    const cost = Number(fm.match(/^session_cost_usd: (.+)$/m)?.[1] ?? 0) || 0;
    const body = content.replace(/^---\n[\s\S]*?\n---\n?/, "").trim();
    if (body) out.push({ index: Number(m[1]), hash: hashSession(content), cost, body });
  }
  return out;
}

export interface HistoryEntry {
  /** "agent:sessionId" — same opaque key as decisions.tsv */
  key: string;
  /** source transcript fingerprint */
  sha: string;
  /** cost of the digest call */
  cost: number;
  /** digest text — present only for newly/changed entries (LLM output) */
  body?: string | undefined;
}

export interface RepoPromptInput {
  /** previous repo memory body, if one exists */
  existingBody?: string | undefined;
  /** bodies of not-yet-incorporated session summaries */
  sessions: string[];
  /** indices of sessions removed from memory — their content must be dropped */
  dropped?: number[];
  /** digests of changed/new historical sessions */
  history?: string[];
  /** historical sessions removed from the bake set — their content must be dropped */
  historyDropped?: string[];
}

export function buildRepoPrompt(input: RepoPromptInput): { system: string; user: string } {
  const parts: (string | null)[] = [
    input.existingBody ? `Existing repository memory: ${input.existingBody}` : null,
    [
      "Update the repository memory by incorporating the following session summaries.",
      "The repository memory is loaded into the system prompt of future agent sessions in this repo, so keep it succinct.",
      "When older and newer information conflict, prefer the newer sessions.",
      input.dropped?.length
        ? `Session${input.dropped.length > 1 ? "s" : ""} ${input.dropped.join(", ")} ${input.dropped.length > 1 ? "were" : "was"} removed from memory — their summaries no longer exist. Remove every statement that came from them, even if it seems generally useful; do not mention the removal itself.`
        : null,
      input.history?.length
        ? "Historical session digests follow at the end. They cover work done before the memory tool was installed; their summaries are generated transiently and are not stored as files. Incorporate their facts into the memory; where they conflict with historical details already present, prefer these digests."
        : null,
      input.historyDropped?.length
        ? `Historical session${input.historyDropped.length > 1 ? "s" : ""} ${input.historyDropped.join(", ")} ${input.historyDropped.length > 1 ? "are" : "is"} no longer part of the memory — remove every statement that came from them, without mentioning the removal.`
        : null,
      "Be conservative — avoid adding unconfirmed assumptions.",
      "Never include private data in the memory: usernames, home directories, absolute paths, hostnames, email addresses, API keys, tokens, or other secrets. Refer to such things generically (e.g. \"the project dir\", \"the auth config\").",
      "Output only the updated repository memory — no preamble, no commentary.",
    ].join(" "),
    "Session summaries:",
    input.sessions.join("\n\n"),
    input.history?.length ? ["Historical session digests:", input.history.join("\n\n")].join("\n") : null,
  ];
  return {
    system: DEFAULT_SYSTEM_INSTRUCTION,
    user: parts.filter((p) => p !== null).join("\n\n"),
  };
}

export function renderRepoMemory(
  fm: {
    updated: string;
    sessions: [number, SessionRef][];
    sessions_cost_usd: number;
    history?: [string, SessionRef][] | undefined;
  },
  body: string,
): string {
  const lines = [
    "---",
    `updated: ${fm.updated}`,
    `sessions: ${fm.sessions.map(([i, r]) => `${i}:${r.hash}:${r.cost ?? 0}`).join(", ")}`,
    `sessions_cost_usd: ${fm.sessions_cost_usd}`,
  ];
  if (fm.history && fm.history.length > 0) {
    const cost = fm.history.reduce((acc, [, r]) => acc + (r.cost ?? 0), 0);
    lines.push(
      `history: ${fm.history.length}:${cost}`,
      `history_sessions: ${fm.history.map(([k, r]) => `${k}:${r.hash}:${r.cost ?? 0}`).join(", ")}`,
    );
  }
  lines.push("---", "", body, "");
  return lines.join("\n");
}

export interface RepoUpdateResult {
  /** sessions incorporated in this update */
  included: SessionBody[];
  /** recorded sessions whose summaries no longer exist */
  dropped: number[];
  /** whether the ephemeral historical digest set was (re-)baked */
  historyBaked?: boolean;
  /** captured user prompt (for tests / review) */
  prompt: string;
  response: string;
}



/**
 * Incorporate every changed session summary into the repo memory and write it
 * back. Returns null when nothing has changed since the last update.
 *
 * `history` carries the full current set of historical (pre-install) session
 * entries, tracked per session in the `history_sessions:` ledger — sessions
 * whose transcript fingerprint is unchanged cost nothing on re-runs; only
 * new/changed digests are re-baked, and entries that left the set are dropped
 * from the body. No summary files exist for history, so this ledger is the
 * only record of what the body absorbed.
 */
export async function updateRepoMemory(opts: {
  cwd: string;
  llm: LlmClient;
  history?: { entries: HistoryEntry[] } | undefined;
}): Promise<RepoUpdateResult | null> {
  const existing = readRepoMemory(opts.cwd);
  const all = collectSessionBodies(opts.cwd);
  // changed = content hash drifted, or the recorded cost no longer matches
  // the session file (also catches legacy entries without a recorded cost)
  const changed = all.filter((s) => {
    const rec = existing?.sessions.get(s.index);
    return rec?.hash !== s.hash || rec?.cost !== s.cost;
  });
  // dropped = recorded sessions whose summary file no longer exists (deleted,
  // e.g. pinned skip after a false-positive keep) — their content must leave
  // the body and their ledger entry and cost must go.
  const dropped = [...(existing?.sessions.keys() ?? [])].filter(
    (i) => !all.some((s) => s.index === i),
  );

  // history ledger reconciliation — only when a full set was provided
  const historyLedger = new Map(existing?.history ?? []);
  let historyChangedBodies: string[] = [];
  let historyDropped: string[] = [];
  if (opts.history) {
    const provided = new Set(opts.history.entries.map((e) => e.key));
    historyDropped = [...historyLedger.keys()].filter((k) => !provided.has(k));
    const changedEntries = opts.history.entries.filter((e) => {
      const rec = historyLedger.get(e.key);
      return e.body !== undefined && (!rec || rec.hash !== e.sha || rec.cost !== e.cost);
    });
    historyChangedBodies = changedEntries.map((e) => e.body!);
    for (const e of changedEntries) historyLedger.set(e.key, { hash: e.sha, cost: e.cost });
    for (const k of historyDropped) historyLedger.delete(k);
  }
  if (changed.length === 0 && dropped.length === 0 && historyChangedBodies.length === 0 && historyDropped.length === 0)
    return null;

  const prompt = buildRepoPrompt({
    existingBody: existing?.body,
    sessions: changed.map((s) => s.body),
    dropped,
    history: historyChangedBodies,
    historyDropped,
  });
  const res = await opts.llm({ system: prompt.system, user: prompt.user });

  // sessions ledger: changed sessions replace their previous entry; cost is
  // the sum of the incorporated sessions' own session_cost_usd (never re-added)
  const merged = new Map<number, SessionRef>(existing?.sessions ?? []);
  for (const i of dropped) merged.delete(i);
  for (const s of changed) merged.set(s.index, { hash: s.hash, cost: s.cost });
  const ledgerSum = [...merged.values()].reduce((acc, r) => acc + (r.cost ?? 0), 0);
  const historyCost = [...historyLedger.values()].reduce((acc, r) => acc + (r.cost ?? 0), 0);
  const md = renderRepoMemory(
    {
      updated: new Date().toISOString(),
      sessions: [...merged.entries()].sort((a, b) => a[0] - b[0]),
      sessions_cost_usd: Number((ledgerSum + historyCost).toFixed(2)),
      history:
        historyLedger.size > 0 ? [...historyLedger.entries()].sort((a, b) => a[0].localeCompare(b[0])) : undefined,
    },
    res.text,
  );
  mkdirSync(dirname(repoMemoryPath(opts.cwd)), { recursive: true });
  writeFileSync(repoMemoryPath(opts.cwd), md);

  return {
    included: changed,
    dropped,
    historyBaked: historyChangedBodies.length > 0 || historyDropped.length > 0,
    prompt: prompt.user,
    response: res.text,
  };
}
