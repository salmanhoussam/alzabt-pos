import { createConnection, type AddressInfo } from "node:net";
import type { ChildProcess } from "node:child_process";
import type { BrowserServer } from "playwright-core";
import type { ViteDevServer } from "vite";
import { describe, expect, it, vi } from "vitest";
import { createPhoneR5Browser, withPhoneR5TestCleanup } from "./phoneR5Browser";

async function socketIsClosed(port: number): Promise<boolean> {
  return await new Promise((resolve, reject) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    socket.setTimeout(2_000, () => { socket.destroy(); reject(new Error("socket closure check timed out")); });
    socket.once("connect", () => { socket.destroy(); resolve(false); });
    socket.once("error", error => {
      if ((error as NodeJS.ErrnoException).code === "ECONNREFUSED") resolve(true);
      else reject(error);
    });
  });
}

function capture() {
  let vite: ViteDevServer | undefined;
  let child: ChildProcess | undefined;
  let browserServer: BrowserServer | undefined;
  let port = 0;
  return {
    observe: {
      server(value: ViteDevServer) { vite = value; port = (value.httpServer!.address() as AddressInfo).port; },
      browser(value: BrowserServer) { browserServer = value; child = value.process(); },
    },
    browser() { if (!browserServer) throw new Error("no owned browser"); return browserServer; },
    async assertClosed(expectBrowser = true) {
      expect(vite?.httpServer?.listening).toBe(false);
      expect(await socketIsClosed(port)).toBe(true);
      if (expectBrowser) {
        expect(child?.pid).toBeTruthy();
        expect(child!.exitCode !== null || child!.signalCode !== null).toBe(true);
        console.log(`verified owned Chrome pid ${child!.pid} exited and Vite port ${port} refused connections`);
      } else console.log(`verified Vite port ${port} refused connections`);
    },
  };
}

describe("phone browser fixture real process and socket cleanup", () => {
  it("keeps the test error and reports every independent resource cleanup error", async () => {
    const original = new Error("original test failure");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const attempted: string[] = [];
    try {
      await expect(withPhoneR5TestCleanup(async add => {
        add(() => { attempted.push("first"); throw new Error("first cleanup"); });
        add(() => { attempted.push("second"); throw new Error("second cleanup"); });
        throw original;
      })).rejects.toBe(original);
      expect(attempted).toEqual(["second", "first"]);
      const reported = log.mock.calls[0]?.[1] as AggregateError;
      expect(reported.errors).toHaveLength(2);
    } finally { log.mockRestore(); }
  });

  it("closes the launched browser and listening socket normally", async () => {
    const state = capture();
    const fixture = createPhoneR5Browser("cleanup-normal", state.observe);
    try { await fixture.start(); await fixture.close(); await state.assertClosed(); }
    finally { await fixture.close(); }
  }, 120_000);

  it("reports a browser close rejection while stopping Vite and its own browser", async () => {
    const state = capture();
    const fixture = createPhoneR5Browser("cleanup-reject", state.observe);
    await withPhoneR5TestCleanup(async add => {
      add(() => fixture.close());
      await fixture.start();
      state.browser().close = async () => { throw new Error("injected Chrome close failure"); };
      const failure = await fixture.close().then(() => undefined, error => error as AggregateError);
      console.log("rejected-close cleanup errors:", (failure!.errors[0] as AggregateError).errors.map(String));
      expect(failure).toBeInstanceOf(AggregateError);
      expect((failure!.errors[0] as AggregateError).errors[0].message).toContain("injected Chrome close failure");
      await state.assertClosed();
    });
  }, 120_000);

  it("bounds a hung browser close and stops Vite and its own browser", async () => {
    const state = capture();
    const fixture = createPhoneR5Browser("cleanup-hang", state.observe);
    await withPhoneR5TestCleanup(async add => {
      add(() => fixture.close());
      await fixture.start();
      state.browser().close = () => new Promise<void>(() => {});
      const before = Date.now();
      const failure = await fixture.close().then(() => undefined, error => error as AggregateError);
      console.log("hung-close cleanup errors:", (failure!.errors[0] as AggregateError).errors.map(String));
      expect(failure).toBeInstanceOf(AggregateError);
      expect((failure!.errors[0] as AggregateError).errors[0].message).toContain("browser close timed out");
      expect(Date.now() - before).toBeLessThan(30_000);
      await state.assertClosed();
    });
  }, 120_000);

  it("preserves a partial setup error and reports a separate real cleanup failure", async () => {
    const state = capture();
    const original = new Error("injected setup failure");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const fixture = createPhoneR5Browser("cleanup-setup", {
      ...state.observe,
      browser(value) { state.observe.browser(value); value.close = async () => { throw new Error("injected Chrome close failure"); }; throw original; },
    });
    try {
      await expect(fixture.start()).rejects.toBe(original);
      expect(log).toHaveBeenCalledWith("PHONE-SERVICE setup cleanup failed:", expect.any(AggregateError));
      await state.assertClosed();
    } finally { log.mockRestore(); await fixture.close(); }
  }, 120_000);

  it("fails setup without Chrome and closes the real Vite socket", async () => {
    const state = capture();
    const oldPath = process.env.PHONE_R5_CHROME_PATH;
    process.env.PHONE_R5_CHROME_PATH = "C:\\nonexistent-phone-r5\\chrome.exe";
    const fixture = createPhoneR5Browser("cleanup-no-chrome", state.observe);
    try {
      await expect(fixture.start()).rejects.toThrow("require a launchable Google Chrome");
      await state.assertClosed(false);
    } finally {
      if (oldPath === undefined) delete process.env.PHONE_R5_CHROME_PATH; else process.env.PHONE_R5_CHROME_PATH = oldPath;
      await fixture.close();
    }
  }, 120_000);
});
