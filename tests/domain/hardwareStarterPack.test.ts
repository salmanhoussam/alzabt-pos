import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { HARDWARE_PACK, retrieveHardwareVocabulary, observeHardwareSpecifications, compareHardwareSpecifications } from "../../src/domain/industryHardware";

describe("hardware starter pack: development controls", () => {
  it("returns bounded, attributed vocabulary hits, never a catalog identity", () => {
    const result = retrieveHardwareVocabulary("  رمان 6204  ");
    expect(result.map((hit) => hit.id)).toEqual(["bearing"]);
    expect(result[0]).toMatchObject({ packId: "alzabt.hardware", packVersion: HARDWARE_PACK.version, source: HARDWARE_PACK.source, reviewStatus: "unreviewed" });
    expect(retrieveHardwareVocabulary("x".repeat(513))).toEqual([]);
    expect(retrieveHardwareVocabulary("bolted")).toEqual([]);
  });
  it("retains exact codes, suffixes, current, voltage and Arabic-Indic thread values", () => {
    expect(observeHardwareSpecifications("bolt M٨")).toEqual({ thread: { value: "8", unit: "mm" } });
    expect(compareHardwareSpecifications(observeHardwareSpecifications("bearing 6204-2RS"), observeHardwareSpecifications("bearing 6204-ZZ"))).toBe("conflict");
    expect(compareHardwareSpecifications(observeHardwareSpecifications("breaker 220 V 10 A"), observeHardwareSpecifications("breaker 220 V 16 A"))).toBe("conflict");
    expect(compareHardwareSpecifications({ size: { value: "", unit: "mm" } }, { size: { value: "", unit: "mm" } })).toBe("insufficient");
    expect(observeHardwareSpecifications("bolt M8 M10 220 V")).toEqual({});
  });
  it("compares explicitly typed decimal lengths with exact millimetre/inch arithmetic", () => {
    const length = (value: string, unit: string) => ({ length: { value, unit } });
    expect(compareHardwareSpecifications(length("5", "mm"), length("5", "inch"))).toBe("conflict");
    expect(compareHardwareSpecifications(length("25.4", "mm"), length("1", "inch"))).toBe("compatible");
    expect(compareHardwareSpecifications(length("25.400001", "mm"), length("1", "inch"))).toBe("conflict");
    expect(compareHardwareSpecifications(length("-5", "mm"), length("5", "inch"))).toBe("insufficient");
    expect(compareHardwareSpecifications(length("0", "mm"), length("0", "mm"))).toBe("insufficient");
    expect(compareHardwareSpecifications(length("1/2", "inch"), length("5", "mm"))).toBe("insufficient");
    expect(compareHardwareSpecifications(length("5", "cm"), length("5", "inch"))).toBe("insufficient");
    // H19 lacks an explicit dimension: 5 mm could be diameter and 5 inch length.
    expect(compareHardwareSpecifications(observeHardwareSpecifications("5 mm cable"), observeHardwareSpecifications("5 inch cable"))).toBe("insufficient");
  });
  it("measures all 24 original development pairs without claiming product identity", () => {
    const lines = readFileSync("tests/fixtures/hardware/development-24.csv", "utf8").trim().split(/\r?\n/).slice(1);
    expect(lines).toHaveLength(24);
    let expectedConflicts = 0, detectedConflicts = 0, falseConflicts = 0, bothVocabulary = 0;
    for (const line of lines) {
      const [id, left, right, label] = line.split(",");
      if (!id || !left || !right || !label) throw new Error("Invalid development corpus row");
      const l = retrieveHardwareVocabulary(left), r = retrieveHardwareVocabulary(right);
      if (l.length && r.length) bothVocabulary++;
      const lc = [...new Set(l.filter((x) => x.category !== "packaging").map((x) => x.id))];
      const rc = [...new Set(r.filter((x) => x.category !== "packaging").map((x) => x.id))];
      const categoryConflict = lc.length === 1 && rc.length === 1 && lc[0] !== rc[0];
      const specConflict = compareHardwareSpecifications(observeHardwareSpecifications(left), observeHardwareSpecifications(right)) === "conflict";
      const conflict = categoryConflict || specConflict;
      if (label === "incompatible") { expectedConflicts++; if (conflict) detectedConflicts++; }
      else if (conflict) falseConflicts++;
      console.log(`${id}: expected=${label}; vocabulary=${l.map(x => x.id).join("|") || "none"}/${r.map(x => x.id).join("|") || "none"}; conflict=${conflict}`);
    }
    console.log(`SUMMARY rows=${lines.length} bothVocabulary=${bothVocabulary} expectedConflicts=${expectedConflicts} detectedConflicts=${detectedConflicts} missedConflicts=${expectedConflicts-detectedConflicts} falseConflicts=${falseConflicts}`);
    expect(falseConflicts).toBe(0);
  });
});
