'use strict';
// Diagnostic only, applied to a disposable worktree. No changes to product or verdict conditions.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),crypto=require('node:crypto');
const [root,out]=process.argv.slice(2);
if(!root||!out)throw Error('root and evidence directory required');
const p=path.join(root,'tests/application/collectionDocuments.test.ts');
const original=fs.readFileSync(p);
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const source=original.toString('utf8');
const newline=source.includes('\r\n')?'\r\n':'\n';
const anchor='    const both = await Promise.all([run(o1.id, "col-race-key-0001"), run(o2.id, "col-race-key-0002")]);';
const childAnchor='        p.on("close", () => resolve(JSON.parse(s.trim())));';
if(source.split(anchor).length!==2||source.split(childAnchor).length!==2)throw Error('diagnostic anchors mismatch');
const changed=source.replace(anchor,anchor+newline+'    console.log("COL-RACE-OUTCOMES", JSON.stringify(both));').replace(childAnchor,[
'        let err = "";',
'        p.stderr.on("data", (d) => (err += d));',
'        p.on("close", (exit, signal) => {',
'          console.log("COL-RACE-CHILD", JSON.stringify({ key, exit, signal, stdout: s, stderr: err }));',
'          try { resolve(JSON.parse(s.trim())); } catch (e) { reject(e); }',
'        });'].join(newline));
fs.mkdirSync(out,{recursive:true});
fs.writeFileSync(path.join(out,'diagnostic-source.json'),JSON.stringify({originalSha256:sha(original),diagnosticSha256:sha(Buffer.from(changed)),scope:'logging only, original assertions retained'},null,2)+'\n');
let rows=[];
try {
 fs.writeFileSync(p,changed);
 for(let i=1;i<=5;i++){
  const report=path.join(out,'attempt-'+i+'.json');
  const r=cp.spawnSync(process.execPath,[path.join(root,'node_modules/vitest/vitest.mjs'),'run','tests/application/collectionDocuments.test.ts','-t','two REAL processes collecting two debts at once','--reporter=verbose','--reporter=json','--outputFile.json='+report],{cwd:root,encoding:'utf8',timeout:180000,maxBuffer:16*1024*1024});
  const log=(r.stdout||'')+'\n--- stderr ---\n'+(r.stderr||'')+'\n'+(r.error?String(r.error):'');
  fs.writeFileSync(path.join(out,'attempt-'+i+'.log'),log);
  let result=null;try{result=JSON.parse(fs.readFileSync(report,'utf8'));}catch{}
  const matched=(result?.testResults||[]).flatMap(f=>f.assertionResults||[]).filter(a=>String(a.fullName||a.title).includes('two REAL processes collecting two debts at once'));
  const ok=r.status===0&&!r.error&&matched.length===1&&matched[0].status==='passed'&&result.numPassedTests===1&&result.numFailedTests===0;
  const row={attempt:i,status:r.status,signal:r.signal,error:r.error?String(r.error):null,matched:matched.map(a=>({name:a.fullName||a.title,status:a.status,failureMessages:a.failureMessages})),ok};
  rows.push(row);console.log(JSON.stringify(row));console.log(log);
 }
}finally{
 fs.writeFileSync(p,original);
 const restored=sha(fs.readFileSync(p))===sha(original);
 fs.writeFileSync(path.join(out,'summary.json'),JSON.stringify({attempts:rows,restored,pass:rows.length===5&&rows.every(x=>x.ok)&&restored},null,2)+'\n');
 if(!restored||rows.length!==5||rows.some(x=>!x.ok))process.exitCode=1;
}
