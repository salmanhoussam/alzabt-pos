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
function evaluate(report,inventory,manifest){
 const r=summarize(report,inventory,manifest);
 assert.equal(r.files,299);
 assert.deepEqual(r.counts,{passed:4170,failed:0,skipped:7,pending:0,todo:0});
 assert.equal(report.success,true);
 for(const suite of report.testResults){
   assert.equal(suite.status,'passed');
   assert(suite.assertionResults.length>0);
   const names=suite.assertionResults.map(a=>a.fullName||a.title);
   assert.equal(new Set(names).size,names.length);
 }
 const actual=r.groups.flatMap(g=>g.nonpassing).map(a=>{
   assert.equal(a.status,'skipped');
   return JSON.stringify([a.file,a.title]);
 }).sort();
 assert.deepEqual(actual,allowed.map(a=>JSON.stringify(a)).sort());
 assert.throws(()=>strict(report,inventory),/Non-passing assertions:/);
 return {scope:'EXPERIMENT-ONLY',qualification:'NOT-APPROVED',strict:'FAIL-KNOWN-SKIPS',files:r.files,counts:r.counts,unresolved:allowed};
}
module.exports={evaluate,allowed};
if(require.main===module){
 assert.equal(process.env.GITHUB_REF,'refs/heads/experiment/integration-04d3-windows-checks-20261213');
 assert.equal(process.env.GITHUB_REPOSITORY,'salmanhoussam/alzabt-pos');
 assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
 const read=p=>fs.readFileSync(p,'utf8').replace(/^\uFEFF/,'');
 const [report,inventory,manifest,out]=process.argv.slice(2);
 const result=evaluate(JSON.parse(read(report)),read(inventory),JSON.parse(read(manifest)));
 fs.writeFileSync(out,JSON.stringify(result,null,2)+'\n');
 console.log(JSON.stringify(result));
}
