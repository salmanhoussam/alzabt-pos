'use strict';
// WP-N2-R3: static enforcement of the connection-owner rule AND of per-site SQL pinning (M5 correction round 2:
// independent findings N2-SCAN and N2-POLICY on v2). Abu Hussein, 2026-12-10. v2 is kept unchanged as history.
//
// THE CONTRACT (cooperative coding rule, enforced by this tool; NOT a runtime boundary):
//   (1) CONNECTION-OWNER kinds (value-import, dynamic-load, new-database, alias, database-member, attach-sql,
//       worker-entry) are permitted in production ONLY in the allowlist's approvedOwners, and each site is pinned.
//       An allowlist entry cannot approve one of these in a non-owner file.
//   (2) SQL-SITE kinds (computed-sql, sql-method-escape, dynamic-member, untyped-sql-receiver) are permitted in ANY
//       production file, owner or not, ONLY when that exact site is pinned (file + kind + normalized-node hash +
//       occurrence). Pinning is per site, not per file: swapping one site for another changes its key.
//   v2's header said only owners may "pass non-literal SQL"; its code (correctly, per the request) let any pinned
//   production site do so. v3 states (2) explicitly and enforces exactly that (N2-POLICY).
//
// N2-SCAN (independent review, reproduced by the preserved fixture m5-n2-receiver-audit-20261210): v2 decided "is this
// a better-sqlite3 receiver?" from the receiver TYPE'S OWN SYMBOL, so Omit<>/Pick<> (mapped types), intersections and
// extending interfaces were missed, and it only examined `recv.method(...)` written as a dotted direct call, so
// db['prepare'](sql), detached/destructured/bound methods were never examined. v3:
//   - resolves the METHOD through the checker: getPropertyOfType(apparentType(nonNullable(receiverType)), name). A
//     receiver is "bs3" when that property's declarations are in better-sqlite3 typings. This follows aliases, Omit/
//     Pick (homomorphic mapped types keep the original declarations), intersections, unions, extending interfaces,
//     generic constraints and imported/re-exported types, because the checker resolves them, not this tool;
//   - "structural": a receiver whose type is NOT declared by better-sqlite3 but to which better-sqlite3's Database is
//     assignable and which has the method (a hand-written { prepare(sql: string): ... } wrapper type);
//   - "untyped": the receiver type is any/unknown (nothing can be decided: fail closed, report);
//   - examines EVERY access form of exec/prepare/pragma on such a receiver: dotted, optional (?.), bracket with a
//     literal key, destructuring, and any reference that is not an immediate call (detached, .bind/.call/.apply,
//     passed as a value).
// Kinds added in v3 (all SQL-SITE kinds, production only, per-site pinned):
//   computed-sql          a direct call of exec/prepare/pragma on a bs3 or structural receiver whose first argument is
//                         not a string literal (any access form: dotted, ?. or bracket literal key)
//   sql-method-escape     exec/prepare/pragma of a bs3/structural receiver referenced WITHOUT being called right there
//                         (detached, destructured, bound, .call/.apply, passed or stored): its later SQL argument cannot
//                         be checked statically, so the escape itself is the pinned site
//   dynamic-member        bracket access with a NON-literal key on a bs3/structural receiver (db[k]): which member is
//                         used cannot be decided statically
//   untyped-sql-receiver  a direct call of exec/prepare/pragma with a non-literal first argument on an any/unknown
//                         receiver (could be a connection; cannot be decided)
// NOT covered (explicit limits; reported, never claimed): runtime reflection that never names the method in source
// (e.g. Reflect.apply on a value fetched through several computed indirections), code outside src/** for SQL-SITE
// kinds (non-production roots are untyped and pinned only for connection-owner kinds by count), and JavaScript files
// whose inferred types are not Database (they appear as untyped or not at all). The scanner proves source PATTERNS,
// not runtime attestation of which code holds a connection.
//
// Usage (CLI):  node tools/ledger-open-inventory.v3.cjs <repoRoot> <allowlist.json|none> --ts <typescript> [--emit]
// Module:       require(...).scan({ root, ts, overrides: { '<abs path>': '<file text>' } }) -> { findings, typedResolved, files }
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const BS3 = 'better-sqlite3';
const PROD = ['src'], OTHER = ['tests', 'tests-privileged', 'e2e', 'scripts', 'build'];
const SQL_METHODS = new Set(['exec', 'prepare', 'pragma']);
const OWNER_ONLY = new Set(['value-import', 'dynamic-load', 'new-database', 'alias', 'database-member', 'attach-sql', 'worker-entry']);
const SQL_SITE = new Set(['computed-sql', 'sql-method-escape', 'dynamic-member', 'untyped-sql-receiver']);

