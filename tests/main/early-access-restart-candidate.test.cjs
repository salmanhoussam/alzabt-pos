'use strict';
// Real SQLite files through the Node SQLite adapter. No Electron, installer,
// merchant profile or better-sqlite3 ABI involved in this focused test.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { DatabaseSync } = require('node:sqlite');
const root = path.resolve(__dirname, '../..');
class SqlitePort {
  constructor(filename, opts = {}) {
    if (opts.fileMustExist && !fs.existsSync(filename)) throw Error('missing');
    this.db = new DatabaseSync(filename, {readOnly: opts.readonly === true});
  }
  prepare(sql) { return this.db.prepare(sql); }
  exec(sql) { return this.db.exec(sql); }
  close() { this.db.close(); }
  pragma(sql, opts) { const result = this.db.prepare(`PRAGMA ${sql}`).all(); return opts?.simple ? Object.values(result[0] || {})[0] : result; }
  defaultSafeIntegers() { /* small fixture values are safe; not a money arithmetic test */ }
  transaction(fn) { const immediate = () => { this.exec('BEGIN IMMEDIATE'); try { const result = fn(); this.exec('COMMIT'); return result; } catch(e) { this.exec('ROLLBACK'); throw e; } }; return {immediate}; }
}
const cache = new Map();
function load(relative) {
  const file = path.resolve(root, relative);
  if (cache.has(file)) return cache.get(file).exports;
  const mod = {exports:{}}; cache.set(file,mod);
  const js = ts.transpileModule(fs.readFileSync(file,'utf8'), {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
  vm.runInThisContext(`(function(require,module,exports){${js}\n})`, {filename:file})(id => {
    if (id === 'better-sqlite3') return SqlitePort;
    if (id.startsWith('.')) return load(path.resolve(path.dirname(file),id+'.ts'));
    return require(id);
  },mod,mod.exports);
  return mod.exports;
}
const profile = load('src/main/earlyAccessProfileAdmission.ts');
const binding = load('src/main/earlyAccessLedgerIdentity.ts');
const preflight = load('src/main/earlyAccessLedgerPreflight.ts'); // WP-SQ1: the live readonly preflight was removed
function lockDir(a){ const d=path.join(path.dirname(a.profile),'Alzabt-POS-Early-Access-p2.lock'); fs.mkdirSync(d,{recursive:true}); return d; }
const {openDatabase} = load('src/persistence/db.ts');
const {snapshotDatabase} = load('src/persistence/backup.ts');
const migrations = [{version:1,name:'test-only',sql:'CREATE TABLE sales (id INTEGER PRIMARY KEY, amount INTEGER NOT NULL) STRICT;'}];
function fixture(t) { const p=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'alzabt-ea-restart-')); t.after(()=>fs.rmSync(p,{recursive:true,force:true})); return p; }
function ledger(a){ return path.join(a.profile,'alzabt-pos-ledger.sqlite'); }
function open(a, existing) {
  const p=ledger(a), id=profile.reserveEarlyAccessLedger(a,p,existing);
  preflight.preflightEarlyAccessLedgerSnapshot(p,a,lockDir(a));
  const db=openDatabase(p,migrations,{fileMustExist:true,beforeWrite(d){profile.assertEarlyAccessReservedFile(a,id); if(a.fresh) binding.assertEarlyAccessEmptyLedger(d); else binding.assertEarlyAccessLedgerToken(d,a.ledgerToken);}});
  try {
    if(a.fresh){binding.initializeEarlyAccessLedgerToken(db,a);fs.writeFileSync(path.join(a.profile,'ledger.json'),'fixture marker',{flag:'wx'});}
    profile.finishEarlyAccessLedger(a,id);
    return db;
  } catch(e){db.close();throw e;}
}
function init(p){ const a=profile.admitEarlyAccessProfile(p); const db=open(a,false); db.prepare('INSERT INTO sales VALUES (1,123)').run(); db.close(); return a; }
// WP-CI-R2d (Abbas, review of b1af713, finding 2): bind the retained path to the report and OBSERVE it.
// The refusal's retained path must be the report's staging, lie in this profile's lock directory, exist
// as a plain directory, and list exactly the reported entries with their reported kinds and sizes; the
// staged ledger copy must be present with origin "copied". An observation after the refusal, not an
// ownership or race-free guarantee.
function retainedBoundToReport(e,a){
  const r=e&&e.report;
  if(typeof e.retained!=='string'||!r||r.consistent!==true||e.retained!==r.staging) return false;
  if(path.dirname(e.retained)!==lockDir(a)||!path.basename(e.retained).startsWith(preflight.PREFLIGHT_STAGING_PREFIX)) return false;
  const d=fs.lstatSync(e.retained); if(!d.isDirectory()||d.isSymbolicLink()) return false;
  const names=r.entries.map(x=>x.name).sort();
  if(JSON.stringify(fs.readdirSync(e.retained).sort())!==JSON.stringify(names)) return false;
  if(!r.entries.some(x=>x.name==='ledger.sqlite'&&x.origin==='copied')) return false;
  return r.entries.every(x=>{const s=fs.lstatSync(path.join(e.retained,x.name));return x.kind==='file'&&s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&String(s.size)===x.size;});
}
test('fresh ledger reopens repeatedly with its recorded sale and stable token',t=>{const p=fixture(t),a=init(p);for(let i=0;i<3;i++){const b=profile.admitEarlyAccessProfile(p);assert.equal(b.fresh,false);assert.equal(b.ledgerToken,a.ledgerToken);const db=open(b,true);try{assert.equal(db.prepare('SELECT amount FROM sales').get().amount,123);}finally{db.close();}}});
test('existing unclaimed profile is not adopted or modified',t=>{const p=fixture(t),q=path.join(p,profile.EARLY_ACCESS_PROFILE);fs.mkdirSync(q);fs.writeFileSync(path.join(q,'alzabt-pos-ledger.sqlite'),'foreign');assert.throws(()=>profile.admitEarlyAccessProfile(p));assert.equal(fs.readFileSync(path.join(q,'alzabt-pos-ledger.sqlite'),'utf8'),'foreign');assert.equal(fs.existsSync(path.join(p,profile.EARLY_ACCESS_IDENTITY)),false);});
test('interrupted first launch refuses rather than guessing',t=>{const p=fixture(t);const a=profile.admitEarlyAccessProfile(p);profile.reserveEarlyAccessLedger(a,ledger(a),false);assert.throws(()=>profile.admitEarlyAccessProfile(p));});
test('missing established ledger refuses without recreating it',t=>{const p=fixture(t),a=init(p);fs.unlinkSync(ledger(a));assert.throws(()=>profile.admitEarlyAccessProfile(p));assert.equal(fs.existsSync(ledger(a)),false);});
test('missing profile with surviving external identity refuses',t=>{const p=fixture(t),a=init(p);fs.renameSync(a.profile,a.profile+'.retained');assert.throws(()=>profile.admitEarlyAccessProfile(p));assert.equal(fs.existsSync(a.profile),false);});
test('missing anchor with surviving profile refuses',t=>{const p=fixture(t),a=init(p);fs.renameSync(a.anchor,a.anchor+'.retained');assert.throws(()=>profile.admitEarlyAccessProfile(p));});
test('ledger replacement by rename refuses at admission',t=>{const p=fixture(t),a=init(p);fs.renameSync(ledger(a),ledger(a)+'.retained');fs.copyFileSync(ledger(a)+'.retained',ledger(a));assert.throws(()=>profile.admitEarlyAccessProfile(p));});
test('foreign SQLite data copied in-place refuses at read-only token check',t=>{const p=fixture(t),a=init(p),q=fixture(t),b=init(q);fs.copyFileSync(ledger(b),ledger(a));const bytes=fs.readFileSync(ledger(a));const admitted=profile.admitEarlyAccessProfile(p);assert.throws(()=>open(admitted,true),e=>e instanceof preflight.EarlyAccessPreflightRefusal && e.reason === "Early Access ledger identity refused" && e.cause instanceof binding.EarlyAccessLedgerTokenRefusal && retainedBoundToReport(e,admitted));assert.deepEqual(fs.readFileSync(ledger(a)),bytes);});
test('fresh reservation refuses adoption of a nonempty SQLite schema',t=>{const p=fixture(t),a=profile.admitEarlyAccessProfile(p);const id=profile.reserveEarlyAccessLedger(a,ledger(a),false);const d=new SqlitePort(ledger(a));d.exec('CREATE TABLE foreign_data(x INTEGER)');d.close();assert.throws(()=>openDatabase(ledger(a),migrations,{fileMustExist:true,beforeWrite(db){profile.assertEarlyAccessReservedFile(a,id);binding.assertEarlyAccessEmptyLedger(db);}}));});
test('replaced or corrupt ready record refuses',t=>{const p=fixture(t),a=init(p);const r=path.join(a.anchor,'ready.json');fs.appendFileSync(r,'\n');assert.throws(()=>profile.admitEarlyAccessProfile(p));});
test('hard-linked ledger refuses',t=>{const p=fixture(t),a=init(p);fs.linkSync(ledger(a),ledger(a)+'.link');assert.throws(()=>profile.admitEarlyAccessProfile(p));});
test('backup export retains the exact ledger identity and sale',t=>{const p=fixture(t),a=init(p),b=profile.admitEarlyAccessProfile(p),db=open(b,true);const target=path.join(p,'backup.sqlite');try{snapshotDatabase(db,target);}finally{db.close();}const copy=new SqlitePort(target,{readonly:true,fileMustExist:true});try{binding.assertEarlyAccessLedgerToken(copy,a.ledgerToken);assert.equal(copy.prepare('SELECT amount FROM sales').get().amount,123);}finally{copy.close();}});
test('ordinary database open remains unaffected without EA admission',t=>{const p=fixture(t),file=path.join(p,'ordinary.sqlite');const db=openDatabase(file,migrations);try{assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='early_access_ledger_identity'").get().n,0);}finally{db.close();}});
