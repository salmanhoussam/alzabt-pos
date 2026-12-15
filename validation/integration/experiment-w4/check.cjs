'use strict';
// Candidate-only additive gate. Baseline evaluator and original service manifest remain intact.
const assert=require('node:assert/strict'),fs=require('node:fs');
const {summarize}=require('../services/summarize.cjs');
const {evaluate:baseline}=require('../experiment-04d2/check-experiment.cjs');
const {check:strict}=require('../check-report.cjs');
const input=require('./inputs.json');
const baseManifest=require('../services/manifest.json');
const read=p=>fs.readFileSync(p,'utf8').replace(/^\uFEFF/,'');
const normalize=p=>p.replaceAll('\\','/');
const matches=(p,f)=>normalize(p)===f||normalize(p).endsWith('/'+f);
const paths=input.files.map(f=>f.path);
const baseFiles=baseManifest.groups.flatMap(g=>g.files);
function expectedManifest(){
 return {...baseManifest,groups:baseManifest.groups.map(g=>({...g,files:[...g.files,...input.files.filter(f=>f.group===g.id).map(f=>f.path)]}))};
}
function projection(report,suites){
 const all=suites.flatMap(s=>s.assertionResults);
 const n=status=>all.filter(a=>a.status===status).length;
 return {...report,testResults:suites,numTotalTests:all.length,numPassedTests:n('passed'),numFailedTests:n('failed'),numPendingTests:n('skipped')+n('pending'),numTodoTests:n('todo')};
}
function evaluate(report,inventory,manifest){
 assert.equal(baseFiles.length,312);assert.equal(paths.length,8);
 assert.equal(input.files.flatMap(f=>f.titles).length,16);
 assert.deepEqual(manifest,expectedManifest(),'service order or partition changed');
 const r=summarize(report,inventory,manifest);
 assert.equal(report.success,true);assert.equal(r.files,320);
 assert.deepEqual(r.counts,{passed:4230,failed:0,skipped:7,pending:0,todo:0});
 const added=[],existing=[];
 for(const s of report.testResults){
   const f=input.files.find(f=>matches(s.name,f.path));
   if(!f){existing.push(s);continue;}
   assert.equal(s.status,'passed');
   assert.deepEqual(s.assertionResults.map(a=>a.title).sort(),[...f.titles].sort(),'W4 assertion identity: '+f.path);
   assert(s.assertionResults.every(a=>a.status==='passed'),'W4 assertion not passed: '+f.path);
   added.push(s);
 }
 assert.equal(added.length,8);
 const old=baseline(projection(report,existing),baseFiles.join('\n'),baseManifest);
 assert.equal(old.strict,'FAIL-KNOWN-SKIPS');
 assert.deepEqual(strict(projection(report,added),paths.join('\n')),{suites:8,tests:16});
 assert.throws(()=>strict(report,inventory),/Non-passing assertions:/);
 return {...old,files:r.files,counts:r.counts,baseline:old,added:{files:8,passed:16},scope:'W4-CUMULATIVE-EXPERIMENT-ONLY',qualification:'NOT-APPROVED'};
}
module.exports={evaluate,expectedManifest,projection};
if(require.main===module){
 assert.equal(process.env.GITHUB_REF,'refs/heads/experiment/baseline3-w4-cumulative-r1-20261215');
 assert.equal(process.env.GITHUB_REPOSITORY,'salmanhoussam/alzabt-pos');
 assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
 const [report,inventory,manifest,out]=process.argv.slice(2);
 const result=evaluate(JSON.parse(read(report)),read(inventory),JSON.parse(read(manifest)));
 fs.writeFileSync(out,JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));
}
