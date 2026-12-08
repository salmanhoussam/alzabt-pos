import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { expect, it } from "vitest";

function inventory(root: string): string[] {
  const result: string[] = [];
  function visit(dir: string): void {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name), stat = lstatSync(path), rel = relative(root, path);
      if (stat.isDirectory()) { result.push(`dir:${rel}`); visit(path); }
      else if (stat.isFile()) result.push(`file:${rel}:${createHash("sha256").update(readFileSync(path)).digest("hex")}`);
      else throw Error(`Unexpected fixture entry: ${rel}`);
    }
  }
  visit(root);
  return result;
}

function removeFixture(root: string): void {
  const parent = realpathSync(tmpdir());
  const canonical = realpathSync(root);
  if (resolve(canonical).toLowerCase() !== resolve(root).toLowerCase() ||
      resolve(dirname(canonical)).toLowerCase() !== resolve(parent).toLowerCase() ||
      !basename(canonical).startsWith("alzabt-ea-kill-")) throw Error("Refusing unexpected fixture cleanup path");
  rmSync(canonical, { recursive: true, force: true });
}

function killAt(root: string, stage: string): Promise<void> {
  const helper = join(process.cwd(), "tests", "main", "fixtures", "earlyAccessProcessCrashLoader.cjs");
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [helper, root, stage], {
      cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
    });
    let out = "", err = "", killed = false, timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, 30000);
    child.stdout.on("data", (data: Buffer) => {
      out += data.toString();
      if (!killed && out.includes(`BARRIER:${stage}\n`)) killed = child.kill("SIGKILL");
    });
    child.stderr.on("data", (data: Buffer) => { err += data.toString(); });
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (killed && !timedOut && (signal !== null || code !== 0)) resolve();
      else reject(Error(`Worker did not terminate at ${stage}: code=${code}, signal=${signal}, stdout=${out}, stderr=${err}`));
    });
  });
}

function restart(root: string): Promise<string> {
  const helper = join(process.cwd(), "tests", "main", "fixtures", "earlyAccessProcessCrashLoader.cjs");
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [helper, root, "restart"], {
      cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
    });
    let out = "", err = "", timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, 30000);
    child.stdout.on("data", (data: Buffer) => { out += data.toString(); });
    child.stderr.on("data", (data: Buffer) => { err += data.toString(); });
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (!timedOut && code === 0) resolve(out.trim());
      else reject(Error(`Restart failed: code=${code}, stdout=${out}, stderr=${err}`));
    });
  });
}

it.each(["profile", "reserved-ledger", "migrated", "identity", "marker"])(
  "refuses twice without changing the synthetic files after a process kill at %s",
  async (stage) => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "alzabt-ea-kill-"));
    try {
      await killAt(root, stage);
      const before = inventory(root);
      expect(before.length).toBeGreaterThan(0);
      for (let attempt = 0; attempt < 2; attempt++) {
        expect(await restart(root)).toBe("RESTART:REFUSED");
        expect(inventory(root)).toEqual(before);
      }
    } finally { removeFixture(root); }
  }, 45000,
);

it("admits an already-ready synthetic profile twice after the initializing process is killed", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "alzabt-ea-kill-ready-"));
  try {
    await killAt(root, "ready");
    const before = inventory(root);
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await restart(root)).toBe("RESTART:ADMITTED");
      expect(inventory(root)).toEqual(before);
    }
  } finally { removeFixture(root); }
}, 45000);
