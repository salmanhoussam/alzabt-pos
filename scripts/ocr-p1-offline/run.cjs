// Real Tesseract adapter + real read/review service on a pinned invented PNG and a fresh SQLite DB.
// Electron's image codec is NOT run: the fake below returns white pixels and placeholder JPEG bytes.
// Thus this proves neither image transforms/crops nor Electron runtime/codec behavior.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const { Worker } = require("node:worker_threads");
const ts = require("typescript");

const fixture = path.resolve(__dirname, "../../tests/fixtures/ocr/p1-synthetic-english.png");
const expected = "cfae7749ca721c078660cb7db493d4683b0d9ec591ec3b2658fe7554f6f8c5b1";
const bytes = fs.readFileSync(fixture);
const digest = (v) => crypto.createHash("sha256").update(v).digest("hex");
assert.equal(digest(bytes), expected, "only the pinned invented fixture is allowed");
assert.equal(bytes.readUInt32BE(16), 1200);
assert.equal(bytes.readUInt32BE(20), 900);
const root = path.resolve(process.argv[2] || "");
const allowed = path.resolve(__dirname, "../../../ocr-d5e-evidence-20261213");
assert.ok(root.startsWith(allowed + path.sep), "test output must be inside the dedicated evidence workspace");
fs.mkdirSync(root, { recursive: false });

const image = {
  isEmpty: () => false,
  getSize: () => ({ width: 1200, height: 900 }),
  toBitmap: () => Buffer.alloc(1200 * 900 * 4, 255),
  toPNG: () => bytes,
  toJPEG: () => Buffer.from("synthetic-preview-not-a-jpeg"),
  resize: () => image,
  crop: () => image,
};
const load = Module._load;
Module._load = function(specifier, parent, isMain) {
  if (specifier === "electron") return { nativeImage: {
    createFromPath(p) {
      assert.equal(path.resolve(p), fixture, "fixture-only image seam");
      assert.equal(digest(fs.readFileSync(p)), expected);
      return image;
    },
    createFromBitmap() { throw new Error("unexpected image rotation in white-pixel shim"); },
  } };
  return load.call(this, specifier, parent, isMain);
};
require.extensions[".ts"] = (module, filename) => {
  const source = fs.readFileSync(filename, "utf8");
  const out = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } });
  module._compile(out.outputText, filename);
};

async function verifyWorkerNetworkDenial() {
  const code = `const { parentPort }=require('node:worker_threads');
    try { require('node:https').get('https://127.0.0.1:1/'); parentPort.postMessage('NOT_DENIED'); }
    catch(e) { parentPort.postMessage(e.message); }`;
  const worker = new Worker(code, { eval: true });
  const answer = await new Promise((resolve, reject) => { worker.once("message", resolve); worker.once("error", reject); });
  await worker.terminate();
  assert.equal(answer, "OCR_P1_NETWORK_DENIED");
}

async function main() {
  await verifyWorkerNetworkDenial();
  const { makeHarness } = require("../../tests/helpers/harness.ts");
  const { readInvoiceImage } = require("../../src/main/invoiceOcr.ts");
  const { readInvoicePhotoService } = require("../../src/main/ipcHandlers.ts");
  const h = makeHarness(path.join(root, "synthetic-ledger.sqlite"));
  try {
    const before = h.db.serialize();
    const beforeChanges = h.db.prepare("SELECT total_changes() AS n").get();
    let actual;
    const result = await readInvoicePhotoService(h.service, {
      readInvoicePhoto: async (mode) => {
        assert.equal(mode, "read");
        actual = await readInvoiceImage(fixture, root);
        return actual;
      },
    }, undefined);
    assert.equal(result.status, "read");
    assert.ok(actual && actual.lines.length > 0, "actual Tesseract returned no positioned observations");
    assert.match(actual.lines.map((x) => x.text).join(" "), /cable|nails/i, "known synthetic text was not observed");
    assert.deepEqual(h.db.serialize(), before, "synthetic ledger bytes changed");
    assert.deepEqual(h.db.prepare("SELECT total_changes() AS n").get(), beforeChanges, "synthetic ledger write attempted");
    assert.equal(digest(fs.readFileSync(fixture)), expected, "original image changed");
    const report = { fixtureSha256: expected, networkPreflight: "denied in worker", imageSeam: "white-pixel test substitute; preview and crop unqualified", observations: actual.lines, serviceResult: result, ledger: "serialized bytes and total_changes unchanged", original: "sha256 unchanged" };
    const json = JSON.stringify(report, (_, value) => typeof value === "bigint" ? value.toString() : value, 2);
    fs.writeFileSync(path.join(root, "observations.json"), json);
    console.log(JSON.stringify({ status: "PASS", fixtureSha256: expected, observations: actual.lines.length, rows: result.rows.length, unexplained: result.unexplained.length, networkPreflight: "denied in worker", ledger: "unchanged", imageCodec: "test substitute only" }));
  } finally { h.db.close(); }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
