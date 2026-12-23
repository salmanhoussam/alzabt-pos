/**
 * Strict parsing of the phone edit requests. Pure. `null` means "our page cannot have sent this";
 * the listener then spends its malformed budget. Nothing is coerced: a wrong type is refused.
 */
import { PHONE_EDIT_TEXT_FIELDS, type PhoneEditValues } from "./phoneEditDraft";
import { isPhoneEditFilter, type PhoneEditFilter } from "./phoneEditQueue";

export const PHONE_EDIT_MAX_BODY_BYTES = 2048;
export const PHONE_EDIT_MAX_TEXT = 200;
const MAX_PAGE = 100_000;
const MAX_ID = 64;

export type PhoneEditRequest =
  | { readonly filter: PhoneEditFilter; readonly search: string; readonly page: number }
  | { readonly id: string };

export const PHONE_EDIT_MAX_SAVE_BYTES = 32_768;
const TEXT_LIMIT = 4_000;

/** The one save body our page sends. Exact keys, no coercion; `null` as above. */
export function parsePhoneEditSave(body: Buffer): PhoneEditSaveBody | null {
  if (body.length > PHONE_EDIT_MAX_SAVE_BYTES) return null;
  const input = object(body);
  if (input === null) return null;
  if (Object.keys(input).sort().join(",") !== "confirmPrice,draftId,draftSeq,id,newCategory,requestKey,revision,usePhoto,values") return null;
  const { id, requestKey, draftId, draftSeq, revision, newCategory, confirmPrice, usePhoto, values } = input;
  const count = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
  const text = (v: unknown, max = TEXT_LIMIT): v is string => typeof v === "string" && v.length <= max;
  if (!text(id, MAX_ID) || id === "" || !text(requestKey, 128) || !/^[a-f0-9]{32,128}$/.test(requestKey)) return null;
  if (draftId !== null && !text(draftId, MAX_ID)) return null;
  if (!count(draftSeq) || !count(revision) || !text(newCategory, PHONE_EDIT_MAX_TEXT)) return null;
  if (typeof confirmPrice !== "boolean" || typeof usePhoto !== "boolean") return null;
  if (typeof values !== "object" || values === null || Array.isArray(values)) return null;
  const v = values as Record<string, unknown>;
  if (Object.keys(v).sort().join(",") !== [...PHONE_EDIT_TEXT_FIELDS, "isOnlineVisible"].sort().join(",")) return null;
  if (!PHONE_EDIT_TEXT_FIELDS.every((field) => text(v[field])) || typeof v["isOnlineVisible"] !== "boolean") return null;
  return { id, requestKey, draftId, draftSeq, revision, newCategory, confirmPrice, usePhoto, values: v as unknown as PhoneEditValues };
}

export interface PhoneEditSaveBody {
  readonly id: string;
  readonly requestKey: string;
  readonly draftId: string | null;
  readonly draftSeq: number;
  readonly revision: number;
  readonly values: PhoneEditValues;
  readonly newCategory: string;
  readonly confirmPrice: boolean;
  readonly usePhoto: boolean;
}

function object(body: Buffer): Record<string, unknown> | null {
  let value: unknown;
  try {
    value = JSON.parse(body.toString("utf8"));
  } catch {
    return null;
  }
  return typeof value !== "object" || value === null || Array.isArray(value) ? null : (value as Record<string, unknown>);
}

export function parsePhoneEditRequest(what: "list" | "item" | "photo", body: Buffer): PhoneEditRequest | null {
  if (body.length > PHONE_EDIT_MAX_BODY_BYTES) return null;
  const input = object(body);
  if (input === null) return null;
  const keys = Object.keys(input).sort().join(",");
  if (what !== "list") {
    const id = input["id"];
    return keys === "id" && typeof id === "string" && id !== "" && id.length <= MAX_ID ? { id } : null;
  }
  const { filter, search, page } = input;
  if (keys !== "filter,page,search" || !isPhoneEditFilter(filter)) return null;
  if (typeof search !== "string" || search.length > PHONE_EDIT_MAX_TEXT) return null;
  if (typeof page !== "number" || !Number.isInteger(page) || page < 0 || page > MAX_PAGE) return null;
  return { filter, search, page };
}
