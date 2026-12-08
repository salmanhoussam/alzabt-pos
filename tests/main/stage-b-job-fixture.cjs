'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const [mode, root] = process.argv.slice(2);
if (mode === 'descendant') {
  fs.writeFileSync(path.join(root, 'ready'), String(process.pid));
  setTimeout(() => fs.writeFileSync(path.join(root, 'escaped'), 'unexpected'), 5000);
} else if (mode === 'parent' || mode === 'timeout') {
  const child = spawn(process.execPath, [__filename, 'descendant', root], { stdio: 'ignore', windowsHide: true });
  child.unref();
  const deadline = Date.now() + 15000;
  const poll = setInterval(() => {
    if (fs.existsSync(path.join(root, 'ready'))) {
      clearInterval(poll);
      if (mode === 'parent') process.exit(0);
      setTimeout(() => process.exit(0), 30000);
    } else if (Date.now() > deadline) process.exit(1);
  }, 20);
} else process.exit(1);
