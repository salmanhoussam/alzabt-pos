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
