'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.resolve(__dirname, '../..');
const main = fs.readFileSync(path.join(root, 'src/main/main.ts'), 'utf8');
const source = ts.createSourceFile('main.ts', main, ts.ScriptTarget.Latest, true);
let selection;
function visit(node) {
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      node.left.getText(source) === 'log' && node.right.getText(source).includes('createFileLogger')) {
    assert.equal(selection, undefined, 'startup logger selection must be unique');
    selection = node.right.getText(source);
  }
  ts.forEachChild(node, visit);
}
visit(source);
assert.ok(selection, 'startup logger selection must exist');

const loggerSource = fs.readFileSync(path.join(root, 'src/main/logger.ts'), 'utf8');
const compiled = ts.transpileModule(loggerSource, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
const loggerModule = { exports: {} };
vm.runInNewContext(compiled, { exports: loggerModule.exports, require, process });
const { createFileLogger, nullLogger, LOG_FILE_NAME } = loggerModule.exports;

function select(profile, early, demo) {
  return vm.runInNewContext(selection, {
    ephemeralDemoSession: demo ? 'synthetic-demo' : undefined,
    isVerifiedEarlyAccessEntry: () => early,
    createFileLogger, nullLogger, join: path.join,
    app: { getPath: () => profile },
  });
}

test('Early Access startup logging preserves an existing profile before admission', () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'alzabt-ea-log-'));
  const logs = path.join(profile, 'logs');
  fs.mkdirSync(logs);
  const file = path.join(logs, LOG_FILE_NAME);
  const original = Buffer.from('synthetic-existing-log\n');
  fs.writeFileSync(file, original);
  try {
    const log = select(profile, true, false);
    log.info('app-start');
    log.error('startup-refused');
    assert.deepEqual(fs.readdirSync(logs), [LOG_FILE_NAME]);
    assert.deepEqual(fs.readFileSync(file), original);
    assert.equal(log.file, null);
  } finally {
    fs.unlinkSync(file);
    fs.rmdirSync(logs);
    fs.rmdirSync(profile);
  }
});

test('ordinary startup keeps its file logger and ephemeral demo stays silent', () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'alzabt-ea-log-'));
  const logs = path.join(profile, 'logs');
  const file = path.join(logs, LOG_FILE_NAME);
  try {
    const demo = select(profile, false, true);
    demo.info('demo');
    assert.equal(fs.existsSync(logs), false);
    const ordinary = select(profile, false, false);
    ordinary.info('app-start');
    assert.equal(ordinary.file, file);
    assert.match(fs.readFileSync(file, 'utf8'), /app-start/);
  } finally {
    if (fs.existsSync(file)) fs.unlinkSync(file);
    if (fs.existsSync(logs)) fs.rmdirSync(logs);
    fs.rmdirSync(profile);
  }
});
