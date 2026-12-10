import type { LlmClient } from "./summarizer.js";
import { runPipeline } from "./pipeline.js";
import { slugify, sessionName } from "./naming.js";
import {
  ensureGitignore,
  roundCostUp,
  writeSummaryArtifacts,
  findExistingSummary,
  nextIndex,
  sourceFingerprint,
  stripFrontmatter,
} from "./writer.js";
import { historyFingerprint } from "./repo.js";
import type { DiscoveredSession } from "./discovery.js";

/**
 * Backfill: process historical sessions that triage marked keep.
 *
 * Two destinations, decided by the caller-supplied `route`:
 *   summary — full summary written to .memory/sessions/ (committed)
 *   history — ephemeral digest: summarized in memory, merged into the repo
 *             memory in one bake, never written to disk or tracked
 *             per-session (nothing the user must review before sharing)
 *
 * Concurrent (pool), skips sessions that already have a summary, and leaves
 * the chained repo-memory update to the caller (one update for the whole
 * run, carrying the history bake). Indices are pre-allocated chronologically
 * so files sort by session date regardless of LLM completion order.
 */

export type BackfillRoute = "summary" | "history";

export interface BackfillOptions {
  llm: LlmClient;
  concurrency?: number;
  /** process at most N sessions (pilot runs) */
  limit?: number;
  /** per-session destination; default "summary" for everything */
  route?: (session: DiscoveredSession) => BackfillRoute;
  /** progress callback per completed session */
  onResult?: (o: BackfillOutcome) => void;
}

export interface BackfillOutcome {
  session: DiscoveredSession;
  status: "summarized" | "history" | "skipped-existing" | "failed";
  path?: string;
  name?: string;
  index?: number;
  error?: string;
}

export interface HistoryBake {
  /** ephemeral digest bodies, chronological */
  bodies: string[];
  /** fingerprint of the historical session set (idempotency key) */
  sha: string;
  /** the sessions' own LLM spend, rounded up per session */
  costUsd: number;
}

export interface BackfillResult {
  outcomes: BackfillOutcome[];
  /** total USD spent by the backfill's own LLM calls */
  llmCostUsd: number;
  summarized: number;
  /** sessions digested ephemerally into the repo memory */
  historyCount: number;
  skippedExisting: number;
  failed: number;
  gitignore: "created" | "updated" | "unchanged";
  /** present when any session was routed to the ephemeral history bake */
  history?: HistoryBake;
}

export interface SummarizedSession {
  session: DiscoveredSession;
  name: string;
  index: number;
  /** summary file (repo-relative path via `file`) */
  file: string;
  inputFile: string;
  /** cost of the summarization call */
  costUsd: number;
}

/**
 * Summarize one discovered session and write its artifacts. Reuses the
 * index/name of an existing summary for the same session (never forks a
 * second file) and records the transcript fingerprint so staleness is
 * detectable later. An existing summary is passed as update-mode context.
 */
export async function summarizeSession(
  session: DiscoveredSession,
  cwd: string,
  opts: { llm: LlmClient; existingSummary?: string; index?: number },
): Promise<SummarizedSession> {
  const transcript = session.load();
  const existing = findExistingSummary(cwd, session.sessionId);
  const result = await runPipeline(transcript, {
    llm: opts.llm,
    // update context is the summary BODY only — frontmatter is metadata the
    // writer owns; feeding it back made models echo (and stack) it
    existingSummary:
      opts.existingSummary ?? (existing ? stripFrontmatter(existing.content) : undefined),
  });
  const name = existing?.name ?? slugify(result.name ?? session.title ?? sessionName(transcript));
  const index = existing?.index ?? opts.index ?? nextIndex(cwd);
  const spend = transcript.spend;
  const written = writeSummaryArtifacts(cwd, {
    sessionId: result.sessionId,
    name,
    index,
    date: transcript.startedAt,
    agent: transcript.agent,
    model: transcript.model,
    sessionCostUsd: spend ? roundCostUp(spend.costUsd) : 0,
    input: result.input,
    summary: result.summary,
    sourceSha: sourceFingerprint(transcript),
  });
  return {
    session,
    name,
    index,
    file: written.file,
    inputFile: written.inputFile,
    costUsd: result.usage?.cost ?? 0,
  };
}

/** async concurrency pool (fulfilled/rejected per item) */
async function pool<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      try {
        results[i] = { status: "fulfilled", value: await fn(items[i]) };
      } catch (err) {
        results[i] = { status: "rejected", reason: err };
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker),
  );
  return results;
}