function scan({ root, ts, overrides = {} }) {
  const norm = p => path.resolve(p).toLowerCase();
  const ov = new Map(Object.entries(overrides).map(([k, v]) => [norm(k), v]));
  const read = p => (ov.has(norm(p)) ? ov.get(norm(p)) : fs.readFileSync(p, 'utf8'));
  const files = [];
  const walk = (d, cls) => { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name === 'node_modules' || e.name === 'dist' || e.name.startsWith('.')) continue; const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, cls); else if (/\.(ts|tsx|js|cjs|mjs|mts|cts)$/.test(e.name) && !/\.d\.[cm]?ts$/.test(e.name)) files.push({ p, cls }); } };
  for (const r of PROD) walk(path.join(root, r), 'production'); for (const r of OTHER) walk(path.join(root, r), 'non-production');
  const prodFiles = files.filter(x => x.cls === 'production').map(x => x.p);
  const baseCfg = ts.readConfigFile(path.join(root, 'tsconfig.base.json'), ts.sys.readFile);
  const opts = ts.parseJsonConfigFileContent(baseCfg.config || {}, ts.sys, root).options; opts.noEmit = true; opts.allowJs = true;
  const host = ts.createCompilerHost(opts);
  if (ov.size) { const gsf = host.getSourceFile.bind(host), rf = host.readFile.bind(host);
    host.readFile = f => (ov.has(norm(f)) ? ov.get(norm(f)) : rf(f));
    host.getSourceFile = (f, lang, onErr, create) => (ov.has(norm(f)) ? ts.createSourceFile(f, ov.get(norm(f)), lang, true) : gsf(f, lang, onErr, create)); }
  const program = ts.createProgram(prodFiles, opts, host); const checker = program.getTypeChecker();
  if (!prodFiles.every(f => program.getSourceFile(f))) throw Object.assign(new Error('a production file is missing from the typed program'), { code: 'ERR_PROGRAM' });
  const inBs3 = d => /[\\/]better-sqlite3[\\/]/.test(d.getSourceFile().fileName);
  // better-sqlite3's Database interface type(s), for the structural (assignability) check
  const dbTypes = [];
  for (const sf of program.getSourceFiles()) if (/[\\/]better-sqlite3[\\/]/.test(sf.fileName)) (function f(n) { if (ts.isInterfaceDeclaration(n) && n.name.text === 'Database') { const s = checker.getSymbolAtLocation(n.name); if (s) dbTypes.push(checker.getDeclaredTypeOfSymbol(s)); } ts.forEachChild(n, f); })(sf);
  const typedResolved = { receiversChecked: 0, sqlReceivers: 0, bs3: 0, structural: 0, untyped: 0, databaseTypesFound: dbTypes.length };
  // classify(receiverExpr | type, methodName) -> 'bs3' | 'structural' | 'untyped' | null
  const classifyType = (t, m) => {
    if (!t) return null;
    if (t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return 'untyped';
    const nn = checker.getNonNullableType(t); const app = checker.getApparentType(nn);
    const prop = checker.getPropertyOfType(app, m);
    if (prop && (prop.declarations || []).some(inBs3)) return 'bs3';
    if (prop && dbTypes.some(d => checker.isTypeAssignableTo(d, nn))) return 'structural';
    return null;
  };
  const findings = [];
  for (const { p: f, cls } of files) {
    const rel = path.relative(root, f).split(path.sep).join('/');
    const sf = (cls === 'production' && program.getSourceFile(f)) || ts.createSourceFile(f, read(f), ts.ScriptTarget.Latest, true, /x$/.test(f) ? ts.ScriptKind.TSX : undefined);
    const typed = cls === 'production' && program.getSourceFile(f) === sf;
    const bound = new Set(); const seen = {};
    const add = (kind, node, extra) => {
      const normText = node.getText(sf).replace(/\s+/g, ' ').slice(0, 300);
      const base = `${kind}:${crypto.createHash('sha256').update(normText).digest('hex').slice(0, 12)}`; seen[base] = (seen[base] || 0) + 1;
      findings.push({ file: rel, cls, kind, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, key: `${base}#${seen[base]}`, text: normText.slice(0, 120), ...(extra || {}) });
    };
    const isLit = n => n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n));
    const isBs3 = n => isLit(n) && n.text === BS3;
    const isRequire = n => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'require';
    const isDynImport = n => ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword;
    const bindFrom = nameNode => { if (!nameNode) return; if (ts.isIdentifier(nameNode)) bound.add(nameNode.text); else if (ts.isObjectBindingPattern(nameNode)) for (const el of nameNode.elements) if (ts.isIdentifier(el.name)) bound.add(el.name.text); };
    // ---- pass 1 (unchanged from v2): module loads and bindings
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
        } else if (!c) add('value-import', node);
      } else if (ts.isExportDeclaration(node) && isBs3(node.moduleSpecifier) && !node.isTypeOnly) add('value-import', node);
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
    let grew = true;
    while (grew) { grew = false; (function va(node) { if (ts.isVariableDeclaration(node) && node.initializer && ts.isIdentifier(node.name)) { let i = node.initializer; while (ts.isParenthesizedExpression(i) || ts.isAsExpression(i)) i = i.expression;
      if (ts.isIdentifier(i) && bound.has(i.text) && !bound.has(node.name.text)) { bound.add(node.name.text); add('alias', node); grew = true; } } ts.forEachChild(node, va); })(sf); }
    // ---- SQL method sites (typed production only)
    const skipParens = n => { let p = n.parent; let child = n; while (p && (ts.isParenthesizedExpression(p) || ts.isNonNullExpression(p))) { child = p; p = p.parent; } return { parent: p, child }; };
    const sqlAccess = (accessNode, receiver, method) => {
      typedResolved.receiversChecked++;
      const k = classifyType(checker.getTypeAtLocation(receiver), method); if (!k) return;
      typedResolved[k]++; if (k !== 'untyped') typedResolved.sqlReceivers++;
      const { parent, child } = skipParens(accessNode);
      const directCall = parent && ts.isCallExpression(parent) && parent.expression === child;
      if (directCall) {
        if (!parent.arguments.length || isLit(parent.arguments[0])) return;
        add(k === 'untyped' ? 'untyped-sql-receiver' : 'computed-sql', parent, { receiverClass: k });
      } else if (k !== 'untyped') add('sql-method-escape', accessNode, { receiverClass: k });
    };
    // ---- pass 2: uses
    (function v2(node) {
      if ((ts.isNewExpression(node) || ts.isCallExpression(node)) && node.expression) {
        let e = node.expression; while (ts.isParenthesizedExpression(e)) e = e.expression;
        const ctorBound = ts.isIdentifier(e) && bound.has(e.text) || (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression) && bound.has(e.expression.text)) || ((isRequire(e) || isDynImport(e)) && isBs3(e.arguments[0]));
        if (ctorBound && !(isRequire(node) || isDynImport(node))) add('new-database', node);
        if (ts.isPropertyAccessExpression(e) && e.name.text === 'fork' && ts.isIdentifier(e.expression) && /^(utilityProcess|child_process|cp)$/.test(e.expression.text)) add('worker-entry', node);
        if (ts.isNewExpression(node) && ts.isIdentifier(e) && e.text === 'Worker') add('worker-entry', node);
      }
      if (typed) {
        if (ts.isPropertyAccessExpression(node) && SQL_METHODS.has(node.name.text)) sqlAccess(node, node.expression, node.name.text);
        else if (ts.isElementAccessExpression(node)) {
          const a = node.argumentExpression;
          if (isLit(a)) { if (SQL_METHODS.has(a.text)) sqlAccess(node, node.expression, a.text); }
          else { const t = checker.getTypeAtLocation(node.expression); if ([...SQL_METHODS].some(m => { const c = classifyType(t, m); return c === 'bs3' || c === 'structural'; })) add('dynamic-member', node); }
        } else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
          const nm = node.propertyName ? (ts.isIdentifier(node.propertyName) || ts.isStringLiteral(node.propertyName) ? node.propertyName.text : null) : (ts.isIdentifier(node.name) ? node.name.text : null);
          const objType = checker.getTypeAtLocation(node.parent);
          if (nm && SQL_METHODS.has(nm)) { const c = classifyType(objType, nm); if (c === 'bs3' || c === 'structural') add('sql-method-escape', node, { receiverClass: c }); }
          else if (!nm && node.propertyName && ts.isComputedPropertyName(node.propertyName) && [...SQL_METHODS].some(m => { const c = classifyType(objType, m); return c === 'bs3' || c === 'structural'; })) add('dynamic-member', node);
        }
      }
      if (ts.isPropertyAccessExpression(node) && node.name.text === 'database') add('database-member', node);
      else if (ts.isElementAccessExpression(node) && isLit(node.argumentExpression) && node.argumentExpression.text === 'database') add('database-member', node);
      else if (ts.isBindingElement(node) && ((node.propertyName && ts.isIdentifier(node.propertyName) && node.propertyName.text === 'database') || (!node.propertyName && ts.isIdentifier(node.name) && node.name.text === 'database')) && ts.isObjectBindingPattern(node.parent)) add('database-member', node);
      else if (isLit(node) && node.text === 'database' && !(ts.isElementAccessExpression(node.parent) && node.parent.argumentExpression === node) && !ts.isImportDeclaration(node.parent) && !ts.isLiteralTypeNode(node.parent)) add('database-member', node);
      if ((isLit(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) && /\b(ATTACH|DETACH)\s+(DATABASE\b|['"`?:@$])/i.test(node.text)) add('attach-sql', node);
      ts.forEachChild(node, v2);
    })(sf);
  }
  return { findings, typedResolved, filesScanned: files.length };
}

