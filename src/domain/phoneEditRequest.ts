/**
 * Strict parsing of the phone edit reads (slice E1). Pure. `null` means "our page cannot have sent this";
 * the listener then spends its malformed budget. Nothing is coerced: a wrong type is refused.
 */
import { isPhoneEditFilter, type PhoneEditFilter } from "./phoneEditQueue";

export const PHONE_EDIT_MAX_BODY_BYTES = 2048;
export const PHONE_EDIT_MAX_TEXT = 200;
const MAX_PAGE = 100_000;
const MAX_ID = 64;

export type PhoneEditRequest =
  | { readonly filter: PhoneEditFilter; readonly search: string; readonly page: number }
  | { readonly id: string };

export function parsePhoneEditRequest(what: "list" | "item" | "photo", body: Buffer): PhoneEditRequest | null {
  if (body.length > PHONE_EDIT_MAX_BODY_BYTES) return null;
  let value: unknown;
  try {
    value = JSON.parse(body.toString("utf8"));
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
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
