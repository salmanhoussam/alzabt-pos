import { type TableDesignation, validateDesignation } from "./ocrRegion";
import type { PositionedLine } from "./ocrLayout";

export type CellState = "observed" | "unobserved" | "unreadable" | "conflicting" | "ambiguous" | "missing";
export interface PartialCell { readonly state: CellState; readonly values: readonly string[] }
export interface PartialItem {
  readonly description: PartialCell;
  readonly quantity: PartialCell;
  readonly unitPrice: PartialCell;
  readonly lineTotal: PartialCell;
  readonly evidenceIds: readonly string[];
}
/** Deterministic evidence link, not a security hash or a permanent cross-invoice identity. */
function canonical(line: PositionedLine): string {
  return JSON.stringify([line.text, line.x0, line.x1, line.y, line.h, line.source, line.kind,
    (line.wordBoxes ?? []).map((w) => [w.text, w.x0, w.y0, w.x1, w.y1])]);
}
export function observationId(line: PositionedLine): string {
  const text = canonical(line);
  let a = 0xcbf29ce484222325n, b = 0x84222325cbf29ce4n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < text.length; i++) {
    const n = BigInt(text.charCodeAt(i));
    a = ((a ^ n) * 0x100000001b3n) & mask;
    b = ((b ^ n) * 0x100000001b3n) & mask;
  }
  return `obs-${a.toString(16).padStart(16, "0")}${b.toString(16).padStart(16, "0")}`;
}

const middle = (w: { readonly x0: number; readonly x1: number }) => (w.x0 + w.x1) / 2;
const normalize = (s: string) => s.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
  .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))).replace(/٫/g, ".");
const numeric = (s: string) => /^\d+(?:[.,]\d{1,3})?$/.test(normalize(s));
const intersects = (a: PositionedLine, b: PositionedLine) => Math.min(a.x1, b.x1) > Math.max(a.x0, b.x0);
const metadata = (s: string) => /^(?:(?:total|subtotal|tax|date|invoice|supplier)\b|(?:المجموع|الاجمالي|الإجمالي|الضريبة|التاريخ|الفاتورة|المورد)(?=$|[\s:：]))/i.test(s.trim());
const metadataLine = (line: PositionedLine) => metadata(line.text) || (line.wordBoxes ?? []).some((w) => metadata(w.text));

type ColumnRole = "description" | "quantity" | "price";
interface HeaderColumn { readonly role: ColumnRole; readonly x0: number; readonly x1: number }
interface Header { readonly line: PositionedLine; readonly columns: readonly HeaderColumn[] }
const headerText = (s: string) => s.replace(/[\u200e\u200f\u202a-\u202e\u064b-\u065f\u0640]/g, "").trim().toLowerCase();
const validGeometry = (line: PositionedLine) => [line.x0, line.x1, line.y, line.h].every(Number.isFinite) && line.x1 > line.x0 && line.h > 0 &&
  (line.wordBoxes ?? []).every((w) => [w.x0, w.x1, w.y0, w.y1].every(Number.isFinite) && w.x1 > w.x0 && w.y1 > w.y0 && w.x0 >= line.x0 && w.x1 <= line.x1);
function readHeader(line: PositionedLine): Header | null {
  if (!validGeometry(line) || line.source !== "original" || line.kind !== "engine" || !line.wordBoxes || line.wordBoxes.length < 3 || line.wordBoxes.length > 4) return null;
  const words = [...line.wordBoxes].sort((a, b) => a.x0 - b.x0);
  const parts: Array<{ text: string; x0: number; x1: number }> = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!, next = words[i + 1];
    const a = headerText(w.text), b = next ? headerText(next.text) : "";
    const pair = `${a} ${b}`;
    if (next && next.x0 >= w.x1 && next.x0 - w.x1 <= 30 && ["unit price", "price unit", "سعر الوحدة", "الوحدة سعر", "السعر الوحدة", "الوحدة السعر"].includes(pair)) {
      parts.push({ text: "price", x0: w.x0, x1: next.x1 }); i++;
    } else parts.push({ text: a, x0: w.x0, x1: w.x1 });
  }
  if (parts.length !== 3) return null;
  const role = (s: string): ColumnRole | null => {
    if (["description", "item", "الصنف", "الوصف", "البيان"].includes(s)) return "description";
    if (["qty", "quantity", "الكمية", "كمية"].includes(s)) return "quantity";
    if (["price", "السعر", "سعر"].includes(s)) return "price";
    return null;
  };
  const columns = parts.map((p) => ({ ...p, role: role(p.text) }));
  if (columns.some((c) => c.role === null || !Number.isFinite(c.x0) || !Number.isFinite(c.x1) || c.x1 <= c.x0) ||
      new Set(columns.map((c) => c.role)).size !== 3 || columns.some((c, i) => i > 0 && c.x0 < columns[i - 1]!.x1)) return null;
  return { line, columns: columns as HeaderColumn[] };
}

