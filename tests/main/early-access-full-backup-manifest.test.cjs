'use strict';
// Synthetic stable-parent fixtures. Real filesystem operations, not Electron.
// ALZABT_BACKUP_TEST_NATIVE=1 selects native better-sqlite3 under Node.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const base = path.resolve(__dirname, '../../src/persistence');
class SqlitePort {
  constructor(filename, options = {}) {
    if (options.fileMustExist && !fs.existsSync(filename)) throw Error('Missing database');
    this.db = new (require('node:sqlite').DatabaseSync)(filename, {readOnly: options.readonly === true});
  }
  prepare(sql) { return this.db.prepare(sql); }
  exec(sql) { return this.db.exec(sql); }
  pragma(sql, options) { const rows = this.db.prepare(`PRAGMA ${sql}`).all(); return options?.simple ? Object.values(rows[0] || {})[0] : rows; }
  defaultSafeIntegers() {} // minimal fixture, no money arithmetic claim
  transaction(fn) { return {immediate:()=>{this.exec('BEGIN IMMEDIATE');try{const r=fn();this.exec('COMMIT');return r;}catch(e){this.exec('ROLLBACK');throw e;}}}; }
  close() { this.db.close(); }
}
const Database = process.env.ALZABT_BACKUP_TEST_NATIVE === '1' ? require('better-sqlite3') : SqlitePort;
function modules(overrides = {}) {
  const cache = new Map();
  function load(name) {
    if (cache.has(name)) return cache.get(name).exports;
    assert.ok(['backupPackage.ts','backup.ts','db.ts','migrations.ts'].includes(name), `Unexpected import: ${name}`);
    const file=path.join(base,name),mod={exports:{}};cache.set(name,mod);
    const js=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
    vm.runInThisContext(`(function(require,module,exports){${js}\n})`,{filename:file})(id=>id==='better-sqlite3'?Database:id==='node:fs'&&name==='backupPackage.ts'?{...fs,...overrides}:id.startsWith('./')?load(id.slice(2)+'.ts'):require(id),mod,mod.exports);
    return mod.exports;
  }
  return {...load('backupPackage.ts'),...load('db.ts')};
}
const token='11111111-1111-4111-8111-111111111111';
const migrations=[{version:1,name:'manifest-fixture',sql:'CREATE TABLE sales (id INTEGER PRIMARY KEY, amount INTEGER NOT NULL) STRICT'}];
const competitor=Buffer.from('synthetic independent manifest');
function fixture(t,overrides={}) {
  const m=modules(overrides),root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'alzabt-ea-manifest-'));
  const db=m.openDatabase(path.join(root,'source.sqlite'),migrations);
  t.after(()=>{db.close();fs.rmSync(root,{recursive:true,force:true});});
  db.exec('CREATE TABLE early_access_ledger_identity(id INTEGER PRIMARY KEY, token TEXT NOT NULL) STRICT; INSERT INTO sales VALUES (1,123)');
  db.prepare('INSERT INTO early_access_ledger_identity VALUES (1,?)').run(token);
  const userData=path.join(root,'userdata');fs.mkdirSync(userData);
  const dest=path.join(root,'package');
  const opts={userDataDir:userData,destDir:dest,now:new Date('2026-12-08T00:00:00Z'),appVersion:'test',migrations,expectedEarlyAccessToken:token};
  const stages=()=>fs.readdirSync(root).filter(n=>n.startsWith('package.partial-')).map(n=>path.join(root,n));
  const build=port=>m.createFullBackup(db,{...opts,fs:port});
  function verify(p){assert.equal(m.verifyBackupPackage(p,{migrations}).complete,true);const d=new Database(path.join(p,'ledger.sqlite'),{readonly:true,fileMustExist:true});try{assert.equal(Number(d.prepare('SELECT amount FROM sales').get().amount),123);assert.equal(d.prepare('SELECT token FROM early_access_ledger_identity').get().token,token);}finally{d.close();}}
  return {...m,root,dest,opts,stages,build,verify,db};
}
function identity(p){const s=fs.lstatSync(p,{bigint:true});return `${s.dev}:${s.ino}:${s.birthtimeNs}`;}
for(const kind of ['temporary','final']) test(`EA late ${kind} manifest collision preserves competing bytes and identity`,t=>{
  const f=fixture(t),p=f.nodeBackupFs;let hit=0,originalId,originalPath;
  function inject(target){hit++;originalPath=target;fs.writeFileSync(target,competitor,{flag:'wx'});originalId=identity(target);}
  // Legacy hooks also inject the identical race on the uncorrected implementation.
  const port={...p,writeFile(target,data){if(kind==='temporary'&&path.basename(target)==='manifest.json.tmp')inject(target);p.writeFile(target,data);},rename(from,to){if(kind==='final'&&path.basename(to)==='manifest.json')inject(to);p.rename(from,to);},writeFileExclusive(target,data){if(kind==='temporary')inject(target);p.writeFileExclusive(target,data);},publishFileNoReplace(from,to){if(kind==='final')inject(to);p.publishFileNoReplace(from,to);}};
  let failure;try{f.build(port);}catch(e){failure=e;}
  assert.equal(hit,1,'Collision seam was reached');
  assert.equal(fs.existsSync(f.dest),false,'A colliding manifest must not publish a package');
  assert.ok(failure instanceof f.BackupPackageError);assert.equal(f.stages().length,1);
  assert.deepEqual(fs.readFileSync(originalPath),competitor);assert.equal(identity(originalPath),originalId);
});
test('EA successful manifest publication produces a verified package with no temporary alias',t=>{
  const f=fixture(t);const result=f.build();assert.equal(result.path,f.dest);f.verify(f.dest);assert.deepEqual(f.stages(),[]);
  assert.equal(fs.existsSync(path.join(f.dest,'manifest.json.tmp')),false);assert.equal(fs.statSync(path.join(f.dest,'manifest.json')).nlink,1);
});
test('EA manifest link failure preserves staging and does not fall back to replacing rename',t=>{
  let attempts=0;const f=fixture(t,{linkSync(){attempts++;throw Object.assign(Error('synthetic manifest link unavailable'),{code:'ENOTSUP'});}});
  assert.throws(()=>f.build(),/synthetic manifest link unavailable/);assert.equal(attempts,1);assert.equal(fs.existsSync(f.dest),false);
  const [stage]=f.stages();assert.ok(stage);assert.ok(fs.existsSync(path.join(stage,'manifest.json.tmp')));assert.equal(fs.existsSync(path.join(stage,'manifest.json')),false);
});
test('EA manifest cleanup failure preserves both names and refuses directory publication',t=>{
  const f=fixture(t,{unlinkSync(){throw Error('synthetic manifest cleanup refusal');}});
  assert.throws(()=>f.build(),/synthetic manifest cleanup refusal/);assert.equal(fs.existsSync(f.dest),false);
  const [stage]=f.stages();assert.ok(stage);const tmp=path.join(stage,'manifest.json.tmp'),final=path.join(stage,'manifest.json');
  assert.deepEqual(fs.readFileSync(tmp),fs.readFileSync(final));assert.equal(fs.statSync(final).nlink,2);
});
test('ordinary manifest publication retains its existing write and rename path',t=>{
  const f=fixture(t),p=f.nodeBackupFs;let wrote=0,renamed=0;
  const port={...p,writeFile(target,data){wrote++;p.writeFile(target,data);},rename(from,to){renamed++;p.rename(from,to);},writeFileExclusive(){throw Error('unexpected EA operation');},publishFileNoReplace(){throw Error('unexpected EA operation');}};
  const result=f.createFullBackup(f.db,{...f.opts,expectedEarlyAccessToken:undefined,fs:port});
  assert.equal(result.path,f.dest);assert.equal(wrote,1);assert.equal(renamed,2);f.verify(f.dest);
});

