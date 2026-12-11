'use strict';
// INT-SCAN-01 (Abu Hussein, 2026-12-11): builds the CANDIDATE-ONLY ledger-open allowlist for the measured validation
// tree. It is NOT the production allowlist and adopts nothing. It is derived from the unchanged 6ebab7f v3 allowlist by
// an EXPLICIT, site-by-site edit: exactly 5 stale keys removed and exactly 8 reviewed keys added. Every edit is asserted
// (a stale key must exist in the base; a new key must exist in the candidate inventory as computed-sql on a better-sqlite3
// receiver). No owner is added, no kind is exempted, nothing is wildcarded.
// Usage: node build-candidate-allowlist.cjs <base-allowlist.v3.json> <candidate --emit inventory.json> <out.json> <tree>
const fs = require('node:fs');
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); // tolerate a BOM (PowerShell 5.1 redirection)
const [baseFile, emitFile, outFile, tree] = process.argv.slice(2);
const base = readJson(baseFile);
const emit = readJson(emitFile);
const CLASS = 'consumer:column-constant-template — SQL text assembled only from module constants, values bound as parameters';
const REMOVE = [
  ['src/persistence/advanceRepository.ts', 'computed-sql:4590c3ae3ca7#1', 'listAdvances: ORDER BY doc_no -> issuance order (C1)'],
  ['src/persistence/advanceRepository.ts', 'computed-sql:ad436bb8ff2e#1', 'listRefundsOnDay: ORDER BY doc_no -> issuance order (C2)'],
  ['src/persistence/advanceRepository.ts', 'computed-sql:d977fe2a0fd7#1', 'listRefunds: ORDER BY doc_no -> issuance order (C3)'],
  ['src/persistence/invoiceRepository.ts', 'computed-sql:2b35ed0bf370#1', 'listFinalized: ORDER BY invoice_number -> issuance order (C4)'],
  ['src/persistence/invoiceRepository.ts', 'computed-sql:bbd0ba517c9c#1', 'searchFinalized: issuance order + bound label/band terms (C5)'],
];
const ADD = [
  ['src/persistence/advanceRepository.ts', 'computed-sql:a456f0ff00ff#1', 'C1 listAdvances(customerId): AD_COLS constant; customer_id bound; ORDER BY document_issue_order.seq (kind advance). Connection: db.ts owner via createLedgerServices.'],
  ['src/persistence/advanceRepository.ts', 'computed-sql:31ff6a7e0238#1', 'C2 listRefundsOnDay(businessDate): REF_SELECT constant; business_date bound; ORDER BY seq (kind advance_refund). Connection: db.ts owner.'],
  ['src/persistence/advanceRepository.ts', 'computed-sql:6e2eaface329#1', 'C3 listRefunds(advanceId): REF_SELECT constant; advance_id bound; ORDER BY seq (kind advance_refund). Connection: db.ts owner.'],
  ['src/persistence/invoiceRepository.ts', 'computed-sql:ff405e606fa8#1', 'C4 listFinalized(limit, offset): INVOICE_COLUMNS constant; limit/offset bound; ORDER BY seq DESC (kind invoice). Connection: db.ts owner.'],
  ['src/persistence/invoiceRepository.ts', 'computed-sql:83b7b411c78f#1', 'C5 searchFinalized(term, limit): INVOICE_COLUMNS constant; like/exact/lo/hi/limit all bound (computed in TS from term); ORDER BY seq DESC. Connection: db.ts owner.'],
  ['src/persistence/documentSeries.ts', 'computed-sql:229b1c0bcbc1#1', 'N1 activeSeries(db): COLS constant; no parameter; ORDER BY epoch DESC LIMIT 1. Callers pass the repository connection (db.ts owner).'],
  ['src/persistence/documentSeries.ts', 'computed-sql:c7df1e0eda19#1', 'N2 listSeries(db): COLS constant; no parameter; ORDER BY epoch. Used by rotateDocumentSeries only.'],
  ['src/persistence/documentSeries.ts', 'computed-sql:d72f623a159b#1', 'N3 rotateDocumentSeries retry check: COLS constant; rotation_id bound. No production caller (activation held).'],
];
const k = (f, key) => `${f}|${key}`;
const baseKeys = new Map(base.production.map((e) => [k(e.file, e.key), e]));
for (const [f, key] of REMOVE) if (!baseKeys.has(k(f, key))) throw new Error(`stale key not in base allowlist: ${f} ${key}`);
const inv = new Map(emit.production.map((e) => [k(e.file, e.key), e]));
const added = ADD.map(([f, key, why]) => {
  const e = inv.get(k(f, key));
  if (!e) throw new Error(`reviewed key not in the candidate inventory: ${f} ${key}`);
  if (e.kind !== 'computed-sql' || e.receiverClass !== 'bs3') throw new Error(`unexpected kind/receiver for ${f} ${key}: ${e.kind}/${e.receiverClass}`);
  return { file: e.file, kind: e.kind, key: e.key, line: e.line, class: CLASS, text: e.text, int_scan_01: why };
});
const removeSet = new Set(REMOVE.map(([f, key]) => k(f, key)));
const out = {
  note: `INT-SCAN-01 CANDIDATE-ONLY allowlist for the measured validation tree ${tree}. NOT the production allowlist; adopts nothing. Derived from ledger-open-allowlist.6ebab7f.v3.json by removing exactly ${REMOVE.length} stale keys and adding exactly ${ADD.length} reviewed keys (validation/m5/int-scan-01/build-candidate-allowlist.cjs). approvedOwners and the contract are unchanged.`,
  contract: base.contract,
  approvedOwners: base.approvedOwners,
  production: [...base.production.filter((e) => !removeSet.has(k(e.file, e.key))), ...added],
  nonProduction: base.nonProduction,
  int_scan_01: { tree, removed: REMOVE.map(([file, key, why]) => ({ file, key, why })), added: added.map(({ file, key, line }) => ({ file, key, line })) },
};
fs.writeFileSync(outFile, JSON.stringify(out, null, 1) + '\n');
console.log(JSON.stringify({ event: 'built', base: base.production.length, removed: REMOVE.length, added: ADD.length, result: out.production.length, owners: out.approvedOwners.length }));
