'use strict';
// Ergo Studio — zero-dependency Node server.
// Browser -> (code-server /proxy/8787/) -> this server (127.0.0.1 only)
//         -> SSH tunnel -> vLLM replicas on the GPU box (127.0.0.1:8100 / 8101)
// The vLLM API key never leaves this process.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');

const CFG = {
  port: Number(process.env.PORT) || 8787,
  host: '127.0.0.1', // never 0.0.0.0: reach it through code-server's authenticated /proxy/<port>/
  gpuHost: process.env.ERGO_GPU_HOST, // required: private IP or host name of the GPU box
  sshUser: process.env.ERGO_SSH_USER || 'ec2-user',
  sshKey: process.env.ERGO_SSH_KEY || path.join(os.homedir(), '.ssh/ergo-gpu'),
  model: 'Amazon-FMR/Ergo',
  replicas: [
    { name: 'DP0', gpus: '0-3', remotePort: 8100, localPort: 18100 },
    { name: 'DP1', gpus: '4-7', remotePort: 8101, localPort: 18101 },
  ],
  maxAgentSteps: 8,
  maxLoadConcurrency: 64,
};
if (!CFG.gpuHost) {
  // No default on purpose: this server opens SSH sessions to that host and runs commands there.
  console.error('ERGO_GPU_HOST is required. Example: ERGO_GPU_HOST=<GPU box private IP> ./start.sh');
  process.exit(1);
}
const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const RUN_DIR = path.join(ROOT, '.run');
const CTL = path.join(RUN_DIR, 'ssh.sock');
const TARGET = `${CFG.sshUser}@${CFG.gpuHost}`;
const { loadTasks, extractPython, buildHarness, parseGrade } = require('./bench/harness');
const TASKS = loadTasks();

// ───────────────────────── SSH tunnel + remote exec ─────────────────────────
let tunnelUp = false;
let tunnelProc = null;
let stopping = false;

function startTunnel() {
  fs.mkdirSync(RUN_DIR, { recursive: true });
  try { fs.unlinkSync(CTL); } catch { /* no stale socket */ }
  const args = [
    '-M', '-S', CTL, '-N', '-i', CFG.sshKey,
    '-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes',
    '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3',
    '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=8',
    ...CFG.replicas.flatMap((r) => ['-L', `127.0.0.1:${r.localPort}:127.0.0.1:${r.remotePort}`]),
    TARGET,
  ];
  tunnelProc = spawn('ssh', args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let err = '';
  tunnelProc.stderr.on('data', (d) => { err = (err + d).slice(-400); });
  const upTimer = setTimeout(() => { if (tunnelProc && tunnelProc.exitCode === null) tunnelUp = true; }, 1500);
  tunnelProc.on('exit', (code) => {
    clearTimeout(upTimer);
    tunnelUp = false;
    if (stopping) return;
    console.error(`[tunnel] ssh exited (${code}) ${err.trim()} — retrying in 5s`);
    setTimeout(startTunnel, 5000);
  });
}

/** Run a command on the GPU box over the multiplexed SSH connection. */
function sshRun(cmd, { input = null, timeoutMs = 15000, maxBytes = 256 * 1024 } = {}) {
  return new Promise((resolve) => {
    const p = spawn('ssh', ['-S', CTL, '-i', CFG.sshKey, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', TARGET, cmd],
      { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = ''; let errOut = ''; let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; p.kill('SIGKILL'); }, timeoutMs);
    p.stdout.on('data', (d) => { if (out.length < maxBytes) out += d; });
    p.stderr.on('data', (d) => { if (errOut.length < maxBytes) errOut += d; });
    p.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, stdout: out, stderr: String(e), timedOut }); });
    p.on('close', (code) => { clearTimeout(timer); resolve({ code: timedOut ? 124 : code, stdout: out, stderr: errOut, timedOut }); });
    p.stdin.on('error', () => {});
    p.stdin.end(input ?? '');
  });
}

let apiKey = null;
async function getKey() {
  if (apiKey) return apiKey;
  const r = await sshRun('cat /data/logs/api_key');
  const k = r.stdout.trim();
  if (r.code !== 0 || !/^[0-9a-f]{16,}$/.test(k)) throw new Error('GPU 박스에서 API 키를 읽지 못했습니다 (SSH 연결 확인)');
  apiKey = k;
  return apiKey;
}