// Asset/settings exclusive-copy regressions. Stable synthetic parent only.
function seedPackageFiles(f) {
  const branding=path.join(f.opts.userDataDir,'branding'),frozen=path.join(branding,'frozen');
  fs.mkdirSync(frozen,{recursive:true});
  const frozenBytes=Buffer.from('synthetic frozen logo');
  const frozenName=require('node:crypto').createHash('sha256').update(frozenBytes).digest('hex').slice(0,32)+'.png';
  const files=[
    {relative:'settings.json',source:path.join(f.opts.userDataDir,'settings.json'),bytes:Buffer.from('{"language":"ar"}')},
    {relative:'branding/live/shop.png',source:path.join(branding,'shop.png'),bytes:Buffer.from('synthetic live logo')},
    {relative:'branding/frozen/'+frozenName,source:path.join(frozen,frozenName),bytes:frozenBytes},
  ];
  for(const entry of files)fs.writeFileSync(entry.source,entry.bytes,{flag:'wx'});
  f.db.exec('CREATE TABLE company_profile(logo_path TEXT); CREATE TABLE invoices(issuer_snapshot_json TEXT)');
  f.db.prepare('INSERT INTO company_profile VALUES (?)').run('shop.png');
  f.db.prepare('INSERT INTO invoices VALUES (?)').run(JSON.stringify({logo_asset:frozenName}));
  return files;
}
for(const index of [0,1,2]) test(`EA exclusive copy refuses a late ${['settings','live logo','frozen logo'][index]} collision`,t=>{
  const f=fixture(t),files=seedPackageFiles(f),p=f.nodeBackupFs;let hits=0,target,originalId;
  function inject(from,to){if(from===files[index].source){hits++;target=to;fs.writeFileSync(to,competitor,{flag:'wx'});originalId=identity(to);}}
  const port={...p,copyFile(from,to){inject(from,to);p.copyFile(from,to);},copyFileExclusive(from,to,limit){inject(from,to);p.copyFileExclusive(from,to,limit);}};
  let failure;try{f.build(port);}catch(e){failure=e;}
  assert.equal(hits,1);assert.ok(failure instanceof f.BackupPackageError,'collision must refuse publication');
  assert.equal(fs.existsSync(f.dest),false);assert.equal(f.stages().length,1);
  assert.deepEqual(fs.readFileSync(target),competitor);assert.equal(identity(target),originalId);
  for(const entry of files)assert.deepEqual(fs.readFileSync(entry.source),entry.bytes);
});
test('EA stable exclusive copies include settings and both logos',t=>{
  const f=fixture(t),files=seedPackageFiles(f);const result=f.build();f.verify(result.path);
  for(const entry of files)assert.deepEqual(fs.readFileSync(path.join(result.path,...entry.relative.split('/'))),entry.bytes);
  assert.deepEqual(f.stages(),[]);
});
test('EA changed source after copy refuses without retrying or deleting staged bytes',t=>{
  const f=fixture(t),files=seedPackageFiles(f),p=f.nodeBackupFs;let hits=0,target;
  function churn(from,to){if(from===files[1].source){hits++;target=to;fs.writeFileSync(from,'changed source '+hits);}}
  const port={...p,copyFile(from,to){p.copyFile(from,to);churn(from,to);},copyFileExclusive(from,to,limit){p.copyFileExclusive(from,to,limit);churn(from,to);}};
  assert.throws(()=>f.build(port),f.BackupPackageError);assert.equal(hits,1);assert.equal(fs.existsSync(f.dest),false);
  assert.deepEqual(fs.readFileSync(target),files[1].bytes);assert.equal(f.stages().length,1);
});
test('EA invalid copied settings are retained and publication refuses',t=>{
  const f=fixture(t),files=seedPackageFiles(f);fs.writeFileSync(files[0].source,'{invalid');
  assert.throws(()=>f.build(),f.BackupPackageError);assert.equal(fs.existsSync(f.dest),false);
  const [stage]=f.stages();assert.equal(fs.readFileSync(path.join(stage,'settings.json'),'utf8'),'{invalid');
});
test('EA frozen content mismatch retains staging and refuses publication',t=>{
  const f=fixture(t),files=seedPackageFiles(f);fs.writeFileSync(files[2].source,'wrong frozen content');
  assert.throws(()=>f.build(),f.BackupPackageError);assert.equal(fs.existsSync(f.dest),false);
  const [stage]=f.stages();assert.equal(fs.readFileSync(path.join(stage,...files[2].relative.split('/')),'utf8'),'wrong frozen content');
});
test('ordinary backup retains retry and incomplete-settings behavior',t=>{
  const f=fixture(t),files=seedPackageFiles(f),p=f.nodeBackupFs;let copies=0;
  fs.writeFileSync(files[0].source,'{invalid');
  const port={...p,copyFile(from,to){p.copyFile(from,to);if(from===files[1].source&&++copies===1)fs.writeFileSync(from,'settled replacement');},copyFileExclusive(){throw Error('unexpected EA copy');}};
  const result=f.createFullBackup(f.db,{...f.opts,expectedEarlyAccessToken:undefined,fs:port});
  assert.equal(copies,2);assert.equal(result.manifest.settings,'invalid-at-source');assert.equal(fs.existsSync(path.join(f.dest,'settings.json')),false);
  assert.equal(fs.readFileSync(path.join(f.dest,...files[1].relative.split('/')),'utf8'),'settled replacement');f.verify(f.dest);
});

