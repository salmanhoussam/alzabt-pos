/**
 * HW-01 R3 — HW-IR-03 (independent review 2026-12-16 R1).
 * A bare number this module cannot type must never be dropped silently: it is kept as
 * `uninterpreted` evidence and forbids `compatible`. The fix is structural (any untyped number
 * abstains), not a longer vocabulary list — none of the cases below adds a unit word.
 */
import { describe, expect, it } from "vitest";
import {
  compareHardware, compareHardwareSpecifications, observeHardware, observeHardwareSpecifications,
} from "../../src/domain/industryHardware";

const rel = (a: string, b: string) => compareHardware(observeHardware(a), observeHardware(b));
const legacy = (a: string, b: string) =>
  compareHardwareSpecifications(observeHardwareSpecifications(a), observeHardwareSpecifications(b));

describe("HW-IR-03 — the three reproduced pairs, both APIs", () => {
  it.each([
    ["breaking capacity", "breaker 10 A 30 kA", "breaker 10 A 50 kA"],
    ["poles", "breaker 10 A 2 pole", "breaker 10 A 4 pole"],
    ["bolt length", "bolt M8 20", "bolt M8 30"],
  ])("%s: %s vs %s is never compatible", (_name, a, b) => {
    expect(rel(a, b)).toBe("insufficient");
    expect(legacy(a, b)).toBe("insufficient");
  });

  it("records the untyped number verbatim, with the word after it, and never types it", () => {
    const o = observeHardware("breaker 10 A 30 kA");
    expect(o.uninterpreted).toEqual(["30 ka"]);
    expect(o.unresolved).toEqual([]);
    expect(o.incomplete).toBe(true);
    expect(Object.keys(o.values)).toEqual(["current"]); // 30 kA is NOT read as a current
    expect(observeHardware("breaker 10 A 2 pole").uninterpreted).toEqual(["2 pole"]);
    expect(observeHardware("bolt M8 20").uninterpreted).toEqual(["20"]);
  });
});

describe("abstention generalises — no vocabulary is consulted", () => {
  it.each([
    ["unknown unit word", "contactor 25 A 3 NO", "contactor 25 A 1 NO"],
    ["Arabic unknown word", "قاطع 16 أمبير 3 قطب", "قاطع 16 أمبير 1 قطب"],
    ["Arabic-Indic count", "قاطع ١٦ أمبير ٢ قطب", "قاطع ١٦ أمبير ٤ قطب"],
    ["number before a typed value", "bolt 20 M8", "bolt 30 M8"],
    ["number at the end", "cable 10 A 100", "cable 10 A 50"],
    ["one side only", "breaker 10 A 6 kA", "breaker 10 A"],
  ])("%s: %s vs %s → insufficient", (_name, a, b) => {
    expect(rel(a, b)).toBe("insufficient");
    expect(legacy(a, b)).toBe("insufficient");
  });
});

describe("plain counts — abstain, even when identical (compatibility cannot be established)", () => {
  it("identical text with a count is insufficient, not compatible", () => {
    expect(rel("bolt M8 pack 50", "bolt M8 pack 50")).toBe("insufficient");
    expect(rel("bolt M8 50", "bolt M8 50")).toBe("insufficient");
  });
  it("a count never hides a real typed conflict", () => {
    expect(rel("breaker 10 A 30 kA", "breaker 16 A 30 kA")).toBe("conflict");
    expect(rel("bolt M8 50", "bolt M10 50")).toBe("conflict");
  });
  it("text with no untyped number is unchanged from R2", () => {
    expect(rel("breaker 10 A", "breaker 10 A")).toBe("compatible");
    expect(rel("breaker 220 V 10 A", "breaker 220 V 10 A")).toBe("compatible");
    expect(observeHardware("breaker 10 A").uninterpreted).toEqual([]);
  });
});

describe("explicit dimensions — the integer second factor of MxN is not guessed as pitch", () => {
  it("M8x20 vs M8x30 abstains instead of reporting a pitch conflict", () => {
    const o = observeHardware("bolt M8x20");
    expect(o.values.pitch).toBeUndefined();
    expect(o.values.thread).toMatchObject({ numerator: 8n, denominator: 1n });
    expect(o.uninterpreted).toEqual(["x20"]);
    expect(rel("bolt M8x20", "bolt M8x30")).toBe("insufficient");
    expect(rel("bolt M8x20", "bolt M8x1.25")).toBe("insufficient"); // R2 said "conflict" (pitch 20 vs 1.25)
  });
  it("a fractional second factor is still pitch (R2 cases preserved)", () => {
    expect(rel("bolt M10x1.25", "bolt M10x1.5")).toBe("conflict");
    expect(rel("bolt M10x1.25", "bolt M10x1,25")).toBe("compatible");
  });
  it("a different thread still conflicts through an ambiguous factor", () => {
    expect(rel("bolt M8x20", "bolt M10x20")).toBe("conflict");
  });
});

describe("the six R2 probe cases keep their decisions", () => {
  it.each([
    ["breaker 2.5A", "breaker 5A", "conflict"],
    ["breaker 2,5 A", "breaker 5A", "conflict"],
    ["breaker ٢٫٥ A", "breaker 5A", "conflict"],
    ["bolt M8.5", "bolt M8", "conflict"],
    ["bearing 6204-2RS1", "bearing 6204-2RS2", "conflict"],
    ["breaker 010A", "breaker 10A", "compatible"],
  ])("%s vs %s → %s", (a, b, expected) => {
    expect(rel(a, b)).toBe(expected);
  });
});
