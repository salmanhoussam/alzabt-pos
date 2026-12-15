'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {evaluate,expectedManifest}=require('./check.cjs');
const {allowed,requiredJourneys,requiredD7}=require('../experiment-04d2/check-experiment.cjs');
const input=require('./inputs.json');
const old=require('../services/manifest.json');
function fixture(){
 const files=old.groups.flatMap(g=>g.files);
 const suites=files.map(name=>({name,status:'passed',assertionResults:[...(requiredD7[name]||[requiredJourneys.find(a=>a[0]===name)?.[1]||'pass']).map(fullName=>({fullName,status:'passed'})),...allowed.filter(a=>a[0]===name).map(a=>({fullName:a[1],status:'skipped'}))]}));
 const filler=suites.find(s=>!requiredD7[s.name]&&!requiredJourneys.some(a=>a[0]===s.name)&&!allowed.some(a=>a[0]===s.name));
 let n=suites.flatMap(s=>s.assertionResults).filter(a=>a.status==='passed').length;
 while(n<4214)filler.assertionResults.push({fullName:'filler '+n++,status:'passed'});
 suites.push(...input.files.map(f=>({name:f.path,status:'passed',assertionResults:f.titles.map(title=>({title,fullName:title,status:'passed'}))})));
 const manifest=expectedManifest();
 return [{testResults:suites,success:true,numTotalTests:4237,numPassedTests:4230,numFailedTests:0,numPendingTests:7,numTodoTests:0},manifest.groups.flatMap(g=>g.files).join('\n'),manifest];
}
test('exact baseline plus 16 named W4 assertions',()=>assert.equal(evaluate(...fixture()).added.passed,16));
for(const [name,change] of [
 ['new title changed',f=>{f[0].testResults.at(-1).assertionResults[0].title='wrong';}],
 ['new skip',f=>{f[0].testResults.at(-1).assertionResults[0].status='skipped';}],
 ['missing suite',f=>f[0].testResults.pop()],
 ['service order changed',f=>f[2].groups.reverse()],
 ['old skip changed',f=>{f[0].testResults.find(s=>s.name===allowed[0][0]).assertionResults.find(a=>a.status==='skipped').fullName='wrong';}],
 ['counts changed',f=>f[0].numPassedTests--]
])test('reject '+name,()=>{const f=fixture();change(f);assert.throws(()=>evaluate(...f));});
