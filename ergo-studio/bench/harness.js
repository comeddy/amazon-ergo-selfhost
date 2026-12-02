'use strict';
// Benchmark task loading + grading harness (shared by server.js and selfcheck.js).
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, 'tasks');

function loadTasks() {
  const index = JSON.parse(fs.readFileSync(path.join(DIR, 'index.json'), 'utf8'));
  return index.map((t) => ({
    ...t,
    prompt: fs.readFileSync(path.join(DIR, t.id, 'prompt.md'), 'utf8').trim(),
    tests: fs.readFileSync(path.join(DIR, t.id, 'tests.py'), 'utf8'),
  }));
}

/** Pick the largest fenced Python block from a model answer. */
function extractPython(text) {
  const blocks = [...text.matchAll(/```(?:python|py)?[ \t]*\n([\s\S]*?)```/g)].map((m) => m[1]);
  if (!blocks.length) return null;
  return blocks.sort((a, b) => b.length - a.length)[0];
}

/**
 * Wrap the candidate source and the hidden tests into one program.
 * The candidate runs with __name__ == "solution" so `if __name__ == "__main__":` blocks stay inert,
 * and every check is isolated so one failure does not hide the others.
 */
function buildHarness(code, tests) {
  return [
    'import json as _j',
    `_SRC = ${JSON.stringify(code)}`,
    '_ns = {"__name__": "solution"}',
    '_res = []',
    '_load_err = None',
    'try:',
    '    exec(compile(_SRC, "solution.py", "exec"), _ns)',
    '    globals().update({k: v for k, v in _ns.items() if not k.startswith("__")})',
    'except BaseException as e:',
    '    _load_err = type(e).__name__ + ": " + str(e)[:300]',
    'def _check(name, fn):',
    '    if _load_err:',
    '        _res.append([name, False, "load: " + _load_err]); return',
    '    try:',
    '        _res.append([name, bool(fn()), ""])',
    '    except BaseException as e:',
    '        _res.append([name, False, type(e).__name__ + ": " + str(e)[:200]])',
    tests,
    'print("\\n@@RESULT@@" + _j.dumps(_res))',
    '',
  ].join('\n');
}

function parseGrade(run) {
  const i = run.stdout.lastIndexOf('@@RESULT@@');
  if (i < 0) {
    const why = run.timed_out ? '시간 초과 (20초)' : (run.stderr.trim().split('\n').pop() || '채점 결과를 읽지 못했습니다');
    return { passed: 0, total: 0, checks: [], error: why };
  }
  let checks = [];
  try { checks = JSON.parse(run.stdout.slice(i + 10).trim()); } catch { /* leave empty */ }
  return {
    passed: checks.filter((c) => c[1]).length,
    total: checks.length,
    checks: checks.map(([name, ok, why]) => ({ name, ok, why })),
  };
}

module.exports = { loadTasks, extractPython, buildHarness, parseGrade, DIR };