export async function runBackfill(
  sessions: DiscoveredSession[],
  cwd: string,
  opts: BackfillOptions,
): Promise<BackfillResult> {
  const routeOf = (s: DiscoveredSession): BackfillRoute => opts.route?.(s) ?? "summary";
  // sessions without an existing summary, in chronological order; a history-
  // routed session that already has a summary stays in the normal flow
  const todo = sessions.filter((s) => findExistingSummary(cwd, s.sessionId) === null);
  const summaries = todo.filter((s) => routeOf(s) === "summary");
  const history = todo.filter((s) => routeOf(s) === "history");
  const limited = opts.limit ? summaries.slice(0, opts.limit) : summaries;

  // pre-allocate indices so concurrent writes never race and files stay
  // chronological (discovery order = session start order); history sessions
  // write no files, so they consume no index
  const base = nextIndex(cwd);
  const indexByRef = new Map(limited.map((s, i) => [s.ref, base + i]));

  let llmCostUsd = 0;
  const outcomes: BackfillOutcome[] = [];
  const gitignore = ensureGitignore(cwd);

  const [summaryResults, historyResults] = await Promise.all([
    pool(limited, opts.concurrency ?? 5, async (session) => {
      const r = await summarizeSession(session, cwd, {
        llm: opts.llm,
        index: indexByRef.get(session.ref),
      });
      llmCostUsd += r.costUsd;
      return {
        session,
        status: "summarized" as const,
        path: r.file,
        name: r.name,
        index: r.index,
      };
    }),
    pool(history, opts.concurrency ?? 5, async (session) => {
      // ephemeral: summarize in memory, persist nothing — no summary file,
      // no shaped input; the digest is merged into the repo memory once
      const transcript = session.load();
      const result = await runPipeline(transcript, { llm: opts.llm });
      const cost = roundCostUp(result.usage?.cost ?? 0);
      llmCostUsd += cost;
      return {
        session,
        body: result.summary,
        cost,
        sha: sourceFingerprint(transcript),
        startedAt: transcript.startedAt ?? session.startedAt ?? "",
      };
    }),
  ]);

  for (let i = 0; i < summaryResults.length; i++) {
    const r = summaryResults[i];
    const session = limited[i];
    if (r.status === "fulfilled") {
      outcomes.push(r.value);
      opts.onResult?.(r.value);
    } else {
      const reason = r.reason instanceof Error ? r.reason.message : String(r.reason);
      const o: BackfillOutcome = { session, status: "failed", error: reason };
      outcomes.push(o);
      opts.onResult?.(o);
    }
  }

  let historyBake: HistoryBake | undefined;
  const historyDone: {
    session: DiscoveredSession;
    body: string;
    cost: number;
    sha: string;
    startedAt: string;
  }[] = [];
  for (let i = 0; i < historyResults.length; i++) {
    const r = historyResults[i];
    const session = history[i];
    if (r.status === "fulfilled") {
      historyDone.push(r.value);
      const o: BackfillOutcome = { session, status: "history" };
      outcomes.push(o);
      opts.onResult?.(o);
    } else {
      const reason = r.reason instanceof Error ? r.reason.message : String(r.reason);
      const o: BackfillOutcome = { session, status: "failed", error: reason };
      outcomes.push(o);
      opts.onResult?.(o);
    }
  }
  if (historyDone.length > 0) {
    historyDone.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    historyBake = {
      bodies: historyDone.map((h) => h.body),
      sha: historyFingerprint(historyDone.map((h) => ({ sessionId: h.session.sessionId, sha: h.sha }))),
      costUsd: roundCostUp(historyDone.reduce((acc, h) => acc + h.cost, 0)),
    };
  }

  // sessions not processed (skipped-existing or beyond limit)
  const doneRefs = new Set(outcomes.map((o) => o.session?.ref).filter(Boolean));
  for (const s of sessions) {
    if (doneRefs.has(s.ref)) continue;
    if (findExistingSummary(cwd, s.sessionId)) {
      const existing = findExistingSummary(cwd, s.sessionId)!;
      const o: BackfillOutcome = { session: s, status: "skipped-existing", path: existing.path };
      outcomes.push(o);
      opts.onResult?.(o);
    }
  }

  return {
    outcomes,
    llmCostUsd,
    summarized: outcomes.filter((o) => o.status === "summarized").length,
    historyCount: outcomes.filter((o) => o.status === "history").length,
    skippedExisting: outcomes.filter((o) => o.status === "skipped-existing").length,
    failed: outcomes.filter((o) => o.status === "failed").length,
    gitignore,
    history: historyBake,
  };
}
