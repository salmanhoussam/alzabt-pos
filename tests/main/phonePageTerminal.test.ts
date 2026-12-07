/**
 * PHONE-SERVICE r2 (P-4) — the phone's terminal states, by RUNNING the script the phone is served.
 *
 * Same method as `phonePagePreview.test.ts`: the real `renderPhoneFormPage` / `renderPhoneLandingPage` output,
 * its own <script>, executed against a minimal DOM whose XMLHttpRequest, fetch and setTimeout the test drives.
 *
 * What is pinned:
 * - a Save whose answer is LOST (network error, timeout, abort, 5xx, unreadable) shows the owner's
 *   uncertain-save sentence, disables Save and every field for good, and never sends a second save;
 * - a Save refused because the session is over shows the owner's ended sentence, also terminal;
 * - a definite validation refusal keeps the page usable (the one legitimate retry);
 * - the page ends ITSELF at the deadline it was served with, without asking the (possibly closed) till;
 * - no terminal text contains the token.
 */
import { describe, expect, it } from "vitest";
import { renderPhoneFormPage } from "../../src/main/phonePage";
import { renderPhoneLandingPage } from "../../src/main/phoneInvoicePage";
import { PHONE_SAVE_UNCERTAIN_AR, PHONE_SESSION_ENDED_AR } from "../../src/main/phoneTerminalText";
import type { PhoneFormData } from "../../src/application/posService";

const TOKEN = "a".repeat(64);

const FORM: PhoneFormData = {
  action: "NEW_PRODUCT",
  units: ["piece"],
  currency: "USD",
  categories: [],
  brands: [],
  product: null,
  master: { categoryId: "", barcode: "", brand: "", descriptionAr: "", descriptionEn: "", isOnlineVisible: false },
};

interface El {
  id: string;
  textContent: string;
  className: string;
  hidden: boolean;
  value: string;
  disabled: boolean;
  checked: boolean;
  files: unknown[] | null;
  onclick: null | (() => void);
  listeners: Record<string, (() => void)[]>;
  addEventListener(type: string, fn: () => void): void;
  removeAttribute(): void;
  scrollIntoView(): void;
  fire(type: string): void;
}

function element(id: string): El {
  const el: El = {
    id, textContent: "", className: "", hidden: false, value: "", disabled: false, checked: false, files: null,
    onclick: null, listeners: {},
    addEventListener(type, fn) {
      (el.listeners[type] ??= []).push(fn);
    },
    removeAttribute() {},
    scrollIntoView() {},
    fire(type) {
      for (const fn of el.listeners[type] ?? []) fn();
    },
  };
  return el;
}

interface SentXhr {
  readonly method: string;
  readonly url: string;
  respond(status: number, payload: unknown): void;
  respondRaw(status: number, text: string): void;
  networkError(): void;
  timeout(): void;
  abort(): void;
}

function runForm(msLeft?: number) {
  const html = renderPhoneFormPage(FORM, msLeft === undefined ? {} : { msLeft });
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (!script) throw new Error("no script");
  const hiddenInMarkup = new Set<string>();
  for (const m of html.matchAll(/<[a-zA-Z]+[^>]*\bid="([a-zA-Z]+)"[^>]*>/g)) {
    if (/\shidden(\s|>)/.test(m[0])) hiddenInMarkup.add(m[1]!);
  }
  const nodes = new Map<string, El>();
  const el = (id: string): El => {
    let n = nodes.get(id);
    if (!n) {
      n = element(id);
      n.hidden = hiddenInMarkup.has(id);
      nodes.set(id, n);
    }
    return n;
  };
  const fieldIds = ["nameAr", "nameEn", "price", "baseUnit", "sku", "barcode", "barcodeFile", "categoryId", "brand", "descriptionAr", "descriptionEn", "isOnlineVisible", "photoFile", "photoPick"];
  const sent: SentXhr[] = [];
  const timers: { ms: number; fn: () => void }[] = [];

  class FakeXhr {
    status = 0;
    responseText = "";
    timeout = 0;
    onload: null | (() => void) = null;
    onerror: null | (() => void) = null;
    ontimeout: null | (() => void) = null;
    onabort: null | (() => void) = null;
    private method = "";
    private url = "";
    open(m: string, u: string) {
      this.method = m;
      this.url = u;
    }
    setRequestHeader() {}
    send() {
      sent.push({
        method: this.method,
        url: this.url,
        respond: (status, payload) => {
          this.status = status;
          this.responseText = JSON.stringify(payload);
          this.onload?.();
        },
        respondRaw: (status, text) => {
          this.status = status;
          this.responseText = text;
          this.onload?.();
        },
        networkError: () => this.onerror?.(),
        timeout: () => this.ontimeout?.(),
        abort: () => this.onabort?.(),
      });
    }
  }
  const documentStub = {
    getElementById: (id: string) => el(id),
    querySelector: () => el("savedHeading"),
    querySelectorAll: () => fieldIds.map(el),
    body: el("body"),
  };
  const windowStub = { location: { pathname: "/m/" + TOKEN }, scrollTo: () => {} };
  const setTimeoutStub = (fn: () => void, ms: number) => {
    timers.push({ ms, fn });
    return timers.length;
  };
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  new Function("window", "document", "XMLHttpRequest", "FileReader", "URL", "setTimeout", script)(
    windowStub, documentStub, FakeXhr, class {}, {}, setTimeoutStub,
  );
  el("nameAr").value = "صنف";
  el("price").value = "1.00";
  const save = () => el("save").fire("click");
  const saves = () => sent.filter((x) => x.method === "POST" && x.url === "/m/" + TOKEN);
  return { el, sent, saves, save, timers, fieldIds };
}

