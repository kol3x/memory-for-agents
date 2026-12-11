import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import {
  nodeMeetsMinimum,
  nodeVersionError,
  copyTool,
  recordRepo,
  readRegistry,
  uninstallRepos,
  runInit,
} from "../src/init.js";
import { installHook, installedTarget } from "../src/hook.js";

const sh = (args: string[], cwd: string) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf-8" }).trim();

/** like sh, but tolerates a missing key (exit 1) — returns "" then */
const shMaybe = (args: string[], cwd: string): string => {
  try {
    return sh(args, cwd);
  } catch {
    return "";
  }
};

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "mfa-init-"));
  sh(["init", "-q"], dir);
  sh(["config", "user.name", "Test"], dir);
  sh(["config", "user.email", "test@example.com"], dir);
  sh(["config", "commit.gpgsign", "false"], dir);
  writeFileSync(join(dir, "README.md"), "repo\n");
  sh(["add", "README.md"], dir);
  sh(["commit", "-q", "-m", "init"], dir);
  return dir;
}

function fakePackage(): string {
  const dir = mkdtempSync(join(tmpdir(), "mfa-pkg-"));
  mkdirSync(join(dir, "dist"), { recursive: true });
  writeFileSync(join(dir, "dist", "cli.js"), "#!/usr/bin/env node\nconsole.log('cli')\n");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "memory-for-agents", version: "0.1.0" }));
  return dir;
}

describe("nodeMeetsMinimum", () => {
  // node:sqlite unflagged from 22.13 (LTS backport) and 23.4
  const cases: Array<[string, boolean]> = [
    ["21.7.3", false],
    ["22.5.0", false],
    ["22.12.9", false],
    ["22.13.0", true],
    ["22.20.0", true],
    ["23.3.0", false],
    ["23.4.0", true],
    ["24.16.0", true],
  ];
  for (const [version, expected] of cases)
    it(`node ${version} → ${expected}`, () => expect(nodeMeetsMinimum(version)).toBe(expected));

  it("builds a helpful error for old node", () => {
    expect(nodeVersionError("22.5.0").message).toContain("22.13");
  });
});

describe("copyTool", () => {
  it("copies dist + package.json into the tool dir, idempotently", () => {
    const pkg = fakePackage();
    const dest = join(mkdtempSync(join(tmpdir(), "mfa-dest-")), "tool");
    const first = copyTool(pkg, dest);
    expect(first.copied).toBe("created");
    expect(readFileSync(join(dest, "dist", "cli.js"), "utf-8")).toContain("console.log");
    expect(JSON.parse(readFileSync(join(dest, "package.json"), "utf-8")).name).toBe("memory-for-agents");
    // a stale file from a previous dist is swept away; second run updates
    writeFileSync(join(dest, "dist", "stale.js"), "old\n");
    const second = copyTool(pkg, dest);
    expect(second.copied).toBe("updated");
    expect(existsSync(join(dest, "dist", "stale.js"))).toBe(false);
  });

  it("refuses to copy without a compiled dist", () => {
    const pkg = mkdtempSync(join(tmpdir(), "mfa-src-"));
    expect(() => copyTool(pkg, join(pkg, "dest"))).toThrow(/npm run build/);
  });
});

describe("registry", () => {
  it("records repos once and reads them back", () => {
    const file = join(mkdtempSync(join(tmpdir(), "mfa-reg-")), "repos.tsv");
    recordRepo("/a/repo", file);
    recordRepo("/a/repo", file);
    recordRepo("/b/repo", file);
    expect(readRegistry(file)).toEqual(["/a/repo", "/b/repo"]);
  });
});

