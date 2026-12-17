import { describe, expect, it } from "vitest";
import { compareHardwareSpecifications, HARDWARE_PACK, lookupHardwareTerm, type HardwareSpecification } from "../../src/domain/industryHardware";

describe("development hardware vocabulary", () => {
  it("retrieves only exact normalized terms with stable provenance", () => {
    expect(lookupHardwareTerm("  BOULON  ").map((e) => e.id)).toEqual(["bolt"]);
    expect(lookupHardwareTerm("رمان").map((e) => e.id)).toEqual(["bearing"]);
    expect(lookupHardwareTerm("bolt M8")).toEqual([]);
    expect(lookupHardwareTerm("")).toEqual([]);
    expect(HARDWARE_PACK.reviewStatus).toBe("unreviewed");
  });
  it.each<[HardwareSpecification, HardwareSpecification]>([
    [{ thread: { value: "8", unit: "mm" } }, { thread: { value: "10", unit: "mm" } }],
    [{ code: { value: "6204", unit: "code" } }, { code: { value: "6205", unit: "code" } }],
    [{ current: { value: "16", unit: "A" } }, { current: { value: "32", unit: "A" } }],
    [{ package: { value: "piece", unit: "kind" } }, { package: { value: "carton", unit: "kind" } }],
  ])("retains different exact specifications", (left, right) => {
    expect(compareHardwareSpecifications(left, right)).toBe("conflict");
  });
  it("does not turn absent specifications or matching fields into product identity", () => {
    const m8 = { thread: { value: "8", unit: "mm" } };
    expect(compareHardwareSpecifications({}, m8)).toBe("insufficient");
    expect(compareHardwareSpecifications({ length: { value: "12", unit: "mm" } }, { length: { value: "1/2", unit: "inch" } })).toBe("insufficient");
    expect(compareHardwareSpecifications(m8, { ...m8, standard: { value: "DIN 933", unit: "code" } })).toBe("insufficient");
    expect(compareHardwareSpecifications(m8, m8)).toBe("compatible");
  });
});
