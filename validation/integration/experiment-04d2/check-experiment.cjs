'use strict';
// Experiment only: preserve raw Vitest results, never qualify the product.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {summarize}=require('../services/summarize.cjs');
const {check:strict}=require('../check-report.cjs');
const allowed=[
  [
    "tests/main/e2eHostedRunnerAllowance.test.ts",
    "live refusal on this machine with forged CI values and a forged marker both guards throw before anything else can happen"
  ],
  [
    "tests/main/e2eIso1Coverage.test.ts",
    "re-review H2, live: manual Demo scripts cannot launch a caller-selected executable here demo-onboarding.mjs refuses before its input checks"
  ],
  [
    "tests/main/e2eIso1Coverage.test.ts",
    "re-review H2, live: manual Demo scripts cannot launch a caller-selected executable here demo-journey-j1.mjs refuses before its input checks"
  ],
  [
    "tests/main/invoicePhotoIpc.test.ts",
    "readInvoicePhoto returns explained rows + unexplained lines and writes NOTHING"
  ],
  [
    "tests/main/invoicePhotoIpc.test.ts",
    "readInvoicePhoto mode: absent = read, photo-only is passed through and echoed, nothing written; a wrong mode is refused unread"
  ],
  [
    "tests/main/invoicePhotoIpc.test.ts",
    "readInvoicePhoto a refused reading is logged with its code and still refused; nothing written"
  ],
  [
    "tests/main/invoicePhotoIpc.test.ts",
    "readInvoicePhoto cancelled picker → cancelled; no reader wired → unavailable; a payload is refused"
  ]
];
const requiredJourneys=[
  [
    "tests/application/d5NewShopJourney.test.ts",
    "D5-B service journey: empty shop, enrollment, settings, first product and cash sale, close/reopen same profile"
  ],
  [
    "tests/application/d5ExistingShopJourney.test.ts",
    "D5-C service journey: existing shop: preserve first sale, continue selling after reopen, close/reopen again"
  ],
  [
    "tests/application/d5DemoJourney.test.ts",
    "D5-D service journey: existing synthetic shop unchanged across two ephemeral Demo sessions"
  ]
];
// The 41 D7 identities are pinned from the successful R2 preflight log, not inferred from totals.
const requiredD7={
  "tests/application/d7bReceiptIntegrity.test.ts": [
    "D7-B-03 receipt content integrity split SALE reads, prints and PDF copies carry identical ledger facts and preserve every table",
    "D7-B-03 receipt content integrity COL and REF repeat print/PDF ports preserve all rows and original identities",
    "D7-B-03 receipt content integrity printer faults, cancellation and no-printer outcomes never change stored ledger contents"
  ],
  "tests/application/d7cInvoiceConcurrentWhish.test.ts": [
    "D7-C-02 concurrent partial Whish issuance simultaneous identical requests both succeed with the same invoice and exactly one tender/debt",
    "D7-C-02 concurrent partial Whish issuance different references for one confirmed draft allow one winner and refuse the other",
    "D7-C-02 concurrent partial Whish issuance two distinct invoices compete for one reference; loser remains draft and consumes no number",
    "D7-C-02 concurrent partial Whish issuance a contender arriving while the first transaction is open waits and replays its committed result"
  ],
  "tests/application/d7cInvoicePartialCrash.test.ts": [
    "D7-C-01 partial invoice crash and exact replay cash partial issue: hard kill before commit, reopen and retry without duplication",
    "D7-C-01 partial invoice crash and exact replay cash partial issue: hard kill after commit, reopen and retry without duplication",
    "D7-C-01 partial invoice crash and exact replay whish partial issue: hard kill before commit, reopen and retry without duplication",
    "D7-C-01 partial invoice crash and exact replay whish partial issue: hard kill after commit, reopen and retry without duplication"
  ],
  "tests/integration/d7aLedgerReadReplay.test.ts": [
    "D7-A-01 logical ledger immutability negative control: an in-place fixture edit evades counts but changes rows and total_changes",
    "D7-A-01 logical ledger immutability committed application, refund and collection retries preserve all logical rows and change counter",
    "D7-A-01 logical ledger immutability statements, day report and existing REF/COL document reads preserve all logical rows",
    "D7-A-01 logical ledger immutability changed requests under committed application/refund keys are refused without writes"
  ],
  "tests/integration/d7aRestartReplayMatrix.test.ts": [
    "D7-A-02 explicit restart replay recorded cash advance and acknowledgement survive reopen and exact request replay",
    "D7-A-02 explicit restart replay recorded whish advance and acknowledgement survive reopen and exact request replay",
    "D7-A-02 explicit restart replay replacement correction and successor remain identical after reopening",
    "D7-A-02 explicit restart replay sale on advance replays original sale, debt and application with no new money after reopening",
    "D7-A-02 explicit restart replay one allocated Whish receipt across two debts replays its original rows after reopening"
  ],
  "tests/integration/d7bWhishReferenceMatrix.test.ts": [
    "D7-B-04 committed Whish reference ownership across services sale owns the reference; every other service refuses the normalized alias without a second posting",
    "D7-B-04 committed Whish reference ownership across services split owns the reference; every other service refuses the normalized alias without a second posting",
    "D7-B-04 committed Whish reference ownership across services invoice owns the reference; every other service refuses the normalized alias without a second posting",
    "D7-B-04 committed Whish reference ownership across services advance owns the reference; every other service refuses the normalized alias without a second posting",
    "D7-B-04 committed Whish reference ownership across services collection owns the reference; every other service refuses the normalized alias without a second posting",
    "D7-B-04 committed Whish reference ownership across services allocated owns the reference; every other service refuses the normalized alias without a second posting"
  ],
  "tests/integration/d7eMultiDayFinancialChain.test.ts": [
    "D7-E multi-day confirmed partial invoice and advance lifecycle partial cash invoice crosses Beirut midnight, later application/collection and refund keep each day truthful",
    "D7-E multi-day confirmed partial invoice and advance lifecycle partial whish invoice crosses Beirut midnight, later application/collection and refund keep each day truthful",
    "D7-E multi-day confirmed partial invoice and advance lifecycle supplier payable settled by actual ledger service is money out on payment day only, not a COL"
  ],
  "tests/main/d7bSplitOutcome.test.ts": [
    "D7-B-01 split sale outcome through IPC pre-commit failure is NOT recorded, leaves no payment, and exact retry posts once",
    "D7-B-01 split sale outcome through IPC post-commit read-back failure reports RECORDED with actual receipt, and exact retry preserves both tenders",
    "D7-B-01 split sale outcome through IPC post-commit failure plus failed ledger diagnosis is UNKNOWN, never false NOT recorded"
  ],
  "tests/main/d7cPartialInvoiceTruth.test.ts": [
    "D7-C-03 cash confirmed partial invoice IPC truth pre-commit failure after sale writes rolls back all rows, reports draft and retry posts once",
    "D7-C-03 cash confirmed partial invoice IPC truth post-commit failure names real invoice and receipt; diagnosis and retry do not rewrite rows",
    "D7-C-03 cash confirmed partial invoice IPC truth post-commit failure with unavailable diagnosis is UNKNOWN, not false draft; later exact retry recovers",
    "D7-C-03 whish confirmed partial invoice IPC truth pre-commit failure after sale writes rolls back all rows, reports draft and retry posts once",
    "D7-C-03 whish confirmed partial invoice IPC truth post-commit failure names real invoice and receipt; diagnosis and retry do not rewrite rows",
    "D7-C-03 whish confirmed partial invoice IPC truth post-commit failure with unavailable diagnosis is UNKNOWN, not false draft; later exact retry recovers"
  ],
  "tests/persistence/d7bSplitCrash.test.ts": [
    "D7-B-02 abrupt split sale process death kill at cash-tender rolls back every financial row and retry uses the same key/reference once",
    "D7-B-02 abrupt split sale process death kill at sale-line rolls back every financial row and retry uses the same key/reference once",
    "D7-B-02 abrupt split sale process death kill after commit preserves one paid sale and exact replay writes no second tender or reference"
  ]
};
function evaluate(report,inventory,manifest){
 const r=summarize(report,inventory,manifest);
 assert.equal(r.files,312);
 assert.deepEqual(r.counts,{passed:4214,failed:0,skipped:7,pending:0,todo:0});
 assert.equal(report.success,true);
 for(const suite of report.testResults){
   assert.equal(suite.status,'passed');
   assert(suite.assertionResults.length>0);
   const names=suite.assertionResults.map(a=>a.fullName||a.title);
   assert.equal(new Set(names).size,names.length);
 }
 for(const [file,title] of requiredJourneys){
   const suites=report.testResults.filter(s=>{const name=s.name.replace(/\\/g,'/');return name===file||name.endsWith('/'+file);});
   assert.equal(suites.length,1,'missing D5 journey: '+file);
   assert.equal(suites[0].assertionResults.length,1,'unexpected D5 journey count: '+file);
   const result=suites[0].assertionResults[0];
   assert.equal(result.fullName||result.title,title,'D5 journey title mismatch');
   assert.equal(result.status,'passed','D5 journey not passed');
 }
 for(const [file,titles] of Object.entries(requiredD7)){
   const suites=report.testResults.filter(s=>{const name=s.name.replace(/\\/g,'/');return name===file||name.endsWith('/'+file);});
   assert.equal(suites.length,1,'missing D7 suite: '+file);
   assert.deepEqual(suites[0].assertionResults.map(a=>a.fullName||a.title).sort(),[...titles].sort(),'D7 assertion identity mismatch: '+file);
   assert(suites[0].assertionResults.every(a=>a.status==='passed'),'D7 assertion not passed: '+file);
 }
 const actual=r.groups.flatMap(g=>g.nonpassing).map(a=>{
   assert.equal(a.status,'skipped');
   return JSON.stringify([a.file,a.title]);
 }).sort();
 assert.deepEqual(actual,allowed.map(a=>JSON.stringify(a)).sort());
 assert.throws(()=>strict(report,inventory),/Non-passing assertions:/);
 return {scope:'EXPERIMENT-ONLY',qualification:'NOT-APPROVED',strict:'FAIL-KNOWN-SKIPS',files:r.files,counts:r.counts,unresolved:allowed};
}
module.exports={evaluate,allowed,requiredJourneys,requiredD7};
if(require.main===module){
 assert.equal(process.env.GITHUB_REF,'refs/heads/experiment/integration-04d7f-cumulative-20261214');
 assert.equal(process.env.GITHUB_REPOSITORY,'salmanhoussam/alzabt-pos');
 assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
 const read=p=>fs.readFileSync(p,'utf8').replace(/^\uFEFF/,'');
 const [report,inventory,manifest,out]=process.argv.slice(2);
 const result=evaluate(JSON.parse(read(report)),read(inventory),JSON.parse(read(manifest)));
 fs.writeFileSync(out,JSON.stringify(result,null,2)+'\n');
 console.log(JSON.stringify(result));
}
