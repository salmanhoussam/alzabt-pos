import { describe, expect, it } from "vitest";
import { phoneProductFingerprint } from "../../src/domain/phoneProductFingerprint";

describe("phone product request fingerprint", () => {
  const body = Buffer.from('{"name":"synthetic"}');
  const photo = { bytes: Buffer.from("synthetic photo"), mime: "image/jpeg", widthPx: 20, heightPx: 30 };

  it("repeats exactly for the same form and photo", () => {
    expect(phoneProductFingerprint(body, photo)).toBe(phoneProductFingerprint(Buffer.from(body), { ...photo, bytes: Buffer.from(photo.bytes) }));
  });

  it("distinguishes a changed form, missing photo, photo bytes and image metadata", () => {
    const expected = phoneProductFingerprint(body, photo);
    for (const candidate of [
      phoneProductFingerprint(Buffer.from('{"name":"other"}'), photo),
      phoneProductFingerprint(body, null),
      phoneProductFingerprint(body, { ...photo, bytes: Buffer.from("different photo") }),
      phoneProductFingerprint(body, { ...photo, widthPx: 21 }),
    ]) expect(candidate).not.toBe(expected);
  });
});
