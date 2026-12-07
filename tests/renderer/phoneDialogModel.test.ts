/**
 * PHONE-SERVICE r2 (P-6): the desktop phone dialog's rules, through the pure model it renders.
 * Out-of-order polls, pairing that moves the deadline, an ending that no poll saw paired, the once-only save.
 */
import { describe, expect, it } from "vitest";
import { applyPhonePoll, initialPhoneDialogModel, phoneDialogView } from "../../src/renderer/phoneDialogModel";
import type { PhoneSessionState } from "../../src/shared/ipcContract";

const T0 = Date.parse("2026-12-04T10:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();
const MIN = 60_000;

const waiting = (deadline: number): PhoneSessionState => ({ state: "waiting", savedProductId: null, action: "COMPANION", expiresAt: iso(deadline), claimed: false });
const claimed = (deadline: number): PhoneSessionState => ({ state: "claimed", savedProductId: null, action: "NEW_PRODUCT", expiresAt: iso(deadline), claimed: true });
const closed = (endedAfterPairing?: boolean): PhoneSessionState => ({
  state: "closed", savedProductId: null, action: null, expiresAt: null, claimed: false,
  ...(endedAfterPairing ? { endedAfterPairing: true as const } : {}),
});
const saved: PhoneSessionState = { state: "saved", savedProductId: "p1", action: "NEW_PRODUCT", expiresAt: null, claimed: false };

describe("phone dialog model", () => {
  it("before pairing: the CODE's countdown; after pairing: the SESSION's, from main's moved deadline", () => {
    let m = initialPhoneDialogModel(iso(T0 + 10 * MIN));
    m = applyPhonePoll(m, 1, waiting(T0 + 10 * MIN));
    expect(phoneDialogView(m, T0)).toMatchObject({ kind: "live", countdownKey: "phone.expiresIn", mins: "10", secs: "00", progressKey: "phone.waiting" });
    m = applyPhonePoll(m, 2, claimed(T0 + 9 * MIN + 60 * MIN));
    expect(phoneDialogView(m, T0 + 9 * MIN)).toMatchObject({ kind: "live", countdownKey: "phone.sessionEndsIn", mins: "60", progressKey: "phone.claimed" });
    // Past the ORIGINAL ten minutes the paired session is still live.
    expect(phoneDialogView(m, T0 + 11 * MIN).kind).toBe("live");
  });

  it("an out-of-order (older) poll answer cannot move the dialog backwards", () => {
    let m = initialPhoneDialogModel(iso(T0 + 10 * MIN));
    m = applyPhonePoll(m, 2, closed(true));
    m = applyPhonePoll(m, 1, claimed(T0 + 60 * MIN)); // started earlier, answered later
    expect(phoneDialogView(m, T0)).toEqual({ kind: "ended", messageKey: "phone.sessionExpired" });
  });

  it("paired and ended between two polls → «the phone session ended», not «the code expired»", () => {
    let m = initialPhoneDialogModel(iso(T0 + 10 * MIN));
    m = applyPhonePoll(m, 1, waiting(T0 + 10 * MIN));
    m = applyPhonePoll(m, 2, closed(true));
    expect(phoneDialogView(m, T0 + MIN)).toEqual({ kind: "ended", messageKey: "phone.sessionExpired" });
  });

  it("CONTROL: a code nobody scanned → «the code expired»", () => {
    let m = initialPhoneDialogModel(iso(T0 + 10 * MIN));
    m = applyPhonePoll(m, 1, closed());
    expect(phoneDialogView(m, T0 + MIN)).toEqual({ kind: "ended", messageKey: "phone.expired" });
    // And reaching the deadline locally ends it too, with no poll at all.
    const fresh = initialPhoneDialogModel(iso(T0 + 10 * MIN));
    expect(phoneDialogView(fresh, T0 + 10 * MIN)).toEqual({ kind: "ended", messageKey: "phone.expired" });
  });

  it("a save is latched: the following `closed` poll does not undo it", () => {
    let m = initialPhoneDialogModel(iso(T0 + 10 * MIN));
    m = applyPhonePoll(m, 1, claimed(T0 + 60 * MIN));
    m = applyPhonePoll(m, 2, saved);
    m = applyPhonePoll(m, 3, closed(true));
    expect(phoneDialogView(m, T0 + 120 * MIN)).toEqual({ kind: "saved" });
    expect(m.savedProductId).toBe("p1");
  });

  it("seconds are zero-padded and never negative", () => {
    const m = initialPhoneDialogModel(iso(T0 + 65_000));
    expect(phoneDialogView(m, T0)).toMatchObject({ mins: "1", secs: "05" });
    expect(phoneDialogView(m, T0 + 70_000).kind).toBe("ended");
  });
});

describe("r3 (A3) · an unknown save outcome on the desktop dialog", () => {
  it("is latched and outranks «ended»: the owner is told to check the list", () => {
    let m = initialPhoneDialogModel(iso(T0 + 10 * MIN));
    m = applyPhonePoll(m, 1, claimed(T0 + 60 * MIN));
    m = applyPhonePoll(m, 2, { ...closed(true), saveUncertain: true });
    m = applyPhonePoll(m, 3, closed(true));
    expect(phoneDialogView(m, T0 + MIN)).toEqual({ kind: "ended", messageKey: "phone.saveUncertain" });
  });
});