// Inject faults at the actual node:fs descriptor operations, not BackupFs.copyFileExclusive.
// Target a multi-chunk live logo: settings are capped at one 64 KiB copy chunk.
// Hashing and SQLite retain their real paths.
for (const fault of ['partial-write','read-error','write-error','fsync-error','source-change']) {
  test('EA exclusive live logo copy retains actual staged bytes on '+fault, t => {
    const chunk=64*1024;
    const original=Buffer.alloc(chunk+4096,0x61);
    const changed=Buffer.from(original);
    changed[chunk+10]=0x62;
    let sourcePath,sourceFd,targetFd,targetPath,targetIdentity;
    let active=false,reads=0,writes=0,hits=0;
    const closed=new Set();
    const fail=()=>{hits++;throw Object.assign(Error('synthetic copy '+fault),{code:'EIO'});};
    const overrides={
      openSync(file,flags,...args){
        const fd=fs.openSync(file,flags,...args);
        if(file===sourcePath&&flags==='r'&&!targetPath)sourceFd=fd;
        if(typeof file==='string'&&flags==='wx'&&path.basename(file)==='shop.png'){
          assert.ok(sourceFd!==undefined,'copy source opened first');
          assert.equal(targetPath,undefined,'no retry of exclusive destination');
          targetFd=fd;targetPath=file;targetIdentity=identity(file);active=true;
        }
        return fd;
      },
      readSync(fd,buffer,offset,length,position){
        if(active&&fd===sourceFd){
          reads++;
          if(fault==='read-error'&&reads===2)fail();
          if(fault==='source-change'&&reads===2){
            // Change the second chunk while the source descriptor is still open.
            fs.writeFileSync(sourcePath,changed);
            hits++;
          }
        }
        return fs.readSync(fd,buffer,offset,length,position);
      },
      writeFileSync(fd,data,...args){
        if(active&&fd===targetFd){
          writes++;
          if(fault==='partial-write'&&writes===1){
            fs.writeFileSync(fd,data.subarray(0,17));
            fail();
          }
          if(fault==='write-error'&&writes===2)fail();
        }
        return fs.writeFileSync(fd,data,...args);
      },
      fsyncSync(fd){
        if(active&&fd===targetFd&&fault==='fsync-error')fail();
        return fs.fsyncSync(fd);
      },
      closeSync(fd){
        fs.closeSync(fd);
        if(targetPath&&fd===targetFd&&active){closed.add('target');active=false;}
        if(targetPath&&fd===sourceFd&&!closed.has('source'))closed.add('source');
      },
    };
    const f=fixture(t,overrides);
    const files=seedPackageFiles(f);
    sourcePath=files[1].source;
    assert.ok(original.length>chunk&&original.length<=f.LIMITS.assetBytes,'fixture must admit multiple copy chunks');
    fs.writeFileSync(sourcePath,original);
    const originalIdentity=identity(sourcePath);
    let failure;
    try{f.build();}catch(e){failure=e;}
    assert.equal(hits,1,'exact fault seam reached once; reads='+reads+' writes='+writes+' target='+String(targetPath)+' failure='+String(failure));
    assert.ok(failure instanceof f.BackupPackageError,'must refuse package');
    assert.match(failure.message,fault==='source-change'?/copy changed during backup/:new RegExp('synthetic copy '+fault));
    assert.equal(fs.existsSync(f.dest),false);
    const stages=f.stages();assert.equal(stages.length,1);
    assert.equal(targetPath,path.join(stages[0],...files[1].relative.split('/')));
    assert.equal(identity(targetPath),targetIdentity,'same staged object retained');
    assert.deepEqual([...closed].sort(),['source','target'],'both transfer descriptors closed');
    assert.equal(fs.existsSync(path.join(stages[0],'ledger.sqlite')),true);
    assert.equal(fs.existsSync(path.join(stages[0],'manifest.json')),false);
    assert.equal(fs.existsSync(path.join(stages[0],'manifest.json.tmp')),false);
    const expected=fault==='partial-write'?original.subarray(0,17):
      fault==='read-error'||fault==='write-error'?original.subarray(0,chunk):
      fault==='source-change'?changed:original;
    assert.deepEqual(fs.readFileSync(targetPath),expected);
    assert.deepEqual(fs.readFileSync(sourcePath),fault==='source-change'?changed:original);
    assert.equal(identity(sourcePath),originalIdentity);
  });
}