// ───────────────────────── sandbox (runs on the GPU box) ─────────────────────────
// Model-written code never runs on this dev box. It runs in a throwaway container on the GPU
// box: no network, read-only root, non-root user, CPU/memory/pid limits, 20 s wall clock.
const SANDBOX_CMD = 'sudo docker run --rm -i --network none --memory 1g --cpus 2 --pids-limit 256 '
  + '--read-only --tmpfs /tmp:size=64m --user 65534:65534 python:3.12-slim timeout 20 python -I -';
let sandboxActive = 0;
const sandboxWaiters = [];
async function runSandbox(code) {
  if (sandboxActive >= 4) await new Promise((r) => sandboxWaiters.push(r));
  sandboxActive += 1;
  const t0 = performance.now();
  try {
    const r = await sshRun(SANDBOX_CMD, { input: code, timeoutMs: 45000, maxBytes: 64 * 1024 });
    return {
      exit_code: r.code, timed_out: r.code === 124,
      stdout: r.stdout.slice(0, 12000), stderr: r.stderr.slice(-4000),
      ms: Math.round(performance.now() - t0),
    };
  } finally {
    sandboxActive -= 1;
    const next = sandboxWaiters.shift();
    if (next) next();
  }
}

// ───────────────────────── vLLM client ─────────────────────────
let rr = 0;
function pickReplica(want) {
  if (Number.isInteger(want) && CFG.replicas[want]) return CFG.replicas[want];
  rr = (rr + 1) % CFG.replicas.length;
  return CFG.replicas[rr];
}
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
const clampInt = (v, lo, hi, d) => Math.max(lo, Math.min(hi, Math.round(num(v, d))));

/**
 * One streamed chat completion. Calls onEvent for every delta and resolves with the aggregate.
 * Events: {type:'reasoning'|'content', text} · {type:'usage', usage} · {type:'tool_call', index, name, args}
 */
