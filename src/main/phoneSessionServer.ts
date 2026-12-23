/**
 * This product's FIRST inbound network surface. Temporary, scoped to one session, owner-opened.
 *
 * ════════════════════════════════════════════════════════════════════════════════════════════════
 * 🔴 WHAT THIS LISTENER CAN REACH, STATED AS A WHITELIST RATHER THAN A PROMISE.
 *
 * It holds a `PhoneSession` and a `renderPage` callback. That is the whole of its access. It has
 * NO database handle, NO `PosService`, NO `ipcMain`, NO filesystem path derived from a request, and
 * no way to name an operation — the two routes it answers are `/m/<token>` and nothing. There is
 * deliberately no dispatcher that takes a channel or method name from a request body, because that
 * is how an HTTP bridge becomes a remote IPC proxy with extra steps.
 *
 * Slice H2 will add the form POST. When it does, it calls NAMED service methods through an
 * explicit, enumerated handler — never a generic one — and the session's own `authorizes()` gates
 * the product it may touch.
 *
 * 🔴 IT BINDS ONE ADDRESS, NOT 0.0.0.0. `server.listen(port, host)` with the chosen LAN IPv4 means
 * the socket is not offered on every adapter the machine happens to have — including a VPN tunnel
 * that might carry it somewhere the shop did not intend.
 *
 * 🔴 EVERY EXIT PATH CLOSES THE SOCKET. Completion, cancellation, expiry, a second phone, the
 * malformed budget, and the app quitting all route through `stop()`. The timer is unref'd so it
 * can never by itself hold the process open, and `closeAllConnections()` is called so a phone
 * holding a keep-alive socket cannot keep the surface alive after the session is gone.
 * ════════════════════════════════════════════════════════════════════════════════════════════════
 */
import { parsePhoneEditRequest, parsePhoneEditSave, type PhoneEditSaveBody } from "../domain/phoneEditRequest";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { PhoneProductSequence } from "../domain/phoneProductSequence";
import type { Logger } from "./logger";
import { PHONE_SAVE_UNCERTAIN_AR, PHONE_SESSION_ENDED_AR } from "./phoneTerminalText";
import { PHONE_PAIRED_SESSION_MAX_MS, PHONE_PAIRING_TTL_MS } from "../domain/phoneSession";
import {
  checkAccess,
  claim,
  effectiveAction,
  end,
  lockPurpose,
  parseRoute,
  type PhonePurpose,
  recordMalformed,
  type PhoneSession,
  type PhoneSessionEndReason,
} from "../domain/phoneSession";

/** Everything the listener needs. Note the absence of a database, a service and an IPC handle. */
export interface PhoneSessionServerDeps {
  readonly session: PhoneSession;
  /** The LAN IPv4 to bind. Never 0.0.0.0, never loopback — the caller has already chosen. */
  readonly host: string;
  /**
   * The HTML served to the bound phone. H1 serves a minimal "session established" page; H2
   * replaces the body with the real form. It is handed NO session internals — only the action and
   * whether a product is being edited — so a template cannot leak the token or the operator.
   */
  readonly renderPage: (view: PhonePageView) => string;
  /**
   * THE ONE NAMED OPERATION THIS SURFACE MAY PERFORM. Slice H2.
   *
   * 🔴 IT IS A SINGLE CALLBACK, NOT A SERVICE AND NOT A DISPATCHER, and that is the whole
   * containment story. The listener cannot name a method, cannot reach a repository and cannot be
   * made to call anything else by what arrives in a request: the only thing it can do with a POST
   * body is hand those bytes to `save`. A `(channel, payload)` seam here would have turned an HTTP
   * endpoint into a remote IPC proxy, which the approved design forbids explicitly.
   *
   * It takes the RAW body. Parsing, validation, authorization and persistence all happen behind
   * it, in the domain and the service. Absent means saving is unavailable and a POST is refused —
   * which is what every H1-era test gets, so none of them can write a product by accident.
   */
  readonly save?: (body: Buffer, authorize: () => boolean, requestKey?: string) => PhoneSaveOutcome;
  /** Experimental opt-in; EDIT_PRODUCT and invoice sessions remain single-purpose. */
  readonly multiProduct?: boolean;
  /**
   * Slice I1. Stage a product photo for this session. NOTHING DURABLE HAPPENS HERE — the bytes are
   * validated and normalized through F's pipeline and held against the session until Save.
   */
  readonly stagePhoto?: (body: Buffer, authorize: () => boolean) => PhoneMediaOutcome;
  /** Slice I1. Read a barcode out of a photograph. Stores nothing at all. */
  readonly scanBarcode?: (body: Buffer) => Promise<PhoneMediaOutcome>;
  /** Slice E1. Reads for the edit screens. Absent unless the session was opened by an owner. */
  /** Writes a pending draft. `authorize` is asked again inside the write transaction. */
  readonly editSave?: (input: PhoneEditSaveBody, authorize: () => boolean) => PhoneMediaOutcome;
  /** A new photo for one product, held by the session until that product's draft is saved. */
  readonly editPhoto?: (productId: string, body: Buffer, authorize: () => boolean) => PhoneMediaOutcome;
  readonly editRead?: {
    readonly list: (query: { filter: string; search: string; page: number }) => PhoneMediaOutcome;
    readonly item: (id: string) => PhoneMediaOutcome;
    readonly photo: (id: string) => PhoneMediaOutcome;
  };
  /**
   * DEC-35z16 (PILOT). INVOICE_BATCH sessions only: stage one supplier-invoice photo. `captureKey` is
   * the phone's per-photo retry key (header `X-Capture-Key`), so a retry is recognised, not stored twice.
   */
  readonly receiveInvoice?: (body: Buffer, captureKey: string) => PhoneMediaOutcome;
  /** DEC-35z16. Remove one of this batch's own uploads before finishing. */
  readonly deleteInvoice?: (invoiceId: string) => PhoneMediaOutcome;
  /** DEC-35z16. «إنهاء والمتابعة على الكمبيوتر»: hand the batch to the till. On success the token is spent. */
  readonly finishBatch?: () => PhoneMediaOutcome;
  /**
   * DEC-35z17. A COMPANION's choice: prepare the chosen purpose (the product form, or a new invoice
   * batch). Called ONCE, before the session is locked; a refusal leaves the session unlocked.
   */
  readonly choosePurpose?: (purpose: PhonePurpose) => PhoneMediaOutcome;
  readonly now?: () => number;
  /**
   * PHONE-SERVICE r3 (A2): an ELAPSED-time source, in ms, that a wall-clock change cannot move. Production
   * uses `performance.now()`. Injected so a test can move the wall clock backwards while elapsed time runs on.
   */
  readonly monoNow?: () => number;
  readonly logger?: Logger;
  /** Called once, when the session ends for any reason. The desktop refreshes on this. */
  readonly onEnded?: (reason: PhoneSessionEndReason) => void;
  /** 0 asks the OS for a free ephemeral port, which is what production does. */
  readonly port?: number;
}

