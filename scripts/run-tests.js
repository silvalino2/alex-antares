// Cross-platform test runner: sets NODE_ENV=test without relying on shell syntax (works on Windows cmd/PowerShell too).
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const dir = path.join(__dirname, '..', 'tests');
const files = fs.readdirSync(dir).filter(f => f.endsWith('.test.js')).map(f => path.join('tests', f));
const res = spawnSync(process.execPath, ['--test', ...files], {
  stdio: 'inherit',
  cwd: path.join(__dirname, '..'),
  env: { ...process.env, NODE_ENV: 'test' }
});
process.exit(res.status ?? 1);
