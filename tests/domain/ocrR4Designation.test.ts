/**
 * OCR R4 — region designation controls (G-14, G-15, G-16, G-17 domain part).
 * The paired fixtures are the R3 PAIRED-AMBIGUITY inputs: identical observations, two truths.
 * False proposals and omitted valid items are scored SEPARATELY for every case.
 */
import { describe, expect, it } from "vitest";
import { engineStructure, positionedLines, type PositionedLine, type PositionedWord } from "../../src/domain/ocrLayout";
import { reconstructDesignatedItems, reconstructPartialItems } from "../../src/domain/ocrPartialReview";
import { decideReread, displayRectToSource, sourceRectToDisplay, type TableDesignation, uprightSize, validateDesignation, type ViewTransform } from "../../src/domain/ocrRegion";

const IMAGE = { width: 1000, height: 1400 };
const SHA = "a".repeat(64);
const row = (texts: [string, string, string], y: number, x = 0): PositionedLine => {
  const wordBoxes: PositionedWord[] = texts.map((text, i) => ({ text, x0: x + [0, 110, 200][i]!, x1: x + [70, 140, 240][i]!, y0: y - 8, y1: y + 8 }));
  return { text: texts.join(" "), x0: x, x1: x + 245, y, h: 16, source: "original", kind: "engine", wordBoxes };
};
const header = (y: number) => row(["Description", "Qty", "Price"], y);
const designation = (y0: number, y1: number, extra: Partial<TableDesignation> = {}): TableDesignation =>
  ({ id: "designation-0001", imageSha256: SHA, region: { x0: 0, y0, x1: 260, y1 }, origin: "human", ...extra });
function score(names: string[], truth: string[]) {
  return { falseProposals: names.filter((n) => !truth.includes(n)), omissions: truth.filter((n) => !names.includes(n)) };
}
const names = (items: readonly { description: { values: readonly string[] } }[]) => items.map((i) => i.description.values[0]!);

// Pair A: `Repair 5 50` is either an item or a headerless second table.
const pairA = [header(20), row(["Bolt", "2", "3"], 60), row(["Repair", "5", "50"], 160)];
// Pair B: `Cable unknown 4` is either a malformed item (then Nut is an item) or an unknown region.
const pairB = [header(20), row(["Bolt", "2", "3"], 60), row(["Cable", "unknown", "4"], 100), row(["Nut", "2", "3"], 140)];

describe("G-14 — designation resolves the previously underdetermined pairs", () => {
  it.each([
    ["pair A, truth: Repair is another table", pairA, [0, 120], ["Bolt"]],
    ["pair A, truth: Repair is an item", pairA, [0, 200], ["Bolt", "Repair"]],
    ["pair B, truth: malformed item, Nut valid", pairB, [0, 200], ["Bolt", "Cable", "Nut"]],
    ["pair B, truth: Cable starts another region", pairB, [0, 80], ["Bolt"]],
  ] as const)("%s → 0 false proposals, 0 omissions", (_n, lines, [y0, y1], truth) => {
    const r = reconstructDesignatedItems(lines, designation(y0, y1), IMAGE);
    expect(r.status).toBe("items");
    expect(score(names(r.items), [...truth])).toEqual({ falseProposals: [], omissions: [] });
  });

  it("the unassisted path is unchanged: one of the two truths is still wrong without designation", () => {
    expect(score(names(reconstructPartialItems(pairA)), ["Bolt"])).toEqual({ falseProposals: ["Repair"], omissions: [] });
    expect(score(names(reconstructPartialItems(pairB)), ["Bolt", "Cable", "Nut"])).toEqual({ falseProposals: [], omissions: ["Cable", "Nut"] });
  });
});

