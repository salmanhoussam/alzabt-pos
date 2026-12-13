'use strict';
// Comparison only. Unlike the unchanged strict application gate, this reports
// unchanged non-executed baseline assertions without calling them passed.
const fs = require('node:fs');
const assert = require('node:assert/strict');
function index(report, inventory) {
  const files = inventory.replace(/^\uFEFF/, '').split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  assert(files.length && new Set(files).size === files.length, 'invalid inventory');
  assert.equal(report.success, true, 'report execution not successful');
  assert(Array.isArray(report.testResults), 'missing suites');
  const suites = new Set(), cases = new Map();
  const counts = {passed:0, failed:0, skipped:0, pending:0, todo:0};
  for (const suite of report.testResults) {
    assert.equal(typeof suite.name, 'string', 'missing suite name');
    const name = suite.name.replaceAll('\\', '/');
    const matches = files.filter(f=>name===f || name.endsWith('/'+f));
    assert.equal(matches.length,1,`unexpected or ambiguous suite: ${name}`);
    const f=matches[0]; assert(!suites.has(f),`duplicate suite: ${f}`); suites.add(f);
    assert.equal(suite.status,'passed',`nonpassing suite: ${f}`);
    assert(Array.isArray(suite.assertionResults) && suite.assertionResults.length,`empty suite: ${f}`);
    for (const t of suite.assertionResults) {
      assert(typeof t.fullName==='string' && t.fullName.trim(),`missing full title: ${f}`);
      assert(Object.hasOwn(counts,t.status),`unknown status: ${f} ${t.fullName}`);
      const key=JSON.stringify([f,t.fullName]);
      assert(!cases.has(key),`duplicate assertion: ${key}`);
      cases.set(key,t.status); counts[t.status]++;
    }
  }
  assert.equal(suites.size,files.length,'missing suites');
  assert(cases.size>0,'no assertions');
  for (const [field,n] of Object.entries({numTotalTests:cases.size,numPassedTests:counts.passed,numFailedTests:counts.failed,numPendingTests:counts.skipped+counts.pending,numTodoTests:counts.todo})) assert.equal(report[field],n,`count mismatch: ${field}`);
  assert.equal(counts.failed,0,'failed assertions in report');
  return {cases,counts,suites:suites.size};
}
function compare(base,baseFiles,current,currentFiles) {
  const b=index(base,baseFiles), c=index(current,currentFiles);
  const missing=[], changed=[], newNonpassing=[], added=[], unresolved=[], resolved=[];
  for (const [key,status] of b.cases) {
    if (!c.cases.has(key)) missing.push(JSON.parse(key));
    else if (status!==c.cases.get(key)) {
      const change={identity:JSON.parse(key),from:status,to:c.cases.get(key)};
      if (status!=='passed' && change.to==='passed') resolved.push(change);
      else changed.push(change);
    }
  }
  for (const [key,status] of c.cases) {
    if (!b.cases.has(key)) {
      added.push(JSON.parse(key));
      if (status!=='passed') newNonpassing.push({identity:JSON.parse(key),status});
    }
    if (status!=='passed') unresolved.push({identity:JSON.parse(key),status});
  }
  return {scope:'PAIRED-COMPARISON-ONLY',qualification:'NOT-APPROVED-BY-COMPARISON',base:{suites:b.suites,counts:b.counts},current:{suites:c.suites,counts:c.counts},missing,changed,newNonpassing,added,unresolved,resolved,pass:!missing.length&&!changed.length&&!newNonpassing.length};
}
module.exports={compare,index};
if (require.main===module) {
  const [b,bf,c,cf,out]=process.argv.slice(2);
  try {
    assert(b&&bf&&c&&cf&&out,'expected base/report inventories, current report and output');
    const json=p=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
    const result=compare(json(b),fs.readFileSync(bf,'utf8'),json(c),fs.readFileSync(cf,'utf8'));
    fs.writeFileSync(out,JSON.stringify(result,null,2)+'\n');
    console.log(JSON.stringify(result));
    if (!result.pass) process.exitCode=1;
  } catch(e) {
    if(out) fs.writeFileSync(out,JSON.stringify({scope:'PAIRED-COMPARISON-ONLY',pass:false,error:e.message},null,2)+'\n');
    console.error(e); process.exitCode=1;
  }
}
