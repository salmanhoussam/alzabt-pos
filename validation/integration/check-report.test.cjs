'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {check} = require('./check-report.cjs');
const make = () => ({success:true,numTotalTests:1,numPassedTests:1,numFailedTests:0,numPendingTests:0,numTodoTests:0,testResults:[{name:'C:\\runner\\tests\\fixture.test.ts',status:'passed',assertionResults:[{fullName:'fixture',status:'passed'}]}]});
const inventory = 'tests/fixture.test.ts\n';
test('accept full matching report',()=>assert.deepEqual(check(make(),inventory),{suites:1,tests:1}));
test('reject empty inventory',()=>assert.throws(()=>check(make(),'')));
test('reject missing suite',()=>assert.throws(()=>check(make(),inventory+'tests/missing.test.ts\n')));
test('reject skipped case',()=>{const r=make();r.testResults[0].assertionResults[0].status='skipped';assert.throws(()=>check(r,inventory));});
test('reject duplicate suite',()=>{const r=make();r.testResults.push(r.testResults[0]);assert.throws(()=>check(r,inventory));});
test('reject inaccurate total',()=>{const r=make();r.numTotalTests=2;assert.throws(()=>check(r,inventory));});
test('reject failed suite',()=>{const r=make();r.testResults[0].status='failed';assert.throws(()=>check(r,inventory));});

test('reject empty assertion identity',()=>{const r=make();r.testResults[0].assertionResults[0].fullName='';assert.throws(()=>check(r,inventory));});
test('reject duplicate assertion identity',()=>{const r=make();r.testResults[0].assertionResults.push({...r.testResults[0].assertionResults[0]});r.numTotalTests=r.numPassedTests=2;assert.throws(()=>check(r,inventory));});

test('lists all nonpassing assertions and still rejects the report',()=>{
  const r=make();r.testResults[0].assertionResults=[{fullName:'first',status:'skipped'},{fullName:'second',status:'todo'}];
  r.numTotalTests=2;r.numPassedTests=0;r.numPendingTests=1;r.numTodoTests=1;
  assert.throws(()=>check(r,inventory),e=>e.message.includes('first')&&e.message.includes('second')&&e.message.includes('skipped')&&e.message.includes('todo'));
});