async function runCompletion({ messages, params = {}, tools = null, replica, signal, onEvent = () => {} }) {
  const r = pickReplica(replica);
  const body = {
    model: CFG.model, messages, stream: true,
    stream_options: { include_usage: true, continuous_usage_stats: true },
    temperature: num(params.temperature, 1.0), // model card defaults
    top_p: num(params.top_p, 0.99),
    max_tokens: clampInt(params.max_tokens, 16, 131072, 8192),
  };
  if (params.enable_thinking === false) body.chat_template_kwargs = { enable_thinking: false };
  if (tools) { body.tools = tools; body.tool_choice = 'auto'; }

  const agg = {
    replica: r.name, reasoning: '', content: '', toolCalls: [], usage: null, finish: null,
    ttftMs: null, firstContentMs: null, totalMs: null, chunks: 0,
  };
  const t0 = performance.now();
  const resp = await fetch(`http://127.0.0.1:${r.localPort}/v1/chat/completions`, {
    method: 'POST', signal,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${await getKey()}` },
    body: JSON.stringify(body),
  });
  if (!resp.ok) throw new Error(`vLLM ${resp.status}: ${(await resp.text()).slice(0, 600)}`);

  const dec = new TextDecoder();
  let buf = '';
  const mark = () => { if (agg.ttftMs === null) agg.ttftMs = performance.now() - t0; };
  for await (const chunk of resp.body) {
    buf += dec.decode(chunk, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trimEnd();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      let j;
      try { j = JSON.parse(data); } catch { continue; }
      if (j.error) throw new Error(`vLLM: ${j.error.message || JSON.stringify(j.error).slice(0, 300)}`);
      const choice = j.choices && j.choices[0];
      if (choice) {
        const d = choice.delta || {};
        const reasoning = d.reasoning_content ?? d.reasoning;
        if (reasoning) { mark(); agg.reasoning += reasoning; agg.chunks += 1; onEvent({ type: 'reasoning', text: reasoning }); }
        if (d.content) {
          mark();
          if (agg.firstContentMs === null) agg.firstContentMs = performance.now() - t0;
          agg.content += d.content; agg.chunks += 1; onEvent({ type: 'content', text: d.content });
        }
        for (const tc of d.tool_calls || []) {
          mark();
          const i = tc.index ?? 0;
          const cur = (agg.toolCalls[i] ||= { id: '', name: '', args: '' });
          if (tc.id) cur.id = tc.id;
          if (tc.function?.name) cur.name += tc.function.name;
          if (tc.function?.arguments) cur.args += tc.function.arguments;
          onEvent({ type: 'tool_call', index: i, name: cur.name, args: cur.args });
        }
        if (choice.finish_reason) agg.finish = choice.finish_reason;
      }
      if (j.usage) { agg.usage = j.usage; onEvent({ type: 'usage', usage: j.usage }); }
    }
  }
  agg.totalMs = performance.now() - t0;
  agg.toolCalls = agg.toolCalls.filter(Boolean);
  return agg;
}

function metricsOf(agg) {
  const u = agg.usage || {};
  const completion = u.completion_tokens ?? agg.chunks;
  const genSec = Math.max(0.001, (agg.totalMs - (agg.ttftMs ?? 0)) / 1000);
  return {
    replica: agg.replica, finish_reason: agg.finish,
    ttft_ms: agg.ttftMs === null ? null : Math.round(agg.ttftMs),
    first_content_ms: agg.firstContentMs === null ? null : Math.round(agg.firstContentMs),
    total_ms: Math.round(agg.totalMs),
    prompt_tokens: u.prompt_tokens ?? null,
    completion_tokens: completion,
    reasoning_tokens: u.completion_tokens_details?.reasoning_tokens ?? null,
    tokens_per_sec: Math.round((completion / genSec) * 10) / 10,
  };
}

// ───────────────────────── HTTP helpers ─────────────────────────
function readJson(req, limit = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const parts = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('요청 본문이 너무 큽니다'), { status: 413 })); req.destroy(); return; }
      parts.push(c);
    });
    req.on('end', () => {
      try { resolve(parts.length ? JSON.parse(Buffer.concat(parts).toString('utf8')) : {}); }
      catch { reject(Object.assign(new Error('JSON 형식이 올바르지 않습니다'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}
function sendJson(res, status, obj) {
  const s = JSON.stringify(obj);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(s);
}
/** Server-sent events with keep-alive pings (CloudFront/ALB idle timeouts) and client-abort wiring. */
function openSse(req, res) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no', connection: 'keep-alive',
  });
  const ac = new AbortController();
  let open = true;
  const ping = setInterval(() => { if (open) res.write(': ping\n\n'); }, 10000);
  res.on('close', () => { open = false; clearInterval(ping); ac.abort(); });
  return {
    signal: ac.signal,
    send: (obj) => { if (open) res.write(`data: ${JSON.stringify(obj)}\n\n`); },
    end: () => { if (open) { open = false; clearInterval(ping); res.end(); } },
    get open() { return open; },
  };
}
const errText = (e) => (e?.name === 'AbortError' ? '요청이 중단되었습니다' : String(e?.message || e));

function sanitizeMessages(list) {
  if (!Array.isArray(list) || !list.length) throw Object.assign(new Error('messages가 비어 있습니다'), { status: 400 });
  return list.slice(-200).map((m) => {
    if (!['system', 'user', 'assistant'].includes(m.role)) throw Object.assign(new Error(`지원하지 않는 role: ${m.role}`), { status: 400 });
    return { role: m.role, content: String(m.content ?? '') };
  });
}

// ───────────────────────── /api/status ─────────────────────────
let statusCache = { at: 0, value: null, pending: null };
async function getStatus() {
  const now = Date.now();
  if (statusCache.value && now - statusCache.at < 2500) return statusCache.value;
  if (statusCache.pending) return statusCache.pending;
  statusCache.pending = (async () => {
    const health = Promise.all(CFG.replicas.map(async (r) => {
      try {
        const h = await fetch(`http://127.0.0.1:${r.localPort}/health`, { signal: AbortSignal.timeout(2500) });
        return { name: r.name, gpus: r.gpus, ok: h.ok };
      } catch { return { name: r.name, gpus: r.gpus, ok: false }; }
    }));
    const remote = sshRun(
      'nvidia-smi --query-gpu=index,memory.used,memory.total,utilization.gpu,power.draw,temperature.gpu --format=csv,noheader,nounits; '
      + 'echo @@; sudo shutdown --show 2>&1 | head -1; echo @@; date -u +%s', { timeoutMs: 8000 });
    const [replicas, r] = await Promise.all([health, remote]);
    const [gpuTxt = '', shutTxt = '', nowTxt = ''] = r.stdout.split('@@');
    const gpus = gpuTxt.trim().split('\n').filter(Boolean).map((l) => {
      const [index, used, total, util, power, temp] = l.split(',').map((x) => Number(x.trim()));
      return { index, mem_used_mib: used, mem_total_mib: total, util, power_w: power, temp_c: temp };
    });
    const m = shutTxt.match(/(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) UTC/);
    const value = {
      model: CFG.model, gpu_host: CFG.gpuHost, reachable: r.code === 0, tunnel: tunnelUp,
      replicas, gpus,
      shutdown_at: m ? `${m[1]}T${m[2]}Z` : null,
      remote_now: Number(nowTxt.trim()) ? new Date(Number(nowTxt.trim()) * 1000).toISOString() : null,
    };
    statusCache = { at: Date.now(), value, pending: null };
    return value;
  })().catch((e) => { statusCache.pending = null; throw e; });
  return statusCache.pending;
}