describe("G-15 — an unreadable cell is kept, never invented, and does not end a designated table", () => {
  it("Cable keeps quantity `unreadable` with its raw text; price observed; total unobserved", () => {
    const r = reconstructDesignatedItems(pairB, designation(0, 200), IMAGE);
    expect(r.items.find((i) => i.description.values[0] === "Cable")).toMatchObject({
      quantity: { state: "unreadable", values: ["unknown"] }, unitPrice: { state: "observed", values: ["4"] }, lineTotal: { state: "unobserved", values: [] },
    });
  });
  it("a metadata row inside the region is excluded, not a terminator", () => {
    const lines = [header(20), row(["Bolt", "2", "3"], 60), row(["Tax", "1", "1"], 100), row(["Nut", "2", "3"], 140)];
    const r = reconstructDesignatedItems(lines, designation(0, 200), IMAGE);
    expect(names(r.items)).toEqual(["Bolt", "Nut"]);
    expect(r.excluded.filter((e) => e.reason === "metadata")).toHaveLength(1);
  });
  it("three stacked headers (OCR-IR-02) no longer block a designated region with explicit columns", () => {
    const lines = [header(20), header(40), header(60), row(["Bolt", "2", "3"], 100)];
    const cols = [{ role: "description" as const, x0: 0, x1: 80 }, { role: "quantity" as const, x0: 100, x1: 150 }, { role: "price" as const, x0: 190, x1: 250 }];
    expect(reconstructDesignatedItems(lines, designation(0, 200), IMAGE).status).toBe("multiple-headers");
    const r = reconstructDesignatedItems(lines, designation(0, 200, { columns: cols }), IMAGE);
    expect(names(r.items)).toEqual(["Bolt"]);
    expect(r.excluded.filter((e) => e.reason === "heading")).toHaveLength(3);
  });
});

describe("region boundaries never mix tables or rewrite evidence", () => {
  it("lines outside are excluded; lines crossing the boundary are excluded whole", () => {
    const other = row(["Washer", "9", "9"], 60, 500); // a side-by-side table to the right
    const wide: PositionedLine = { ...row(["Bolt", "2", "3"], 100), x1: 700 };
    const r = reconstructDesignatedItems([header(20), row(["Bolt", "2", "3"], 60), other, wide], designation(0, 200), IMAGE);
    expect(names(r.items)).toEqual(["Bolt"]);
    expect(r.excluded.map((e) => e.reason).sort()).toEqual(["crosses-region", "heading", "outside-region"]);
  });
  it("no header and no columns → `no-header`, nothing proposed", () => {
    expect(reconstructDesignatedItems([row(["Bolt", "2", "3"], 60)], designation(0, 200), IMAGE)).toMatchObject({ status: "no-header", items: [] });
  });
  it("evidence ids are the raw observation ids", () => {
    const r = reconstructDesignatedItems(pairA, designation(0, 200), IMAGE);
    const unassisted = reconstructPartialItems(pairA);
    expect(r.items.map((i) => i.evidenceIds)).toEqual(unassisted.map((i) => i.evidenceIds));
  });
});

describe("designation validation (fail closed)", () => {
  it.each([
    ["short id", { id: "x" }, "bad-id"],
    ["bad sha", { imageSha256: "zz" }, "bad-image"],
    ["not human", { origin: "model" as never }, "bad-origin"],
    ["outside image", { region: { x0: 0, y0: 0, x1: 2000, y1: 100 } }, "bad-region"],
    ["tiny", { region: { x0: 0, y0: 0, x1: 4, y1: 4 } }, "bad-region"],
    ["NaN", { region: { x0: Number.NaN, y0: 0, x1: 100, y1: 100 } }, "bad-region"],
    ["2 columns", { columns: [{ role: "description" as const, x0: 0, x1: 10 }, { role: "price" as const, x0: 20, x1: 30 }] }, "bad-columns"],
    ["overlapping columns", { columns: [{ role: "description" as const, x0: 0, x1: 120 }, { role: "quantity" as const, x0: 100, x1: 150 }, { role: "price" as const, x0: 190, x1: 250 }] }, "bad-columns"],
  ] as const)("%s → %s", (_n, patch, problem) => {
    expect(validateDesignation({ ...designation(0, 200), ...patch } as TableDesignation, IMAGE)).toBe(problem);
    expect(reconstructDesignatedItems(pairA, { ...designation(0, 200), ...patch } as TableDesignation, IMAGE).status).toBe("invalid");
  });
});