const cell = (values: string[], numericCell: boolean, ambiguous: string[] = []): PartialCell => {
  const unique = [...new Set([...values, ...ambiguous].filter(Boolean))].sort();
  if (ambiguous.length) return { state: "ambiguous", values: unique };
  if (!unique.length) return { state: "unobserved", values: [] };
  if (unique.length > 1) return { state: "conflicting", values: unique };
  return { state: numericCell && !numeric(unique[0]!) ? "unreadable" : "observed", values: unique };
};
type Proposal = { y: number; x: number; key: string; item: PartialItem };
type ColumnWords = (line: PositionedLine, role: ColumnRole) => Array<{ readonly text: string; readonly x0: number; readonly x1: number }>;

/**
 * Shared row builder for ONE table: column assignment, alternative-reading grouping and cell states.
 * `endOf` decides where the table stops; `skipMetadata` drops metadata-looking rows instead of
 * letting them end the table (used only when a human designated the region).
 */
function proposeRows(uniqueLines: readonly PositionedLine[], c: readonly HeaderColumn[], startY: number,
  inside: (line: PositionedLine) => boolean, endOf: (after: PositionedLine[], columns: ColumnWords) => number, skipMetadata: boolean): Proposal[] {
  const proposals: Proposal[] = [];
  const firstBoundary = (middle(c[0]!) + middle(c[1]!)) / 2, secondBoundary = (middle(c[1]!) + middle(c[2]!)) / 2;
  const roles = (w: { readonly x0: number; readonly x1: number }) => c.filter((_, i) =>
    w.x1 > (i === 0 ? -Infinity : i === 1 ? firstBoundary : secondBoundary) &&
    w.x0 < (i === 0 ? firstBoundary : i === 1 ? secondBoundary : Infinity)).map((column) => column.role);
  const columns: ColumnWords = (line, role) => [...(line.wordBoxes ?? [])]
    .filter((w) => { const r = roles(w); return r.length === 1 && r[0] === role; })
    .sort((a, b) => a.x0 - b.x0);
  const uncertain = (line: PositionedLine, role: ColumnRole) => (line.wordBoxes ?? [])
    .filter((w) => { const r = roles(w); return r.length > 1 && r.includes(role); }).map((w) => w.text.trim()).filter(Boolean);
  const after = uniqueLines.filter((l) => inside(l) && l.source === "original" && l.kind === "engine" && l.y > startY && !(skipMetadata && metadataLine(l)));
  const end = endOf(after, columns);
  const anchors = after.filter((l) => l.y < end && l.wordBoxes?.length && /[A-Za-z\u0600-\u06ff]/.test(columns(l, "description").map((w) => w.text).join(" ")) && (columns(l, "quantity").length || columns(l, "price").length || uncertain(l, "quantity").length || uncertain(l, "price").length));
  const groups = new Map<string, PositionedLine[]>();
  for (const anchor of anchors) {
    // Same source and exact complete word geometry can be alternative readings; text never defines identity.
    const boxes = (anchor.wordBoxes ?? []).map((w) => [w.x0, w.y0, w.x1, w.y1].join(",")).sort();
    const key = JSON.stringify([anchor.x0, anchor.x1, anchor.y, anchor.h, boxes]);
    const members = groups.get(key) ?? []; members.push(anchor); groups.set(key, members);
  }
  for (const [key, originalReadings] of groups) {
    const anchor = originalReadings[0]!;
    const match = uniqueLines.filter((l) => inside(l) && l !== anchor && l.source !== "original" && l.kind === "engine" && l.wordBoxes?.length &&
      Math.abs(l.y - anchor.y) <= Math.max(6, Math.min(anchor.h, l.h) * 0.6) && intersects(anchor, l) &&
      l.x1 - l.x0 <= (anchor.x1 - anchor.x0) * 2 &&
      [...groups.values()].filter((members) => { const a = members[0]!; return Math.abs(l.y - a.y) <= Math.max(6, Math.min(a.h, l.h) * 0.6) && intersects(a, l); }).length === 1);
    const readings = [...originalReadings, ...match];
    const take = (role: ColumnRole, useDigits: boolean) => readings.filter((l) => useDigits || l.source !== "digits").map((l) => {
      const words = columns(l, role);
      if (role === "description" && words.some((w) => /[\u0600-\u06ff]/.test(w.text))) words.reverse();
      return words.map((w) => w.text.trim()).filter(Boolean).join(" ");
    }).filter(Boolean);
    const uncertainFrom = (role: ColumnRole, useDigits: boolean) => readings.filter((l) => useDigits || l.source !== "digits").flatMap((l) => uncertain(l, role));
    proposals.push({ y: anchor.y, x: anchor.x0, key, item: { description: cell(take("description", false), false, uncertainFrom("description", false)), quantity: cell(take("quantity", true), true, uncertainFrom("quantity", true)), unitPrice: cell(take("price", true), true, uncertainFrom("price", true)),
      lineTotal: { state: "unobserved", values: [] }, evidenceIds: [...new Set(readings.map(observationId))].sort() } });
  }
  return proposals;
}