// ───────────────────────── /api/chat ─────────────────────────
async function handleChat(req, res) {
  const b = await readJson(req);
  const messages = sanitizeMessages(b.messages);
  const sse = openSse(req, res);
  try {
    const agg = await runCompletion({ messages, params: b.params || {}, replica: b.replica, signal: sse.signal, onEvent: sse.send });
    sse.send({ type: 'done', metrics: metricsOf(agg) });
  } catch (e) {
    sse.send({ type: 'error', message: errText(e) });
  }
  sse.end();
}

// ───────────────────────── /api/agent ─────────────────────────
const AGENT_TOOLS = [{
  type: 'function',
  function: {
    name: 'run_python',
    description: 'Run Python 3.12 source in an isolated sandbox (standard library only, no network, no files kept between calls, 20 s limit). Returns stdout, stderr and the exit code. Use print() to see values.',
    parameters: {
      type: 'object',
      properties: { code: { type: 'string', description: 'Complete Python program to execute.' } },
      required: ['code'],
    },
  },
}];
const AGENT_SYSTEM = 'You are Ergo, working as an autonomous software engineering agent. '
  + 'You have a run_python tool. Never guess a computed result: write code, run it, read the output, and fix the code if it fails. '
  + 'Verify your final result with at least one independent check when that is cheap. '
  + 'When you are done, answer concisely in the language the user wrote in, and state how you verified the result.';

async function handleAgent(req, res) {
  const b = await readJson(req);
  const task = String(b.task || '').trim();
  if (!task) return sendJson(res, 400, { error: '작업 내용을 입력하세요' });
  const sse = openSse(req, res);
  const messages = [{ role: 'system', content: AGENT_SYSTEM }, { role: 'user', content: task }];
  const totals = { steps: 0, tool_calls: 0, completion_tokens: 0, model_ms: 0, sandbox_ms: 0 };
  const t0 = performance.now();
  try {
    for (let step = 1; step <= CFG.maxAgentSteps && sse.open; step += 1) {
      totals.steps = step;
      sse.send({ type: 'step_start', step });
      const agg = await runCompletion({
        messages, tools: AGENT_TOOLS, signal: sse.signal,
        params: { max_tokens: 16384, ...(b.params || {}) },
        onEvent: (ev) => sse.send({ ...ev, step }),
      });
      const m = metricsOf(agg);
      totals.completion_tokens += m.completion_tokens || 0;
      totals.model_ms += m.total_ms;
      sse.send({ type: 'step_metrics', step, metrics: m });

      if (!agg.toolCalls.length) {
        sse.send({ type: 'final', step, content: agg.content });
        break;
      }
      messages.push({
        role: 'assistant', content: agg.content || '',
        tool_calls: agg.toolCalls.map((c, i) => ({ id: c.id || `call_${step}_${i}`, type: 'function', function: { name: c.name, arguments: c.args || '{}' } })),
      });
      for (let i = 0; i < agg.toolCalls.length; i += 1) {
        const c = agg.toolCalls[i];
        const id = c.id || `call_${step}_${i}`;
        let result;
        if (c.name !== 'run_python') {
          result = { error: `unknown tool ${c.name}` };
        } else {
          let code = null;
          try { code = JSON.parse(c.args).code; } catch { /* malformed arguments */ }
          if (typeof code !== 'string') result = { error: 'arguments must be JSON with a string "code" field' };
          else {
            sse.send({ type: 'tool_start', step, index: i, code });
            result = await runSandbox(code);
            totals.sandbox_ms += result.ms;
          }
        }
        totals.tool_calls += 1;
        sse.send({ type: 'tool_result', step, index: i, result });
        messages.push({ role: 'tool', tool_call_id: id, content: JSON.stringify(result) });
      }
      if (step === CFG.maxAgentSteps) sse.send({ type: 'final', step, content: '', truncated: true });
    }
    sse.send({ type: 'done', totals: { ...totals, wall_ms: Math.round(performance.now() - t0) } });
  } catch (e) {
    sse.send({ type: 'error', message: errText(e) });
  }
  sse.end();
}

