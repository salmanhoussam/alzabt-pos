'use strict';
// Reporting only: preserves all statuses; never grants qualification.
const fs=require('node:fs');
const assert=require('node:assert/strict');
const STATUSES=['passed','failed','skipped','pending','todo'];
const counts=()=>Object.fromEntries(STATUSES.map(k=>[k,0]));
function summarize(report,inventory,manifest){
  const expected=inventory.replace(/^\uFEFF/,'').split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  assert(expected.length>0 && new Set(expected).size===expected.length,'invalid inventory');
  assert.equal(manifest.schema,1,'manifest schema');
  assert(Array.isArray(manifest.groups)&&manifest.groups.length,'no groups');
  const owners=new Map(),ids=new Set(),groups=[];
  for(const g of manifest.groups){
    assert(typeof g.id==='string'&&/^[a-z0-9-]+$/.test(g.id)&&!ids.has(g.id),'invalid or duplicate group id');ids.add(g.id);
    assert(typeof g.label==='string'&&g.label.trim()&&Array.isArray(g.files)&&g.files.length,'invalid group');
    const out={id:g.id,label:g.label,files:0,counts:counts(),nonpassing:[],nonpassingSuites:[]};groups.push(out);
    for(const file of g.files){assert(expected.includes(file)&&!owners.has(file),`unexpected or duplicate mapped file: ${file}`);owners.set(file,out);}
  }
  assert.equal(owners.size,expected.length,'unmapped tracked test files');
  assert(Array.isArray(report.testResults),'missing report suites');
  const seen=new Set(),total=counts();
  for(const f of report.testResults){
    assert(typeof f.name==='string','missing suite path');const name=f.name.replaceAll('\\','/');
    const matches=expected.filter(p=>name===p||name.endsWith('/'+p));assert.equal(matches.length,1,`unexpected or ambiguous report file: ${name}`);
    const path=matches[0];assert(!seen.has(path),`duplicate report file: ${path}`);seen.add(path);
    const g=owners.get(path);g.files++;
    assert(Array.isArray(f.assertionResults),'missing assertion results');
    if(f.status!=='passed'||!f.assertionResults.length)g.nonpassingSuites.push({file:path,status:f.status??'missing',empty:f.assertionResults.length===0});
    for(const a of f.assertionResults){
      assert(STATUSES.includes(a.status),`unknown assertion status: ${path}`);
      const title=a.fullName||a.title;assert(typeof title==='string'&&title.trim(),'missing assertion title');
      g.counts[a.status]++;total[a.status]++;
      if(a.status!=='passed')g.nonpassing.push({file:path,title,status:a.status});
    }
  }
  assert.equal(seen.size,expected.length,'missing report files');
  const n=Object.values(total).reduce((a,b)=>a+b,0);
  assert(n>0,'no assertions');
  for(const [k,v] of Object.entries({numTotalTests:n,numPassedTests:total.passed,numFailedTests:total.failed,numPendingTests:total.skipped+total.pending,numTodoTests:total.todo}))assert.equal(report[k],v,`report count mismatch: ${k}`);
  assert(typeof report.success==='boolean','missing report success');
  return {scope:'SERVICE-REPORTING-ONLY',qualification:'NOT-EVALUATED',reportSuccess:report.success,classification:manifest.classification,files:seen.size,counts:total,groups};
}
function markdown(r){
  const rows=r.groups.map(g=>`| ${g.label.replaceAll('|','\\|').replace(/[\r\n]/g,' ')} | ${g.files} | ${g.counts.passed} | ${g.counts.failed} | ${g.counts.skipped+g.counts.pending+g.counts.todo} | ${g.nonpassingSuites.length} |`);
  return ['## Application service report — reporting only', '', 'Primary file grouping is provisional; strict qualification gates are unchanged.', '', `Vitest report success: ${r.reportSuccess}`, '', '| Service | Files | Passed | Failed | Not executed | Nonpassing/empty suites |','|---|---:|---:|---:|---:|---:|',...rows,`| **Total** | **${r.files}** | **${r.counts.passed}** | **${r.counts.failed}** | **${r.counts.skipped+r.counts.pending+r.counts.todo}** | **${r.groups.reduce((n,g)=>n+g.nonpassingSuites.length,0)}** |`,'','Full assertion details remain in full.json and service-report.json. No new test run or qualification is implied.',''].join('\n');
}
module.exports={summarize,markdown};
if(require.main===module){
  const [report,inventory,manifest,jsonOut,mdOut]=process.argv.slice(2);
  const read=p=>fs.readFileSync(p,'utf8').replace(/^\uFEFF/,'');
  try{assert(report&&inventory&&manifest&&jsonOut&&mdOut,'five paths required');const r=summarize(JSON.parse(read(report)),read(inventory),JSON.parse(read(manifest)));fs.writeFileSync(jsonOut,JSON.stringify(r,null,2)+'\n');fs.writeFileSync(mdOut,markdown(r));console.log(markdown(r));}
  catch(e){if(jsonOut)fs.writeFileSync(jsonOut,JSON.stringify({scope:'SERVICE-REPORTING-ONLY',error:e.message,qualification:'NOT-EVALUATED'},null,2)+'\n');console.error(e.message);process.exitCode=1;}
}