function check(result, allow) {
  const prod = result.findings.filter(x => x.cls === 'production'), other = result.findings.filter(x => x.cls !== 'production');
  const otherCount = {}; for (const x of other) { const k = `${x.file}|${x.kind}`; otherCount[k] = (otherCount[k] || 0) + 1; }
  const prodAllowed = new Map((allow.production || []).map(a => [`${a.file}|${a.key}`, a]));
  const problems = [];
  for (const x of prod) if (!prodAllowed.has(`${x.file}|${x.key}`)) problems.push({ unclassifiedProduction: x });
  const found = new Set(prod.map(x => `${x.file}|${x.key}`));
  for (const k of prodAllowed.keys()) if (!found.has(k)) problems.push({ allowlistedButAbsent: k });
  for (const [k, n] of Object.entries(otherCount)) { const a = (allow.nonProduction || {})[k]; if (a === undefined) problems.push({ unclassifiedNonProduction: k, count: n }); else if (a !== n) problems.push({ nonProductionCountChanged: k, allowed: a, found: n }); }
  for (const k of Object.keys(allow.nonProduction || {})) if (!otherCount[k]) problems.push({ allowlistedButAbsent: k });
  const owners = allow.approvedOwners || [];
  for (const x of prod) if (OWNER_ONLY.has(x.kind) && !owners.includes(x.file)) problems.push({ nonOwnerConnectionUse: { file: x.file, kind: x.kind, line: x.line } });
  return { productionFindings: prod.length, nonProductionFindings: other.length, approvedOwners: owners, problems };
}
module.exports = { scan, check, OWNER_ONLY, SQL_SITE, SQL_METHODS };