// ───────────────────────── /api/bench ─────────────────────────
const BENCH_SUFFIX = '\n\nReturn exactly one ```python fenced code block that contains only the required definitions. '
  + 'Do not include tests, example usage, or any top-level execution.';

async function handleBenchRun(req, res) {
  const b = await readJson(req);
  const task = TASKS.find((t) => t.id === b.id);
  if (!task) return sendJson(res, 404, { error: '알 수 없는 과제입니다' });
  const sse = openSse(req, res);
  try {
    sse.send({ type: 'phase', phase: 'generating' });
    const agg = await runCompletion({
      messages: [{ role: 'user', content: task.prompt + BENCH_SUFFIX }],
      params: { max_tokens: 24000, ...(b.params || {}) }, signal: sse.signal,
      onEvent: (ev) => { if (ev.type === 'usage') sse.send(ev); },
    });
    const metrics = metricsOf(agg);
    const code = extractPython(agg.content);
    if (!code) {
      sse.send({ type: 'result', metrics, code: null, grade: { passed: 0, total: 0, checks: [], error: agg.finish === 'length' ? '토큰 한도에서 잘림 (코드 블록 없음)' : '답변에 python 코드 블록이 없습니다' }, answer: agg.content.slice(0, 4000) });
    } else {
      sse.send({ type: 'phase', phase: 'grading' });
      const run = await runSandbox(buildHarness(code, task.tests));
      sse.send({ type: 'result', metrics, code, grade: parseGrade(run), sandbox_ms: run.ms });
    }
  } catch (e) {
    sse.send({ type: 'error', message: errText(e) });
  }
  sse.end();
}

