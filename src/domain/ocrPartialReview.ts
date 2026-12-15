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
  const cell = (values: string[], numericCell: boolean, ambiguous: string[] = []): PartialCell => {
    const unique = [...new Set([...values, ...ambiguous].filter(Boolean))].sort();
    if (ambiguous.length) return { state: "ambiguous", values: unique };
    if (!unique.length) return { state: "unobserved", values: [] };
    if (unique.length > 1) return { state: "conflicting", values: unique };
    return { state: numericCell && !numeric(unique[0]!) ? "unreadable" : "observed", values: unique };
  };
  const proposals: Array<{ y: number; x: number; key: string; item: PartialItem }> = [];
  headers.forEach((header, region) => {
    const inside = (line: PositionedLine) => validGeometry(line) && (split === undefined || (region === 0 ? line.x1 <= split : line.x0 >= split));
    const c = header.columns, firstBoundary = (middle(c[0]!) + middle(c[1]!)) / 2, secondBoundary = (middle(c[1]!) + middle(c[2]!)) / 2;
    const roles = (w: { readonly x0: number; readonly x1: number }) => c.filter((_, i) =>
      w.x1 > (i === 0 ? -Infinity : i === 1 ? firstBoundary : secondBoundary) &&
      w.x0 < (i === 0 ? firstBoundary : i === 1 ? secondBoundary : Infinity)).map((column) => column.role);
    const columns = (line: PositionedLine, role: ColumnRole) => [...(line.wordBoxes ?? [])]
      .filter((w) => { const r = roles(w); return r.length === 1 && r[0] === role; })
      .sort((a, b) => a.x0 - b.x0);
    const uncertain = (line: PositionedLine, role: ColumnRole) => (line.wordBoxes ?? [])
      .filter((w) => { const r = roles(w); return r.length > 1 && r.includes(role); }).map((w) => w.text.trim()).filter(Boolean);
    const after = uniqueLines.filter((l) => inside(l) && l.source === "original" && l.kind === "engine" && l.y > header.line.y + header.line.h / 2);
    // A later row with alphabetic text in a numeric column can be a new, unknown
    // header. Its following rows have no independently established semantics.
    // Stop the region rather than applying the earlier header to them. This is
    // deliberately conservative: unreadable alphabetic cells also stop it.
    const uncertainBoundary = (l: PositionedLine) => ["quantity", "price"].some((role) =>
      columns(l, role as ColumnRole).some((w) => /\p{L}/u.test(w.text)));
    const end = Math.min(lowerHeader && header !== lowerHeader ? lowerHeader.line.y : Infinity, ...after.filter((l) => metadataLine(l) || uncertainBoundary(l)).map((l) => l.y));
    const candidateAnchors = after.filter((l) => l.y < end && l.wordBoxes?.length && /[A-Za-z\u0600-\u06ff]/.test(columns(l, "description").map((w) => w.text).join(" ")) && (columns(l, "quantity").length || columns(l, "price").length || uncertain(l, "quantity").length || uncertain(l, "price").length)).sort((a, b) => a.y - b.y || a.x0 - b.x0);
    // A marked vertical discontinuity is evidence to stop, never evidence that
    // a later numeric-looking region shares these columns. This deliberately
    // permits omissions; a continuous second table is still indistinguishable.
    const anchors: PositionedLine[] = [];
    const first = candidateAnchors[0];
    const spacing = first ? Math.max(first.y - header.line.y, first.h * 2.5) : 0;
    let previousY = first?.y ?? 0;
    for (const candidate of candidateAnchors) {
      if (candidate.y - previousY > spacing * 1.5) break;
      anchors.push(candidate);
      previousY = candidate.y;
    }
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
