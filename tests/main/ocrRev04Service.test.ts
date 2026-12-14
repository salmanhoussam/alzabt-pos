import { expect, it } from "vitest";
import { readInvoicePhotoService } from "../../src/main/ipcHandlers";
import { makeHarness, tempDir } from "../helpers/harness";
import { partialHoldout } from "../fixtures/ocr/r3PartialHoldout";

it("preserves both duplicate raw observations and their indexes while returning one conflicted proposal", async () => {
  const t = tempDir(), h = makeHarness(t.dbPath);
  try {
    const input = [...partialHoldout, structuredClone(partialHoldout[1]!)];
    const r = await readInvoicePhotoService(h.service, { readInvoicePhoto: async () => ({ lines: input, ms: 1, preview: null, crop: () => null }) }, undefined);
    expect(r.status).toBe("read");
    if (r.status !== "read") throw new Error("not read");
    expect(r.observations).toEqual(input);
    expect(r.observationRefs).toHaveLength(input.length);
    expect(r.observationRefs[1]!.id).toEqual(r.observationRefs[5]!.id);
    expect(r.observationRefs[1]!.index).not.toEqual(r.observationRefs[5]!.index);
    expect(r.partialItems).toHaveLength(2);
    expect(r.partialItems[0]!.unitPrice).toEqual({ state: "conflicting", values: ["2.50", "2.75"] });
  } finally { h.db.close(); t.cleanup(); }
});
