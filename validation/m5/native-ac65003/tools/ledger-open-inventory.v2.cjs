'use strict';
// WP-N2-R2: static enforcement of the CONNECTION-OWNER coding rule. Abu Hussein, 2026-12-10.
// Supersedes tools/ledger-open-inventory.cjs (kept as history). The independent N2 review showed v1 missed ordinary
// forms (stmt["database"], const { database } = stmt, import("better-sqlite3"), aliases, re-exports, computed SQL),
// pinned only per-file COUNTS (a use could be swapped for another in the same file), and scanned an older tree.
//
// THE RULE (cooperative, enforced by this tool, not a runtime boundary):
//   Only the APPROVED CONNECTION OWNERS listed in the allowlist may load better-sqlite3 as a value, construct or alias
//   a connection, reach a statement's `database`, run ATTACH/DETACH, or pass non-literal SQL. Everywhere else in
//   PRODUCTION code (src/**) each of those is a finding. Findings are pinned PER SITE: file, kind and a key made from
//   the normalized source text of the node and its occurrence index — swapping one use for another changes the key.
//   Test and tooling roots (tests/, tests-privileged/, e2e/, scripts/, build/) are scanned and pinned per file+kind
//   COUNT (they are not shipped; listed so a new one is still seen).
// Kinds:
//   value-import      import (non type-only) / import = require / require('better-sqlite3') / import('better-sqlite3')
//                     / export ... from 'better-sqlite3'
//   dynamic-load      require(x) or import(x) whose argument is NOT a string literal (could load anything)
//   new-database      new X(...) or X(...) where X is bound (directly or through an alias) to better-sqlite3, or
//                     new (require('better-sqlite3'))(...)
//   alias             a binding initialised from a better-sqlite3-bound name (const D = Database)
//   database-member   .database, ["database"] / [`database`], a destructuring element named database, or the string
//                     literal 'database' used anywhere else (covers Reflect.get(stmt, 'database') and computed keys)
//   attach-sql        a string/template containing ATTACH or DETACH as SQL
//   computed-sql      .exec / .prepare / .pragma on a receiver whose TYPE is better-sqlite3's Database (resolved by the
//                     TypeScript checker over the production program, so RegExp.exec and other .exec calls are not
//                     confused with SQL), called with a first argument that is not a literal string. Production only.
//   worker-entry      worker_threads / new Worker / utilityProcess / child_process.fork (a second JS entry point)
// Exit 1 on any unclassified finding, a changed key/count, or an allowlisted entry that no longer exists.
// Usage: node tools/ledger-open-inventory.v2.cjs <repoRoot> <allowlist.json> --ts <typescript> [--emit]
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const [root, allowFile] = process.argv.slice(2);
const ts = require(process.argv[process.argv.indexOf('--ts') + 1]);
const EMIT = process.argv.includes('--emit');
const PROD = ['src'], OTHER = ['tests', 'tests-privileged', 'e2e', 'scripts', 'build'];
const files = [];
function walk(d, cls) { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name === 'node_modules' || e.name === 'dist' || e.name.startsWith('.')) continue; const p = path.join(d, e.name);
  if (e.isDirectory()) walk(p, cls); else if (/\.(ts|tsx|js|cjs|mjs|mts|cts)$/.test(e.name) && !/\.d\.[cm]?ts$/.test(e.name)) files.push({ p, cls }); } }
for (const r of PROD) walk(path.join(root, r), 'production'); for (const r of OTHER) walk(path.join(root, r), 'non-production');
const BS3 = 'better-sqlite3';
// A typed program over the production files (compiler options from the repository's tsconfig.base.json), used ONLY to
// decide whether an .exec/.prepare/.pragma receiver is a better-sqlite3 Database.
const prodFiles = files.filter(x => x.cls === 'production').map(x => x.p);
const baseCfg = ts.readConfigFile(path.join(root, 'tsconfig.base.json'), ts.sys.readFile);
const opts = ts.parseJsonConfigFileContent(baseCfg.config || {}, ts.sys, root).options; opts.noEmit = true; opts.allowJs = true;
const program = ts.createProgram(prodFiles, opts); const checker = program.getTypeChecker();
const isBs3Db = expr => { const t = checker.getTypeAtLocation(expr); const syms = [t.getSymbol(), t.aliasSymbol, ...(t.isUnion() ? t.types.map(u => u.getSymbol()) : [])].filter(Boolean);
  return syms.some(sy => sy.getName() === 'Database' && (sy.declarations || []).some(d => /better-sqlite3/.test(d.getSourceFile().fileName))); };
