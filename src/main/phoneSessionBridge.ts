/**
 * The one live phone session a till may have, and everything that ends it.
 *
 * ════════════════════════════════════════════════════════════════════════════════════════════════
 * 🔴 ONE AT A TIME, ENFORCED HERE RATHER THAN HOPED FOR. `start` closes whatever was open before
 * it opens anything. Two QRs on one counter is a state neither the merchant nor this code could
 * reason about — and worse, the OLD session would still be live and claimable while the desktop
 * showed only the new one.
 *
 * 🔴 THIS IS THE MECHANISM, NOT THE PERMISSION. It takes an already-authorized `PhoneSessionSpec`.
 * `PosService.authorizePhoneSession` is what refused a cashier, and it did so before this file was
 * reached. Nothing here re-decides who may do it, so there is no second, drifting copy of the rule.
 * ════════════════════════════════════════════════════════════════════════════════════════════════
 */
import { randomBytes as editKeyBytes } from "node:crypto";
import type { PhoneEditSaveBody } from "../domain/phoneEditRequest";
import { randomBytes } from "node:crypto";
import { networkInterfaces } from "node:os";
import { DomainError } from "../domain/errors";
import { phonePhotoRefusalText } from "./phoneMediaText";
import { PHONE_SAVE_UNCERTAIN_AR, PHONE_SESSION_ENDED_AR } from "./phoneTerminalText";
import {
  PHONE_SESSION_TOKEN_BYTES,
  createSession,
  effectiveAction,
  isLive,
  sessionUrl,
  type PhoneSession,
  type PhoneSessionAction,
  type PhoneSessionEndReason,
  type PhoneSessionSpec,
} from "../domain/phoneSession";
import { selectLanAddress, type NetworkInterfaceMap } from "./lanAddress";
import { renderSessionQrSvg } from "./phoneSessionQr";
import {
  startPhoneSessionServer,
  type PhoneSaveOutcome,
  type PhoneMediaOutcome,
  type RunningPhoneSessionServer,
} from "./phoneSessionServer";
import { renderPhoneFormPage } from "./phonePage";
import { renderPhoneInvoicePage, renderPhoneLandingPage } from "./phoneInvoicePage";
import { PHONE_INVOICE_MAX_PER_BATCH } from "../domain/phoneInvoiceBatch";
import type { PhoneInvoiceStaging } from "./phoneInvoiceStaging";
import { parsePhoneSubmission } from "../domain/phoneSubmission";
import { phoneProductFingerprint } from "../domain/phoneProductFingerprint";
import type { MasterForm } from "../shared/productMasterForm";
import type { PhoneEditBatchSpec, PhoneFormData, PosService, StagedPhonePhoto } from "../application/posService";
import type { PhoneEditFilter } from "../domain/phoneEditQueue";
import type { BarcodeScan } from "./phoneBarcode";
import type { NormalizedPhoto } from "./photoNormalize";
import type { Logger } from "./logger";
import type { PhoneSessionDto, PhoneSessionState } from "../shared/ipcContract";

/**
 * r2 (P-2): what a callback answers when its session is no longer the bridge's current, live one. The same
 * code and Arabic sentence the listener uses for a closed session, so the phone shows one terminal state.
 */
const SESSION_CLOSED_OUTCOME = {
  ok: false as const,
  code: "SESSION_CLOSED",
  message: PHONE_SESSION_ENDED_AR,
};

/**
 * r3 (A4): thrown INSIDE the write transaction when the phone session has lost its authority. It is a
 * DomainError on purpose: better-sqlite3 rolls the transaction back on any throw from its function, so
 * nothing is written, and the class lets the bridge report "refused before the write", not "unknown".
 */
const PHONE_EDIT_REFUSAL_AR: Readonly<Record<string, string>> = {
  PRODUCT_CHANGED: "الصنف تغيّر على الصندوق. ارجع للقائمة وافتحه من جديد.",
  PRODUCT_NOT_FOUND: "الصنف لم يعد موجوداً على الصندوق.",
  DUPLICATE_BARCODE: "هذا الباركود مستعمل لصنف آخر.",
  DUPLICATE_SKU: "هذا الرمز مستعمل لصنف آخر.",
  INVALID_AMOUNT: "السعر غير صحيح.",
  INVALID_INPUT: "في حقل غير صحيح. الاسم العربي والسعر مطلوبان.",
  UNSUPPORTED_UNIT: "الوحدة غير مقبولة.",
  CATEGORY_INACTIVE: "هذا التصنيف متوقّف على الصندوق.",
  CATEGORY_NOT_FOUND: "التصنيف لم يعد موجوداً.",
  LIMIT: "صار في تعديلات معلّقة كثيرة. طبّقها على الصندوق أولاً.",
  IDEMPOTENCY_CONFLICT: "هذا الطلب انبعت من قبل. ارجع للقائمة وافتح الصنف.",
  NOT_AUTHORIZED: "انتهت صلاحية التعديل. اطلب رمزاً جديداً من الكمبيوتر.",
};

class PhoneAuthorityLapsed extends DomainError {
  constructor() {
    super("NOT_AVAILABLE", "The phone session no longer has authority to write");
  }
}

/** r3 (A3): the one outcome that is neither saved nor definitely-not-saved. Spends the session. */
const OUTCOME_UNKNOWN = { ok: false as const, code: "OUTCOME_UNKNOWN", message: PHONE_SAVE_UNCERTAIN_AR };

/** r4: what the queued half of a start hands to the render half. */
type OpenedListener =
  | { readonly kind: "done"; readonly dto: PhoneSessionDto }
  | {
      readonly kind: "listening";
      readonly session: PhoneSession;
      readonly running: RunningPhoneSessionServer;
      readonly url: string;
      readonly selection: Exclude<ReturnType<typeof selectLanAddress>, { kind: "none" }>;
    };

