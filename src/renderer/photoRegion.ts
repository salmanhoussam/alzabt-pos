/**
 * OCR R4 / Viewer V2 — the renderer's region-designation model. Pure (no React, no DOM), so it is
 * tested in node. The screen only feeds it pointer positions and the image element's size.
 *
 * What it guarantees:
 *   - a designation is drawn on the IMAGE ELEMENT and mapped once to original-image pixels;
 *   - a region result is applied only to the designation and image it was produced for;
 *   - designated items become manual rows with the NAME prefilled only — never a quantity or a
 *     price (the same rule the screen already applies to unexplained photo lines). The numbers
 *     stay visible as the read text, so the operator types them; nothing is invented.
 */
import { decideReread, displayRectToSource, type TableDesignation } from "../domain/ocrRegion";
import type { InvoicePhotoPartialItemDto, InvoicePhotoRegionRequestDto, InvoicePhotoRegionResultDto } from "../shared/ipcContract";

export interface ReadImage { readonly sha256: string; readonly width: number; readonly height: number }
export interface DragRect { readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number }

/** A fresh designation id (unguessable, so an old result can never match a new drawing). */
export function newDesignationId(random: (bytes: Uint8Array) => Uint8Array = (b) => crypto.getRandomValues(b)): string {
  return `designation-${[...random(new Uint8Array(12))].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * A drag on the shown image (pixels relative to the image element's top-left) → a designation in
 * original-image pixels. The shown image is the upright reading at `displayWidth` pixels wide; zoom
 * and scrolling are removed here and never reach the OCR input. Null when the drag is too small.
 */
export function designationFromDrag(drag: DragRect, displayWidth: number, image: ReadImage, id: string): TableDesignation | null {
  if (!Number.isFinite(displayWidth) || displayWidth <= 0) return null;
  const rect = { x0: Math.min(drag.x0, drag.x1), y0: Math.min(drag.y0, drag.y1), x1: Math.max(drag.x0, drag.x1), y1: Math.max(drag.y0, drag.y1) };
  const source = displayRectToSource(rect, { storedWidth: image.width, storedHeight: image.height, exifOrientation: 1, userTurns: 0,
    scale: displayWidth / image.width, panX: 0, panY: 0 });
  const round = { x0: Math.floor(source.x0), y0: Math.floor(source.y0), x1: Math.ceil(source.x1), y1: Math.ceil(source.y1) };
  if (round.x1 - round.x0 < 8 || round.y1 - round.y0 < 8) return null;
  return { id, imageSha256: image.sha256, region: round, origin: "human" };
}

export function regionRequest(d: TableDesignation): InvoicePhotoRegionRequestDto {
  return { designationId: d.id, imageSha256: d.imageSha256, region: { ...d.region }, ...(d.columns ? { columns: d.columns.map((c) => ({ ...c })) } : {}) };
}

/** Apply a result only to its own designation and image; anything else is refused and ignored. */
export function acceptRegionResult(current: { readonly designation: TableDesignation | null; readonly image: ReadImage | null },
  result: InvoicePhotoRegionResultDto): boolean {
  if (!current.image) return false;
  return decideReread({ designation: current.designation, imageSha256: current.image.sha256 }, result).accept;
}

/**
 * OCR R4.2 (OCR-IR-04) — proposal consumption. A region proposal is applied ONCE by the ordinary
 * button; after that it is consumed. A proposal whose region overlaps a region already applied on
 * the same image is not applied by the ordinary button either, because its rows may repeat rows
 * already added. In both cases only the explicit «add again on purpose» action applies it — a
 * deliberate manual addition is never blocked, it is just never accidental. Applying never edits or
 * removes an existing row (it appends), so manual corrections are preserved.
 */
export interface AppliedRegion {
  readonly designationId: string;
  readonly imageSha256: string;
  readonly region: { readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number };
}
export type RegionApplyDecision =
  | { readonly kind: "none" }
  | { readonly kind: "add" }
  | { readonly kind: "consumed" }
  | { readonly kind: "overlaps"; readonly regions: number };

const overlap = (a: AppliedRegion["region"], b: AppliedRegion["region"]) =>
  Math.min(a.x1, b.x1) > Math.max(a.x0, b.x0) && Math.min(a.y1, b.y1) > Math.max(a.y0, b.y0);

export function regionApplyDecision(result: InvoicePhotoRegionResultDto | null, designation: TableDesignation | null,
  applied: readonly AppliedRegion[]): RegionApplyDecision {
  if (!result || result.status !== "items" || result.items.length === 0) return { kind: "none" };
  if (!designation || designation.id !== result.designationId || designation.imageSha256 !== result.imageSha256) return { kind: "none" };
  const sameImage = applied.filter((a) => a.imageSha256 === result.imageSha256);
  if (sameImage.some((a) => a.designationId === result.designationId)) return { kind: "consumed" };
  const overlapping = sameImage.filter((a) => overlap(a.region, designation.region)).length;
  return overlapping > 0 ? { kind: "overlaps", regions: overlapping } : { kind: "add" };
}

/** Record an application (ordinary or deliberate). Idempotent per designation. */
export function recordApplied(applied: readonly AppliedRegion[], designation: TableDesignation): readonly AppliedRegion[] {
  if (applied.some((a) => a.designationId === designation.id && a.imageSha256 === designation.imageSha256)) return applied;
  return [...applied, { designationId: designation.id, imageSha256: designation.imageSha256, region: { ...designation.region } }];
}

/** The manual-row prefill for one designated item: the name only, plus the read text for reference. */
export function manualPrefill(item: InvoicePhotoPartialItemDto): { readonly name: string; readonly text: string } {
  const cell = (c: InvoicePhotoPartialItemDto["quantity"]) => (c.values.length ? c.values.join(" / ") : "—");
  const name = item.description.state === "observed" ? item.description.values[0] ?? "" : "";
  return { name, text: [item.description.values.join(" / ") || "—", cell(item.quantity), cell(item.unitPrice)].join("  ·  ") };
}
