'use strict';
// Synthetic files, real filesystem operations and SQLite snapshots. The optional
// native binding runs the same tests under Node, not Electron. The injection seam
// creates the competing file at the actual publication call; no timing sleeps.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const native = process.env.ALZABT_BACKUP_TEST_NATIVE === '1';
class SqlitePort {
  constructor(filename, options = {}) {
    if (options.fileMustExist && !fs.existsSync(filename)) throw Error('missing');
    this.db = new (require('node:sqlite').DatabaseSync)(filename, {readOnly: options.readonly === true});
  }
  prepare(sql) { return this.db.prepare(sql); }
  exec(sql) { return this.db.exec(sql); }
  pragma(sql, options) { const rows = this.db.prepare(`PRAGMA ${sql}`).all(); return options?.simple ? Object.values(rows[0] || {})[0] : rows; }
  close() { this.db.close(); }
}
const Database = native ? require('better-sqlite3') : SqlitePort;
const TOKEN = '11111111-1111-4111-8111-111111111111';
const opts = {expectedEarlyAccessToken: TOKEN};
const competitor = Buffer.from('synthetic independent destination');
const file = path.resolve(__dirname, '../../src/persistence/backup.ts');
function load(overrides = {}) {
  const js = ts.transpileModule(fs.readFileSync(file,'utf8'), {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
  const module = {exports:{}};
  vm.runInThisContext(`(function(require,module,exports){${js}\n})`, {filename:file})(id => {
    if (id === 'node:fs') return {...fs,...overrides};
    if (id === 'better-sqlite3') return Database;
    return require(id);
  },module,module.exports);
  return module.exports;
}
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'alzabt-ea-publication-'));
  const db = new Database(path.join(dir,'source.sqlite'));
  t.after(() => {db.close();fs.rmSync(dir,{recursive:true,force:true});});
  db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE sales(id INTEGER PRIMARY KEY, amount INTEGER); CREATE TABLE early_access_ledger_identity(id INTEGER PRIMARY KEY, token TEXT NOT NULL) STRICT; INSERT INTO sales VALUES (1,123)');
  db.prepare('INSERT INTO early_access_ledger_identity VALUES (1,?)').run(TOKEN);
  const dest = path.join(dir,'export.sqlite');
  function partials() { return fs.readdirSync(dir).filter(name => name.startsWith('export.sqlite.partial-')).map(name=>path.join(dir,name)); }
  function verify(p) { const copy = new Database(p,{readonly:true,fileMustExist:true});try{assert.equal(copy.pragma('integrity_check',{simple:true}),'ok');assert.equal(Number(copy.prepare('SELECT amount FROM sales').get().amount),123);assert.equal(copy.prepare('SELECT token FROM early_access_ledger_identity').get().token,TOKEN);}finally{copy.close();} }
  return {dir,db,dest,partials,verify};
}
test('EA late competing destination is never overwritten; verified partial remains',t=>{
  const f=fixture(t);let hits=0;
  function inject(op,from,to) { if(to===f.dest){hits++;fs.writeFileSync(to,competitor,{flag:'wx'});}return op(from,to); }
  const b=load({renameSync:(a,z)=>inject(fs.renameSync,a,z),linkSync:(a,z)=>inject(fs.linkSync,a,z)});
  let failure;try{b.snapshotDatabase(f.db,f.dest,opts);}catch(error){failure=error;}
  assert.equal(hits,1);assert.ok(fs.readFileSync(f.dest).equals(competitor),'Competing destination bytes were replaced');
  assert.ok(failure instanceof b.BackupError);assert.equal(f.partials().length,1);f.verify(f.partials()[0]);
});
test('EA pre-existing destination is refused and left byte-identical',t=>{
  const f=fixture(t),b=load();fs.writeFileSync(f.dest,competitor,{flag:'wx'});
  assert.throws(()=>b.snapshotDatabase(f.db,f.dest,opts),b.BackupError);
  assert.deepEqual(fs.readFileSync(f.dest),competitor);
});
test('EA fresh publication preserves WAL sale and identity, without a staging alias',t=>{
  const f=fixture(t),b=load();assert.ok(fs.existsSync(path.join(f.dir,'source.sqlite-wal')));
  const result=b.snapshotDatabase(f.db,f.dest,opts);assert.equal(result.path,f.dest);assert.equal(result.counts.sales,1);f.verify(f.dest);
  assert.deepEqual(f.partials(),[]);assert.equal(fs.statSync(f.dest).nlink,1);
});
test('EA unsupported hard-link filesystem fails closed without overwrite fallback',t=>{
  const f=fixture(t);let hits=0;
  const b=load({linkSync(){hits++;throw Object.assign(Error('synthetic unsupported filesystem'),{code:'ENOTSUP'});},renameSync(){throw Error('Unexpected rename fallback');}});
  assert.throws(()=>b.snapshotDatabase(f.db,f.dest,opts),/synthetic unsupported filesystem/);
  assert.equal(hits,1);assert.equal(fs.existsSync(f.dest),false);assert.equal(f.partials().length,1);f.verify(f.partials()[0]);
});
test('EA cleanup failure is explicit and leaves the published file and partial intact',t=>{
  const f=fixture(t);const b=load({unlinkSync(){throw Error('synthetic cleanup refusal');}});
  assert.throws(()=>b.snapshotDatabase(f.db,f.dest,opts),/final name created.*cleanup/i);
  assert.equal(f.partials().length,1);assert.deepEqual(fs.readFileSync(f.dest),fs.readFileSync(f.partials()[0]));assert.equal(fs.statSync(f.dest).nlink,2);f.verify(f.dest);
});
test('ordinary snapshot retains the existing verified-replacement contract',t=>{
  const f=fixture(t),b=load();fs.writeFileSync(f.dest,competitor);b.snapshotDatabase(f.db,f.dest);f.verify(f.dest);assert.equal(fs.existsSync(f.dest+'.partial'),false);
});