if (require.main === module) {
  const [root, allowFile] = process.argv.slice(2);
  const ts = require(process.argv[process.argv.indexOf('--ts') + 1]);
  let r; try { r = scan({ root, ts }); } catch (e) { console.log(JSON.stringify({ error: e.message, code: e.code })); process.exitCode = 2; return; }
  const contract = { ownerOnlyKinds: [...OWNER_ONLY], perSitePinnedKinds: [...SQL_SITE] };
  if (process.argv.includes('--emit')) {
    const prod = r.findings.filter(x => x.cls === 'production'); const otherCount = {}; for (const x of r.findings.filter(x => x.cls !== 'production')) { const k = `${x.file}|${x.kind}`; otherCount[k] = (otherCount[k] || 0) + 1; }
    console.log(JSON.stringify({ contract, typedResolved: r.typedResolved, production: prod.map(({ file, kind, key, line, text, receiverClass }) => ({ file, kind, key, line, text, receiverClass })), nonProduction: otherCount }, null, 1)); return;
  }
  const allow = JSON.parse(fs.readFileSync(allowFile, 'utf8')); const c = check(r, allow);
  console.log(JSON.stringify({ root, filesScanned: r.filesScanned, contract, typedResolved: r.typedResolved, ...c }, null, 1));
  process.exitCode = c.problems.length ? 1 : 0;
}
