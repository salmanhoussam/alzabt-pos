// Test-only artifact boundary: an image is never written until its QR has been masked and checked.
import { writeFile } from "node:fs/promises";

export const QR_SELECTOR = '[data-testid="phone-qr"]';

// Keep tokens out of errors as well as request URLs, including a bare token reported by a dependency.
export function redactPhoneDiagnostic(value) {
  return String(value)
    .replace(/\/m\/[a-z0-9%_-]+/gi, "/m/<token>")
    .replace(/[0-9a-f]{64}/gi, "<token>");
}

export async function assertNoQr(png, readBarcodes) {
  const hits = await readBarcodes(new Blob([png], { type: "image/png" }), {
    formats: ["QRCode"], tryHarder: true,
  });
  // Reject every decodable QR, not only the expected URL: no credential is printed in the error.
  if (hits.length) throw new Error("Privacy guard refused an image containing a decodable QR code");
}

export async function savePhoneArtifact(page, path, readBarcodes, options = {}) {
  if (Object.hasOwn(options, "path")) throw new Error("Privacy guard forbids a screenshot path");
  // Unknown visible credential text is unsafe even if the QR is properly covered.
  const visibleText = await page.locator("body").innerText({ timeout: 5000 });
  const formValues = await page.locator("input, textarea").evaluateAll((fields) =>
    fields.filter((field) => field.getClientRects().length > 0).map((field) => field.value),
  );
  if (/\/m\/[a-z0-9%_-]+|[0-9a-f]{64}/i.test([visibleText, ...formValues].join("\n"))) {
    throw new Error("Privacy guard refused an image containing credential text");
  }
  // Playwright paints opaque masks as part of screenshot capture. The PNG never has a disk path
  // until the independent decoder has checked it. This also applies to exception screenshots.
  const png = await page.screenshot({ ...options, mask: [page.locator(QR_SELECTOR)], maskColor: "#242424" });
  await assertNoQr(png, readBarcodes);
  await writeFile(path, png, { flag: "wx" });
}