/**
 * A narrow, header-bound proposal, separate from arithmetic rows. No visual blankness is inferred.
 * Unrecognized layouts remain raw evidence. Values are the engine's text, not validated money.
 */
export function reconstructPartialItems(lines: readonly PositionedLine[]): PartialItem[] {
  const identities = new Map<string, string>();
  const uniqueLines: PositionedLine[] = [];
  for (const line of lines) {
    const id = observationId(line), key = canonical(line), old = identities.get(id);
    if (old !== undefined && old !== key) return []; // never link two different observations on a collision
    // Exact duplicate evidence is one matching anchor; the caller retains every raw observation.
    if (old === undefined) uniqueLines.push(line);
    identities.set(id, key);
  }
  const headers = uniqueLines.map(readHeader).filter((h): h is Header => h !== null).sort((a, b) => a.line.x0 - b.line.x0);
  // Exactly two independent layouts are admitted only with a clear horizontal
  // separation or with vertically ordered, horizontally overlapping headers.
  // More complicated layouts stay unresolved instead of sharing column roles.
  if (headers.length === 0 || headers.length > 2) return [];
  let split: number | undefined;
  let lowerHeader: Header | undefined;
  if (headers.length === 2) {
    const [a, b] = headers as [Header, Header];
    const tolerance = Math.max(6, Math.min(a.line.h, b.line.h) * 0.6);
    if (Math.abs(a.line.y - b.line.y) <= tolerance && a.line.x1 < b.line.x0) {
      split = (a.line.x1 + b.line.x0) / 2;
    } else if (intersects(a.line, b.line) && Math.abs(a.line.y - b.line.y) > Math.max(a.line.h, b.line.h)) {
      lowerHeader = a.line.y > b.line.y ? a : b;
    } else return [];
  }
  const proposals: Proposal[] = [];
  headers.forEach((header, region) => {
    const inside = (line: PositionedLine) => validGeometry(line) && (split === undefined || (region === 0 ? line.x1 <= split : line.x0 >= split));
    proposals.push(...proposeRows(uniqueLines, header.columns, header.line.y + header.line.h / 2, inside, (after, columns) => {
      // A later row with alphabetic text in a numeric column can be a new, unknown
      // header. Its following rows have no independently established semantics.
      // Stop the region rather than applying the earlier header to them. This is
      // deliberately conservative: unreadable alphabetic cells also stop it.
      const uncertainBoundary = (l: PositionedLine) => ["quantity", "price"].some((role) =>
        columns(l, role as ColumnRole).some((w) => /\p{L}/u.test(w.text)));
      return Math.min(lowerHeader && header !== lowerHeader ? lowerHeader.line.y : Infinity, ...after.filter((l) => metadataLine(l) || uncertainBoundary(l)).map((l) => l.y));
    }, false));
  });
  return proposals.sort((a, b) => a.y - b.y || a.x - b.x || a.key.localeCompare(b.key)).map((p) => p.item);
}

/** Classification is provisional: uncertain text is not an item and does not imply an item count. */
export function classifyReviewEvidence(lines: readonly PositionedLine[], items = reconstructPartialItems(lines)) {
  const itemIds = new Set(items.flatMap((item) => item.evidenceIds));
  return lines.map((line) => {
    const id = observationId(line);
    const text = line.text.trim();
    const category: "heading" | "metadata" | "item-like" | "uncertain" =
      (readHeader(line) !== null || /^description\s+(?:qty|quantity)\s+price\s*$/i.test(text)) ? "heading" :
      metadataLine(line) ? "metadata" : itemIds.has(id) ? "item-like" : "uncertain";
    return { id, category };
  }).sort((a, b) => a.id.localeCompare(b.id) || a.category.localeCompare(b.category));
}

