'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const {compare}=require('./compare.cjs');
const inv='tests/a.test.ts\n';
function report(cases=[['a','passed'],['b','skipped']]) {
  const count=s=>cases.filter(x=>x[1]===s).length;
  return {success:!count('failed'),numTotalTests:cases.length,numPassedTests:count('passed'),numFailedTests:count('failed'),numPendingTests:count('skipped')+count('pending'),numTodoTests:count('todo'),testResults:[{name:'C:\\repo\\tests\\a.test.ts',status:'passed',assertionResults:cases.map(([fullName,status])=>({fullName,status}))}]};
}
const cmp=(a,b)=>compare(a,inv,b,inv);
test('unchanged non-execution is visible, never qualified',()=>{const r=cmp(report(),report());assert(r.pass);assert.equal(r.unresolved.length,1);assert.equal(r.qualification,'NOT-APPROVED-BY-COMPARISON');});
test('resolved skip passes',()=>assert.equal(cmp(report(),report([['a','passed'],['b','passed']])).resolved.length,1));
test('missing passed or non-executed identity blocks',()=>{assert(!cmp(report(),report([['b','skipped']])).pass);assert(!cmp(report(),report([['a','passed']])).pass);});
test('new nonpassing identity blocks',()=>assert(!cmp(report(),report([['a','passed'],['b','skipped'],['c','todo']])).pass));
test('changed status blocks',()=>assert(!cmp(report(),report([['a','skipped'],['b','skipped']])).pass));
test('new passing identity allowed',()=>assert(cmp(report(),report([['a','passed'],['b','skipped'],['c','passed']])).pass));
test('duplicate identity rejected',()=>assert.throws(()=>cmp(report(),report([['a','passed'],['a','passed']]))));
test('count drift rejected',()=>{const r=report();r.numTotalTests=5;assert.throws(()=>cmp(report(),r));});
test('failed test and unknown status rejected',()=>{assert.throws(()=>cmp(report(),report([['a','failed']])));assert.throws(()=>cmp(report(),report([['a','mystery']])));});
test('missing/duplicate/unexpected suite rejected',()=>{let r=report();r.testResults=[];assert.throws(()=>cmp(report(),r));r=report();r.testResults.push(r.testResults[0]);assert.throws(()=>cmp(report(),r));r=report();r.testResults[0].name='tests/b.test.ts';assert.throws(()=>cmp(report(),r));});
test('renaming an existing test blocks rather than guessing alias',()=>assert(!cmp(report(),report([['renamed','passed'],['b','skipped']])).pass));