/** The only thing a page template is allowed to know. */
export interface PhonePageView {
  /** DEC-35z17: "COMPANION" while the phone has not chosen yet (the landing page). */
  readonly action: "NEW_PRODUCT" | "EDIT_PRODUCT" | "INVOICE_BATCH" | "COMPANION";
  readonly editing: boolean;
  /**
   * PHONE-SERVICE r2 (P-4): how long this session has left, in ms, at the moment the page is served. A
   * DURATION, so the phone can end its own page on time without trusting its clock to match the till's.
   */
  readonly msLeft: number;
  readonly productRequestKey?: string;
  readonly productSavedCount?: number;
}

/**
 * What a save attempt produced.
 *
 * 🔴 A REFUSAL CARRIES A MESSAGE FOR THE MERCHANT AND NOTHING ELSE. No stack, no SQL, no column
 * name, no internal code beyond the DomainError code the UI already shows at the till. An
 * unexpected fault becomes a generic sentence, exactly as `wrap` does for the IPC bridge.
 */
export type PhoneSaveOutcome =
  | { readonly ok: true; readonly replayed?: boolean }
  | { readonly ok: false; readonly code: string; readonly message: string };

/**
 * What a media endpoint answers. `data` is the small contract the form reads back — never bytes,
 * never a path, never a filename.
 */
export type PhoneMediaOutcome =
  | { readonly ok: true; readonly data: Record<string, unknown> }
  | { readonly ok: false; readonly code: string; readonly message: string };

export interface RunningPhoneSessionServer {
  readonly host: string;
  readonly port: number;
  readonly token: string;
  /** Ends the session and closes the socket. Safe to call repeatedly. */
  stop: (reason: PhoneSessionEndReason) => Promise<void>;
  readonly ended: () => PhoneSessionEndReason | null;
  /** r3: whether this session still has authority right now (elapsed cap, wall deadline, no rollback). */
  readonly live: () => boolean;
}

/**
 * A body cap, enforced on H1's GET surface too.
 *
 * H1 has no endpoint that WANTS a body, so any body at all is already wrong — but the cap is here
 * rather than in H2 because an unbounded request can exhaust memory before a handler ever runs.
 * 🔴 It counts bytes as they arrive and destroys the socket; it never trusts `Content-Length`,
 * which a hostile client simply lies about.
 */
export const PHONE_REQUEST_BODY_CAP_BYTES = 12 * 1024 * 1024;

/**
 * The Arabic sentences the phone sees when a save cannot proceed.
 *
 * 🔴 EACH ONE BELONGS TO ITS OWN SITUATION, which this project learned the hard way: a text written
 * for one operation and reused because it is "close" reads to the merchant as a fault. "The code
 * expired" and "this was already saved" are different facts and must not share a sentence. None of
 * them names an internal code, a table or a path.
 */
// PHONE-SERVICE r2 (P-4): the owner's own sentence for a session that is over (was «انتهت صلاحية هذا الرمز…»).
const SESSION_CLOSED_AR = PHONE_SESSION_ENDED_AR;
const ALREADY_SAVED_AR = "تم حفظ هذا الصنف مسبقاً. لا حاجة لإعادة الحفظ.";
const SAVE_UNAVAILABLE_AR = "الحفظ من الهاتف غير متاح على هذا الصندوق.";
// r3 (A3): SAVE_FAILED_AR («تعذّر الحفظ. حاول مرة أخرى…») is retired: an internal save fault is UNKNOWN, never "try again".
const TOO_LARGE_AR = "الصورة كبيرة جداً. جرّب صورة أصغر.";
const MEDIA_UNAVAILABLE_AR = "رفع الصور من الهاتف غير متاح على هذا الصندوق.";
const MEDIA_FAILED_AR = "تعذّرت معالجة الصورة. حاول مرة أخرى.";

/** Headers on every response. The phone page is self-contained; nothing external may load. */
const SECURITY_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  // 🔴 The served page must be as offline as the till. `default-src 'none'` with inline style/script
  // only: no CDN, no font service, no analytics, and no way for a future edit to add one quietly.
  //
  // 🔴 `connect-src 'self'` IS LOAD-BEARING, AND ITS ABSENCE MADE THIS PAGE UNUSABLE IN A REAL
  // BROWSER FOR THREE SLICES. `connect-src` has no default of its own: when it is unset the
  // browser falls back to `default-src`, which is `'none'`, so EVERY XMLHttpRequest from this page
  // was refused before it left the renderer. That is the photo upload, the barcode upload AND the
  // Save — the whole point of the page. Run 38917068064 has the browser saying it outright:
  //
  //   Connecting to '…/m/<token>/photo' violates the following Content Security Policy directive:
  //   "default-src 'none'". Note that 'connect-src' was not explicitly set, so 'default-src' is
  //   used as a fallback.
  //
  // Nothing caught it because every earlier proof of this surface — H2's and I1's — drove it with
  // `fetch` from Node, which has no CSP at all. A page is not proven by a client that cannot
  // enforce the page's own policy.
  //
  // `'self'` and nothing else: the page may reach the session it was served from, and no other
  // origin. It is not a wildcard, not a scheme, and it grants nothing to images.
  "Content-Security-Policy":
    "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  // Nothing here should ever be cached on a phone — the token is in the URL.
  "Cache-Control": "no-store, no-cache, must-revalidate, private",
  // The session is the authority; a framed page has no legitimate use here.
  "X-Frame-Options": "DENY",
});

/**
 * DEC-35z16: the invoice page's ONE difference — `blob:` images, so the phone can show thumbnails of
 * the photos IT took (object URLs of its own local files; nothing is fetched). The product page keeps
 * the policy above byte-for-byte.
 */
const INVOICE_PAGE_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  ...SECURITY_HEADERS,
  "Content-Security-Policy":
    "default-src 'none'; img-src 'self' data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'",
});
/** r3 (A2): how far the wall clock may run behind elapsed time before it is treated as rolled back. */
export const CLOCK_TOLERANCE_MS = 2000;
const PURPOSE_LOCKED_AR = "هذه الجلسة مخصّصة لعمل آخر. اطلب رمزاً جديداً من الكمبيوتر.";
const INVOICE_KEY_INVALID_AR = "تعذّر الإرسال من هذه الصفحة. أعد تحميلها وحاول مرة أخرى.";