// ── OCR R4: reconstruction inside a human-designated table region (G-14/G-15) ───────────────────

export interface DesignatedReconstruction {
  readonly designationId: string;
  readonly imageSha256: string;
  readonly status: "items" | "no-header" | "multiple-headers" | "invalid";
  readonly items: readonly PartialItem[];
  /** Raw observations deliberately not read as rows, with why. They stay available for review. */
  readonly excluded: ReadonlyArray<{ readonly id: string; readonly reason: "outside-region" | "crosses-region" | "heading" | "metadata" }>;
}

/**
 * Rows of ONE table whose extent a person designated. Inside the region there are no
 * region-termination heuristics: the person already said where the table ends. A non-numeric token
 * in a numeric column is therefore an UNREADABLE CELL of that row, not the start of an unknown table
 * (OCR-HU-02). Metadata-looking rows inside the region are excluded, not terminators. Lines that
 * cross the region boundary are excluded whole (never clipped), so every evidence id stays the id
 * of a raw observation. Nothing here invents a value: cell states are the R3 states.
 */
export function reconstructDesignatedItems(lines: readonly PositionedLine[], designation: TableDesignation, image: { readonly width: number; readonly height: number }): DesignatedReconstruction {
  const base = { designationId: typeof designation?.id === "string" ? designation.id : "", imageSha256: typeof designation?.imageSha256 === "string" ? designation.imageSha256 : "" };
  if (validateDesignation(designation, image) !== null) return { ...base, status: "invalid", items: [], excluded: [] };
  const identities = new Map<string, string>();
  const uniqueLines: PositionedLine[] = [];
  for (const line of lines) {
    const id = observationId(line), key = canonical(line), old = identities.get(id);
    if (old !== undefined && old !== key) return { ...base, status: "invalid", items: [], excluded: [] };
    if (old === undefined) uniqueLines.push(line);
    identities.set(id, key);
  }
  const r = designation.region;
  const excluded: Array<{ id: string; reason: "outside-region" | "crosses-region" | "heading" | "metadata" }> = [];
  const insideRegion = new Set<PositionedLine>();
  for (const line of uniqueLines) {
    if (!validGeometry(line) || line.y < r.y0 || line.y > r.y1 || line.x1 <= r.x0 || line.x0 >= r.x1) { excluded.push({ id: observationId(line), reason: "outside-region" }); continue; }
    if (line.x0 < r.x0 || line.x1 > r.x1) { excluded.push({ id: observationId(line), reason: "crosses-region" }); continue; }
    insideRegion.add(line);
  }
  let columns: readonly HeaderColumn[];
  let startY = r.y0 - 1;
  const headers = [...insideRegion].filter((l) => l.source === "original" && l.kind === "engine").map(readHeader).filter((h): h is Header => h !== null);
  for (const h of headers) excluded.push({ id: observationId(h.line), reason: "heading" });
  if (designation.columns) {
    columns = designation.columns.map((c) => ({ role: c.role, x0: c.x0, x1: c.x1 }));
  } else {
    if (headers.length === 0) return { ...base, status: "no-header", items: [], excluded: dedupe(excluded) };
    if (headers.length > 1) return { ...base, status: "multiple-headers", items: [], excluded: dedupe(excluded) };
    columns = headers[0]!.columns;
    startY = headers[0]!.line.y + headers[0]!.line.h / 2;
  }
  const headingLines = new Set(headers.map((h) => h.line));
  for (const l of insideRegion) if (!headingLines.has(l) && l.source === "original" && l.kind === "engine" && metadataLine(l)) excluded.push({ id: observationId(l), reason: "metadata" });
  const inside = (l: PositionedLine) => insideRegion.has(l) && !headingLines.has(l);
  const proposals = proposeRows(uniqueLines, columns, startY, inside, () => Infinity, true);
  return {
    ...base,
    status: "items",
    items: proposals.sort((a, b) => a.y - b.y || a.x - b.x || a.key.localeCompare(b.key)).map((p) => p.item),
    excluded: dedupe(excluded),
  };
}
function dedupe<T extends { id: string; reason: string }>(xs: T[]): T[] {
  const seen = new Set<string>();
  return xs.filter((x) => { const k = `${x.id}|${x.reason}`; if (seen.has(k)) return false; seen.add(k); return true; }).sort((a, b) => a.id.localeCompare(b.id) || a.reason.localeCompare(b.reason));
}