const typedResolved = { receiversChecked: 0, sqlReceivers: 0 };
const findings = [];
for (const { p: f, cls } of files) {
  const rel = path.relative(root, f).split(path.sep).join('/');
  const text = fs.readFileSync(f, 'utf8');
  const sf = (cls === 'production' && program.getSourceFile(f)) || ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true, /x$/.test(f) ? ts.ScriptKind.TSX : undefined);
  const typed = cls === 'production' && program.getSourceFile(f) === sf;
  const bound = new Set(); const seen = {};
  const add = (kind, node) => {
    const norm = node.getText(sf).replace(/\s+/g, ' ').slice(0, 300);
    const base = `${kind}:${crypto.createHash('sha256').update(norm).digest('hex').slice(0, 12)}`; seen[base] = (seen[base] || 0) + 1;
    findings.push({ file: rel, cls, kind, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, key: `${base}#${seen[base]}`, text: norm.slice(0, 120) });
  };
  const isLit = n => n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n));
  const isBs3 = n => isLit(n) && n.text === BS3;
  const isRequire = n => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'require';
  const isDynImport = n => ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword;
  const bindFrom = (nameNode) => { if (!nameNode) return; if (ts.isIdentifier(nameNode)) bound.add(nameNode.text); else if (ts.isObjectBindingPattern(nameNode)) for (const el of nameNode.elements) if (ts.isIdentifier(el.name)) bound.add(el.name.text); };
  // pass 1: module loads and bindings (so `new` can be resolved regardless of order)
  (function v1(node) {
    if (ts.isImportDeclaration(node) && isBs3(node.moduleSpecifier)) {
      const c = node.importClause;
      if (c && !c.isTypeOnly) {
        const valueNamed = c.namedBindings && ts.isNamedImports(c.namedBindings) ? c.namedBindings.elements.filter(e => !e.isTypeOnly) : [];
        if (c.name || (c.namedBindings && ts.isNamespaceImport(c.namedBindings)) || valueNamed.length) {
          add('value-import', node);
          if (c.name) bound.add(c.name.text);
          if (c.namedBindings && ts.isNamespaceImport(c.namedBindings)) bound.add(c.namedBindings.name.text);
          for (const e of valueNamed) bound.add(e.name.text);
        }
      } else if (!c) add('value-import', node); // side-effect import
    } else if ((ts.isExportDeclaration(node)) && isBs3(node.moduleSpecifier) && !node.isTypeOnly) add('value-import', node);
    else if (ts.isImportEqualsDeclaration(node) && !node.isTypeOnly && ts.isExternalModuleReference(node.moduleReference) && isBs3(node.moduleReference.expression)) { add('value-import', node); bound.add(node.name.text); }
    else if (isRequire(node) || isDynImport(node)) {
      const a = node.arguments[0];
      if (isBs3(a)) { add('value-import', node); let p = node.parent; while (p && (ts.isAwaitExpression(p) || ts.isParenthesizedExpression(p) || ts.isPropertyAccessExpression(p))) p = p.parent; if (p && ts.isVariableDeclaration(p)) bindFrom(p.name); }
      else if (!isLit(a)) add('dynamic-load', node);
      else if (/^(node:)?worker_threads$/.test(a.text)) add('worker-entry', node);
    }
    if (ts.isImportDeclaration(node) && isLit(node.moduleSpecifier) && /^(node:)?worker_threads$/.test(node.moduleSpecifier.text) && !(node.importClause && node.importClause.isTypeOnly)) add('worker-entry', node);
    ts.forEachChild(node, v1);
  })(sf);
  // aliases to a fixed point
  let grew = true;
  while (grew) { grew = false; (function va(node) { if (ts.isVariableDeclaration(node) && node.initializer && ts.isIdentifier(node.name)) { let i = node.initializer; while (ts.isParenthesizedExpression(i) || ts.isAsExpression(i)) i = i.expression;
    if (ts.isIdentifier(i) && bound.has(i.text) && !bound.has(node.name.text)) { bound.add(node.name.text); add('alias', node); grew = true; } } ts.forEachChild(node, va); })(sf); }
  // pass 2: uses
  (function v2(node) {
    if ((ts.isNewExpression(node) || ts.isCallExpression(node)) && node.expression) {
      let e = node.expression; while (ts.isParenthesizedExpression(e)) e = e.expression;
      const ctorBound = ts.isIdentifier(e) && bound.has(e.text) || (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression) && bound.has(e.expression.text)) || ((isRequire(e) || isDynImport(e)) && isBs3(e.arguments[0]));
      if (ctorBound && !(isRequire(node) || isDynImport(node))) add('new-database', node);
      if (typed && ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ['exec', 'prepare', 'pragma'].includes(node.expression.name.text) && node.arguments.length) {
        typedResolved.receiversChecked++;
        if (isBs3Db(node.expression.expression)) { typedResolved.sqlReceivers++; if (!isLit(node.arguments[0])) add('computed-sql', node); }
      }
      if (ts.isPropertyAccessExpression(e) && e.name.text === 'fork' && ts.isIdentifier(e.expression) && /^(utilityProcess|child_process|cp)$/.test(e.expression.text)) add('worker-entry', node);
      if (ts.isNewExpression(node) && ts.isIdentifier(e) && e.text === 'Worker') add('worker-entry', node);
    }
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'database') add('database-member', node);
    else if (ts.isElementAccessExpression(node) && isLit(node.argumentExpression) && node.argumentExpression.text === 'database') add('database-member', node);
    else if (ts.isBindingElement(node) && ((node.propertyName && ts.isIdentifier(node.propertyName) && node.propertyName.text === 'database') || (!node.propertyName && ts.isIdentifier(node.name) && node.name.text === 'database')) && ts.isObjectBindingPattern(node.parent)) add('database-member', node);
    else if (isLit(node) && node.text === 'database' && !(ts.isElementAccessExpression(node.parent) && node.parent.argumentExpression === node) && !ts.isImportDeclaration(node.parent) && !ts.isLiteralTypeNode(node.parent)) add('database-member', node);
    if ((isLit(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) && /\b(ATTACH|DETACH)\s+(DATABASE\b|['"`?:@$])/i.test(node.text)) add('attach-sql', node);
    ts.forEachChild(node, v2);
  })(sf);
}
const prod = findings.filter(x => x.cls === 'production'), other = findings.filter(x => x.cls !== 'production');
const otherCount = {}; for (const x of other) { const k = `${x.file}|${x.kind}`; otherCount[k] = (otherCount[k] || 0) + 1; }
if (!prodFiles.every(f => program.getSourceFile(f))) { console.log(JSON.stringify({ error: 'a production file is missing from the typed program' })); process.exitCode = 2; return; }
if (EMIT) { console.log(JSON.stringify({ typedResolved, production: prod.map(({ file, kind, key, line, text }) => ({ file, kind, key, line, text })), nonProduction: otherCount }, null, 1)); return; }
const allow = JSON.parse(fs.readFileSync(allowFile, 'utf8'));
const prodAllowed = new Map(allow.production.map(a => [`${a.file}|${a.key}`, a]));
const problems = [];
for (const x of prod) { if (!prodAllowed.has(`${x.file}|${x.key}`)) problems.push({ unclassifiedProduction: x }); }
const prodFound = new Set(prod.map(x => `${x.file}|${x.key}`));
for (const k of prodAllowed.keys()) if (!prodFound.has(k)) problems.push({ allowlistedButAbsent: k });
for (const [k, n] of Object.entries(otherCount)) { const a = allow.nonProduction[k]; if (a === undefined) problems.push({ unclassifiedNonProduction: k, count: n }); else if (a !== n) problems.push({ nonProductionCountChanged: k, allowed: a, found: n }); }
for (const k of Object.keys(allow.nonProduction)) if (!otherCount[k]) problems.push({ allowlistedButAbsent: k });
// The OWNER rule itself: connection-level kinds are permitted ONLY in the allowlist's approvedOwners, whatever the
// per-site list says (an allowlist cannot approve a non-owner constructing a connection).
const OWNER_ONLY = new Set(['value-import', 'dynamic-load', 'new-database', 'alias', 'database-member', 'attach-sql', 'worker-entry']);
const owners = allow.approvedOwners || [];
for (const x of prod) if (OWNER_ONLY.has(x.kind) && !owners.includes(x.file)) problems.push({ nonOwnerConnectionUse: { file: x.file, kind: x.kind, line: x.line } });
console.log(JSON.stringify({ root, filesScanned: files.length, typedResolved, productionFindings: prod.length, nonProductionFindings: other.length, approvedOwners: owners, problems }, null, 1));
process.exitCode = problems.length ? 1 : 0;
