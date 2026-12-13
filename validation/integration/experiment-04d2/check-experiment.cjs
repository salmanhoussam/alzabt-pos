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
function evaluate(report,inventory,manifest){
 const r=summarize(report,inventory,manifest);
 assert.equal(r.files,302);
 assert.deepEqual(r.counts,{passed:4173,failed:0,skipped:7,pending:0,todo:0});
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
 const actual=r.groups.flatMap(g=>g.nonpassing).map(a=>{
   assert.equal(a.status,'skipped');
   return JSON.stringify([a.file,a.title]);
 }).sort();
 assert.deepEqual(actual,allowed.map(a=>JSON.stringify(a)).sort());
 assert.throws(()=>strict(report,inventory),/Non-passing assertions:/);
 return {scope:'EXPERIMENT-ONLY',qualification:'NOT-APPROVED',strict:'FAIL-KNOWN-SKIPS',files:r.files,counts:r.counts,unresolved:allowed};
}
module.exports={evaluate,allowed,requiredJourneys};
if(require.main===module){
 assert.equal(process.env.GITHUB_REF,'refs/heads/experiment/integration-04d5e-cumulative-20261213');
 assert.equal(process.env.GITHUB_REPOSITORY,'salmanhoussam/alzabt-pos');
 assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
 const read=p=>fs.readFileSync(p,'utf8').replace(/^\uFEFF/,'');
 const [report,inventory,manifest,out]=process.argv.slice(2);
 const result=evaluate(JSON.parse(read(report)),read(inventory),JSON.parse(read(manifest)));
 fs.writeFileSync(out,JSON.stringify(result,null,2)+'\n');
 console.log(JSON.stringify(result));
}
