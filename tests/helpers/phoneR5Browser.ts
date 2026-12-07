import { chromium, type Browser, type BrowserServer } from "playwright-core";
import { createServer, type ViteDevServer } from "vite";
import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";

// Internal deadlines leave time for Vitest's 30-second afterAll hook to report errors.
const GRACE_MS = 8_000;
const FORCE_MS = 12_000;
const SERVER_MS = 18_000;

async function bounded<T>(operation: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// Register immediately after each test resource is created, including during partial setup.
export async function withPhoneR5TestCleanup(run: (add: (cleanup: () => void | Promise<void>) => void) => Promise<void>) {
  const cleanups: Array<() => void | Promise<void>> = [];
  let failed = false;
  try {
    await run(cleanup => cleanups.push(cleanup));
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    const errors: unknown[] = [];
    for (const cleanup of cleanups.reverse()) {
      try { await bounded(Promise.resolve().then(cleanup), 2_000, "test resource cleanup"); }
      catch (error) { errors.push(error); }
    }
    if (errors.length) {
      const error = new AggregateError(errors, "PHONE-SERVICE test resource cleanup failed");
      if (failed) console.error("PHONE-SERVICE test cleanup failed:", error);
      else throw error;
    }
  }
}

function hasExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

async function waitForExit(child: ChildProcess): Promise<void> {
  if (hasExited(child)) return;
  await new Promise<void>((resolveExit) => {
    child.once("exit", () => resolveExit());
    if (hasExited(child)) resolveExit();
  });
}

// Only the child returned by this fixture's launchServer is eligible for termination.
async function forceOwnedBrowser(child: ChildProcess): Promise<void> {
  if (hasExited(child)) return;
  if (!child.pid) throw new Error("Owned browser has no process ID");
  if (process.platform === "win32") {
    const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let killError: unknown;
    killer.stdout?.on("data", data => { output += String(data).slice(0, 2_000); });
    killer.stderr?.on("data", data => { output += String(data).slice(0, 2_000); });
    try {
      await bounded(new Promise<void>((resolveKill, rejectKill) => {
        killer.once("error", rejectKill);
        killer.once("close", (code) => code === 0 || hasExited(child) ? resolveKill() : rejectKill(new Error(`taskkill exited ${code}: ${output.trim()}`)));
      }), FORCE_MS / 2, "owned browser taskkill");
    } catch (error) {
      killError = error;
    } finally {
      if (!hasExited(killer)) killer.kill();
    }
    try {
      await bounded(waitForExit(child), FORCE_MS / 2, "owned browser exit");
    } catch (exitError) {
      throw new AggregateError(killError ? [killError, exitError] : [exitError], "Owned browser force cleanup failed");
    }
    if (killError) throw killError;
  } else {
    if (!child.kill("SIGKILL") && !hasExited(child)) throw new Error("Could not kill owned browser");
    await bounded(waitForExit(child), FORCE_MS / 2, "owned browser exit");
  }
}

// Each fixture owns its cache, Vite server and browser process.
export function createPhoneR5Browser(name: string, observe?: {
  server?: (server: ViteDevServer) => void;
  browser?: (browser: BrowserServer) => void;
}) {
  let server: ViteDevServer | undefined;
  let browserServer: BrowserServer | undefined;
  let browser: Browser | undefined;

  async function closeBrowser(owned: BrowserServer): Promise<void> {
    const child = owned.process();
    if (hasExited(child)) return;
    const errors: unknown[] = [];
    try {
      await bounded(Promise.resolve().then(() => owned.close()), GRACE_MS, "browser close");
      if (!hasExited(child)) await bounded(waitForExit(child), FORCE_MS / 2, "browser exit");
    } catch (error) {
      errors.push(error);
      try { await forceOwnedBrowser(child); } catch (forceError) { errors.push(forceError); }
    }
    if (!hasExited(child)) errors.push(new Error("Owned browser process did not exit"));
    if (errors.length) throw new AggregateError(errors, "Browser cleanup failed");
  }

  async function closeVite(owned: ViteDevServer): Promise<void> {
    try {
      await bounded(Promise.resolve().then(() => owned.close()), SERVER_MS, "Vite close");
      if (owned.httpServer?.listening) throw new Error("Vite socket is still listening");
    } catch (error) {
      const errors: unknown[] = [error];
      const http = owned.httpServer;
      if (http?.listening) {
        try {
          if ("closeAllConnections" in http) http.closeAllConnections();
          await bounded(new Promise<void>((resolveClose, rejectClose) => {
            http.close(closeError => closeError ? rejectClose(closeError) : resolveClose());
          }), 4_000, "Vite socket close");
        } catch (closeError) { errors.push(closeError); }
      }
      if (http?.listening) errors.push(new Error("Vite socket is still listening"));
      throw new AggregateError(errors, "Vite cleanup failed");
    }
  }

  async function closeResources() {
    const ownedBrowser = browserServer;
    const ownedServer = server;
    const results = await Promise.allSettled([
      ownedBrowser ? closeBrowser(ownedBrowser) : Promise.resolve(),
      ownedServer ? closeVite(ownedServer) : Promise.resolve(),
    ]);
    if (ownedBrowser && hasExited(ownedBrowser.process()) && browserServer === ownedBrowser) { browserServer = undefined; browser = undefined; }
    if (results[1].status === "fulfilled" && server === ownedServer) server = undefined;
    const errors = results.flatMap(result => result.status === "rejected" ? [result.reason] : []);
    if (errors.length) throw new AggregateError(errors, "PHONE-SERVICE browser fixture cleanup failed");
  }

  return {
    async start() {
      const root = process.env.PHONE_R5_SOURCE_ROOT ?? process.cwd();
      const cacheRun = process.env.PHONE_R5_CACHE_RUN ?? "default";
      if (!/^[a-zA-Z0-9_-]+$/.test(cacheRun)) throw new Error("Invalid PHONE_R5_CACHE_RUN");
      try {
        server = await createServer({
          configFile: false, root,
          cacheDir: resolve(root, "node_modules/.vite", `phone-r5-${name}-${cacheRun}`),
          optimizeDeps: { entries: ["tests/fixtures/phoneR5Warmup.html"] },
          server: { host: "127.0.0.1", port: 0 },
        });
        await server.listen();
        observe?.server?.(server);
        try {
          const executablePath = process.env.PHONE_R5_CHROME_PATH;
          browserServer = await chromium.launchServer({ ...(executablePath ? { executablePath } : { channel: "chrome" }), headless: true, timeout: 15_000, host: "127.0.0.1" });
          browser = await chromium.connect(browserServer.wsEndpoint(), { timeout: 15_000 });
        } catch (error) {
          throw new Error("PHONE-SERVICE browser tests require a launchable Google Chrome. Install it separately or set PHONE_R5_CHROME_PATH to an existing Chrome executable; this suite cannot pass without it.", { cause: error });
        }
        observe?.browser?.(browserServer);
        const page = await browser.newPage();
        let warmupFailed = false;
        try {
          await page.goto(`${server.resolvedUrls!.local[0]}tests/fixtures/phoneR5Warmup.html`, { timeout: 60_000 });
          await page.waitForFunction(() => (window as unknown as { phoneR5Ready?: boolean }).phoneR5Ready === true, undefined, { timeout: 30_000 });
        } catch (error) {
          warmupFailed = true;
          throw error;
        } finally {
          try { await bounded(page.close(), 2_000, "warmup page close"); } catch (error) {
            if (!warmupFailed) throw error;
            console.error("PHONE-SERVICE warmup page cleanup failed:", error);
          }
        }
      } catch (error) {
        try { await closeResources(); } catch (cleanupError) {
          console.error("PHONE-SERVICE setup cleanup failed:", cleanupError);
        }
        throw error;
      }
    },
    ready() {
      if (!server || !browser || !browserServer) throw new Error("PHONE-SERVICE browser fixture was not prepared");
      return { server, browser, browserServer };
    },
    async close() { await closeResources(); },
  };
}
