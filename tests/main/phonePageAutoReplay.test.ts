/**
 * Phone multi-product — automatic, safe re-send of a save whose answer was LOST (owner decision 2026-12-22,
 * option A). Same method as phonePageTerminal.test.ts: the REAL served page script, run against a minimal DOM
 * whose XMLHttpRequest and setTimeout the test drives.
 *
 * Pinned:
 * - a network error or timeout on a multi-product save is re-sent with the SAME key and the BYTE-IDENTICAL body;
 * - a replayed success continues normally (next key, count + 1, form cleared, Save usable);
 * - after PHONE_SAVE_RETRIES lost answers the page stops with the owner's uncertain-save sentence, as before;
 * - an answer from the till (500 OUTCOME_UNKNOWN, 409, 404) is never re-sent;
 * - abort is not re-sent (the page is going away);
 * - single-save pages (no request key) keep the r2 behaviour: no re-send.
 */
import { describe, expect, it } from "vitest";
import { renderPhoneFormPage } from "../../src/main/phonePage";
import { PHONE_SAVE_UNCERTAIN_AR } from "../../src/main/phoneTerminalText";
import type { PhoneFormData } from "../../src/application/posService";

const TOKEN = "b".repeat(64);
const KEY1 = "1".repeat(32);
const KEY2 = "2".repeat(32);

const FORM: PhoneFormData = {
  action: "NEW_PRODUCT", units: ["piece"], currency: "USD", categories: [], brands: [], product: null,
  master: { categoryId: "", barcode: "", brand: "", descriptionAr: "", descriptionEn: "", isOnlineVisible: false },
};

interface El {
  id: string; textContent: string; className: string; hidden: boolean; value: string; disabled: boolean; checked: boolean;
  files: unknown[] | null; listeners: Record<string, (() => void)[]>;
  addEventListener(type: string, fn: () => void): void; removeAttribute(): void; scrollIntoView(): void; reset(): void; fire(type: string): void;
}
function element(id: string): El {
  const el: El = {
    id, textContent: "", className: "", hidden: false, value: "", disabled: false, checked: false, files: null, listeners: {},
    addEventListener(type, fn) { (el.listeners[type] ??= []).push(fn); },
    removeAttribute() {}, scrollIntoView() {}, reset() {},
    fire(type) { for (const fn of el.listeners[type] ?? []) fn(); },
  };
  return el;
}

interface Sent {
  readonly url: string; readonly key: string | undefined; readonly body: string;
  respond(status: number, payload: unknown): void; networkError(): void; timeout(): void; abort(): void;
}

function runForm(opts: { productRequestKey?: string } = { productRequestKey: KEY1 }) {
  const html = renderPhoneFormPage(FORM, { msLeft: 3_600_000, ...opts, productSavedCount: 0 });
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (!script) throw new Error("no script");
  const nodes = new Map<string, El>();
  const el = (id: string) => { let n = nodes.get(id); if (!n) { n = element(id); nodes.set(id, n); } return n; };
  const fieldIds = ["nameAr", "nameEn", "price", "baseUnit", "sku", "barcode", "barcodeFile", "categoryId", "brand", "descriptionAr", "descriptionEn", "isOnlineVisible", "photoFile", "photoPick"];
  const sent: Sent[] = [];
  const timers: { ms: number; fn: () => void; done?: boolean }[] = [];
  class FakeXhr {
    status = 0; responseText = ""; timeout = 0;
    onload: null | (() => void) = null; onerror: null | (() => void) = null; ontimeout: null | (() => void) = null; onabort: null | (() => void) = null;
    private url = ""; private headers: Record<string, string> = {};
    open(_m: string, u: string) { this.url = u; }
    setRequestHeader(k: string, v: string) { this.headers[k.toLowerCase()] = v; }
    send(body: string) {
      sent.push({
        url: this.url, key: this.headers["x-phone-product-key"], body,
        respond: (status, payload) => { this.status = status; this.responseText = JSON.stringify(payload); this.onload?.(); },
        networkError: () => this.onerror?.(), timeout: () => this.ontimeout?.(), abort: () => this.onabort?.(),
      });
    }
  }
  const documentStub = { getElementById: (id: string) => el(id), querySelector: () => el("savedHeading"), querySelectorAll: () => fieldIds.map(el), body: el("body") };
  const windowStub = { location: { pathname: "/m/" + TOKEN }, scrollTo: () => {} };
  const setTimeoutStub = (fn: () => void, ms: number) => { timers.push({ ms, fn }); return timers.length; };
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  new Function("window", "document", "XMLHttpRequest", "FileReader", "URL", "setTimeout", script)(windowStub, documentStub, FakeXhr, class {}, {}, setTimeoutStub);
  el("nameAr").value = "صنف"; el("price").value = "1.00";
  const saves = () => sent.filter((x) => x.url === "/m/" + TOKEN);
  /** Fire the pending retry timers (not the page's own deadline timer, which is far longer). */
  const runRetryTimers = () => { for (const t of timers) if (!t.done && t.ms <= 10_000) { t.done = true; t.fn(); } };
  return { el, saves, save: () => el("save").fire("click"), runRetryTimers, timers };
}