function refuseInvoiceSession(action: PhoneSessionAction): void {
  if (action === "INVOICE_BATCH") {
    throw new DomainError("NOT_AVAILABLE", "Supplier invoices from a phone are not available on this terminal");
  }
}

/**
 * The pairing-only page, for a terminal wired without a service.
 *
 * 🔴 IT IS NOT A FORM WITH DEAD INPUTS. A page that looked like the real thing and then refused
 * every save would be worse than one that says plainly what it can do — this is the H1 shape,
 * which only a headless test or a mis-wired terminal ever sees.
 */
const PAIRED_WITHOUT_FORM_HTML = `<!doctype html>
<html lang="ar" dir="rtl">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>عالضبط</title>
<style>body{margin:0;padding:24px;font-family:system-ui,sans-serif;line-height:1.6}</style>
<p>تم ربط الهاتف بالصندوق، لكن إدخال الأصناف غير متاح على هذا الصندوق.</p>
</html>
`;

export interface PhoneSessionBridgeDeps {
  /** Multi-product NEW_PRODUCT sessions. main.ts enables it (owner decision 2026-12-22); tests opt in explicitly. */
  readonly multiProduct?: boolean;
  /** Synthetic hosted-runner trial only; binds exclusively to this runner's loopback. */
  readonly trialLoopback?: boolean;
  /**
   * The authoritative Product Master service. Slice H2.
   *
   * 🔴 THE BRIDGE HOLDS IT; THE LISTENER DOES NOT. The listener is handed one `save(body)` closure
   * built here, so the HTTP surface still cannot name a method or reach a repository — what it can
   * do is exactly one thing, decided before any request arrived. Absent means the phone can pair
   * but not save, which is the H1 shape and what every pairing-only test still gets.
   */
  readonly service?: PosService;
  readonly logger?: Logger;
  readonly now?: () => number;
  /** r3 (A2): the listener's elapsed-time source. Production leaves it unset (`performance.now()`). */
  readonly monoNow?: () => number;
  /** Injected so a test can present a Windows adapter list this Linux box could never produce. */
  readonly interfaces?: () => NetworkInterfaceMap;
  /** Injected so a test can pin a token. Production uses `node:crypto`. */
  readonly randomToken?: () => string;
  /** Injected so a test need not instantiate 647 KB of WebAssembly to check the lifecycle. */
  readonly renderQr?: (url: string) => Promise<string>;
  /**
   * PHONE-SERVICE r4: the longest a QR render may take before the start gives up and closes its listener.
   * Production renders in milliseconds; this bound exists so a render that never settles cannot leave the
   * desktop busy forever. Injected so a test can shorten it.
   */
  readonly renderTimeoutMs?: number;
  /**
   * Slice I1. F's pipeline, injected. Absent means this terminal cannot accept a phone photo and
   * the route answers NOT_AVAILABLE — which is what every pairing-only test gets, so none of them
   * can stage anything by accident.
   *
   * 🔴 IT IS F'S PIPELINE, NOT A SECOND ONE. `main.ts` wires
   * `assertStorable(normalizeProductPhoto(bytes, electronCodec(nativeImage)))` — the same decode,
   * EXIF orientation, resize policy, JPEG ladder, transparency rule and output cap the desktop
   * picker has used since slice F. Nothing about images is reimplemented here.
   */
  readonly normalizePhoto?: (bytes: Buffer) => NormalizedPhoto;
  /** Slice I1. zxing's reader, injected so a test need not load a megabyte of WebAssembly. */
  readonly decodeBarcode?: (bytes: Buffer) => Promise<BarcodeScan>;
  /** DEC-35z16 (PILOT). Absent means an INVOICE_BATCH session is refused as NOT_AVAILABLE. */
  readonly invoiceStaging?: PhoneInvoiceStaging;
  /** Fixed port for tests; production passes nothing and the OS picks a free one. */
  readonly port?: number;
}

export class PhoneSessionBridge {
  private running: RunningPhoneSessionServer | null = null;
  private session: PhoneSession | null = null;
  /**
   * The product the last successful phone save produced, kept until the desktop reads it.
   *
   * 🔴 IT SURVIVES `forget()`, deliberately. The session ends the instant a save succeeds — that
   * is the replay guarantee — so if this were cleared with it, the desktop's next poll would see
   * a closed session with no idea whether it closed because the merchant saved or because the code
   * expired. Those two need different messages, so the outcome outlives the session.
   */
  private lastSaved: { readonly id: string; readonly action: PhoneSessionAction } | null = null;
  /**
   * The photo this session has uploaded but not yet saved. Slice I1.
   *
   * 🔴 MEMORY, BOUND TO THE SESSION, AND CLEARED BY `forget()` — which every end path already runs
   * (save, cancel, expiry, navigation, app quit, second client, malformed budget). So there is no
   * end state in which staged bytes outlive their session, and no durable draft that could be
   * orphaned by a merchant simply walking away. A second upload REPLACES this rather than
   * accumulating.
   */
  private stagedPhoto: StagedPhonePhoto | null = null;
  /** DEC-35z16: the open invoice batch of the live session, if it is one. */
  private batch: { readonly id: string; finished: boolean } | null = null;
  /** DEC-35z16: how the last invoice batch ended, kept until the desktop reads it (once). */
  private lastBatch: { readonly count: number; readonly finished: boolean } | null = null;

