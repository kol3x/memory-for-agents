import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { stdin as ttyIn, stdout as ttyOut } from "node:process";

/**
 * API-key and model config for the memory tool, independent of any committing
 * shell.
 *
 * The hook runs in whatever shell made the commit — often one that never has
 * environment variables set. Instead of requiring them everywhere (or, worse,
 * in a repo), the tool keeps its secrets and settings in the user's home:
 *
 *   ~/.memory-for-agents/openrouter.key   (0600, dir 0700)
 *   ~/.memory-for-agents/model            plain text, optional
 *
 * Files live outside every repo, so they can never be committed, and their
 * permissions restrict them to the user. No env fallback: the hook's shell is
 * exactly the place env vars can't be relied on.
 */

/** Home-relative directory the tool owns. Never inside a repo. */
export const KEY_DIR = ".memory-for-agents";

/** Default stored-key file. */
export function keyFilePath(name = "openrouter.key"): string {
  return join(homedir(), KEY_DIR, name);
}

/** Model config file (plain text model id, optional). */
export function modelFilePath(): string {
  return join(homedir(), KEY_DIR, "model");
}

/** The configured model, or the built-in default when unset. */
export function readStoredModel(path = modelFilePath()): string {
  try {
    const value = readFileSync(path, "utf-8").trim();
    return value || DEFAULT_MODEL;
  } catch {
    return DEFAULT_MODEL;
  }
}

/** The default OpenRouter model. */
export const DEFAULT_MODEL = "z-ai/glm-5.3-flash";

/** The stored key, or undefined when absent/empty. */
export function readStoredKey(path = keyFilePath()): string | undefined {
  try {
    const value = readFileSync(path, "utf-8").trim();
    return value || undefined;
  } catch {
    return undefined;
  }
}

/** Store the key owner-only (0700 dir, 0600 file), tightening existing perms. */
export function storeKey(key: string, path = keyFilePath()): void {
  const value = key.trim();
  if (!value) throw new Error("empty key");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  try {
    chmodSync(path, 0o600); // tighten before overwriting
  } catch {
    // not there yet
  }
  writeFileSync(path, value + "\n", { mode: 0o600 });
  chmodSync(path, 0o600);
}

/**
 * Read a key without leaving it in shell history or on screen:
 * - interactive terminal: hidden prompt (input is not echoed), Enter submits
 * - piped/redirected stdin: read to EOF (`echo $KEY | npm run key`, scripts)
 */
export function readHidden(prompt = "paste key (hidden), Enter to store: "): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!ttyIn.isTTY) {
      let data = "";
      ttyIn.setEncoding("utf-8");
      ttyIn.on("data", (chunk: string) => (data += chunk));
      ttyIn.on("end", () => resolve(data.trim()));
      ttyIn.on("error", reject);
      return;
    }
    ttyOut.write(prompt);
    const chars: string[] = [];
    ttyIn.setRawMode(true);
    ttyIn.resume();
    const done = (value: string) => {
      ttyIn.setRawMode(false);
      ttyIn.pause();
      ttyIn.removeListener("data", onChar);
      ttyOut.write("\n");
      resolve(value);
    };
    const onChar = (buf: Buffer) => {
      const c = buf.toString();
      if (c === "\r" || c === "\n") done(chars.join(""));
      else if (c === "\u0003") {
        // Ctrl+C
        ttyIn.setRawMode(false);
        ttyIn.pause();
        ttyOut.write("\n");
        process.exit(130);
      } else if (c === "\u007f" || c === "\b") chars.pop(); // backspace
      else chars.push(...c);
    };
    ttyIn.on("data", onChar);
  });
}

/**
 * Key resolution for every LLM-backed mode: the tool's own stored keyfile,
 * nothing else — the hook's shell is exactly where env vars can't be relied on.
 */
export function resolveApiKey(path = keyFilePath()): string | undefined {
  return readStoredKey(path);
}