describe("multi-product save: a LOST answer is re-sent safely (owner option A)", () => {
  it.each([
    ["network error", (x: Sent) => x.networkError()],
    ["timeout", (x: Sent) => x.timeout()],
  ])("%s → re-sent with the same key and byte-identical body; a replayed success continues", (_n, lose) => {
    const p = runForm();
    p.save();
    expect(p.saves()).toHaveLength(1);
    lose(p.saves()[0]!);
    expect(p.el("uncertain").className).not.toBe("terminal on");
    expect(p.el("multi-status").textContent).toContain("إعادة المحاولة");
    p.runRetryTimers();
    expect(p.saves()).toHaveLength(2);
    expect(p.saves()[1]!.key).toBe(KEY1);
    expect(p.saves()[1]!.body).toBe(p.saves()[0]!.body);
    // The till had committed the first one: it answers with a replay of the SAME product.
    p.saves()[1]!.respond(200, { ok: true, replayed: true, nextProductKey: KEY2, savedCount: 1 });
    expect(p.el("uncertain").className).not.toBe("terminal on");
    expect(p.el("multi-status").textContent).toContain("1");
    expect(p.el("save").disabled).toBe(false);
    // The next product uses the NEW key.
    p.el("nameAr").value = "صنف ٢"; p.el("price").value = "2.00";
    p.save();
    expect(p.saves()[2]!.key).toBe(KEY2);
  });

  it("stops with the owner's uncertain sentence after the retries are spent, and sends nothing more", () => {
    const p = runForm();
    p.save();
    p.saves()[0]!.networkError(); p.runRetryTimers();
    p.saves()[1]!.timeout(); p.runRetryTimers();
    p.saves()[2]!.networkError(); p.runRetryTimers();
    expect(p.saves()).toHaveLength(3); // 1 + PHONE_SAVE_RETRIES (2)
    expect(p.el("uncertain").className).toBe("terminal on");
    expect(p.el("uncertain").textContent).toBe(PHONE_SAVE_UNCERTAIN_AR);
    expect(p.el("save").disabled).toBe(true);
    p.save();
    expect(p.saves()).toHaveLength(3);
  });

  it.each([
    ["500 OUTCOME_UNKNOWN", (x: Sent) => x.respond(500, { ok: false, code: "OUTCOME_UNKNOWN", message: "x" })],
    ["409 STALE_PRODUCT", (x: Sent) => x.respond(409, { ok: false, code: "STALE_PRODUCT", message: "x" })],
    ["abort", (x: Sent) => x.abort()],
  ])("%s → never re-sent", (_n, outcome) => {
    const p = runForm();
    p.save();
    outcome(p.saves()[0]!);
    p.runRetryTimers();
    expect(p.saves()).toHaveLength(1);
  });

  // Abbas R2 (P1): a refused RE-SEND does not prove what happened to the first, lost request.
  it.each([
    ["404 SESSION_CLOSED (expired)", (x: Sent) => x.respond(404, { ok: false, code: "SESSION_CLOSED", message: "انتهت الجلسة" })],
    ["409 ALREADY_SAVED", (x: Sent) => x.respond(409, { ok: false, code: "ALREADY_SAVED", message: "x" })],
    ["409 STALE_PRODUCT", (x: Sent) => x.respond(409, { ok: false, code: "STALE_PRODUCT", message: "x" })],
    ["422 validation", (x: Sent) => x.respond(422, { ok: false, code: "INVALID_INPUT", message: "x" })],
    ["500 OUTCOME_UNKNOWN", (x: Sent) => x.respond(500, { ok: false, code: "OUTCOME_UNKNOWN", message: "x" })],
    ["200 that is not ok", (x: Sent) => x.respond(200, { ok: false })],
  ])("lost, then the re-send gets %s → the check-the-till warning, never 'session ended'", (_n, refuse) => {
    const p = runForm();
    p.save();
    p.saves()[0]!.networkError();
    p.runRetryTimers();
    refuse(p.saves()[1]!);
    expect(p.el("uncertain").className).toBe("terminal on");
    expect(p.el("uncertain").textContent).toBe(PHONE_SAVE_UNCERTAIN_AR);
    expect(p.el("ended").className).not.toBe("terminal on");
    expect(p.el("save").disabled).toBe(true);
    p.save();
    expect(p.saves()).toHaveLength(2);
  });

  it("lost, the page's own deadline passes while waiting, then the re-send is refused → still the check-the-till warning", () => {
    const p = runForm();
    p.save();
    p.saves()[0]!.timeout();
    for (const t of p.timers) if (t.ms > 10_000) t.fn(); // the served deadline fires during the retry wait
    expect(p.el("ended").className).not.toBe("terminal on"); // a save is still unresolved
    p.runRetryTimers();
    p.saves()[1]!.respond(404, { ok: false, code: "SESSION_CLOSED", message: "انتهت الجلسة" });
    expect(p.el("uncertain").className).toBe("terminal on");
    expect(p.el("ended").className).not.toBe("terminal on");
  });

  it("lost, the second re-send is also lost, the third is refused as closed → the check-the-till warning", () => {
    const p = runForm();
    p.save();
    p.saves()[0]!.networkError(); p.runRetryTimers();
    p.saves()[1]!.networkError(); p.runRetryTimers();
    p.saves()[2]!.respond(404, { ok: false, code: "SESSION_CLOSED", message: "x" });
    expect(p.el("uncertain").className).toBe("terminal on");
    expect(p.el("ended").className).not.toBe("terminal on");
  });

  it("a single-save page (no request key) keeps the r2 behaviour: a network error is uncertain, not re-sent", () => {
    const p = runForm({});
    p.save();
    p.saves()[0]!.networkError();
    p.runRetryTimers();
    expect(p.saves()).toHaveLength(1);
    expect(p.el("uncertain").className).toBe("terminal on");
  });
});
