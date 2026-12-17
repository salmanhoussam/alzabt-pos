// Runs ONE child process described by a request file and records what happened. Started by
// tests/helpers/isoProbe.ts, under the disposable ISO-1 probe account on the hosted runner. It records the
// account it actually runs as (os.userInfo(), from the process token) so the test can prove the identity.
"use strict";
const { readFileSync, writeFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const { userInfo } = require("node:os");
const req = JSON.parse(readFileSync(process.argv[2], "utf8"));
const r = spawnSync(req.command, req.args, { cwd: req.cwd, env: req.env, encoding: "utf8", timeout: req.timeoutMs });
writeFileSync(req.result, JSON.stringify({ user: userInfo().username, status: r.status, signal: r.signal, stdout: r.stdout, stderr: r.stderr, error: r.error ? String(r.error.message) : null }), { flag: "wx" });