  /**
   * PHONE-SERVICE r2 (P-1): whether the last session that ended had paired, for the dialog's wording. Set by
   * `forget` (owner-only), cleared when the next session starts.
   */
  private lastEndedPaired = false;
  /** r3 (A3): the last session ended with a save whose outcome is unknown. Cleared when the next starts. */
  private lastSaveUncertain = false;
  /**
   * ════════════════════════════════════════════════════════════════════════════════════════════════
   * 🔴 PHONE-SERVICE r2 (P-1): EVERY LIFECYCLE OPERATION RUNS ONE AT A TIME, IN MAIN.
   *
   * `start`, `cancel`, `navigatedAway` and `appClosing` each await sockets and QR rendering. Before r2 two
   * overlapping `start`s could each pass `cancel()` before either had published its listener; both then
   * opened one, and the later assignment silently dropped the other — a live, claimable, invisible
   * listener. The renderer's `phoneBusy` flag is presentation, not a boundary: IPC calls, «رمز جديد»,
   * navigation and quit can all overlap. So the operations are chained here, in arrival order, and each
   * one sees the state the previous one left. A failed operation does not break the chain.
   * ════════════════════════════════════════════════════════════════════════════════════════════════
   */
  private lifecycle: Promise<unknown> = Promise.resolve();
  /**
   * r4: one entry per session whose QR is still being drawn. `forget` (the session ended for ANY reason —
   * cancel, navigation, quit, replacement by a newer start, expiry, malformed budget) resolves it, which
   * releases that start's render wait at once instead of waiting for a render that may never settle.
   */
  private renderAborts = new Map<PhoneSession, () => void>();
  /**
   * 🔴 SET SYNCHRONOUSLY BY `appClosing`, NOT IN ITS TURN IN THE QUEUE. A `start` queued behind the quit must
   * refuse rather than open a listener on a process that is going away.
   */
  private closing = false;
  /**
   * r3 (A5): bumped by cancel, navigation and quit. A start captures it when it is REQUESTED; if it has
   * moved by the time the start reaches a checkpoint (its turn, its listen, its QR), that start was
   * cancelled while pending and disposes of everything it opened instead of handing back a code.
   */
  private generation = 0;

  constructor(private readonly deps: PhoneSessionBridgeDeps = {}) {}

  private get now(): () => number {
    return this.deps.now ?? (() => Date.now());
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.lifecycle.then(operation, operation);
    this.lifecycle = run.catch(() => undefined);
    return run;
  }

  /**
   * 🔴 OWNERSHIP, NOT "SOMETHING IS OPEN". A callback built for one session may act only while THAT session
   * is the bridge's current one and has not ended. An old listener's late request — a body that finished
   * arriving after «رمز جديد», a barcode decode that resolved after cancel — finds a different (or no)
   * current session and is refused, so it can neither save, stage a photo nor report a result.
   */
  private owns(session: PhoneSession): boolean {
    return this.session === session && this.running !== null && session.endedBy === null;
  }

  async start(spec: PhoneSessionSpec): Promise<PhoneSessionDto> {
    // Refuse before cancelling an existing product session or opening a listener.
    refuseInvoiceSession(spec.action);
    if (this.closing) throw new DomainError("NOT_AVAILABLE", "The application is closing");
    const generation = this.generation;
    // 🔴 r4 (stalled render): ONLY the listener half runs in the lifecycle queue — end the previous session,
    // listen, publish. The QR render runs AFTER the queue is released, so a render that never settles cannot
    // block a later start (r3 held the queue across `await renderQr`, and one stalled render jammed every
    // start queued behind it).
    const opened = await this.serialize(async () => {
      if (this.closing) throw new DomainError("NOT_AVAILABLE", "The application is closing");
      if (generation !== this.generation) throw new DomainError("NOT_AVAILABLE", "The phone session was cancelled");
      // Replace, never accumulate. See the header. Inside the queue, so no other start is between them.
      await this.endNow("cancelled");
      this.lastEndedPaired = false;
      this.lastSaveUncertain = false;
      return this.open(spec, generation);
    });
    if (opened.kind === "done") return opened.dto;
    return this.finishWithQr(opened, generation);
  }