describe("G-17 — display ↔ original-image mapping under rotation and EXIF", () => {
  const rect = { x0: 100, y0: 200, x1: 400, y1: 260 };
  for (const exifOrientation of [1, 2, 3, 4, 5, 6, 7, 8]) {
    for (const userTurns of [0, 1, 2, 3, -1, 5]) {
      it(`round trip: EXIF ${exifOrientation}, user turns ${userTurns}`, () => {
        const t: ViewTransform = { storedWidth: 1200, storedHeight: 900, exifOrientation, userTurns, scale: 0.37, panX: 13, panY: -7 };
        const up = uprightSize(t);
        const src = { x0: Math.min(rect.x0, up.width - 10), y0: Math.min(rect.y0, up.height - 70), x1: Math.min(rect.x1, up.width), y1: Math.min(rect.y1, up.height) };
        const back = displayRectToSource(sourceRectToDisplay(src, t), t);
        for (const k of ["x0", "y0", "x1", "y1"] as const) expect(back[k]).toBeCloseTo(src[k], 9);
      });
    }
  }
  it("a quarter turn maps a known corner exactly", () => {
    const t: ViewTransform = { storedWidth: 100, storedHeight: 50, exifOrientation: 1, userTurns: 1, scale: 1, panX: 0, panY: 0 };
    // Upright 100×50 turned clockwise becomes 50×100: the upright top-left corner shows at display top-right.
    expect(sourceRectToDisplay({ x0: 0, y0: 0, x1: 10, y1: 10 }, t)).toEqual({ x0: 40, y0: 0, x1: 50, y1: 10 });
  });
  it("EXIF 6 swaps the upright size; zoom and pan never reach the source rectangle", () => {
    const t: ViewTransform = { storedWidth: 4000, storedHeight: 3000, exifOrientation: 6, userTurns: 0, scale: 2, panX: 50, panY: 80 };
    expect(uprightSize(t)).toEqual({ width: 3000, height: 4000 });
    expect(displayRectToSource({ x0: 50, y0: 80, x1: 250, y1: 280 }, t)).toEqual({ x0: 0, y0: 0, x1: 100, y1: 100 });
  });
});

describe("G-17 — stale reread results are refused", () => {
  const current = { designation: designation(0, 200), imageSha256: SHA };
  it.each([
    ["matching", { designationId: "designation-0001", imageSha256: SHA, recipe: "r" }, { accept: true }],
    ["redrawn region", { designationId: "designation-0002", imageSha256: SHA, recipe: "r" }, { accept: false, reason: "other-designation" }],
    ["other photo", { designationId: "designation-0001", imageSha256: "b".repeat(64), recipe: "r" }, { accept: false, reason: "other-image" }],
  ] as const)("%s", (_n, result, decision) => {
    expect(decideReread(current, result)).toEqual(decision);
  });
  it("no current designation → refused", () => {
    expect(decideReread({ designation: null, imageSha256: SHA }, { designationId: "designation-0001", imageSha256: SHA, recipe: "r" })).toEqual({ accept: false, reason: "no-designation" });
  });
});

describe("G-16 — engine block/paragraph evidence is preserved beside the observations", () => {
  it("maps each engine line to its block, paragraph and line, without changing positionedLines", () => {
    const bbox = (y: number) => ({ x0: 0, y0: y, x1: 100, y1: y + 10 });
    const data = { blocks: [
      { paragraphs: [{ lines: [{ text: "A", bbox: bbox(0), words: [{ text: "A", bbox: bbox(0) }] }] }] },
      { paragraphs: [{ lines: [{ text: " ", bbox: bbox(20) }, { text: "B", bbox: bbox(40), words: [{ text: "B", bbox: bbox(40) }] }] },
                     { lines: [{ text: "C", bbox: bbox(60), words: [{ text: "C", bbox: bbox(60) }] }] }] },
    ] };
    const engine = positionedLines(data, "original").filter((l) => l.kind === "engine");
    expect(engine.map((l) => l.text)).toEqual(["A", "B", "C"]);
    expect(engineStructure(data)).toEqual([
      { index: 0, block: 0, paragraph: 0, line: 0 }, { index: 1, block: 1, paragraph: 0, line: 1 }, { index: 2, block: 1, paragraph: 1, line: 0 },
    ]);
    expect(Object.keys(engine[0]!).sort()).toEqual(["h", "kind", "source", "text", "wordBoxes", "x0", "x1", "y"]);
  });
});
