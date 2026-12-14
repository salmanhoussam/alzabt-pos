'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {evaluate,allowed,requiredJourneys,requiredD7}=require('./check-experiment.cjs');
function fixture(){
 const files=[...new Set(allowed.map(a=>a[0])),...requiredJourneys.map(a=>a[0]),...Object.keys(requiredD7)];
 while(files.length<312)files.push('tests/fixture-'+files.length+'.test.ts');
 const testResults=files.map(name=>({name,status:'passed',assertionResults:[...(requiredD7[name]||[requiredJourneys.find(a=>a[0]===name)?.[1]||'pass']).map(fullName=>({fullName,status:'passed'})),...allowed.filter(a=>a[0]===name).map(a=>({fullName:a[1],status:'skipped'}))]}));
 for(let i=312+41-10;i<4214;i++)testResults[0].assertionResults.push({fullName:'pass '+i,status:'passed'});
 return [{testResults,success:true,numTotalTests:4221,numPassedTests:4214,numFailedTests:0,numPendingTests:7,numTodoTests:0},files.join('\n'),{schema:1,groups:[{id:'fixture',label:'fixture',files}]}];
}
test('only the exact seven skips admitted',()=>assert.equal(evaluate(...fixture()).strict,'FAIL-KNOWN-SKIPS'));
for(const [name,mutate] of [
 ['changed skip identity',r=>r.testResults[0].assertionResults[1].fullName='wrong'],
 ['failure',r=>r.testResults[0].assertionResults[0].status='failed'],
 ['additional skip',r=>r.testResults[1].assertionResults[0].status='skipped'],
 ['missing suite',r=>r.testResults.pop()],
 ['report false',r=>r.success=false],
 ['duplicate identity',r=>r.testResults[0].assertionResults.at(-1).fullName='pass'],
 ['pending instead of skip',r=>r.testResults[0].assertionResults[1].status='pending'],
 ['bad counts',r=>r.numPassedTests--]
])test('refuses '+name,()=>{const f=fixture();mutate(f[0]);assert.throws(()=>evaluate(...f));});

test('refuses renamed D5 journey even with identical counts',()=>{const f=fixture();const suite=f[0].testResults.find(s=>s.name===requiredJourneys[0][0]);suite.assertionResults[0].fullName='renamed';assert.throws(()=>evaluate(...f),/D5 journey title mismatch/);});

test('refuses renamed D7 assertion even with identical counts',()=>{const f=fixture();const suite=f[0].testResults.find(s=>s.name===Object.keys(requiredD7)[0]);suite.assertionResults[0].fullName='renamed';assert.throws(()=>evaluate(...f),/D7 assertion identity mismatch/);});