  /**
   * r4: draw the QR for a listener that is already open and published, OUTSIDE the lifecycle queue.
   *
   * The render is raced against (a) the session ending for any reason, which `forget` signals, and (b) a
   * bounded timeout. Whichever settles first decides. A render that completes late is discarded unread — its
   * URL (which carries the token) existed only in this function and is never returned or published.
   */
  private async finishWithQr(
    opened: Extract<OpenedListener, { kind: "listening" }>,
    generation: number,
  ): Promise<PhoneSessionDto> {
    const { session, running, url, selection } = opened;
    const render = (this.deps.renderQr ?? renderSessionQrSvg)(url);
    render.catch(() => undefined); // a late rejection after we stopped waiting must not become unhandled
    let release!: () => void;
    const ended = new Promise<never>((_, reject) => {
      release = () => reject(new DomainError("NOT_AVAILABLE", "The phone session ended before it was ready"));
    });
    ended.catch(() => undefined);
    this.renderAborts.set(session, release);
    // Already ended between publish and here (a cancel in the same tick): fail now.
    if (!this.owns(session)) release();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new DomainError("NOT_AVAILABLE", "The phone code could not be drawn in time")),
        this.deps.renderTimeoutMs ?? 15_000,
      );
      timer.unref?.();
    });
    timeout.catch(() => undefined);
    let qrSvg: string;
    try {
      qrSvg = await Promise.race([render, ended, timeout]);
    } catch (err) {
      // Failed, timed out or superseded: a session whose QR was not drawn is unusable and must not listen.
      if (this.session === session) await this.endNow("cancelled");
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
      this.renderAborts.delete(session);
    }
    // r2/r3: never hand back a code for a session that has ended or been superseded meanwhile.
    if (this.superseded(generation) || !this.owns(session)) {
      if (this.session === session) await this.endNow("cancelled");
      throw new DomainError("NOT_AVAILABLE", "The phone session ended before it was ready");
    }
    return {
      action: session.action,
      host: running.host,
      port: running.port,
      expiresAt: new Date(session.expiresAtMs).toISOString(),
      qrSvg,
      addressAmbiguous: selection.kind === "ambiguous",
      addressCandidates:
        selection.kind === "ambiguous"
          ? selection.candidates.map((c) => ({ interfaceName: c.interfaceName, address: c.address, note: c.note }))
          : [],
    };
  }

  /** r3 (A5): a pending start is superseded once quit began or a cancel/navigation arrived after it was asked for. */
  private superseded(generation: number): boolean {
    return this.closing || generation !== this.generation;
  }

  private async open(spec: PhoneSessionSpec, generation: number): Promise<OpenedListener> {
    const interfaces = (this.deps.interfaces ?? networkInterfaces)() as NetworkInterfaceMap;
    const selection = this.deps.trialLoopback
      ? { kind: "single" as const, chosen: { interfaceName: "synthetic runner loopback", address: "127.0.0.1", rank: 0, note: "test only" } }
      : selectLanAddress(interfaces);
    if (selection.kind === "none") {
      // 🔴 NO LOOPBACK FALLBACK. A QR pointing at 127.0.0.1 resolves, on the phone, to the phone —
      // a blank page with nothing to explain it. Refusing with a sentence the merchant can act on
      // is the correct outcome of "this machine is not on a network".
      throw new DomainError("NOT_AVAILABLE", selection.reason);
    }

    const randomToken =
      this.deps.randomToken ?? (() => randomBytes(PHONE_SESSION_TOKEN_BYTES).toString("hex"));
    const session = createSession(spec, this.now(), randomToken);

    // DEC-35z16 (PILOT): an invoice batch takes its own path BEFORE any product form is read, so the
    // product path below is untouched line for line.
    if (spec.action === "INVOICE_BATCH") return { kind: "done", dto: await this.startInvoiceBatch(session, selection) };

    // 🔴 THE FORM DATA IS READ ONCE, HERE, BEFORE THE SOCKET OPENS — and `servedMaster` is kept so
    // a later save can be diffed against WHAT THE PHONE WAS SHOWN rather than against storage as
    // it stands at save time. Diffing against current storage would revert any field changed at
    // the till while the phone was open, which is the exact failure the desktop's own patch
    // builder documents.
    const service = this.deps.service;
    // DEC-35z17: a COMPANION is a NEW_PRODUCT session for the product half — the SAME save path, the same
    // spec shape — whose form is read when the phone CHOOSES «إضافة صنف», not before (nothing is shown
    // to a phone that has not chosen). For every other session `productSpec` IS `spec`.
    const companion = spec.action === "COMPANION";
    const productSpec: PhoneSessionSpec = companion ? { action: "NEW_PRODUCT", productId: null, operatorId: spec.operatorId } : spec;
    let form: PhoneFormData | null = null;
    let servedMaster: MasterForm | null = null;
    if (service && !companion) {
      form = service.phoneSessionForm(spec);
      servedMaster = form.master;
    }
    const staging = this.deps.invoiceStaging;
    // Slice E1: the edit screens exist only when an OWNER opened the session; a granted cashier gets none.
    let editSpec: PhoneEditBatchSpec | null = null;
    if (service && this.deps.multiProduct === true && productSpec.action === "NEW_PRODUCT") {
      try {
        editSpec = service.authorizePhoneEditBatch();
      } catch (err) {
        if (!(err instanceof DomainError)) throw err;
      }
      if (editSpec && editSpec.operatorId !== spec.operatorId) editSpec = null;
    }

    const running = await startPhoneSessionServer({
      session,
      multiProduct: this.deps.multiProduct === true,
      host: selection.chosen.address,
      port: this.deps.port,
      renderPage: (view) => {
        // DEC-35z17: the landing page until the phone chooses; the invoice page once it chose invoices.
        if (companion && view.action === "COMPANION") return renderPhoneLandingPage({ msLeft: view.msLeft, canEdit: editSpec !== null });
        if (companion && view.action === "INVOICE_BATCH" && staging && this.batch) {
          return renderPhoneInvoicePage({ items: staging.items(this.batch.id), maxPerBatch: PHONE_INVOICE_MAX_PER_BATCH });
        }
        if (!form) {
          // Pairing without a service: there is no form to render and no save to perform. Honest
          // rather than a half-page with dead inputs.
          return PAIRED_WITHOUT_FORM_HTML;
        }
        return renderPhoneFormPage(form, { msLeft: view.msLeft, productRequestKey: view.productRequestKey, productSavedCount: view.productSavedCount, canEdit: editSpec !== null });
      },
      // 🔴 ONE CLOSURE, BOUND TO THIS SESSION'S SPEC. The product id and the action come from
      // `spec`; nothing a request contains can change either, because neither is a parameter the
      // body can reach.
      ...(service
        ? {
            save: (body: Buffer, authorize: () => boolean, requestKey?: string): PhoneSaveOutcome => {
              // 🔴 r2 (P-2): ownership is re-checked at the mutation itself; the listener checks its own session too.
              if (!this.owns(session)) return SESSION_CLOSED_OUTCOME;
              // r3 (A3): parsing writes nothing, so ANY parse failure is a definite, retryable refusal.
              let submission: ReturnType<typeof parsePhoneSubmission>;
              try {
                submission = parsePhoneSubmission(body);
              } catch (err) {
                if (err instanceof DomainError) return { ok: false, code: err.code, message: err.message };
                return { ok: false, code: "INVALID_INPUT", message: "تعذّرت قراءة النموذج. حاول مرة أخرى." };
              }
              try {
                // 🔴 THE STAGED PHOTO JOINS THE SAVE HERE, and the service commits both in ONE
                // transaction. No staged photo means the product's existing photo is untouched —
                // absent is not null, for media as much as for text.
                //
                // 🔴 r3 (A4): `beforeWrite` runs INSIDE that transaction, before its first row. Parsing and
                // the service's own pre-checks above it take real time; this is the last moment authority
                // can be withdrawn, and a refusal there rolls the transaction back.
                const beforeWrite = () => {
                  if (!this.owns(session) || !authorize()) throw new PhoneAuthorityLapsed();
                };
                const result = requestKey
                  ? service.savePhoneProductWithReceipt(productSpec, submission, servedMaster, this.stagedPhoto, beforeWrite, {
                      key: requestKey, fingerprint: phoneProductFingerprint(body, this.stagedPhoto),
                    })
                  : { row: service.savePhoneProduct(productSpec, submission, servedMaster, this.stagedPhoto, beforeWrite), replayed: false };
                if (!result.replayed) {
                  this.lastSaved = { id: result.row.id, action: productSpec.action };
                  if (requestKey) this.stagedPhoto = null;
                }
                return { ok: true, replayed: result.replayed };
              } catch (err) {
                if (err instanceof PhoneAuthorityLapsed) return SESSION_CLOSED_OUTCOME;
                // A DomainError is thrown by our own code before the transaction or inside its function,
                // so better-sqlite3 rolled it back: definitely NOT committed, and the merchant may retry.
                if (err instanceof DomainError) {
                  return { ok: false, code: err.code, message: err.message };
                }
                // 🔴 r3 (A3): ANYTHING ELSE — a SQLite error (including a failed COMMIT), an I/O fault, a
                // bug — does not prove that nothing was written. It is UNKNOWN: the listener spends the
                // session and the phone shows the uncertain-save sentence with Save disabled.
                this.deps.logger?.error("phone-save-outcome-unknown", { error: err });
                this.lastSaveUncertain = true;
                return OUTCOME_UNKNOWN;
              }
            },
            ...(this.deps.normalizePhoto
              ? {
                  stagePhoto: (body: Buffer, authorize: () => boolean) => {
                    if (!this.owns(session)) return SESSION_CLOSED_OUTCOME;
                    try {
                      // F decides what a valid photo is. Everything — the magic-byte sniff, the
                      // decode-result check, the orientation fix, the resize and the caps — is
                      // its code, not a copy of it.
                      const photo = this.deps.normalizePhoto!(body);
                      // 🔴 r3 (A4): normalisation is slow, synchronous work. Authority is checked again
                      // AFTER it, immediately before the staged photo is assigned.
                      if (!this.owns(session) || !authorize()) return SESSION_CLOSED_OUTCOME;
                      this.stagedPhoto = {
                        bytes: photo.bytes,
                        mime: photo.mime,
                        widthPx: photo.widthPx,
                        heightPx: photo.heightPx,
                      };
                      // 🔴 THE ANSWER CARRIES NO BYTES, NO PATH AND NO FILENAME — only what the
                      // form needs to say "a photo is ready".
                      return {
                        ok: true as const,
                        data: {
                          staged: true,
                          mime: photo.mime,
                          widthPx: photo.widthPx,
                          heightPx: photo.heightPx,
                          byteSize: photo.bytes.length,
                        },
                      };
                    } catch (err) {
                      if (err instanceof DomainError) {
                        // 🔴 THE SESSION AND THE DRAFT SURVIVE. A refused photo costs the photo,
                        // never the form the merchant has been filling in.
                        //
                        // 🔴 AND IT IS SAID IN THE PAGE'S OWN LANGUAGE. `err.message` is English —
                        // `photoNormalize.ts` writes it for logs and for the desktop — and this
                        // page is Arabic, so forwarding it verbatim showed a shop
                        // "Choose a JPEG or PNG image (an iPhone HEIC photo…)" on an Arabic phone.
                        // The CODE is unchanged, because the form's behaviour is keyed on it.
                        return {
                          ok: false as const,
                          code: err.code,
                          message: phonePhotoRefusalText(err.reason),
                        };
                      }
                      this.deps.logger?.error("phone-photo-internal", { error: err });
                      return { ok: false as const, code: "INTERNAL", message: "تعذّرت معالجة الصورة." };
                    }
                  },
                }
              : {}),
            ...(this.deps.decodeBarcode
              ? {
                  scanBarcode: async (body: Buffer) => {
                    if (!this.owns(session)) return SESSION_CLOSED_OUTCOME;
                    try {
                      const scan = await this.deps.decodeBarcode!(body);
                      // 🔴 r2 (P-2): the decode is asynchronous; the session may have been cancelled, replaced,
                      // expired or shut down while it ran. Its result is then suppressed, not reported.
                      if (!this.owns(session)) return SESSION_CLOSED_OUTCOME;
                      // 🔴 A MISS IS A RESULT, NOT A FAILURE. Roughly one difficult real photo in
                      // three will not decode, so `found: false` is an ordinary 200 the form shows
                      // as "type it in" — refusing it would read to the merchant as a fault.
                      //
                      // 🔴 AND NOTHING IS PERSISTED. The value goes back as draft text and reaches
                      // storage only through the normal Save, where `domain/barcode.ts`
                      // canonicalizes it exactly as a typed one.
                      return scan.found
                        ? { ok: true as const, data: { found: true, value: scan.value, format: scan.format } }
                        : { ok: true as const, data: { found: false } };
                    } catch (err) {
                      this.deps.logger?.error("phone-barcode-internal", { error: err });
                      return { ok: false as const, code: "INTERNAL", message: "تعذّرت قراءة الباركود." };
                    }
                  },
                }
              : {}),
          }
        : {}),
      // DEC-35z17: the companion's invoice half, and its one choice. The server gates every route by the
      // LOCKED purpose, so a product-locked companion never reaches these and vice versa.
      ...(service && editSpec ? this.editCallbacks(service, editSpec, session) : {}),
      ...(companion && staging
        ? {
            ...this.invoiceCallbacks(staging, () => this.batch),
            choosePurpose: (purpose: "NEW_PRODUCT" | "INVOICE_BATCH") => {
              if (purpose === "INVOICE_BATCH") {
                return { ok: false as const, code: "NOT_AVAILABLE", message: "تصوير الفواتير غير متاح على هذا الصندوق." };
              }
              if (purpose === "NEW_PRODUCT") {
                if (!service) return { ok: false as const, code: "NOT_AVAILABLE", message: "إدخال الأصناف غير متاح على هذا الصندوق." };
                try {
                  form = service.phoneSessionForm(productSpec);
                  servedMaster = form.master;
                } catch (err) {
                  if (err instanceof DomainError) return { ok: false as const, code: err.code, message: "تعذّر فتح نموذج الصنف. اطلب رمزاً جديداً من الكمبيوتر." };
                  throw err;
                }
                return { ok: true as const, data: { purpose } };
              }
              this.batch = { id: staging.openBatch(), finished: false };
              return { ok: true as const, data: { purpose } };
            },
          }
        : {}),
      now: this.now,
      ...(this.deps.monoNow ? { monoNow: this.deps.monoNow } : {}),
      logger: this.deps.logger,
      // 🔴 r2 (P-1): ONLY THE OWNING LISTENER MAY CLEAR CURRENT STATE. Before r2 any listener's end called an
      // unqualified `forget`, so an old listener ending late could wipe the NEW session's state.
      onEnded: (reason) => {
        if (this.session === session) this.forget(reason);
      },
    });

    // 🔴 r2 (P-1): PUBLISHED THE MOMENT IT LISTENS, before the QR is drawn. A listener that exists is always
    // one `cancel`/`appClosing` can reach; there is no window in which an open socket is held only by a local.
    this.running = running;
    this.session = session;
    // r3 (A5): cancelled or quitting while it was still listening — dispose before drawing anything.
    if (this.superseded(generation)) {
      await this.endNow("cancelled");
      throw new DomainError("NOT_AVAILABLE", "The phone session was cancelled");
    }

    // 🔴 THE URL IS BUILT AFTER `listen`, because the port is only real once the OS has assigned
    // it. Encoding a QR from the REQUESTED port would silently produce `:0` in production.
    const url = this.deps.trialLoopback
      ? sessionUrl("192.0.2.1", running.port, session.token).replace("192.0.2.1", "127.0.0.1")
      : sessionUrl(running.host, running.port, session.token);
    // r4: the QR is drawn by `finishWithQr`, after the lifecycle queue has been released.
    return { kind: "listening", session, running, url, selection };
  }

  /**
   * The edit screens. Each call re-checks ownership of the session here and owner authority in the service.
   * The one pending photo and the issued request keys live and die with this session.
   */
  private editCallbacks(service: PosService, spec: PhoneEditBatchSpec, session: PhoneSession) {
    const issued = new Set<string>();
    let staged: { readonly productId: string; readonly photo: StagedPhonePhoto } | null = null;
    const normalize = this.deps.normalizePhoto;
    return {
      editRead: this.editReads(service, spec, session, issued),
      editSave: (input: PhoneEditSaveBody, authorize: () => boolean): PhoneMediaOutcome => {
        if (!this.owns(session)) return SESSION_CLOSED_OUTCOME;
        if (!issued.has(input.requestKey)) return { ok: false, code: "PRODUCT_CHANGED", message: PHONE_EDIT_REFUSAL_AR["PRODUCT_CHANGED"]! };
        const { usePhoto, ...draft } = input;
        const photo = usePhoto && staged?.productId === input.id ? staged.photo : null;
        if (usePhoto && photo === null) return { ok: false, code: "PHOTO_MISSING", message: "الصورة لم تصل. التقطها من جديد." };
        try {
          const saved = service.savePhoneEditDraft(spec, { ...draft, usePhoto }, photo, () => {
            if (!this.owns(session) || !authorize()) throw new PhoneAuthorityLapsed();
          });
          return { ok: true, data: { pending: saved.pending, pendingCount: saved.pendingCount } };
        } catch (err) {
          if (err instanceof PhoneAuthorityLapsed) return SESSION_CLOSED_OUTCOME;
          if (err instanceof DomainError) {
            return { ok: false, code: err.code, message: PHONE_EDIT_REFUSAL_AR[err.code] ?? "لم ينحفظ. راجع الحقول." };
          }
          this.deps.logger?.error("phone-edit-save-fault", { error: err });
          // The request is idempotent: sending the same form again cannot write it twice.
          return { ok: false, code: "INTERNAL", message: "لم يتأكد الحفظ. اضغط حفظ مرة ثانية." };
        }
      },
      ...(normalize
        ? {
            editPhoto: (productId: string, body: Buffer, authorize: () => boolean): PhoneMediaOutcome => {
              if (!this.owns(session)) return SESSION_CLOSED_OUTCOME;
              try {
                service.phoneEditItem(spec, productId);
                const photo = normalize(body);
                if (!this.owns(session) || !authorize()) return SESSION_CLOSED_OUTCOME;
                staged = { productId, photo: { bytes: photo.bytes, mime: photo.mime, widthPx: photo.widthPx, heightPx: photo.heightPx } };
                return { ok: true, data: { staged: true } };
              } catch (err) {
                if (err instanceof DomainError) {
                  return { ok: false, code: err.code, message: err.reason === undefined ? "تعذّرت معالجة الصورة." : phonePhotoRefusalText(err.reason) };
                }
                this.deps.logger?.error("phone-edit-photo-fault", { error: err });
                return { ok: false, code: "INTERNAL", message: "تعذّرت معالجة الصورة." };
              }
            },
          }
        : {}),
    };
  }

  private editReads(service: PosService, spec: PhoneEditBatchSpec, session: PhoneSession, issued: Set<string>) {
    const read = (fn: () => Record<string, unknown>): PhoneMediaOutcome => {
      if (!this.owns(session)) return SESSION_CLOSED_OUTCOME;
      try {
        return { ok: true, data: fn() };
      } catch (err) {
        if (err instanceof DomainError) {
          const message = err.code === "NOT_AUTHORIZED" ? "انتهت صلاحية التعديل. اطلب رمزاً جديداً من الكمبيوتر." : "تعذّر التحميل. تأكد من الصندوق.";
          return { ok: false, code: err.code, message };
        }
        this.deps.logger?.error("phone-edit-read-fault", { error: err });
        return { ok: false, code: "INTERNAL", message: "تعذّر التحميل." };
      }
    };
    return {
      list: (q: { filter: string; search: string; page: number }) =>
        read(() => ({ ...service.phoneEditQueue(spec, { ...q, filter: q.filter as PhoneEditFilter }) })),
      item: (id: string) =>
        read(() => {
          const open = service.phoneEditOpen(spec, id);
          const requestKey = editKeyBytes(16).toString("hex");
          issued.add(requestKey);
          return { ...open, requestKey };
        }),
      photo: (id: string) =>
        read(() => {
          // The pending photo when there is one that will apply; otherwise the product's current one.
          const open = service.phoneEditOpen(spec, id);
          const photo = open.draft?.hasPhoto ? service.phoneEditDraftPhoto(id) : service.phoneEditItemPhoto(spec, id);
          return { dataUrl: photo ? `data:${photo.mime};base64,${photo.bytes.toString("base64")}` : null };
        }),
    };
  }

  /**
   * DEC-35z16 (owner, PILOT): one phone session → several supplier-invoice photos → «إنهاء» → the till's
   * review queue. Photos are staged ON DISK (`PhoneInvoiceStaging`) the moment they arrive; the phone
   * is told «استُلمت» only after the write. Nothing here creates a product or touches the ledger.
   *
   * The QR / DTO tail repeats the product path's few lines on purpose: that path stays byte-for-byte
   * as it was, and this one can be removed in one place if the pilot is not accepted.
   */
  private async startInvoiceBatch(
    session: PhoneSession,
    selection: Exclude<ReturnType<typeof selectLanAddress>, { kind: "none" }>,
  ): Promise<PhoneSessionDto> {
    const staging = this.deps.invoiceStaging;
    if (!staging) throw new DomainError("NOT_AVAILABLE", "Supplier invoices from a phone are not available on this terminal");
    const batchId = staging.openBatch();
    const batch = { id: batchId, finished: false };
    let running: RunningPhoneSessionServer;
    try {
      running = await startPhoneSessionServer({
        session,
        host: selection.chosen.address,
        port: this.deps.port,
        renderPage: () => renderPhoneInvoicePage({ items: staging.items(batchId), maxPerBatch: PHONE_INVOICE_MAX_PER_BATCH }),
        ...this.invoiceCallbacks(staging, () => batch),
        now: this.now,
        logger: this.deps.logger,
        onEnded: (reason) => {
          if (this.session === session) this.forget(reason);
        },
      });
    } catch (err) {
      staging.abandon(batchId);
      throw err;
    }
    const url = this.deps.trialLoopback
      ? sessionUrl("192.0.2.1", running.port, session.token).replace("192.0.2.1", "127.0.0.1")
      : sessionUrl(running.host, running.port, session.token);
    let qrSvg: string;
    try {
      qrSvg = await (this.deps.renderQr ?? renderSessionQrSvg)(url);
    } catch (err) {
      await running.stop("cancelled");
      throw err;
    }
    this.running = running;
    this.session = session;
    this.batch = batch;
    return {
      action: session.action,
      host: running.host,
      port: running.port,
      expiresAt: new Date(session.expiresAtMs).toISOString(),
      qrSvg,
      addressAmbiguous: selection.kind === "ambiguous",
      addressCandidates:
        selection.kind === "ambiguous"
          ? selection.candidates.map((c) => ({ interfaceName: c.interfaceName, address: c.address, note: c.note }))
          : [],
    };
  }

  /** DEC-35z16/17: the three invoice routes' callbacks, shared by an INVOICE_BATCH session and a companion locked to invoices. */
  private invoiceCallbacks(staging: PhoneInvoiceStaging, getBatch: () => { readonly id: string; finished: boolean } | null) {
    const closed = { ok: false as const, code: "SESSION_CLOSED", message: "انتهت هذه الدفعة. ابدأ دفعة جديدة من الكمبيوتر." };
    return {
      receiveInvoice: (body: Buffer, captureKey: string) => {
        const batch = getBatch();
        if (!batch) return closed;
        const r = staging.add(batch.id, body, captureKey);
        return r.ok ? { ok: true as const, data: { id: r.id, count: r.count, replay: r.replay } } : r;
      },
      deleteInvoice: (invoiceId: string) => {
        const batch = getBatch();
        if (!batch) return closed;
        const r = staging.removeFromOpen(batch.id, invoiceId);
        return r.ok ? { ok: true as const, data: { id: r.id, count: r.count } } : r;
      },
      finishBatch: () => {
        const batch = getBatch();
        if (!batch) return closed;
        if (staging.items(batch.id).length === 0) {
          return { ok: false as const, code: "EMPTY", message: "لم تُرسَل أي فاتورة بعد. صوّر فاتورة أولاً." };
        }
        const count = staging.finish(batch.id);
        batch.finished = true;
        return { ok: true as const, data: { count } };
      },
    };
  }

  /** Close on the owner's explicit cancel. False when nothing was open. */
  async cancel(): Promise<boolean> {
    // 🔴 r3 (A5): NOT queued behind a pending start. Queued, a cancel waited for a QR render that might
    // never finish; now it invalidates every pending start (generation) and closes the published listener
    // AT ONCE. The pending start notices at its next checkpoint and disposes of what it opened.
    this.generation += 1;
    return this.endNow("cancelled");
  }

  /**
   * Close because the desktop left the product being edited.
   *
   * Separate from `cancel` only so the log and any future desktop message tell the truth about
   * which of the two happened — the approved contract names navigation as its own invalidation.
   */
  async navigatedAway(): Promise<boolean> {
    // r3 (A5): immediate, exactly like `cancel`.
    this.generation += 1;
    return this.endNow("navigated_away");
  }

  /** Sleep/resume is a timing uncertainty: revoke existing and pending sessions immediately. */
  async powerInterrupted(): Promise<boolean> {
    this.generation += 1;
    return this.endNow("expired");
  }

  /**
   * Close because the application is quitting.
   *
   * 🔴 WIRED INTO `will-quit`, NOT LEFT TO THE PROCESS DYING. A listener that is merely killed with
   * the process leaves a socket in TIME_WAIT and, far worse, means the ONLY thing guaranteeing the
   * surface is gone is the OS. An explicit close makes "the app is shut, so the port is shut" a
   * property this code owns and a test can assert.
   */
  async appClosing(): Promise<boolean> {
    // r2 (P-1): refuse every later start NOW; then close, in turn, whatever a pending start opened.
    this.closing = true;
    this.generation += 1;
    // 🔴 r3 (A5): immediate, and NOT queued: the current listener closes now, and a pending start, when its
    // render returns, sees `closing` and disposes of its own listener (`open`'s checkpoints).
    return this.endNow("app_closed");
  }

  /** Close the current session, if any. Runs inside the lifecycle queue (or inside `start`'s own turn). */
  private async endNow(reason: PhoneSessionEndReason): Promise<boolean> {
    const running = this.running;
    const session = this.session;
    if (!running) return false;
    await running.stop(reason);
    if (this.session === session) this.forget(reason);
    return true;
  }

  private forget(reason: PhoneSessionEndReason): void {
    this.lastEndedPaired = this.session?.boundClient != null;
    // r4 (save uncertainty, end to end): the LISTENER decides an outcome is unknown (its own catch-all as well
    // as the bridge's), and it ends the session with `save_uncertain`. Reading it from the end reason means
    // every unknown-outcome path reaches the till's dialog, not only the one the bridge itself caught.
    if (reason === "save_uncertain") this.lastSaveUncertain = true;
    // r4 (stalled render): a start still drawing this session's QR stops waiting now.
    if (this.session) {
      this.renderAborts.get(this.session)?.();
      this.renderAborts.delete(this.session);
    }
    // DEC-35z16: a batch the phone did not finish (timeout, cancel, quit, malformed budget) is KEPT as
    // `incomplete` — its photos wait in the queue; nothing is dropped. Reported to the dialog once.
    const batch = this.batch;
    if (batch && this.deps.invoiceStaging) {
      const count = batch.finished
        ? this.deps.invoiceStaging.items(batch.id).length
        : this.deps.invoiceStaging.abandon(batch.id);
      this.lastBatch = { count, finished: batch.finished };
    }
    this.batch = null;
    this.running = null;
    this.session = null;
    // 🔴 THE STAGED PHOTO DIES WITH THE SESSION, whatever ended it.
    this.stagedPhoto = null;
  }

  /** Whether a photo is staged right now. For the desktop and for assertions. */
  hasStagedPhoto(): boolean {
    return this.stagedPhoto !== null;
  }

  /**
   * What the desktop's dialog polls. Slice H2.
   *
   * 🔴 IT CARRIES NO TOKEN, and `savedProductId` is consumed once: reading it clears it, so a
   * success is reported to the dialog exactly once and a later poll cannot re-announce a save the
   * owner already saw.
   */
  status(): PhoneSessionState {
    const session = this.session;
    const saved = this.lastSaved;
    const lastBatch = this.lastBatch;
    if (lastBatch) {
      // DEC-35z16: the batch's end is reported exactly once, like a product save.
      this.lastBatch = null;
      return {
        state: lastBatch.finished ? "batch_ready" : "closed",
        savedProductId: null,
        action: "INVOICE_BATCH",
        expiresAt: null,
        claimed: false,
        invoiceCount: lastBatch.count,
      };
    }
    if (session && this.batch && this.deps.invoiceStaging && isLive(session, this.now())) {
      return {
        state: session.boundClient === null ? "waiting" : "claimed",
        savedProductId: null,
        action: effectiveAction(session) ?? "COMPANION",
        expiresAt: new Date(session.expiresAtMs).toISOString(),
        claimed: session.boundClient !== null,
        invoiceCount: this.deps.invoiceStaging.items(this.batch.id).length,
      };
    }
    if (saved && this.deps.multiProduct && session && this.running && effectiveAction(session) === "NEW_PRODUCT" && isLive(session, this.now()) && this.running.live()) {
      this.lastSaved = null;
      return { state: "claimed", savedProductId: saved.id, action: saved.action, expiresAt: new Date(session.expiresAtMs).toISOString(), claimed: true };
    }
    if (saved && !(this.lastSaveUncertain && (!session || !this.running))) {
      this.lastSaved = null;
      return { state: "saved", savedProductId: saved.id, action: saved.action, expiresAt: null, claimed: false };
    }
    if (!session || !this.running) {
      return {
        state: "closed", savedProductId: null, action: null, expiresAt: null, claimed: false,
        ...(this.lastEndedPaired ? { endedAfterPairing: true as const } : {}),
        ...(this.lastSaveUncertain ? { saveUncertain: true as const } : {}),
      };
    }
    // r3 (A2): the listener's own authority (elapsed cap, wall deadline, no rollback), not wall time alone.
    if (!isLive(session, this.now()) || !this.running.live()) {
      return {
        state: "closed", savedProductId: null, action: null, expiresAt: null, claimed: false,
        ...(session.boundClient !== null ? { endedAfterPairing: true as const } : {}),
      };
    }
    return {
      state: session.boundClient === null ? "waiting" : "claimed",
      savedProductId: null,
      action: effectiveAction(session) ?? "COMPANION",
      expiresAt: new Date(session.expiresAtMs).toISOString(),
      claimed: session.boundClient !== null,
    };
  }

  /** Whether a surface is open right now. For the desktop and for assertions. */
  isOpen(): boolean {
    return this.running !== null;
  }

  /** The bound port, or null. Tests reach the real listener through this. */
  openPort(): number | null {
    return this.running?.port ?? null;
  }

  /** The bound host, or null. */
  openHost(): string | null {
    return this.running?.host ?? null;
  }
}
