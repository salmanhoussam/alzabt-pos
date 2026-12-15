'use strict';
// Candidate-only reporting and identity checks. No qualification or workflow admission.
const a=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {compare}=require('../m5/compare.cjs');
const {summarize,markdown}=require('../services/summarize.cjs');
const {evaluate,projection}=require('../experiment-w4/check.cjs');
const read=p=>fs.readFileSync(p,'utf8').replace(/^\uFEFF/,'');
const json=p=>JSON.parse(read(p));
const inventory=x=>x.trim().split(/\r?\n/).filter(Boolean);
const sorted=x=>[...x].sort();
const equalSet=(x,y,msg)=>{a.equal(new Set(x).size,x.length,msg);a.deepEqual(sorted(x),sorted(y),msg);};
function partition(manifest,old,files){
  a.equal(manifest.schema,1);
  a.deepEqual(manifest.groups.map(g=>g.id),old.groups.map(g=>g.id),'service order changed');
  for(let i=0;i<old.groups.length;i++){
    const g=old.groups[i], n=manifest.groups[i];
    a.equal(n.label,g.label);
    a.deepEqual(n.files,[...g.files,...(g.id==='installer-boundaries'?['tests/main/trialHeldEntry.test.ts']:[])],'service membership changed: '+g.id);
  }
  equalSet(manifest.groups.flatMap(g=>g.files),files,'service inventory mismatch');
}
function identity(got,want,service){
  for(const k of ['commit','tree','runId','attempt','node'])a.equal(String(got[k]),String(want[k]),'identity '+k);
  a.equal(got.service,service,'service identity');
}
function strictParity(result,expected){
  a(result.pass,'comparison failed');
  for(const k of ['missing','changed','newNonpassing','added','resolved'])a.deepEqual(result[k],[],k);
  a.equal(result.unresolved.length,expected.skipped);
  a.equal(result.current.suites,expected.suites);
  a.deepEqual(result.current.counts,{passed:expected.passed,failed:0,skipped:expected.skipped,pending:0,todo:0});
}
function assemble(manifest,root,want,expected){
  const fields=['numTotalTests','numPassedTests','numFailedTests','numPendingTests','numTodoTests'];
  const combined={success:true,testResults:[],...Object.fromEntries(fields.map(k=>[k,0]))};
  equalSet(fs.readdirSync(root,{withFileTypes:true}).filter(d=>d.isDirectory()).map(d=>d.name),manifest.groups.map(g=>'b4-service-'+g.id),'service artifacts missing or extra');
  for(const g of manifest.groups){
    const folder=path.join(root,'b4-service-'+g.id);
    identity(json(path.join(folder,'identity.json')),want,g.id);
    equalSet(inventory(read(path.join(folder,'expected-files.txt'))),g.files,'service artifact inventory');
    a.equal(read(path.join(folder,'exit.txt')).trim(),'0');
    const report=json(path.join(folder,'full.json'));
    a.equal(report.success,true);
    summarize(report,g.files.join('\n'),{...manifest,groups:[g]});
    combined.testResults.push(...report.testResults);
    for(const k of fields){a(Number.isInteger(report[k]));combined[k]+=report[k];}
  }
  const summary=summarize(combined,manifest.groups.flatMap(g=>g.files).join('\n'),manifest);
  a.equal(summary.files,expected.suites);
  a.deepEqual(summary.counts,{passed:expected.passed,failed:0,skipped:expected.skipped,pending:0,todo:0});
  return {combined,summary};
}
function main(){
  const m=json('validation/integration/baseline4/service-manifest.json'),old=json('validation/integration/services/manifest-w4.json'),cfg=json('validation/integration/baseline4/matrix-register.json');
  const files=inventory(read(process.argv[3]));
  partition(m,old,files);
  if(process.argv[2]==='inventory'){console.log(JSON.stringify({services:m.groups.map(g=>({id:g.id,files:g.files.length})),suites:files.length}));return;}
  const root=process.argv[4],reference=process.argv[5],out=process.argv[6];
  const want={commit:process.env.GITHUB_SHA,tree:process.env.B4_TREE,runId:process.env.GITHUB_RUN_ID,attempt:process.env.GITHUB_RUN_ATTEMPT,node:process.version};
  const {combined,summary}=assemble(m,root,want,cfg.expect);
  const base=json(path.join(reference,'full.json')),baseFiles=read(path.join(reference,'expected-files.txt'));
  strictParity(compare(base,baseFiles,combined,files.join('\n')),cfg.expect);
  const oldSuites=combined.testResults.filter(s=>!s.name.replaceAll('\\','/').endsWith('/tests/main/trialHeldEntry.test.ts'));
  a.equal(evaluate(projection(combined,oldSuites),old.groups.flatMap(g=>g.files).join('\n'),old).strict,'FAIL-KNOWN-SKIPS');
  fs.mkdirSync(out,{recursive:true});
  fs.writeFileSync(path.join(out,'grouped.json'),JSON.stringify(combined));
  fs.writeFileSync(path.join(out,'service-report.json'),JSON.stringify(summary,null,2));
  fs.writeFileSync(path.join(out,'service-report.md'),markdown(summary));
  fs.writeFileSync(path.join(out,'matrix-verdict.json'),JSON.stringify({status:'MATRIX-PARITY-PASS / NOT-ACCEPTED',identity:want,reference:cfg.refs,counts:summary.counts,services:summary.groups,strict:'FAIL-KNOWN-SKIPS',approval:false},null,2));
  console.log(markdown(summary));
}
module.exports={partition,identity,strictParity,equalSet};
if(require.main===module)main();