// ───────────────────────── /api/load ─────────────────────────
const pct = (arr, p) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};
async function handleLoad(req, res) {
  const b = await readJson(req);
  const n = clampInt(b.concurrency, 1, CFG.maxLoadConcurrency, 8);
  const maxTokens = clampInt(b.max_tokens, 32, 4096, 512);
  const prompt = String(b.prompt || 'Explain step by step how insertion works in a B-tree, including node splits.').slice(0, 8000);
  const sse = openSse(req, res);
  const live = new Array(n).fill(0);
  const sawUsage = new Array(n).fill(false);
  const t0 = performance.now();
  let lastTotal = 0; let lastT = t0; let active = n;
  const tick = setInterval(() => {
    const now = performance.now();
    const total = live.reduce((a, c) => a + c, 0);
    sse.send({ type: 'tick', t: Math.round(now - t0), active, tokens: total, tps: Math.round(((total - lastTotal) / ((now - lastT) / 1000)) * 10) / 10 });
    lastTotal = total; lastT = now;
  }, 500);
  try {
    const runs = await Promise.all(live.map(async (_, i) => {
      try {
        const agg = await runCompletion({
          messages: [{ role: 'user', content: prompt }], replica: i % CFG.replicas.length, signal: sse.signal,
          params: { max_tokens: maxTokens, enable_thinking: b.enable_thinking },
          onEvent: (ev) => {
            if (ev.type === 'usage' && ev.usage.completion_tokens != null) { sawUsage[i] = true; live[i] = ev.usage.completion_tokens; }
            else if (!sawUsage[i] && (ev.type === 'reasoning' || ev.type === 'content')) live[i] += 1;
          },
        });
        const m = metricsOf(agg);
        live[i] = m.completion_tokens;
        return m;
      } catch (e) {
        return { error: errText(e) };
      } finally { active -= 1; }
    }));
    clearInterval(tick);
    const wallSec = (performance.now() - t0) / 1000;
    const ok = runs.filter((r) => !r.error);
    const tokens = ok.reduce((a, r) => a + (r.completion_tokens || 0), 0);
    sse.send({
      type: 'summary',
      summary: {
        concurrency: n, max_tokens: maxTokens, ok: ok.length, failed: runs.length - ok.length,
        first_error: runs.find((r) => r.error)?.error || null,
        wall_s: Math.round(wallSec * 100) / 100, completion_tokens: tokens,
        aggregate_tps: Math.round((tokens / wallSec) * 10) / 10,
        per_stream_tps_p50: pct(ok.map((r) => r.tokens_per_sec), 50),
        ttft_ms_p50: pct(ok.map((r) => r.ttft_ms).filter((x) => x != null), 50),
        ttft_ms_p95: pct(ok.map((r) => r.ttft_ms).filter((x) => x != null), 95),
      },
    });
  } catch (e) {
    sse.send({ type: 'error', message: errText(e) });
  } finally { clearInterval(tick); }
  sse.end();
}

// ───────────────────────── static + router ─────────────────────────
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8', '.drawio': 'application/xml; charset=utf-8',
};
function serveFile(res, file, extraHeaders = {}) {
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); res.end('Not found'); return; }
    res.writeHead(200, {
      'content-type': MIME[path.extname(file)] || 'application/octet-stream',
      'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', ...extraHeaders,
    });
    res.end(data);
  });
}
function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); res.end(); return; }
  serveFile(res, file);
}

const server = http.createServer(async (req, res) => {
  let pathname;
  try {
    ({ pathname } = new URL(req.url, 'http://localhost'));
  } catch {
    // e.g. a request line of "//": must not take the whole process down
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Bad request');
    return;
  }
  try {
    if (req.method === 'GET') {
      if (pathname === '/api/status') return sendJson(res, 200, await getStatus());
      if (pathname === '/api/bench/tasks') {
        return sendJson(res, 200, TASKS.map(({ id, title, level, summary, prompt }) => ({ id, title, level, summary, prompt })));
      }
      if (pathname === '/api/guide') return serveFile(res, path.join(ROOT, '..', 'GETTING_STARTED.md'));
      if (pathname === '/api/diagram') {
        return serveFile(res, path.join(ROOT, '..', 'docs', 'ergo-architecture.drawio'),
          { 'content-disposition': 'attachment; filename="ergo-architecture.drawio"' });
      }
      if (/^\/docs\/[a-z0-9-]+\.png$/.test(pathname)) return serveFile(res, path.join(ROOT, '..', pathname.slice(1)));
      if (pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'not found' });
      return serveStatic(req, res, pathname);
    }
    if (req.method === 'POST') {
      if (pathname === '/api/chat') return await handleChat(req, res);
      if (pathname === '/api/agent') return await handleAgent(req, res);
      if (pathname === '/api/bench/run') return await handleBenchRun(req, res);
      if (pathname === '/api/load') return await handleLoad(req, res);
    }
    sendJson(res, 404, { error: 'not found' });
  } catch (e) {
    if (res.headersSent) { res.end(); return; }
    sendJson(res, e.status || 500, { error: errText(e) });
  }
});

startTunnel();
server.listen(CFG.port, CFG.host, () => {
  console.log(`Ergo Studio listening on http://${CFG.host}:${CFG.port}  (GPU box ${CFG.gpuHost})`);
});
function shutdown() {
  stopping = true;
  server.close();
  if (tunnelProc) tunnelProc.kill();
  setTimeout(() => process.exit(0), 300);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
// Never leave the ssh tunnel behind (it would keep the forwarded ports and block the next start),
// including when the process dies on an uncaught error.
process.on('exit', () => { if (tunnelProc) tunnelProc.kill(); });