function expectTerminal(p: ReturnType<typeof runForm>, box: "ended" | "uncertain", text: string): void {
  expect(p.el(box).className).toBe("terminal on");
  expect(p.el(box).textContent).toBe(text);
  expect(p.el(box).textContent).not.toContain(TOKEN);
  expect(p.el("save").disabled).toBe(true);
  for (const id of p.fieldIds) expect(p.el(id).disabled).toBe(true);
  expect(p.el("body").className).toBe("final");
  // And it cannot be talked out of it: another tap sends nothing.
  const before = p.sent.length;
  p.save();
  expect(p.sent.length).toBe(before);
}

describe("P-4 · a lost answer to Save is UNCERTAIN, terminal, and never invites a second save", () => {
  it.each([
    ["network error", (x: SentXhr) => x.networkError()],
    ["timeout", (x: SentXhr) => x.timeout()],
    ["abort", (x: SentXhr) => x.abort()],
    ["5xx", (x: SentXhr) => x.respond(500, { ok: false, code: "INTERNAL", message: "x" })],
    ["unreadable 200", (x: SentXhr) => x.respondRaw(200, "<html>")],
    ["200 that is not ok", (x: SentXhr) => x.respond(200, { ok: false })],
  ])("%s → the owner's uncertain-save sentence", (_name, outcome) => {
    const p = runForm(60_000);
    p.save();
    expect(p.saves().length).toBe(1);
    outcome(p.saves()[0]!);
    expectTerminal(p, "uncertain", PHONE_SAVE_UNCERTAIN_AR);
    expect(p.saves().length).toBe(1);
    // The local deadline firing later does not overwrite the uncertain verdict with "ended".
    for (const t of p.timers) t.fn();
    expect(p.el("uncertain").className).toBe("terminal on");
    expect(p.el("ended").className).not.toBe("terminal on");
  });

  it("while a save is in flight a second tap sends nothing", () => {
    const p = runForm(60_000);
    p.save();
    p.save();
    expect(p.saves().length).toBe(1);
  });
});

describe("P-4 · a session that is over is said so, terminally", () => {
  it("Save refused with SESSION_CLOSED → the owner's ended sentence", () => {
    const p = runForm(60_000);
    p.save();
    p.saves()[0]!.respond(404, { ok: false, code: "SESSION_CLOSED", message: PHONE_SESSION_ENDED_AR });
    expectTerminal(p, "ended", PHONE_SESSION_ENDED_AR);
  });

  it("the page ends itself at the deadline it was served with — no request needed", () => {
    const p = runForm(1234);
    expect(p.timers.map((t) => t.ms)).toContain(1234);
    p.timers.find((t) => t.ms === 1234)!.fn();
    expectTerminal(p, "ended", PHONE_SESSION_ENDED_AR);
    expect(p.sent.length).toBe(0);
  });

  it("a deadline reached DURING a save leaves the verdict to the till's answer", () => {
    const p = runForm(1000);
    p.save();
    p.timers.find((t) => t.ms === 1000)!.fn();
    expect(p.el("ended").className).not.toBe("terminal on");
    p.saves()[0]!.respond(200, { ok: true });
    expect(p.el("done").className).toBe("on");
    expect(p.el("uncertain").className).not.toBe("terminal on");
  });

  it("a media route answered 404 ends the page", () => {
    const p = runForm(60_000);
    p.el("photoFile").files = [{ type: "image/jpeg" }];
    p.el("photoFile").fire("change");
    p.sent[0]!.respond(404, { ok: false, code: "SESSION_CLOSED", message: PHONE_SESSION_ENDED_AR });
    expectTerminal(p, "ended", PHONE_SESSION_ENDED_AR);
  });

  it("without a served deadline (older callers) no self-ending timer is armed", () => {
    const p = runForm();
    expect(p.timers.length).toBe(0);
  });
});

