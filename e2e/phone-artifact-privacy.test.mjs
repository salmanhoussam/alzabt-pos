// Run with node --test e2e/phone-artifact-privacy.test.mjs. All QR credentials are synthetic.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { assertNoQr, redactPhoneDiagnostic, savePhoneArtifact } from "./phone-artifact-privacy.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
const reader = require("zxing-wasm/reader");
const writer = require("zxing-wasm/writer");
reader.prepareZXingModule({ overrides: { wasmBinary: readFileSync(require.resolve("zxing-wasm/reader/zxing_reader.wasm")) } });
writer.prepareZXingModule({ overrides: { wasmBinary: readFileSync(require.resolve("zxing-wasm/writer/zxing_writer.wasm")) } });
const token = "a".repeat(64);
const syntheticUrl = `http://192.0.2.1:1234/m/${token}`;
const output = join(tmpdir(), `alzabt-phone-privacy-${randomBytes(8).toString("hex")}`);
let browser, page, svg;

before(async () => {
  mkdirSync(output);
  const generated = await writer.writeBarcode(syntheticUrl, { format: "QRCode" });
  assert.ok(generated.svg && !generated.error);
  svg = generated.svg.slice(generated.svg.indexOf("<svg"));
  const width = /\bwidth="(\d+)"/.exec(svg)?.[1];
  const height = /\bheight="(\d+)"/.exec(svg)?.[1];
  assert.ok(width && height);
  svg = svg.replace("<svg", `<svg viewBox="0 0 ${width} ${height}"`);
  const executablePath = process.env.PHONE_PRIVACY_BROWSER ?? "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
  browser = await chromium.launch({ headless: true, executablePath });
  page = await browser.newPage({ viewport: { width: 720, height: 640 } });
});
after(async () => { if (browser) await browser.close(); });

async function render(selector = 'data-testid="phone-qr"') {
  await page.setContent(`<main><h1>Pairing evidence</h1><div ${selector} style="width:320px;height:320px;background:white">${svg}</div><p>Ready for phone</p></main><style>svg{width:100%;height:100%}</style>`);
}

test("old unmasked full-page and element screenshots decode; privacy guard rejects both in memory", async () => {
  await render();
  for (const png of [await page.screenshot(), await page.locator('[data-testid="phone-qr"]').screenshot()]) {
    const hits = await reader.readBarcodes(new Blob([png], { type: "image/png" }), { formats: ["QRCode"], tryHarder: true });
    assert.ok(hits.some((hit) => hit.text === syntheticUrl));
    await assert.rejects(() => assertNoQr(png, reader.readBarcodes), /privacy guard/i);
  }
});

test("saved pairing and failure screenshots retain the page but cannot decode the synthetic URL", async () => {
  await render();
  for (const filename of ["pairing.png", "failure.png"]) {
    const path = join(output, filename);
    await savePhoneArtifact(page, path, reader.readBarcodes);
    const bytes = readFileSync(path);
    assert.ok(bytes.length > 1000);
    await assertNoQr(bytes, reader.readBarcodes);
    assert.equal((await page.locator("h1").innerText()), "Pairing evidence");
  }
});

test("an unexpected QR outside the masked locator is rejected before writing", async () => {
  await render('id="unknown-qr"');
  const path = join(output, "unexpected.png");
  await assert.rejects(() => savePhoneArtifact(page, path, reader.readBarcodes), /privacy guard/i);
  assert.equal(existsSync(path), false);
});

test("a hidden QR and a screen without a pairing dialog can still produce safe evidence", async () => {
  await render();
  await page.locator('[data-testid="phone-qr"]').evaluate((element) => { element.style.display = "none"; });
  const hiddenPath = join(output, "hidden.png");
  await savePhoneArtifact(page, hiddenPath, reader.readBarcodes);
  await assertNoQr(readFileSync(hiddenPath), reader.readBarcodes);
  await page.setContent("<h1>Product saved</h1>");
  const absentPath = join(output, "no-dialog.png");
  await savePhoneArtifact(page, absentPath, reader.readBarcodes);
  await assertNoQr(readFileSync(absentPath), reader.readBarcodes);
});

test("visible credential text and decoder failures both fail closed without a file", async () => {
  await page.setContent(`<p>${syntheticUrl}</p>`);
  const textPath = join(output, "text.png");
  await assert.rejects(() => savePhoneArtifact(page, textPath, reader.readBarcodes), /credential text/i);
  assert.equal(existsSync(textPath), false);
  await page.setContent(`<input value="${token}">`);
  const inputPath = join(output, "input.png");
  await assert.rejects(() => savePhoneArtifact(page, inputPath, reader.readBarcodes), /credential text/i);
  assert.equal(existsSync(inputPath), false);
  await page.setContent("<p>Safe failure evidence</p>");
  const decoderPath = join(output, "decoder-failed.png");
  await assert.rejects(() => savePhoneArtifact(page, decoderPath, async () => { throw Error("reader failed"); }), /reader failed/);
  assert.equal(existsSync(decoderPath), false);
  const bypassPath = join(output, "bypass.png");
  await assert.rejects(() => savePhoneArtifact(page, bypassPath, reader.readBarcodes, { path: bypassPath }), /forbids/);
  assert.equal(existsSync(bypassPath), false);
});

test("diagnostics filter URL, mixed-case and bare credentials without hiding useful details", () => {
  const message = `failure POST ${syntheticUrl} bare ${token.toUpperCase()} status 503`;
  const safe = redactPhoneDiagnostic(message);
  assert.ok(!safe.toLowerCase().includes(token));
  assert.ok(safe.includes("status 503"));
});

test("phone E2E keeps the real QR in memory and routes persisted screenshots through the guard", () => {
  const src = readFileSync(new URL("./phone-entry.mjs", import.meta.url), "utf8");
  const unsafe = /\.screenshot\s*\(\s*\{\s*path\s*:/;
  assert.equal(unsafe.test('await qr.screenshot({ path: "old-qr.png" })'), true); // prior behavior
  assert.equal(unsafe.test(src), false);
  assert.match(src, /const png = await qr\.screenshot\(\)/);
  assert.match(src, /savePhoneArtifact\(page, SHOTS \+ shotName/);
  assert.match(src, /savePhoneArtifact\(page, SHOTS \+ "H0-phone-entry-failure/);
  assert.match(src, /savePhoneArtifact\(phone, SHOTS \+ "I2-DIAGNOSTIC-phone-failure/);
});
