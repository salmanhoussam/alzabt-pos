/**
 * C10 (2026-12-04): e2e/phone-entry.mjs must walk the CURRENT phone flow — the COMPANION chooser (DEC-35z17) — and
 * this standard build must refuse the disabled invoice choice (C2, b50be14).
 *
 * GitHub run 47361869270 stopped in phone entry because the script GET'd the product form directly, as the flow
 * worked before 2026-11-24. This file proves the corrected sequence against the REAL bridge — its landing page,
 * its choice handler and its form renderer — and pins the script to that sequence, so the script and the server
 * cannot drift apart again without a local failure.
 */
import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { networkInterfaces as realInterfaces } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { PhoneSessionBridge } from "../../src/main/phoneSessionBridge";
import { PhoneInvoiceStaging } from "../../src/main/phoneInvoiceStaging";
import { makeHarness, tempDir } from "../helpers/harness";
import { TEST_OWNER_PIN } from "../helpers/testCredentials";
import type { NetworkInterfaceMap } from "../../src/main/lanAddress";

const TOKEN = "d".repeat(64);
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15";
const LAN = (() => {
  for (const addrs of Object.values(realInterfaces())) {
    for (const a of addrs ?? []) if (a.family === "IPv4" && !a.internal && !/^127\./.test(a.address)) return a.address;
  }
  return null;
})();

function http(host: string, port: number, method: string, path: string): Promise<{ status: number; body: string; json: any }> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port }, () =>
      socket.end(`${method} ${path} HTTP/1.1\r\nHost: x\r\nUser-Agent: ${UA}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`),
    );
    let d = "";
    socket.setEncoding("utf8");
    socket.on("data", (c) => (d += c));
    socket.on("error", reject);
    socket.on("close", () => {
      const body = d.slice(d.indexOf("\r\n\r\n") + 4);
      let json: any = null;
      try {
        json = JSON.parse(body);
      } catch {
        json = null;
      }
      resolve({ status: Number(/^HTTP\/1\.\d (\d{3})/.exec(d)?.[1] ?? 0), body, json });
    });
  });
}

describe("the companion flow the script now follows, on the REAL bridge", () => {
  it.skipIf(LAN === null)("chooser (no invoice shown) → invoice choice refused 503 → product choice 200 → the product form", async () => {
    const ifaces: NetworkInterfaceMap = {
      lo: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
      eth0: [{ address: LAN ?? "127.0.0.1", family: "IPv4", internal: false }],
    };
    // The SAME dependencies the installed app wires: the POS service (synthetic ledger, real owner session) and
    // the invoice staging. Without them the bridge does not wire the companion's choice at all.
    const t = tempDir();
    const h = makeHarness(t.dbPath, { login: false });
    const stagingRoot = mkdtempSync(join(tmpdir(), "c10-staging-"));
    const bridge = new PhoneSessionBridge({
      interfaces: () => ifaces,
      randomToken: () => TOKEN,
      renderQr: async () => "<svg></svg>",
      service: h.service,
      invoiceStaging: new PhoneInvoiceStaging(stagingRoot, { decodes: () => true }),
    });
    try {
      h.service.login("cashier-01", TEST_OWNER_PIN);
      const spec = h.service.authorizePhoneSession("COMPANION", null);
      const dto = await bridge.start(spec);
      const page = `/m/${TOKEN}`;
      const landing = await http(dto.host, dto.port, "GET", page);
      expect(landing.status).toBe(200);
      expect(landing.body).toContain('data-testid="companion-choose-product"');
      expect(landing.body).toMatch(/data-testid="companion-choose-invoice"[^>]*\bhidden\b/);
      expect(landing.body).not.toContain('data-testid="phone-nameAr"');

      const inv = await http(dto.host, dto.port, "POST", `${page}/choose/invoice`);
      expect(inv.status).toBe(503);
      expect(inv.json?.code).toBe("NOT_AVAILABLE");
      expect(bridge.status().action).toBe("COMPANION"); // the refusal locked nothing

      const prod = await http(dto.host, dto.port, "POST", `${page}/choose/product`);
      expect(prod.status).toBe(200);
      expect(prod.json).toMatchObject({ ok: true, purpose: "NEW_PRODUCT" });

      const form = await http(dto.host, dto.port, "GET", page);
      expect(form.status).toBe(200);
      for (const id of ["phone-nameAr", "phone-save", "phone-photo-take", "phone-barcode-scan"]) {
        expect(form.body).toContain(`data-testid="${id}"`);
      }
      // Once locked to products, the invoice routes stay closed (C2), and a second choice cannot widen it.
      expect((await http(dto.host, dto.port, "POST", `${page}/choose/invoice`)).status).toBe(503);
    } finally {
      await bridge.cancel();
      h.db.close();
      t.cleanup();
      rmSync(stagingRoot, { recursive: true, force: true });
    }
  });
});

describe("e2e/phone-entry.mjs is pinned to that sequence (parsed, not executed: the E2E needs the installed app)", () => {
  const src = readFileSync(join(__dirname, "..", "..", "e2e", "phone-entry.mjs"), "utf8");
  const at = (needle: string) => {
    const i = src.indexOf(needle);
    expect(i, `phone-entry.mjs: «${needle}» not found`).toBeGreaterThanOrEqual(0);
    return i;
  };

  it("section 3: reads the chooser, asserts the hidden invoice choice, posts the refused invoice choice, then the product choice — all before expecting the form", () => {
    const landing = at("const landing = await phoneRequest(url);");
    const hidden = at(String.raw`companion-choose-invoice"[^>]*\bhidden\b`);
    const invoice = at('phoneRequest(url + "/choose/invoice", { method: "POST" })');
    const refused = at('invoiceChoice.status === 503 && invoiceChoice.json?.code === "NOT_AVAILABLE"');
    const product = at('phoneRequest(url + "/choose/product", { method: "POST" })');
    const form = at("const form = await phoneRequest(url);");
    const nameAr = at(`form.text.includes('data-testid="phone-nameAr"')`);
    expect([landing, hidden, invoice, refused, product, form, nameAr]).toEqual(
      [landing, hidden, invoice, refused, product, form, nameAr].slice().sort((a, b) => a - b),
    );
  });

  it("section 7b: the real browser taps «إضافة صنف» before waiting for the form, and checks no invoice choice is visible", () => {
    const wait = at(`locator('[data-testid="companion-choose-product"]').waitFor`);
    const invisible = at(`locator('[data-testid="companion-choose-invoice"]').isVisible()`);
    const click = at(`locator('[data-testid="companion-choose-product"]').click()`);
    const formReady = src.indexOf(`locator('[data-testid="phone-photo-take"]').waitFor`, click);
    expect(wait).toBeLessThan(invisible);
    expect(invisible).toBeLessThan(click);
    expect(formReady).toBeGreaterThan(click);
  });
});
