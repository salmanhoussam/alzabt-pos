import { createHash } from "node:crypto";

/** Only the normalized staged image which would be committed with the product. */
export interface PhoneFingerprintPhoto {
  readonly bytes: Buffer;
  readonly mime: string;
  readonly widthPx: number;
  readonly heightPx: number;
}

/**
 * Fingerprint one exact request, including whether a photo was staged and the actual
 * normalized photo bytes. Length prefixes prevent different fields from joining into
 * the same byte sequence. No request content is written to logs or receipts.
 */
export function phoneProductFingerprint(body: Buffer, photo: PhoneFingerprintPhoto | null): string {
  const hash = createHash("sha256");
  const add = (data: Buffer): void => {
    const length = Buffer.alloc(8);
    length.writeBigUInt64BE(BigInt(data.length));
    hash.update(length);
    hash.update(data);
  };
  add(Buffer.from("alzabt-phone-product-v1", "utf8"));
  add(body);
  if (photo === null) {
    add(Buffer.from("no-photo", "utf8"));
  } else {
    add(Buffer.from("photo", "utf8"));
    add(Buffer.from(JSON.stringify([photo.mime, photo.widthPx, photo.heightPx]), "utf8"));
    add(photo.bytes);
  }
  return hash.digest("hex");
}
