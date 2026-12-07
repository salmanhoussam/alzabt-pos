/**
 * PHONE-SERVICE r2 (P-6): the phone dialog's state, as a pure model the dialog renders and a test can drive.
 *
 * The dialog used to keep this logic inline in React state, so nothing but an installed-app E2E could
 * exercise it. Every rule the owner sees on the till's dialog — which countdown sentence, when the session is
 * "ended", that a save is announced once and wins over everything — now lives here, with no React and no
 * DOM, and `PhoneSessionDialog` only renders `phoneDialogView`.
 *
 * 🔴 THE DEADLINE IS MAIN'S. Each poll may move it (pairing turns the ten-minute code into the sixty-minute
 * session); the model always counts down from the latest deadline main reported.
 *
 * 🔴 STALE POLLS ARE IGNORED. Each poll carries the sequence number it was started with; an answer older than
 * one already applied is dropped, so an out-of-order reply can never move the dialog backwards (for example
 * from "ended" back to "waiting").
 */
import type { PhoneSessionState } from "../shared/ipcContract";

export interface PhoneDialogModel {
  readonly deadlineMs: number;
  readonly state: PhoneSessionState["state"];
  /** The session paired at some point — observed by a poll, or reported by main when it ended. */
  readonly paired: boolean;
  /** Latched: a save was reported (once) and nothing after it may change what the dialog says. */
  readonly saved: boolean;
  readonly savedProductId: string | null;
  /** The sequence number of the last poll applied. */
  readonly appliedSeq: number;
  /** r3 (A3): latched — main reported that the session ended on a save of UNKNOWN outcome. */
  readonly saveUncertain: boolean;
}

export function initialPhoneDialogModel(expiresAtIso: string): PhoneDialogModel {
  return {
    deadlineMs: new Date(expiresAtIso).getTime(),
    state: "waiting",
    paired: false,
    saved: false,
    savedProductId: null,
    appliedSeq: 0,
    saveUncertain: false,
  };
}

/** Apply one poll answer. `seq` must increase with the order polls were STARTED in. */
export function applyPhonePoll(model: PhoneDialogModel, seq: number, poll: PhoneSessionState): PhoneDialogModel {
  if (seq <= model.appliedSeq) return model;
  if (model.saved) return { ...model, appliedSeq: seq };
  const deadlineMs = poll.expiresAt ? new Date(poll.expiresAt).getTime() : model.deadlineMs;
  const paired = model.paired || poll.claimed || poll.endedAfterPairing === true;
  const saveUncertain = model.saveUncertain || poll.saveUncertain === true;
  if (poll.state === "saved" && poll.savedProductId) {
    return { ...model, appliedSeq: seq, state: "saved", saved: true, savedProductId: poll.savedProductId, paired, deadlineMs };
  }
  return { ...model, appliedSeq: seq, state: poll.state, paired, deadlineMs, saveUncertain };
}

export type PhoneDialogView =
  | { readonly kind: "saved" }
  | { readonly kind: "ended"; readonly messageKey: "phone.sessionExpired" | "phone.expired" | "phone.saveUncertain" }
  | {
      readonly kind: "live";
      readonly countdownKey: "phone.sessionEndsIn" | "phone.expiresIn";
      readonly mins: string;
      readonly secs: string;
      readonly progressKey: "phone.claimed" | "phone.waiting";
    };

export function phoneDialogView(model: PhoneDialogModel, nowMs: number): PhoneDialogView {
  // A save wins over everything: a saved session is also closed and past its deadline.
  if (model.saved) return { kind: "saved" };
  // r3 (A3): an unknown save outcome outranks "ended": the owner must check the list before re-creating.
  if (model.saveUncertain) return { kind: "ended", messageKey: "phone.saveUncertain" };
  const remainingMs = Math.max(0, model.deadlineMs - nowMs);
  if (remainingMs <= 0 || model.state === "closed") {
    // Two moments, two sentences: a code nobody scanned expired; a phone session that was working ended.
    return { kind: "ended", messageKey: model.paired ? "phone.sessionExpired" : "phone.expired" };
  }
  const paired = model.paired || model.state === "claimed";
  return {
    kind: "live",
    countdownKey: paired ? "phone.sessionEndsIn" : "phone.expiresIn",
    mins: String(Math.floor(remainingMs / 60000)),
    secs: String(Math.floor((remainingMs % 60000) / 1000)).padStart(2, "0"),
    progressKey: model.state === "claimed" ? "phone.claimed" : "phone.waiting",
  };
}
