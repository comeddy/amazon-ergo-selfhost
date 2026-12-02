'use strict';
// Verifies the hidden tests against the reference solutions (and that an empty solution fails).
// Runs locally with python3.11 because the references are our own code.  Usage: node bench/selfcheck.js
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { loadTasks, buildHarness, parseGrade, DIR } = require('./harness');

let bad = 0;
for (const t of loadTasks()) {
  const ref = fs.readFileSync(path.join(DIR, t.id, 'reference.py'), 'utf8');
  const run = (code) => {
    const r = spawnSync('python3.11', ['-I', '-'], { input: buildHarness(code, t.tests), encoding: 'utf8', timeout: 30000 });
    return parseGrade({ stdout: r.stdout || '', stderr: r.stderr || '', timed_out: r.error?.code === 'ETIMEDOUT' });
  };
  const good = run(ref);
  const empty = run('pass\n');
  const ok = good.total > 0 && good.passed === good.total && empty.passed === 0;
  if (!ok) bad += 1;
  const fails = good.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.why}`).join('; ');
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${t.id.padEnd(16)} reference ${good.passed}/${good.total}  empty ${empty.passed}/${empty.total} ${good.error || ''} ${fails}`);
}
process.exit(bad ? 1 : 0);
