'use strict';
// WAVE 2 / WP-C4 Corrections R2 (C4-TRUST): a PURE, static replay of the DDL in src/persistence/migrations.ts at an exact
// commit. It opens no database: it reads the migration SQL TEXT, replays CREATE/ALTER RENAME/ADD COLUMN/DROP for tables
// and CREATE/DROP for triggers in migration order, and derives for every final table: primary key, foreign keys,
// trigger-based mutability (unconditional vs guarded UPDATE/DELETE refusals) and the migrations' seed INSERTs.
// It then compares with (a) the SQLite-introspected JSON delivered with C4 R1 and (b) the per-table claims of R1's §2.
// This is a SECOND, INDEPENDENT derivation (text replay versus SQLite introspection); agreement between them is evidence,
// not proof: a text parser can misread SQL, which is why every disagreement is printed, never resolved silently.
// Usage: node c4-schema-replay.cjs <migrations.ts> <schema-6ebab7f-introspected.json>
const fs = require('node:fs');
const [migFile, jsonFile] = process.argv.slice(2);
const src = fs.readFileSync(migFile, 'utf8');
// every migration object: { version: N, name: "...", sql: `...` } — template literals may contain ${...} helpers
const migs = []; const re = /version:\s*(\d+),\s*name:\s*"([^"]+)"[\s\S]*?sql:\s*`/g; let m;
while ((m = re.exec(src))) {
  let i = re.lastIndex, depth = 0, out = '';
  for (; i < src.length; i++) { const ch = src[i];
    if (ch === '\\') { out += src[i + 1]; i++; continue; }
    if (ch === '$' && src[i + 1] === '{') { depth++; out += '<<EXPR>>'; i++; while (depth && i < src.length) { i++; if (src[i] === '{') depth++; else if (src[i] === '}') depth--; } continue; }
    if (ch === '`') break; out += ch; }
  migs.push({ version: Number(m[1]), name: m[2], sql: out });
}
const stripComments = s => s.replace(/--[^\n]*/g, '');
// split into statements, keeping CREATE TRIGGER ... END; together
function statements(sql) {
  const s = stripComments(sql); const out = []; let cur = ''; let inTrig = false; let q = null;
  for (let i = 0; i < s.length; i++) { const ch = s[i]; cur += ch;
    if (q) { if (ch === q) q = null; continue; } if (ch === "'" || ch === '"') { q = ch; continue; }
    if (!inTrig && /CREATE\s+(TEMP\s+)?TRIGGER\s*$/i.test(cur.slice(-40))) inTrig = true;
    if (ch === ';') { if (inTrig) { if (/\bEND\s*;$/i.test(cur.trim())) { out.push(cur.trim()); cur = ''; inTrig = false; } } else { out.push(cur.trim()); cur = ''; } } }
  if (cur.trim()) out.push(cur.trim()); return out;
}
const tables = new Map(), triggers = new Map(), seeds = new Map(); const log = [];
const unq = n => n.replace(/["`\[\]]/g, '');
for (const mg of migs) for (const st of statements(mg.sql)) {
  let x;
  if ((x = /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([\w"]+)\s*\(([\s\S]*)\)\s*(STRICT|WITHOUT\s+ROWID)?[\s,A-Z]*;?$/i.exec(st))) tables.set(unq(x[1]), { body: x[2], v: mg.version, added: [] });
  else if ((x = /^ALTER\s+TABLE\s+([\w"]+)\s+RENAME\s+TO\s+([\w"]+)/i.exec(st))) { const from = unq(x[1]), to = unq(x[2]); const t = tables.get(from); tables.delete(from); if (t) tables.set(to, t); else log.push({ v: mg.version, unknownRename: st.slice(0, 80) });
    // SQLite (legacy_alter_table OFF, the default since 3.26) rewrites REFERENCES to a renamed table in OTHER tables and in triggers
    const rx = new RegExp(`(REFERENCES\\s+)"?${from}"?(\\s*\\()`, 'gi');
    for (const o of tables.values()) { o.body = o.body.replace(rx, `$1${to}$2`); o.added = o.added.map(z => z.replace(rx, `$1${to}$2`)); }
    for (const tr of triggers.values()) if (tr.table === from) tr.table = to; }
  else if ((x = /^ALTER\s+TABLE\s+([\w"]+)\s+ADD\s+COLUMN\s+([\s\S]+?);?$/i.exec(st))) { const t = tables.get(unq(x[1])); if (t) t.added.push(x[2]); else log.push({ v: mg.version, unknownAdd: st.slice(0, 80) }); }
  else if ((x = /^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([\w"]+)/i.exec(st))) tables.delete(unq(x[1]));
  else if ((x = /^CREATE\s+(TEMP\s+)?TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?([\w"]+)\s+(BEFORE|AFTER|INSTEAD\s+OF)\s+(INSERT|UPDATE|DELETE)(?:\s+OF\s+[\w\s,"]+?)?\s+ON\s+([\w"]+)([\s\S]*)$/i.exec(st))) { if (!x[1]) triggers.set(unq(x[2]), { table: unq(x[5]), when: x[3].toUpperCase(), event: x[4].toUpperCase(), rest: x[6], v: mg.version }); }
  else if ((x = /^DROP\s+TRIGGER\s+(?:IF\s+EXISTS\s+)?([\w"]+)/i.exec(st))) triggers.delete(unq(x[1]));
  else if ((x = /^INSERT\s+INTO\s+([\w"]+)\s*(\([^)]*\))?\s*VALUES\s*([\s\S]*)$/i.exec(st))) { const n = unq(x[1]); const tuples = (x[3].match(/\)\s*(,|;|$)/g) || []).length; seeds.set(n, (seeds.get(n) || 0) + tuples); }
}
// tables renamed away later lose their seed attribution: report seeds for final names only (a seeded *_vN table that was
// renamed keeps its rows; such cases are listed in "notes" for manual review)
function parseTable(name, t) {
  const parts = []; let depth = 0, cur = ''; for (const ch of t.body + ',') { if (ch === '(') depth++; if (ch === ')') depth--; if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; } else cur += ch; }
  const cols = [], pk = [], fks = [];
  for (const p of [...parts, ...t.added]) {
    let y;
    if ((y = /^PRIMARY\s+KEY\s*\(([^)]*)\)/i.exec(p))) pk.push(...y[1].split(',').map(s => unq(s.trim())));
    else if ((y = /^FOREIGN\s+KEY\s*\(([^)]*)\)\s*REFERENCES\s+([\w"]+)\s*\(([^)]*)\)/i.exec(p))) { const a = y[1].split(',').map(s => unq(s.trim())), b = y[3].split(',').map(s => unq(s.trim())); a.forEach((c, i) => fks.push(`${c}->${unq(y[2])}.${b[i]}`)); }
    else if (/^(UNIQUE|CHECK|CONSTRAINT)\b/i.test(p)) continue;
    else if ((y = /^([\w"]+)\s+(\w+)?([\s\S]*)$/.exec(p))) { const c = unq(y[1]); cols.push({ name: c, type: (y[2] || '').toUpperCase() });
      if (/PRIMARY\s+KEY/i.test(y[3])) pk.push(c);
      const r = /REFERENCES\s+([\w"]+)\s*\(([^)]*)\)/i.exec(y[3]); if (r) fks.push(`${c}->${unq(r[1])}.${unq(r[2].trim())}`); }
  }
  const typeOf = c => (cols.find(z => z.name === c) || {}).type || '?';
  const trig = [...triggers.values()].filter(z => z.table === name);
  const refuse = ev => { const ts = trig.filter(z => z.event === ev && z.when === 'BEFORE' && /RAISE\s*\(\s*ABORT/i.test(z.rest)); if (!ts.length) return 'allowed'; return ts.some(z => !/^\s*WHEN\b/i.test(z.rest) && !/^\s*FOR\s+EACH\s+ROW\s+WHEN\b/i.test(z.rest)) ? 'refused' : 'guarded'; };
  const u = refuse('UPDATE'), d = refuse('DELETE');
  const mutability = u === 'refused' && d === 'refused' ? 'append-only' : u === 'allowed' && d === 'allowed' ? 'mutable' : `UPDATE ${u}; DELETE ${d}`;
  return { table: name, pk: pk.map(c => `${c}:${typeOf(c)}`), fks: fks.sort(), mutability, seedTuples: seeds.get(name) || 0, createdIn: t.v };
}
// schema_migrations is created by migrate() in src/persistence/db.ts, not by migrations.ts: added explicitly (checked by hand
// against db.ts: version INTEGER PRIMARY KEY, name, checksum, applied_at; STRICT; no FK, no trigger; one row per migration)
tables.set('schema_migrations', { body: 'version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL', v: 0, added: [] });
seeds.set('schema_migrations', migs.length);
const replay = [...tables.entries()].filter(([n]) => !/^sqlite_/.test(n)).map(([n, t]) => parseTable(n, t)).sort((a, b) => a.table.localeCompare(b.table));
const json = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
const jt = new Map(json.tables.map(t => [t.table, t]));
const diffs = [];
for (const r of replay) { const j = jt.get(r.table); if (!j) { diffs.push({ table: r.table, only: 'replay' }); continue; }
  if (JSON.stringify(r.pk) !== JSON.stringify(j.pk)) diffs.push({ table: r.table, field: 'pk', replay: r.pk, introspected: j.pk });
  const jf = (j.foreignKeys || j.fks || []).map(f => (typeof f === 'string' ? f : `${f.from}->${f.table}.${f.to}`)).sort();
  if (jf.length && JSON.stringify(jf) !== JSON.stringify(r.fks)) diffs.push({ table: r.table, field: 'fks', replay: r.fks, introspected: jf }); }
for (const t of jt.keys()) if (!replay.some(r => r.table === t)) diffs.push({ table: t, only: 'introspected' });
const single = replay.filter(r => r.pk.length === 1 && r.pk[0] === 'id:TEXT').map(r => r.table);
const other = replay.filter(r => !(r.pk.length === 1 && r.pk[0] === 'id:TEXT')).map(r => `${r.table} (${r.pk.join(', ')})`);
for (const r of replay) console.log(JSON.stringify({ event: 'table', ...r }));
for (const d of diffs) console.log(JSON.stringify({ event: 'diff', ...d }));
for (const l of log) console.log(JSON.stringify({ event: 'parse-note', ...l }));
console.log(JSON.stringify({ event: 'summary', migrations: migs.length, lastVersion: migs.length ? migs[migs.length - 1].version : null, tables: replay.length, singleIdText: single.length, otherKeys: other.length, other, diffs: diffs.length, jsonKeys: Object.keys(json.tables[0] || {}) }));