describe("uninstallRepos", () => {
  it("unsets hooksPath, removes the generated script, prunes the registry", () => {
    const repoA = makeRepo();
    const repoB = makeRepo();
    const file = join(mkdtempSync(join(tmpdir(), "mfa-reg-")), "repos.tsv");
    installHook(repoA, installedTarget("/opt/tool"));
    recordRepo(repoA, file);
    recordRepo(repoB, file); // never installed — dir gone case is covered by prune
    rmSync(repoB, { recursive: true, force: true });

    const result = uninstallRepos([repoA, repoB], file);
    expect(result.unhooked).toEqual([repoA]);
    expect(result.scriptsRemoved).toEqual([repoA]);
    expect(result.pruned).toEqual([repoB]);
    expect(shMaybe(["config", "--get", "core.hooksPath"], repoA)).toBe("");
    expect(existsSync(join(repoA, ".githooks", "post-commit"))).toBe(false);
    expect(readRegistry(file)).toEqual([]);
    // empty registry file is deleted
    expect(existsSync(file)).toBe(false);
  });

  it("leaves a foreign hooksPath and foreign hook dir alone", () => {
    const repo = makeRepo();
    const file = join(mkdtempSync(join(tmpdir(), "mfa-reg-")), "repos.tsv");
    writeFileSync(join(repo, "own-hook"), "#!/bin/sh\n# mine\n");
    sh(["config", "core.hooksPath", "elsewhere"], repo);
    recordRepo(repo, file);

    const result = uninstallRepos([repo], file);
    expect(result.unhooked).toEqual([]);
    expect(result.scriptsRemoved).toEqual([]);
    expect(sh(["config", "--get", "core.hooksPath"], repo)).toBe("elsewhere");
    expect(readRegistry(file)).toEqual([repo]);
  });
});

describe("runInit", () => {
  it("runs every step LLM-free: self-install, hook, registry, preview", async () => {
    const repo = makeRepo();
    const pkg = fakePackage();
    const toolDest = join(mkdtempSync(join(tmpdir(), "mfa-dest-")), "tool");
    const registryFile = join(mkdtempSync(join(tmpdir(), "mfa-reg-")), "repos.tsv");
    const keyPath = join(mkdtempSync(join(tmpdir(), "mfa-key-")), "openrouter.key");
    const logs: string[] = [];

    await runInit({
      repoPath: repo,
      packageRootDir: pkg,
      toolDest,
      registryFile,
      apiKeyPath: keyPath,
      env: { OPENROUTER_API_KEY: "sk-test" },
      nodeVersion: process.versions.node,
      log: (m) => logs.push(m),
    });

    // hook points at the installed dist, not the package root
    const script = readFileSync(join(repo, ".githooks", "post-commit"), "utf-8");
    expect(script).toContain(join(toolDest, "dist", "cli.js"));
    expect(script).not.toContain("tsx");
    expect(sh(["config", "--get", "core.hooksPath"], repo)).toBe(".githooks");
    // install marker written (cutoff starts now)
    expect(readFileSync(join(repo, ".memory", "triage", "installed"), "utf-8")).toMatch(/^\d{4}-/);
    // registry + logs
    expect(readRegistry(registryFile)).toEqual([repo]);
    expect(logs.join("\n")).toContain("key: found");
    expect(logs.join("\n")).toContain("triage preview:");
    expect(logs.join("\n")).toContain("done");
    // no key file written (env key was present)
    expect(existsSync(keyPath)).toBe(false);
  });

  it("stores a prompted key owner-only when none is set", async () => {
    const repo = makeRepo();
    const pkg = fakePackage();
    const toolDest = join(mkdtempSync(join(tmpdir(), "mfa-dest-")), "tool");
    const registryFile = join(mkdtempSync(join(tmpdir(), "mfa-reg-")), "repos.tsv");
    const keyPath = join(mkdtempSync(join(tmpdir(), "mfa-key-")), "openrouter.key");

    await runInit({
      repoPath: repo,
      packageRootDir: pkg,
      toolDest,
      registryFile,
      apiKeyPath: keyPath,
      env: {},
      nodeVersion: process.versions.node,
      prompt: async () => "sk-prompted",
      log: () => {},
    });

    expect(readFileSync(keyPath, "utf-8").trim()).toBe("sk-prompted");
    const { statSync } = await import("node:fs");
    expect(statSync(keyPath).mode & 0o777).toBe(0o600);
  });

  it("fails hard on an old node before touching anything", async () => {
    const repo = makeRepo();
    const registryFile = join(mkdtempSync(join(tmpdir(), "mfa-reg-")), "repos.tsv");
    await expect(
      runInit({
        repoPath: repo,
        packageRootDir: fakePackage(),
        registryFile,
        env: { OPENROUTER_API_KEY: "sk-test" },
        nodeVersion: "22.5.0",
        log: () => {},
      }),
    ).rejects.toThrow(/22\.13/);
    expect(readRegistry(registryFile)).toEqual([]);
    expect(existsSync(join(repo, ".githooks"))).toBe(false);
  });
});