describe("P-4 · a definite refusal keeps the one legitimate retry", () => {
  it("422 validation → message shown, Save re-enabled, a second save may be sent", () => {
    const p = runForm(60_000);
    p.save();
    p.saves()[0]!.respond(422, { ok: false, code: "INVALID_INPUT", message: "السعر غير صالح" });
    expect(p.el("msg").textContent).toContain("السعر غير صالح");
    expect(p.el("save").disabled).toBe(false);
    expect(p.el("uncertain").className).not.toBe("terminal on");
    p.save();
    expect(p.saves().length).toBe(2);
    p.saves()[1]!.respond(200, { ok: true });
    expect(p.el("done").className).toBe("on");
  });
});

describe("P-4 · the landing page", () => {
  function runLanding(msLeft?: number) {
    const html = renderPhoneLandingPage(msLeft === undefined ? {} : { msLeft });
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1]!;
    const nodes = new Map<string, El>();
    const el = (id: string) => nodes.get(id) ?? (nodes.set(id, element(id)), nodes.get(id)!);
    el("ended").hidden = true;
    const timers: { ms: number; fn: () => void }[] = [];
    const fetches: { url: string; resolve: (r: unknown) => void }[] = [];
    const fetchStub = (url: string) =>
      new Promise((resolve) => fetches.push({ url, resolve }));
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    new Function("location", "document", "fetch", "setTimeout", script)(
      { pathname: "/m/" + TOKEN, reload: () => undefined },
      { getElementById: (id: string) => el(id) },
      fetchStub,
      (fn: () => void, ms: number) => timers.push({ ms, fn }),
    );
    return { el, timers, fetches, html };
  }

  it("keeps the invoice choice hidden (C10's landing assertion still holds)", () => {
    expect(runLanding(1000).html).toMatch(/data-testid="companion-choose-invoice"[^>]*\bhidden\b/);
  });

  it("ends itself at the served deadline", () => {
    const p = runLanding(5000);
    p.timers.find((t) => t.ms === 5000)!.fn();
    expect(p.el("ended").hidden).toBe(false);
    expect(p.el("p").disabled).toBe(true);
    expect(p.el("p").hidden).toBe(true);
  });

  it("a 404 to the choice ends the page", async () => {
    const p = runLanding(60_000);
    p.el("p").onclick!();
    p.fetches[0]!.resolve({ status: 404, json: async () => ({ ok: false, code: "SESSION_CLOSED", message: "x" }) });
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(p.el("ended").hidden).toBe(false);
    expect(p.el("p").disabled).toBe(true);
  });
});

describe("r3 (A3) · the page retries ONLY a definite pre-commit refusal", () => {
  it.each([
    ["500 OUTCOME_UNKNOWN", 500, { ok: false, code: "OUTCOME_UNKNOWN", message: "x" }],
    ["422 that says OUTCOME_UNKNOWN", 422, { ok: false, code: "OUTCOME_UNKNOWN", message: "x" }],
    ["an unknown 403", 403, { ok: false, code: "FORBIDDEN", message: "x" }],
    ["an unknown 409", 409, { ok: false, code: "SOMETHING_ELSE", message: "x" }],
  ])("%s → UNCERTAIN, terminal, no second save", (_n, status, payload) => {
    const p = runForm(60_000);
    p.save();
    p.saves()[0]!.respond(status as number, payload);
    expectTerminal(p, "uncertain", PHONE_SAVE_UNCERTAIN_AR);
    expect(p.saves().length).toBe(1);
  });

  it.each([
    ["400", 400],
    ["413", 413],
  ])("%s with a reason → refusal shown, Save re-enabled (nothing was written)", (_n, status) => {
    const p = runForm(60_000);
    p.save();
    p.saves()[0]!.respond(status as number, { ok: false, code: "INVALID_INPUT", message: "تعذّر" });
    expect(p.el("save").disabled).toBe(false);
    expect(p.el("uncertain").className).not.toBe("terminal on");
  });
});