export async function startPhoneSessionServer(
  deps: PhoneSessionServerDeps,
): Promise<RunningPhoneSessionServer> {
  const now = deps.now ?? (() => Date.now());
  const mono = deps.monoNow ?? (() => performance.now());
  const log = deps.logger;
  const session = deps.session;
  const productSequence = deps.multiProduct ? new PhoneProductSequence(() => randomBytes(16).toString("hex")) : null;
  const multiProduct = (): boolean => productSequence !== null && effectiveAction(session) === "NEW_PRODUCT";

  let stopping: Promise<void> | null = null;
  let expiryTimer: NodeJS.Timeout | null = null;
  // ── r3 (A2): the elapsed-time anchors. Wall time stays the DISPLAY clock; these are the authority. ──
  const wallStart = now();
  const monoStart = mono();
  let monoClaim: number | null = null;
  let wallHighWater = wallStart;
  /** r3 (A3): a save whose outcome is not known spends the session exactly as a success does. */
  let saveOutcomeUnknown = false;

  const server: Server = createServer((req, res) => handle(req, res));

  /**
   * ════════════════════════════════════════════════════════════════════════════════════════════════
   * 🔴 PHONE-SERVICE r2 (P-2): AUTHORITY IS RE-CHECKED AT THE MUTATION, NOT ONLY AT THE DOOR.
   *
   * `checkAccess` runs when a request ARRIVES. A body can take seconds to arrive and a barcode decode is
   * asynchronous, so by the time the bytes are complete the session may have expired, been cancelled,
   * been replaced by «رمز جديد», been shut down for quit, or already have saved. Every mutating callback is
   * therefore preceded — in the SAME synchronous turn as the callback itself — by this check.
   *
   * It reads the CLOCK, not the timer. A teardown timer can fire late (a busy event loop, a sleeping
   * machine); the deadline is enforced whether or not it has fired yet.
   *
   * THE LINEARIZATION POINT of a save is the synchronous block that runs this check, calls `save` (a
   * synchronous, single-transaction write) and increments `savedCount`. Nothing can interleave inside it,
   * so two overlapping bodies resolve as: the first to complete saves; the second finds `savedCount > 0`.
   * A save whose check passed one millisecond before the deadline is a legitimate save; one whose body
   * completes at or after the deadline is refused with nothing written. A committed transaction is never
   * "undone" by closing a socket — which is why the phone treats a lost answer as UNCERTAIN (P-4).
   * ════════════════════════════════════════════════════════════════════════════════════════════════
   */
  function authorityHolds(): boolean {
    return session.endedBy === null && stopping === null && clockAuthority();
  }

  /** r3: true while a save may still be attempted on this session. */
  function saveAuthorityHolds(): boolean {
    return authorityHolds() && (multiProduct() || session.savedCount === 0) && !saveOutcomeUnknown;
  }

  /**
   * ════════════════════════════════════════════════════════════════════════════════════════════════
   * 🔴 PHONE-SERVICE r3 (A2): THE HARD CAP IS ENFORCED ON ELAPSED TIME, AND ON THE WALL CLOCK, AND IT
   * FAILS CLOSED WHEN THE TWO DISAGREE.
   *
   * r2 compared `Date.now()` with a wall-clock deadline. A wall clock moved BACKWARDS made that comparison
   * pass long after the real sixty minutes, and the teardown timer — a callback, which can be late — was
   * the only other line. Now every admission and every mutation boundary requires ALL of:
   *   1. elapsed (monotonic) time since the listener opened < 10 minutes while unpaired, and since
   *      PAIRING < 60 minutes once paired. A wall-clock change cannot move this clock;
   *   2. wall time < the session's wall deadline. This covers a machine that SLEPT, whether or not the
   *      elapsed clock counts sleep on this platform: on resume the wall clock is resynchronised;
   *   3. no detected wall-clock ROLLBACK: the wall clock never runs more than CLOCK_TOLERANCE_MS behind
   *      its own high-water mark, nor behind elapsed time since the listener opened. A rollback ENDS the
   *      session — "the clock moved, so the deadline is no longer trustworthy" is a reason to refuse.
   * Because each check can only refuse, a clock that runs ahead only ends a session early.
   * ════════════════════════════════════════════════════════════════════════════════════════════════
   */
  function clockAuthority(): boolean {
    const wall = now();
    const elapsed = mono() - monoStart;
    if (elapsed < 0 || wall < wallHighWater - CLOCK_TOLERANCE_MS || wall - wallStart < elapsed - CLOCK_TOLERANCE_MS) {
      if (session.endedBy === null && stopping === null) {
        log?.warn("phone-session-clock-rollback", {});
        expireAfterAnswer();
      }
      return false;
    }
    if (wall > wallHighWater) wallHighWater = wall;
    const inTime =
      wall < session.expiresAtMs &&
      (monoClaim === null ? elapsed < PHONE_PAIRING_TTL_MS : mono() - monoClaim < PHONE_PAIRED_SESSION_MAX_MS);
    if (!inTime && session.endedBy === null && stopping === null) {
      // Do not wait for a timer that may be late: the deadline has passed, so the surface closes now.
      log?.info("phone-session-expired", { by: "boundary" });
      expireAfterAnswer();
    }
    return inTime;
  }

  /**
   * r3: end the session as soon as the CURRENT handler has written its refusal. `stop` destroys every open
   * socket, so calling it before the answer is written would turn a readable «انتهت جلسة الهاتف» into a
   * dropped connection. Authority is already refused synchronously by the caller; only the teardown waits.
   *
   * A MACROTASK (`setImmediate`), not a microtask: the media path checks authority inside an `await`ed
   * callback, and a microtask queued there would run BEFORE the handler's continuation writes its answer.
   * Measured: with `queueMicrotask` the late photo got a destroyed socket instead of SESSION_CLOSED.
   */
  function expireAfterAnswer(): void {
    setImmediate(() => {
      if (session.endedBy === null) void stop("expired");
    });
  }

  /**
   * One refusal shape for every reason a token is not good.
   *
   * 🔴 404 WITH NO BODY DETAIL, DELIBERATELY. An "expired" reply distinguishes a token that once
   * existed from one that never did, which tells a prober that they have the right shop and the
   * wrong moment. The desktop knows the real reason; the network does not.
   */
  function refuse(res: ServerResponse): void {
    res.writeHead(404, { ...SECURITY_HEADERS, "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found\n");
  }

  /** A JSON answer for the form's own fetch. Only ever `{ok}` or `{ok,code,message}`. */
  function json(res: ServerResponse, status: number, payload: unknown): void {
    const body = Buffer.from(JSON.stringify(payload), "utf8");
    res.writeHead(status, {
      ...SECURITY_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": String(body.byteLength),
    });
    res.end(body);
  }

  function handle(req: IncomingMessage, res: ServerResponse): void {
    const route = parseRoute(req.url ?? "");
    const client = {
      remoteAddress: req.socket.remoteAddress ?? "",
      userAgent: typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : "",
    };

    // 🔴 AN UNKNOWN PATH IS NOT "MALFORMED". A phone requests /favicon.ico unprompted, and a
    // browser's speculative fetches would otherwise spend the session's three-strike budget before
    // the merchant typed anything. Unknown paths get a plain 404 and cost nothing.
    //
    // The body is still drained so the socket can close cleanly.
    if (route.kind === "unknown") {
      drain(req);
      refuse(res);
      return;
    }

    const method = req.method ?? "";
    // GET/HEAD serve the form; POST saves. Anything else against a REAL route is a genuine
    // protocol violation and spends budget — this is where a probe that found the path lands.
    if (method !== "GET" && method !== "HEAD" && method !== "POST") {
      drain(req);
      spendMalformed(res, "method");
      return;
    }

    const verdict = checkAccess(session, route.token, client, now());
    if (!verdict.ok) {
      // A wrong token on a real-looking path is a probe. An "other_client" or stale attempt is
      // not: the second phone and the replay-after-end cases are honest refusals that must NOT
      // let an attacker burn down a live session by replaying a URL they photographed.
      drain(req);
      if (verdict.refusal === "unknown_token") {
        spendMalformed(res, "token");
        return;
      }
      // 🔴 A POST gets JSON, not HTML, because the form's own handler parses the answer — and an
      // expired session must produce a sentence the merchant can read rather than a silent 404
      // that looks like a network fault. The STATUS is still 404 and the body still says nothing
      // about which refusal it was.
      if (method === "POST") json(res, 404, { ok: false, code: "SESSION_CLOSED", message: SESSION_CLOSED_AR });
      else refuse(res);
      return;
    }

    // 🔴 r3 (A2): the elapsed-time cap at ADMISSION, before a claim can start the paired clock.
    if (!clockAuthority()) {
      drain(req);
      if (method === "POST") json(res, 404, { ok: false, code: "SESSION_CLOSED", message: SESSION_CLOSED_AR });
      else refuse(res);
      return;
    }

    if (verdict.firstClaim) {
      claim(session, { ...client, claimedAtMs: now() });
      monoClaim = mono();
      // PHONE-SERVICE: pairing moved the expiry to the paired cap; the teardown timer follows it.
      armExpiry();
      log?.info("phone-session-claimed", { action: session.action, editing: session.productId !== null });
    }

    // 🔴 DEC-35z16: THE SESSION'S ACTION DECIDES WHICH ROUTES EXIST FOR IT. An INVOICE_BATCH token
    // reaches only the invoice routes (and its page); a product token never reaches them. Crossing
    // over is something no page of ours does, so it is treated as a probe and spends budget.
    // 🔴 DEC-35z17: THE CHOICE, AND THE SELECTION-ONLY STAGE. An unlocked COMPANION answers its landing
    // page (GET) and one choice (POST /choose/...), nothing else. Once locked, the routes below follow the
    // LOCKED purpose exactly as a single-purpose session of that kind.
    if (route.kind === "choose") {
      drain(req);
      if (method !== "POST" || session.action !== "COMPANION") {
        spendMalformed(res, "choose");
        return;
      }
      handleChoose(res, route.purpose);
      return;
    }
    const purpose = effectiveAction(session);
    if (route.kind === "finish" && multiProduct()) {
      drain(req);
      if (method !== "POST" || req.headers["x-phone-product-key"] !== productSequence!.current()) {
        json(res, 409, { ok: false, code: "STALE_PRODUCT", message: "انتهت هذه الصفحة. افتح صفحة الهاتف الحالية." });
        return;
      }
      json(res, 200, { ok: true, savedCount: session.savedCount });
      void stop("completed");
      return;
    }
    if (purpose === "INVOICE_BATCH" && route.kind === "page" && method !== "POST") {
      drain(req);
      json(res, 503, { ok: false, code: "NOT_AVAILABLE", message: MEDIA_UNAVAILABLE_AR });
      return;
    }
    if (purpose === null && !(route.kind === "page" && method !== "POST")) {
      drain(req);
      spendMalformed(res, "unchosen");
      return;
    }
    const invoiceRoute = route.kind === "invoice" || route.kind === "invoiceDelete" || route.kind === "finish";
    const invoiceSession = purpose === "INVOICE_BATCH";
    if (invoiceRoute !== invoiceSession && !(route.kind === "page" && method !== "POST")) {
      drain(req);
      spendMalformed(res, "action");
      return;
    }
    if (invoiceRoute && refuseInvoiceRoute(req, res)) return;
    if (invoiceRoute) {
      if (method !== "POST") {
        drain(req);
        spendMalformed(res, "method");
        return;
      }
      handleInvoice(req, res, route);
      return;
    }

    if (route.kind === "edit") {
      if (method !== "POST" || !deps.editRead || purpose !== "NEW_PRODUCT") {
        drain(req);
        spendMalformed(res, "edit");
        return;
      }
      if (route.what === "upload") {
        const item = typeof req.headers["x-phone-edit-item"] === "string" ? req.headers["x-phone-edit-item"] : "";
        handleMedia(req, res, deps.editPhoto ? (b, authorize) => deps.editPhoto!(item, b, authorize) : undefined, "edit-photo");
        return;
      }
      if (route.what === "save") {
        handleEditSave(req, res);
        return;
      }
      handleEditRead(req, res, route.what, deps.editRead);
      return;
    }

    if (method === "POST") {
      if (route.kind === "photo") {
        handleMedia(req, res, deps.stagePhoto ? (b, authorize) => deps.stagePhoto!(b, authorize) : undefined, "photo");
        return;
      }
      if (route.kind === "barcode") {
        handleMedia(req, res, deps.scanBarcode, "barcode");
        return;
      }
      handleSave(req, res);
      return;
    }

    // 🔴 THE MEDIA ROUTES ARE POST-ONLY. A GET on them is not a page and must not fall through to
    // serving the form, which would make `/m/<token>/photo` a second way to reach it.
    if (route.kind !== "page") {
      drain(req);
      spendMalformed(res, "method");
      return;
    }

    drain(req);
    const html = deps.renderPage({
      action: purpose ?? "COMPANION",
      editing: session.productId !== null,
      msLeft: Math.max(0, session.expiresAtMs - now()),
      ...(multiProduct() ? { productRequestKey: productSequence!.current(), productSavedCount: session.savedCount } : {}),
    });
    const body = Buffer.from(html, "utf8");
    res.writeHead(200, {
      ...(invoiceSession ? INVOICE_PAGE_HEADERS : SECURITY_HEADERS),
      "Content-Type": "text/html; charset=utf-8",
      "Content-Length": String(body.byteLength),
    });
    if (method === "HEAD") res.end();
    else res.end(body);
  }

  /** A draft, never a product. The request is idempotent by its key, so the page may safely send it again. */
  function handleEditSave(req: IncomingMessage, res: ServerResponse): void {
    const save = deps.editSave;
    if (!save) {
      drain(req);
      json(res, 503, { ok: false, code: "NOT_AVAILABLE", message: SAVE_UNAVAILABLE_AR });
      return;
    }
    readCappedBody(req, res, (body) => {
      if (!authorityHolds()) {
        json(res, 404, { ok: false, code: "SESSION_CLOSED", message: SESSION_CLOSED_AR });
        return;
      }
      const input = parsePhoneEditSave(body);
      if (input === null) {
        spendMalformed(res, "edit-save");
        return;
      }
      const outcome = save(input, authorityHolds);
      if (outcome.ok) json(res, 200, { ok: true, ...outcome.data });
      else if (outcome.code === "SESSION_CLOSED") json(res, 404, { ok: false, code: outcome.code, message: SESSION_CLOSED_AR });
      else json(res, outcome.code === "INTERNAL" ? 500 : 422, { ok: false, code: outcome.code, message: outcome.message });
    });
  }

  /** Slice E1. A read: authority is re-checked after the body arrives, and nothing is written. */
  function handleEditRead(
    req: IncomingMessage,
    res: ServerResponse,
    what: "list" | "item" | "photo",
    reads: NonNullable<PhoneSessionServerDeps["editRead"]>,
  ): void {
    readCappedBody(req, res, (body) => {
      if (!authorityHolds()) {
        json(res, 404, { ok: false, code: "SESSION_CLOSED", message: SESSION_CLOSED_AR });
        return;
      }
      // A request our page cannot produce spends the malformed budget. A well-formed one that finds
      // nothing (empty search, missing product) does not.
      const input = parsePhoneEditRequest(what, body);
      if (input === null) {
        spendMalformed(res, "edit-body");
        return;
      }
      try {
        const outcome = "id" in input ? reads[what === "photo" ? "photo" : "item"](input.id) : reads.list(input);
        if (outcome.ok) json(res, 200, { ok: true, ...outcome.data });
        else json(res, 422, { ok: false, code: outcome.code, message: outcome.message });
      } catch (err) {
        log?.error("phone-edit-read-fault", { error: err });
        json(res, 500, { ok: false, code: "INTERNAL", message: "تعذّر التحميل." });
      }
    });
  }

  /**
   * Read the body, hand it to `save`, and report.
   *
   * 🔴 BYTES ARE COUNTED AS THEY ARRIVE AND THE SOCKET IS DESTROYED PAST THE CAP. `Content-Length`
   * is never trusted — a hostile client simply lies about it — so the limit is enforced against
   * what actually turned up.
   *
   * 🔴 THE SESSION IS SPENT ON SUCCESS, BEFORE ANYTHING ELSE CAN ARRIVE. `savedCount` is
   * incremented and the session ended, so a retry, a double-tap or a replayed request is refused
   * by `checkAccess` on the way in rather than by a database constraint on the way out.
   */
  function handleSave(req: IncomingMessage, res: ServerResponse): void {
    const save = deps.save;
    if (!save) {
      drain(req);
      json(res, 503, { ok: false, code: "NOT_AVAILABLE", message: SAVE_UNAVAILABLE_AR });
      return;
    }

    // 🔴 ONE SAVE PER SESSION, CHECKED BEFORE THE BODY IS EVEN READ. The session is ended on the
    // first success, so this is belt-and-braces for a request that was already in flight when
    // that happened — two taps on a slow connection genuinely produce this race.
    if ((!multiProduct() && session.savedCount > 0) || saveOutcomeUnknown) {
      drain(req);
      json(res, 409, { ok: false, code: "ALREADY_SAVED", message: ALREADY_SAVED_AR });
      return;
    }

    // 🔴 THE SAME CAPPED READER THE MEDIA ROUTES USE. This used to hand-roll its own counting
    // loop; one implementation means one place where `Content-Length` is distrusted.
    readCappedBody(req, res, (body) => {
      // 🔴 r2 (P-2): re-checked once the body is complete, immediately before the write.
      if (!authorityHolds()) {
        log?.info("phone-session-save-after-end", {});
        json(res, 404, { ok: false, code: "SESSION_CLOSED", message: SESSION_CLOSED_AR });
        return;
      }
      if ((!multiProduct() && session.savedCount > 0) || saveOutcomeUnknown) {
        json(res, 409, { ok: false, code: "ALREADY_SAVED", message: ALREADY_SAVED_AR });
        return;
      }
      const key = typeof req.headers["x-phone-product-key"] === "string" ? req.headers["x-phone-product-key"] : "";
      let checked: ReturnType<PhoneProductSequence["check"]> | null;
      try {
        checked = multiProduct() ? productSequence!.check(key, body) : null;
      } catch (err) {
        log?.error("phone-session-sequence-preflight-fault", { error: err });
        json(res, 503, { ok: false, code: "NOT_AVAILABLE", message: SAVE_UNAVAILABLE_AR });
        return;
      }
      if (checked && checked.kind === "replay") {
        json(res, 200, { ok: true, replayed: true, nextProductKey: checked.nextKey, savedCount: checked.savedCount });
        return;
      }
      if (checked && checked.kind !== "ready") {
        json(res, 409, { ok: false, code: "STALE_PRODUCT", message: "تعذّر تأكيد هذا الطلب. راجع قائمة الأصناف ثم افتح جلسة جديدة." });
        return;
      }
      let outcome: PhoneSaveOutcome;
      try {
        // r3 (A4): the callback receives the SAME authority check, to run again at the latest enforceable
        // point — inside the write transaction, immediately before the first row is written.
        outcome = save(body, () => saveAuthorityHolds() && (!checked || productSequence!.current() === key), checked ? key : undefined);
      } catch (err) {
        // `save` is written to return a refusal rather than throw; this is the backstop. A throw from the
        // write path does not prove nothing was committed, so it is UNKNOWN, not a retryable refusal.
        log?.error("phone-session-save-fault", { error: err });
        outcome = { ok: false, code: "OUTCOME_UNKNOWN", message: PHONE_SAVE_UNCERTAIN_AR };
      }

      // ══════════════════════════════════════════════════════════════════════════════════════════
      // 🔴 r3 (A3): FOUR OUTCOMES, AND ONLY ONE OF THEM MAY BE RETRIED.
      //   200 saved                 — definitely committed; the session is spent.
      //   404 SESSION_CLOSED        — refused BEFORE any write (authority lapsed); terminal.
      //   422 <domain code>         — definitely NOT committed (a DomainError rolls the transaction
      //                               back); the session stays open: the ONE retryable class.
      //   500 OUTCOME_UNKNOWN       — anything else; a write may have committed. The session is SPENT
      //                               exactly as on success, so no retry can create a duplicate.
      // ══════════════════════════════════════════════════════════════════════════════════════════
      if (!outcome.ok && outcome.code === "OUTCOME_UNKNOWN") {
        saveOutcomeUnknown = true;
        log?.warn("phone-session-save-outcome-unknown", { action: session.action });
        json(res, 500, { ok: false, code: "OUTCOME_UNKNOWN", message: PHONE_SAVE_UNCERTAIN_AR });
        void stop("save_uncertain");
        return;
      }
      if (!outcome.ok && outcome.code === "SESSION_CLOSED") {
        log?.info("phone-session-save-after-end", { at: "write" });
        json(res, 404, { ok: false, code: "SESSION_CLOSED", message: SESSION_CLOSED_AR });
        return;
      }

      if (!outcome.ok) {
        // 🔴 A REFUSED SAVE LEAVES THE SESSION LIVE. The merchant fixes the price and saves again;
        // ending the session on a validation error would force them back to the till for a new QR
        // and lose everything they typed — including a staged photo. Nothing durable was written,
        // which is the invariant that makes keeping it open safe.
        log?.info("phone-session-save-refused", { code: outcome.code });
        json(res, 422, { ok: false, code: outcome.code, message: outcome.message });
        return;
      }

      if (checked && checked.kind === "ready") {
        // A receipt from an earlier session, or any failure after the database committed,
        // must not be presented as a newly saved product.
        try {
          if (outcome.replayed) throw new Error("request key already belongs to an earlier save");
          const result = productSequence!.complete(checked);
          session.savedCount = result.savedCount;
          log?.info("phone-session-saved", { action: session.action, editing: false });
          json(res, 200, { ok: true, nextProductKey: result.nextKey, savedCount: result.savedCount });
          return;
        } catch (err) {
          saveOutcomeUnknown = true;
          log?.error("phone-session-sequence-fault", { error: err });
          json(res, 500, { ok: false, code: "OUTCOME_UNKNOWN", message: PHONE_SAVE_UNCERTAIN_AR });
          void stop("save_uncertain");
          return;
        }
      }
      session.savedCount += 1;
      log?.info("phone-session-saved", { action: session.action, editing: session.productId !== null });
      json(res, 200, { ok: true });
      // The surface closes behind a successful save: the token is spent, the listener shuts, and a
      // replay cannot even connect.
      void stop("completed");
    });
  }

  /**
   * Read a request body with a hard cap, or destroy the socket.
   *
   * ══════════════════════════════════════════════════════════════════════════════════════════════
   * 🔴 TWO CHECKS, AND THE SECOND IS THE REAL ONE. `Content-Length` is consulted first so an
   * obviously oversized upload is refused before a byte of it is read — but a hostile client
   * simply lies about that header, so the bytes are ALSO counted as they arrive and the socket is
   * destroyed the moment the real total passes the cap. Trusting the declaration alone is how an
   * "unlimited" upload gets through a limit that looks enforced.
   *
   * 🔴 THE CAP IS THE TRANSPORT CAP, NOT F's SOURCE CAP. F allows a 32 MB source because a desktop
   * picker reads a trusted local file. This is an untrusted LAN socket, so it keeps the 12 MB the
   * phone surface has had since H1 — tighter, deliberately, and not a contradictory second limit:
   * a body that passes here is then held to every one of F's own limits unchanged.
   * ══════════════════════════════════════════════════════════════════════════════════════════════
   */
  function readCappedBody(
    req: IncomingMessage,
    res: ServerResponse,
    then: (body: Buffer) => void,
  ): void {
    const declared = Number(req.headers["content-length"] ?? "");
    if (Number.isFinite(declared) && declared > PHONE_REQUEST_BODY_CAP_BYTES) {
      log?.warn("phone-session-body-declared-too-large", { declared });
      drain(req);
      json(res, 413, { ok: false, code: "TOO_LARGE", message: TOO_LARGE_AR });
      return;
    }

    const chunks: Buffer[] = [];
    let received = 0;
    let aborted = false;

    req.on("data", (chunk: Buffer) => {
      if (aborted) return;
      received += chunk.length;
      if (received > PHONE_REQUEST_BODY_CAP_BYTES) {
        aborted = true;
        log?.warn("phone-session-body-cap", { received });
        // Answer before destroying, so the phone gets a sentence rather than a dead socket.
        try {
          json(res, 413, { ok: false, code: "TOO_LARGE", message: TOO_LARGE_AR });
        } catch {
          // The socket may already be gone; the destroy below is what matters.
        }
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("aborted", () => {
      aborted = true;
    });
    req.on("end", () => {
      if (aborted) return;
      then(Buffer.concat(chunks));
    });
  }

  /**
   * One shape for both media endpoints.
   *
   * 🔴 NEITHER OF THEM ENDS THE SESSION, on success OR on failure. A merchant photographs a label,
   * the decoder misses (roughly one difficult photo in three does), and they take another — losing
   * the session there would cost them everything they had already typed. Only a successful SAVE
   * spends the session.
   */
  function handleMedia(
    req: IncomingMessage,
    res: ServerResponse,
    run: ((body: Buffer, authorize: () => boolean) => PhoneMediaOutcome | Promise<PhoneMediaOutcome>) | undefined,
    kind: string,
  ): void {
    if (!run) {
      drain(req);
      json(res, 503, { ok: false, code: "NOT_AVAILABLE", message: MEDIA_UNAVAILABLE_AR });
      return;
    }
    const key = typeof req.headers["x-phone-product-key"] === "string" ? req.headers["x-phone-product-key"] : "";
    const mediaAuthority = (): boolean => authorityHolds() && !saveOutcomeUnknown &&
      (multiProduct() ? productSequence!.current() === key : session.savedCount === 0);
    // A delayed photo or barcode for a previous product must never reach the next draft.
    if (!mediaAuthority()) {
      drain(req);
      json(res, 409, { ok: false, code: "ALREADY_SAVED", message: ALREADY_SAVED_AR });
      return;
    }

    readCappedBody(req, res, (body) => {
      // 🔴 r2 (P-2): re-checked once the body is complete — a photo is never staged for a session that has
      // ended or already saved, however long its upload took.
      if (!authorityHolds()) {
        json(res, 404, { ok: false, code: "SESSION_CLOSED", message: SESSION_CLOSED_AR });
        return;
      }
      if (!mediaAuthority()) {
        json(res, 409, { ok: false, code: "ALREADY_SAVED", message: ALREADY_SAVED_AR });
        return;
      }
      void (async () => {
        let outcome: PhoneMediaOutcome;
        try {
          outcome = await run(body, mediaAuthority);
        } catch (err) {
          log?.error("phone-session-media-fault", { kind, error: err });
          json(res, 500, { ok: false, code: "INTERNAL", message: MEDIA_FAILED_AR });
          return;
        }
        // 🔴 r2 (P-2): an ASYNCHRONOUS result (the barcode decode) that lands after the session ended is
        // suppressed — the phone is told the session is over, not handed a value from a dead session.
        if (!mediaAuthority()) {
          log?.info("phone-session-media-after-end", { kind });
          json(res, 404, { ok: false, code: "SESSION_CLOSED", message: SESSION_CLOSED_AR });
          return;
        }
        if (!outcome.ok && outcome.code === "SESSION_CLOSED") {
          json(res, 404, { ok: false, code: "SESSION_CLOSED", message: SESSION_CLOSED_AR });
          return;
        }
        if (!outcome.ok) {
          log?.info("phone-session-media-refused", { kind, code: outcome.code });
          json(res, 422, { ok: false, code: outcome.code, message: outcome.message });
          return;
        }
        log?.info("phone-session-media-ok", { kind });
        json(res, 200, { ok: true, ...outcome.data });
      })();
    });
  }

  /**
   * DEC-35z16 (PILOT): the three invoice routes. Upload, delete-own, finish.
   *
   * 🔴 NONE OF THEM ENDS THE SESSION EXCEPT A SUCCESSFUL FINISH. A refused photo (unreadable,
   * duplicate, over a limit) costs that photo only — the batch so far stays, exactly as a refused
   * product photo never costs the form. A successful finish spends the token and closes the listener.
   */
  function handleInvoice(
    req: IncomingMessage,
    res: ServerResponse,
    route: { readonly kind: "invoice" } | { readonly kind: "invoiceDelete"; readonly invoiceId: string } | { readonly kind: "finish" },
  ): void {
    const answer = (outcome: PhoneMediaOutcome, what: string): boolean => {
      if (!outcome.ok) {
        log?.info("phone-invoice-refused", { what, code: outcome.code });
        json(res, outcome.code === "SESSION_CLOSED" ? 404 : outcome.code === "DUPLICATE" || outcome.code === "LIMIT" ? 409 : 422, {
          ok: false,
          code: outcome.code,
          message: outcome.message,
        });
        return false;
      }
      json(res, 200, { ok: true, ...outcome.data });
      return true;
    };
    const run = (f: () => PhoneMediaOutcome, what: string): PhoneMediaOutcome => {
      try {
        return f();
      } catch (err) {
        log?.error("phone-invoice-fault", { what, error: err });
        return { ok: false, code: "INTERNAL", message: MEDIA_FAILED_AR };
      }
    };

    if (route.kind === "invoice") {
      const receive = deps.receiveInvoice;
      const key = typeof req.headers["x-capture-key"] === "string" ? req.headers["x-capture-key"] : "";
      if (!receive) {
        drain(req);
        json(res, 503, { ok: false, code: "NOT_AVAILABLE", message: MEDIA_UNAVAILABLE_AR });
        return;
      }
      if (!/^[0-9a-f]{32}$/.test(key)) {
        drain(req);
        json(res, 400, { ok: false, code: "INVALID_INPUT", message: INVOICE_KEY_INVALID_AR });
        return;
      }
      readCappedBody(req, res, (body) => {
        answer(run(() => receive(body, key), "upload"), "upload");
      });
      return;
    }

    drain(req);
    if (route.kind === "invoiceDelete") {
      const del = deps.deleteInvoice;
      if (!del) return void json(res, 503, { ok: false, code: "NOT_AVAILABLE", message: MEDIA_UNAVAILABLE_AR });
      answer(run(() => del(route.invoiceId), "delete"), "delete");
      return;
    }
    const finish = deps.finishBatch;
    if (!finish) return void json(res, 503, { ok: false, code: "NOT_AVAILABLE", message: MEDIA_UNAVAILABLE_AR });
    if (answer(run(finish, "finish"), "finish")) {
      session.savedCount += 1;
      log?.info("phone-invoice-batch-finished", {});
      void stop("completed");
    }
  }

  /**
   * DEC-35z17: lock a COMPANION to the phone's choice. The bridge prepares the purpose FIRST (form or batch);
   * only then is the session locked, and an invoice lock re-arms the expiry for its 30-minute cap.
   */
  function handleChoose(res: ServerResponse, chosen: PhonePurpose): void {
    if (chosen === "INVOICE_BATCH") {
      return void json(res, 503, { ok: false, code: "NOT_AVAILABLE", message: MEDIA_UNAVAILABLE_AR });
    }
    const current = effectiveAction(session);
    if (current !== null) {
      if (current === chosen) return void json(res, 200, { ok: true, purpose: chosen, same: true });
      log?.info("phone-companion-choice-refused", { locked: current, asked: chosen });
      return void json(res, 409, { ok: false, code: "PURPOSE_LOCKED", message: PURPOSE_LOCKED_AR });
    }
    const prepare = deps.choosePurpose;
    if (!prepare) return void json(res, 503, { ok: false, code: "NOT_AVAILABLE", message: MEDIA_UNAVAILABLE_AR });
    let outcome: PhoneMediaOutcome;
    try {
      outcome = prepare(chosen);
    } catch (err) {
      log?.error("phone-companion-choice-fault", { error: err });
      outcome = { ok: false, code: "INTERNAL", message: MEDIA_FAILED_AR };
    }
    if (!outcome.ok) return void json(res, 422, { ok: false, code: outcome.code, message: outcome.message });
    if (lockPurpose(session, chosen) !== "locked") {
      return void json(res, 409, { ok: false, code: "PURPOSE_LOCKED", message: PURPOSE_LOCKED_AR });
    }
    armExpiry();
    log?.info("phone-companion-locked", { purpose: chosen });
    json(res, 200, { ok: true, purpose: chosen });
  }

  /** The disabled routes remain unavailable even if callbacks are supplied. */
  function refuseInvoiceRoute(req: IncomingMessage, res: ServerResponse): boolean {
    drain(req);
    json(res, 503, { ok: false, code: "NOT_AVAILABLE", message: MEDIA_UNAVAILABLE_AR });
    return true;
  }

  /** Consume a body we are not going to use, so the socket closes instead of stalling. */
  function drain(req: IncomingMessage): void {
    req.resume();
  }

  function spendMalformed(res: ServerResponse, kind: string): void {
    const exhausted = recordMalformed(session);
    log?.warn("phone-session-malformed", { kind, count: session.malformedCount });
    refuse(res);
    if (exhausted) {
      log?.warn("phone-session-torn-down", { reason: "malformed_budget" });
      void stop("malformed_budget");
    }
  }

  async function stop(reason: PhoneSessionEndReason): Promise<void> {
    // 🔴 THE FIRST CALL WINS AND THE REST AWAIT IT. `stop` is reachable from a request handler, a
    // timer and the app's quit hook at once; without this a second caller could return while the
    // socket was still open, and a test asserting "closed" would pass against a live listener.
    if (stopping) return stopping;
    end(session, reason);
    if (expiryTimer) {
      clearTimeout(expiryTimer);
      expiryTimer = null;
    }
    stopping = new Promise<void>((resolve) => {
      // A phone holding a keep-alive socket would otherwise keep `close`'s callback waiting.
      server.closeAllConnections?.();
      server.close(() => resolve());
    }).then(() => {
      deps.onEnded?.(session.endedBy ?? reason);
    });
    return stopping;
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    // 🔴 ONE HOST, and a backlog of 1: this surface serves exactly one phone, so there is no
    // reason to let a queue of connections build up behind it.
    server.listen(deps.port ?? 0, deps.host, 1, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  const port = typeof addr === "object" && addr !== null ? addr.port : 0;

  // Expiry closes the surface on its own, with no desktop interaction and no phone request needed.
  // 🔴 unref() so this timer can never be the reason the app stays alive on quit.
  // DEC-35z17: armed at start, and again when a COMPANION locks to an invoice batch (its cap moves).
  function armExpiry(): void {
    if (expiryTimer) clearTimeout(expiryTimer);
    // r3 (A2): the EARLIEST of the wall deadline and the elapsed cap. The timer only closes the socket
    // promptly; it is never the authority — every boundary re-checks `clockAuthority()` itself.
    const elapsedLeft =
      monoClaim === null ? PHONE_PAIRING_TTL_MS - (mono() - monoStart) : PHONE_PAIRED_SESSION_MAX_MS - (mono() - monoClaim);
    const msLeft = Math.max(0, Math.min(session.expiresAtMs - now(), elapsedLeft));
    expiryTimer = setTimeout(() => {
      // 🔴 THE GUARD ASKS `endedBy`, NOT `isLive`, AND THE DIFFERENCE IS A REAL DEFECT THIS CODE HAD.
      //
      // The first version read `if (!isLive(session, now())) return;`, meaning to skip the teardown
      // when something else had already ended the session. But `isLive` is false for an EXPIRED
      // session — which is precisely the state this timer exists to handle — so it returned early
      // every single time and the socket was never closed. The session was correctly refused by
      // `checkAccess`, so every request-level test still passed; the LISTENER stayed bound
      // indefinitely with nothing to reveal it.
      //
      // Caught by "expiry closes the socket with no request and no desktop action", which is the one
      // test that asserts the PORT rather than the answer. An open port is the whole risk here, so
      // the condition has to be "has anything already ended it", not "is it still usable".
      if (session.endedBy !== null) return;
      log?.info("phone-session-expired", {});
      void stop("expired");
    }, msLeft);
    expiryTimer.unref?.();
  }
  armExpiry();

  log?.info("phone-session-listening", { host: deps.host, port });

  return {
    host: deps.host,
    port,
    token: session.token,
    stop,
    ended: () => session.endedBy,
    live: () => authorityHolds(),
  };
}

/**
 * H1's placeholder page.
 *
 * 🔴 IT IS NOT THE FORM, BY INSTRUCTION. H1 proves pairing: that a phone on the shop LAN can scan
 * the QR, reach the till with no Internet, and be told the session is live. The Product Master
 * form, the photo capture and the barcode capture are H2/I and are deliberately absent.
 *
 * Arabic-first and RTL, matching the approved mobile UI direction, and entirely self-contained —
 * no external stylesheet, no font service, no script with any work to do.
 */
export function renderPairedPage(view: PhonePageView): string {
  const heading = view.editing ? "تعديل صنف" : "إضافة صنف";
  return `<!doctype html>
<html lang="ar" dir="rtl">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>عالضبط — ${heading}</title>
<style>
  :root { color-scheme: light dark; }
  body { margin:0; padding:24px; font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
         background:#faf9f7; color:#1a1a1a; line-height:1.6; }
  @media (prefers-color-scheme: dark) { body { background:#16181c; color:#f3f3f3; } }
  .card { max-width:34rem; margin:0 auto; padding:24px; border-radius:16px;
          background:rgba(127,127,127,.08); }
  h1 { font-size:1.4rem; margin:0 0 .5rem; }
  .ok { font-weight:600; }
  .muted { opacity:.75; font-size:.95rem; }
</style>
<div class="card">
  <h1>${heading}</h1>
  <p class="ok">تم ربط الهاتف بالصندوق بنجاح.</p>
  <p class="muted">هذه الصفحة مؤقتة وتُغلق تلقائياً. لا تحتاج إلى إنترنت — الصندوق هو الذي يخدمها.</p>
  <p class="muted">نموذج إدخال الصنف سيصبح متاحاً في الخطوة التالية.</p>
</div>
</html>
`;
}
