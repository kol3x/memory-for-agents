import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { mkdtempSync, writeFileSync, chmodSync, statSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { keyFilePath, readStoredKey, storeKey, resolveApiKey, readStoredModel, DEFAULT_MODEL } from "../src/install/keys.js";

let dir: string;
const fresh = () => {
  dir = mkdtempSync(join(tmpdir(), "keys-"));
  return join(dir, "openrouter.key");
};

describe("keys", () => {
  it("stores the key owner-only and reads it back", () => {
    const p = fresh();
    storeKey("  sk-test-123 ", p);
    expect(statSync(p).mode & 0o777).toBe(0o600);
    expect(statSync(join(p, "..")).mode & 0o777).toBe(0o700);
    expect(readStoredKey(p)).toBe("sk-test-123");
  });

  it("tightens permissions of an existing too-open keyfile", () => {
    const p = fresh();
    writeFileSync(p, "old\n");
    chmodSync(p, 0o644);
    storeKey("new", p);
    expect(statSync(p).mode & 0o777).toBe(0o600);
    expect(readStoredKey(p)).toBe("new");
  });

  it("key is read from the stored keyfile only — no env fallback", () => {
    const p = fresh();
    expect(resolveApiKey(p)).toBeUndefined();
    storeKey("file-key", p);
    expect(resolveApiKey(p)).toBe("file-key");
  });

  it("model config: file value wins, missing/empty file → default", () => {
    const h = mkdtempSync(join(tmpdir(), "keys-model-"));
    const file = join(h, "model");
    try {
      expect(readStoredModel(file)).toBe(DEFAULT_MODEL);
      writeFileSync(file, "vendor/other-model\n");
      expect(readStoredModel(file)).toBe("vendor/other-model");
      writeFileSync(file, "   \n");
      expect(readStoredModel(file)).toBe(DEFAULT_MODEL);
    } finally {
      rmSync(h, { recursive: true, force: true });
    }
  });

  it("refuses to store an empty key", () => {
    expect(() => storeKey("  ", fresh())).toThrow(/empty key/);
  });

  it("default path lives in the user's home, outside any repo", () => {
    expect(keyFilePath()).not.toContain("/Documents/");
    expect(keyFilePath().startsWith("/Users/") || keyFilePath().startsWith("/home/")).toBe(true);
  });

  it("cli: bare --set-key reads a piped key from stdin", () => {
    const h = mkdtempSync(join(tmpdir(), "keys-cli-"));
    try {
      execFileSync("npx", ["tsx", "src/cli.ts", "--set-key"], {
        input: "sk-piped-456\n",
        env: { ...process.env, HOME: h },
        encoding: "utf-8",
      });
      const stored = readStoredKey(join(h, ".memory-for-agents", "openrouter.key"));
      expect(stored).toBe("sk-piped-456");
      expect(statSync(join(h, ".memory-for-agents", "openrouter.key")).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(h, { recursive: true, force: true });
    }
  });
});

