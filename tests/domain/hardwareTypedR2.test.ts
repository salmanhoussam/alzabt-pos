/**
 * HW-01 R2 — typed specification controls (G-01, G-02, G-03).
 * Each pair names the finding it closes. "Safe" means: never `compatible` when the texts denote
 * different values; `insufficient` whenever the text does not establish the value exactly.
 */
import { describe, expect, it } from "vitest";
import {
  compareHardware, compareHardwareSpecifications, observeHardware, observeHardwareSpecifications,
  retrieveHardwareVocabulary, HARDWARE_PACK,
} from "../../src/domain/industryHardware";

const rel = (a: string, b: string) => compareHardware(observeHardware(a), observeHardware(b));

describe("G-01 — no fragment matching; typed quantities and identifiers", () => {
  it.each([
    ["HW-IR-01", "breaker 2.5 A", "breaker 5 A", "conflict"],
    ["HW-HU-01", "breaker 2,5 A", "breaker 5 A", "conflict"],
    ["HW-HU-01", "breaker ٢٫٥ A", "breaker 5 A", "conflict"],
    ["HW-IR-01", "bolt M8.5", "bolt M8", "conflict"],
    ["HW-IR-01", "bearing 6204-2RS1", "bearing 6204-2RS2", "conflict"],
    ["HW-IR-02", "cable 2200 W", "bearing 2200", "insufficient"],
    ["HW-IR-02", "breaker 010 A", "breaker 10 A", "compatible"],
    ["Arabic-Indic", "قاطع ١٦ أمبير", "breaker 16 A", "compatible"],
    ["Arabic unit word", "قاطع 16 أمبير", "قاطع 32 أمبير", "conflict"],
    ["attached unit", "breaker 2.5A", "breaker 2.5 A", "compatible"],
    ["pitch", "bolt M10x1.25", "bolt M10x1.5", "conflict"],
    ["pitch equal", "bolt M10x1.25", "bolt M10x1,25", "compatible"],
    ["kW exact", "motor 2.2 kW", "motor 2200 W", "compatible"],
    ["voltage", "breaker 220 V 10 A", "breaker 230 V 10 A", "conflict"],
  ])("%s: %s vs %s → %s", (_id, a, b, expected) => {
    expect(rel(a, b)).toBe(expected);
  });

  it("keeps full identifier tokens and never normalizes them numerically", () => {
    expect(observeHardware("bearing 6204-2RS1").values.code).toEqual({ kind: "identifier", scheme: "bearing", raw: "6204-2rs1" });
    expect(observeHardware("bearing 0620").values.code).toMatchObject({ raw: "0620" });
    expect(rel("bearing 0620", "bearing 620")).toBe("conflict"); // leading zero in a CODE is significant
  });

  it("a bare 4-digit number is a code only with bearing context, and never when a unit follows", () => {
    expect(observeHardware("cable 2200 W").values).toEqual({ power: expect.objectContaining({ kind: "quantity", dimension: "power" }) });
    expect(observeHardware("ABC-SYN 6204").values).toEqual({});
  });

  it("hyphenation-only differences are not evidence either way", () => {
    expect(rel("bearing 6204ZZ", "bearing 6204-ZZ")).toBe("insufficient");
    expect(rel("bearing 6204ZZ", "bearing 6204-2RS")).toBe("conflict");
  });
});

describe("G-02 — metres are not threads", () => {
  it("cable 5 m 10 A observes a size and a current, never a thread", () => {
    const o = observeHardware("cable 5 m 10 A");
    expect(o.values.thread).toBeUndefined();
    expect(o.values.current).toMatchObject({ dimension: "current", numerator: 10n, denominator: 1n });
    expect(o.values.size).toMatchObject({ dimension: "size", unit: "um" });
    expect(rel("cable 5 m 10 A", "cable 10 A")).toBe("insufficient");
  });
});

describe("abstention — unreadable or ambiguous tokens forbid `compatible`", () => {
  it.each([
    ["thousands-or-decimal comma", "cable 2,500 W", "cable 2500 W"],
    ["Arabic thousands separator", "cable ٢٬٥٠٠ W", "cable 2500 W"],
    ["fraction (not read in R2)", "pipe 1/2 inch 10 A", "pipe 2 inch 10 A"],
    ["double decimal", "breaker 2.5.1 A", "breaker 2.5 A"],
    ["unsupported unit", "cable 3x2.5 mm2 10 A", "cable 3x1.5 mm2 10 A"],
    ["repeated dimension", "bolt M8 M8", "bolt M8"],
    ["conflicting repeat", "bolt M8 M10", "bolt M8"],
    ["empty", "", "bolt M8"],
    ["overlong", "x".repeat(513), "bolt M8"],
  ])("%s", (_name, a, b) => {
    expect(rel(a, b)).not.toBe("compatible");
    expect(rel(a, b)).toBe("insufficient");
  });

  it("still reports a real conflict alongside an unresolved token", () => {
    expect(rel("breaker 1/2 inch 10 A", "breaker 1/2 inch 16 A")).toBe("conflict");
  });
});

describe("exact rational lengths and H19", () => {
  it("explicitly typed lengths compare exactly (R1 behaviour preserved)", () => {
    const L = (value: string, unit: string) => ({ length: { value, unit } });
    expect(compareHardwareSpecifications(L("25.4", "mm"), L("1", "inch"))).toBe("compatible");
    expect(compareHardwareSpecifications(L("25.400001", "mm"), L("1", "inch"))).toBe("conflict");
  });
  it("H19: a bare size never says which dimension it is — stays insufficient, even when equal", () => {
    expect(rel("5 mm cable", "5 inch cable")).toBe("insufficient");
    expect(rel("5 mm cable", "5 mm cable")).toBe("insufficient");
    expect(observeHardwareSpecifications("5 mm cable")).toEqual({ size: { value: "5000", unit: "um" } });
  });
});

describe("G-03 — packaging comes from the Core unit map, not a Hardware map", () => {
  it("the pack holds no packaging entries", () => {
    expect(HARDWARE_PACK.entries.some((e) => (e.category as string) === "packaging")).toBe(false);
  });
  it("packaging hits are Core-sourced and reviewed", () => {
    const hits = retrieveHardwareVocabulary("علبة برغي M8").filter((h) => h.category === "packaging");
    expect(hits).toEqual([expect.objectContaining({ id: "box", packId: "alzabt.core.invoiceUnits", reviewStatus: "core-reviewed" })]);
  });
  it("words the Core map deliberately does not know are not guessed", () => {
    expect(retrieveHardwareVocabulary("كيس كرتونة carton").filter((h) => h.category === "packaging")).toEqual([]);
  });
});
