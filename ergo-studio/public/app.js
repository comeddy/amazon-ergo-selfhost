'use strict';
/* Ergo Studio front end. No build step; talks to ./api/* with relative URLs so it works
   behind code-server's /proxy/<port>/ prefix. */

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const el = (tag, props = {}, children = []) => {
  const n = Object.assign(document.createElement(tag), props);
  for (const c of [].concat(children)) n.append(c);
  return n;
};
const fmt = (n) => (n == null ? '–' : Number(n).toLocaleString('ko-KR'));
const secs = (ms) => (ms == null ? '–' : ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}초`);

// Base path that always ends with "/", whatever proxy prefix we are served under.
const BASE = (() => {
  let p = location.pathname;
  if (!p.endsWith('/')) p = /\.[a-z0-9]+$/i.test(p) ? p.replace(/[^/]*$/, '') : `${p}/`;
  return location.origin + p;
})();
const api = (path) => BASE + path;

/** POST and read a server-sent-event stream. */
async function stream(path, body, onEvent, signal) {
  const resp = await fetch(api(path), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal,
  });
  const type = resp.headers.get('content-type') || '';
  if (!resp.ok || !type.includes('text/event-stream')) {
    let msg = `서버 응답 ${resp.status}`;
    if (type.includes('json')) { try { msg = (await resp.json()).error || msg; } catch { /* keep default */ } }
    else if (type.includes('html')) msg = '로그인이 만료된 것 같습니다. 페이지를 새로 고친 뒤 다시 시도하세요.';
    throw new Error(msg);
  }
  const reader = resp.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      for (const line of block.split('\n')) {
        if (line.startsWith('data: ')) onEvent(JSON.parse(line.slice(6)));
      }
    }
  }
}
const isAbort = (e) => e?.name === 'AbortError';

// ───────────────────────── markdown ─────────────────────────
marked.setOptions({ gfm: true, breaks: false });
// CommonMark refuses to close **bold** when the closing ** follows punctuation and is followed
// directly by a letter, which is how Korean particles attach: "**O(n)**입니다". Accept it.
marked.use({
  extensions: [{
    name: 'cjkStrong', level: 'inline',
    start(src) { const i = src.indexOf('**'); return i < 0 ? undefined : i; },
    tokenizer(src) {
      const m = /^\*\*(?=\S)([^\n]*?\S)\*\*(?!\*)/.exec(src);
      if (!m) return undefined;
      return { type: 'strong', raw: m[0], text: m[1], tokens: this.lexer.inlineTokens(m[1]) };
    },
  }],
});
function renderMd(target, text, { final = true } = {}) {
  target.innerHTML = DOMPurify.sanitize(marked.parse(text || ''));
  if (!final) return;
  for (const code of $$('pre code', target)) {
    try { hljs.highlightElement(code); } catch { /* unknown language: leave plain */ }
    const btn = el('button', { type: 'button', className: 'copy', textContent: '복사' });
    btn.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(code.textContent); btn.textContent = '복사됨'; }
      catch { btn.textContent = '복사 실패'; }
      setTimeout(() => { btn.textContent = '복사'; }, 1400);
    });
    code.parentElement.append(btn);
  }
  for (const a of $$('a', target)) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
}
/** Re-render at most every 90 ms while tokens stream in. */
function throttled(fn, wait = 90) {
  let timer = null; let pending = false;
  const run = () => { timer = null; if (pending) { pending = false; fn(); timer = setTimeout(run, wait); } };
  const call = () => { if (timer) { pending = true; return; } fn(); timer = setTimeout(run, wait); };
  call.flush = () => { clearTimeout(timer); timer = null; pending = false; };
  return call;
}
function codeBlock(text, lang = 'python') {
  const code = el('code', { className: `language-${lang}`, textContent: text });
  try { hljs.highlightElement(code); } catch { /* plain */ }
  return el('pre', { className: 'code' }, code);
}
function meterItems(m) {
  const items = [];
  if (m.tokens_per_sec != null) items.push(['', `${m.tokens_per_sec.toFixed(0)}`, ' tok/s']);
  if (m.ttft_ms != null) items.push(['첫 토큰 ', secs(m.ttft_ms), '']);
  if (m.first_content_ms != null) items.push(['답변 시작 ', secs(m.first_content_ms), '']);
  items.push(['전체 ', secs(m.total_ms), '']);
  const reasoning = m.reasoning_tokens != null ? ` (추론 ${fmt(m.reasoning_tokens)})` : '';
  items.push(['출력 ', fmt(m.completion_tokens), ` 토큰${reasoning}`]);
  if (m.prompt_tokens != null) items.push(['입력 ', fmt(m.prompt_tokens), ' 토큰']);
  if (m.replica) items.push(['', m.replica, '']);
  if (m.finish_reason === 'length') items.push(['', '토큰 한도에서 잘림', '']);
  return items.map(([a, b, c]) => el('li', {}, [a, el('b', { textContent: b }), c]));
}

// ───────────────────────── navigation ─────────────────────────
const views = ['chat', 'agent', 'bench', 'load', 'guide'];
function show(view) {
  for (const v of views) $(`#view-${v}`).hidden = v !== view;
  for (const b of $$('.nav button')) {
    if (b.dataset.view === view) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  if (view === 'guide') loadGuide();
  if (view === 'bench') loadBench();
  if (view === 'load') drawChart();
  history.replaceState(null, '', `#${view}`);
}
for (const b of $$('.nav button')) b.addEventListener('click', () => show(b.dataset.view));

// ───────────────────────── status rail ─────────────────────────
const rail = $('#rail');
const cells = [];
for (const [name, ids] of [['DP0', [0, 1, 2, 3]], ['DP1', [4, 5, 6, 7]]]) {
  const row = el('div', { className: 'rail-cells' });
  for (const id of ids) {
    const c = el('div', { className: 'cell', title: `GPU ${id}` }, [el('i'), el('b')]);
    cells[id] = c; row.append(c);
  }
  rail.append(el('div', { className: 'rail-group' }, [row, el('small', { textContent: name })]));
}
let clockSkew = 0; let shutdownAt = null; let statusFailures = 0;
function tickCountdown() {
  const out = $('#vCountdown');
  if (!shutdownAt) { out.textContent = '타이머 없음'; out.className = ''; return; }
  const left = shutdownAt - (Date.now() + clockSkew);
  if (left <= 0) { out.textContent = '종료됨'; out.className = 'bad'; return; }
  const m = Math.floor(left / 60000);
  out.textContent = m >= 60 ? `${Math.floor(m / 60)}시간 ${m % 60}분` : `${m}분 ${Math.floor((left % 60000) / 1000)}초`;
  out.className = m < 15 ? 'warn' : '';
}
async function pollStatus() {
  try {
    const r = await fetch(api('api/status'), { cache: 'no-store' });
    if (!r.ok) throw new Error(String(r.status));
    const s = await r.json();
    statusFailures = 0;
    const up = s.replicas.filter((x) => x.ok).length;
    const rep = $('#vReplicas');
    rep.textContent = `${up} / ${s.replicas.length} 정상`;
    rep.className = up === s.replicas.length ? '' : 'bad';
    rail.classList.toggle('down', !s.reachable);
    let used = 0; let total = 0;
    for (const g of s.gpus) {
      const c = cells[g.index];
      if (!c) continue;
      used += g.mem_used_mib; total += g.mem_total_mib;
      c.firstChild.style.height = `${Math.round((g.mem_used_mib / g.mem_total_mib) * 100)}%`;
      c.lastChild.style.opacity = String(Math.min(1, g.util / 100) * 0.85);
      c.title = `GPU ${g.index}: 메모리 ${(g.mem_used_mib / 1024).toFixed(0)} / ${(g.mem_total_mib / 1024).toFixed(0)} GiB, 사용률 ${g.util}%, ${g.power_w.toFixed(0)}W, ${g.temp_c}°C`;
    }
    $('#vMem').textContent = total ? `${(used / 1024).toFixed(0)} / ${(total / 1024).toFixed(0)} GiB` : '–';
    shutdownAt = s.shutdown_at ? Date.parse(s.shutdown_at) : null;
    if (s.remote_now) clockSkew = Date.parse(s.remote_now) - Date.now();
    const notice = $('#notice');
    if (!s.reachable) {
      notice.hidden = false;
      notice.textContent = 'GPU 박스에 연결할 수 없습니다. 인스턴스가 종료됐거나 스팟 용량이 회수됐을 수 있습니다.';
    } else if (!up) {
      notice.hidden = false;
      notice.textContent = 'GPU 박스에는 연결되지만 vLLM 서버가 응답하지 않습니다. 컨테이너 상태를 확인하세요.';
    } else notice.hidden = true;
  } catch {
    statusFailures += 1;
    if (statusFailures >= 3) {
      $('#notice').hidden = false;
      $('#notice').textContent = 'Ergo Studio 서버에 연결할 수 없습니다. 서버가 실행 중인지, 로그인이 유지되고 있는지 확인하세요.';
    }
  }
  tickCountdown();
}
pollStatus();
setInterval(pollStatus, 3000);
setInterval(tickCountdown, 1000);

// ───────────────────────── presets ─────────────────────────
function mountPresets(kind, container, onPick) {
  for (const s of $$(`script[data-preset="${kind}"]`)) {
    const b = el('button', { type: 'button' }, [s.dataset.title, el('small', { textContent: s.dataset.note })]);
    b.addEventListener('click', () => onPick(s.textContent.trim()));
    container.append(b);
  }
}

// ───────────────────────── chat ─────────────────────────
const chat = { messages: [], abort: null };
const chatLog = $('#chatLog');
const chatInput = $('#chatInput');
const nearBottom = (box) => box.scrollHeight - box.scrollTop - box.clientHeight < 140;
const params = () => ({
  temperature: Number($('#pTemp').value), top_p: Number($('#pTopP').value),
  max_tokens: Number($('#pMax').value), enable_thinking: $('#pThinking').checked,
});
$('#pTemp').addEventListener('input', (e) => { $('#pTempOut').textContent = Number(e.target.value).toFixed(2); });
$('#pTopP').addEventListener('input', (e) => { $('#pTopPOut').textContent = Number(e.target.value).toFixed(2); });

function setChatBusy(busy) {
  $('#chatSend').disabled = busy;
  $('#chatStop').hidden = !busy;
}
async function sendChat(text) {
  if (chat.abort || !text.trim()) return;
  $('#chatEmpty').hidden = true;
  chat.messages.push({ role: 'user', content: text });
  chatLog.append(el('article', { className: 'msg user' }, el('div', { className: 'bubble', textContent: text })));

  const count = el('span', { className: 'count' });
  const scratchPre = el('pre');
  const scratch = el('details', { className: 'scratch', open: true, hidden: true },
    [el('summary', {}, ['추론 과정', count]), scratchPre]);
  const answer = el('div', { className: 'answer md pending' });
  const meter = el('ul', { className: 'meter', hidden: true });
  const node = el('article', { className: 'msg ergo' }, [scratch, answer, meter]);
  chatLog.append(node);
  chatLog.scrollTop = chatLog.scrollHeight;

  let reasoning = ''; let content = ''; let done = null; let userToggled = false;
  // 'toggle' also fires for programmatic changes, so watch the click instead
  $('summary', scratch).addEventListener('click', () => { userToggled = true; });
  const paint = throttled(() => {
    const stick = nearBottom(chatLog);
    if (reasoning) { scratch.hidden = false; scratchPre.textContent = reasoning; if (!content) scratchPre.scrollTop = scratchPre.scrollHeight; }
    if (content) renderMd(answer, content, { final: false });
    if (stick) chatLog.scrollTop = chatLog.scrollHeight;
  });

  const system = $('#pSystem').value.trim();
  const replica = $('#pReplica').value;
  chat.abort = new AbortController();
  setChatBusy(true);
  try {
    await stream('api/chat', {
      messages: system ? [{ role: 'system', content: system }, ...chat.messages] : chat.messages,
      params: params(), replica: replica === 'auto' ? undefined : Number(replica),
    }, (ev) => {
      if (ev.type === 'reasoning') { reasoning += ev.text; paint(); }
      else if (ev.type === 'content') {
        if (!content && !userToggled) scratch.open = false; // answer started: fold the scratch work away
        content += ev.text; paint();
      } else if (ev.type === 'usage') {
        const r = ev.usage.completion_tokens_details?.reasoning_tokens;
        if (r != null) count.textContent = `${fmt(r)} 토큰`;
      } else if (ev.type === 'done') done = ev.metrics;
      else if (ev.type === 'error') throw new Error(ev.message);
    }, chat.abort.signal);
  } catch (e) {
    node.append(el('div', { className: 'error', textContent: isAbort(e) ? '생성을 중지했습니다.' : `응답을 받지 못했습니다: ${e.message}` }));
  }
  paint.flush();
  answer.classList.remove('pending');
  if (reasoning) { scratch.hidden = false; scratchPre.textContent = reasoning; }
  if (content) renderMd(answer, content);
  else if (done?.finish_reason === 'length') {
    answer.append(el('div', { className: 'error', textContent: '추론이 최대 출력 토큰을 모두 써서 답변이 나오지 않았습니다. 오른쪽에서 한도를 올리고 다시 보내세요.' }));
    scratch.open = true;
  }
  if (done) { meter.replaceChildren(...meterItems(done)); meter.hidden = false; }
  if (content) chat.messages.push({ role: 'assistant', content });
  else chat.messages.pop(); // nothing came back: let the user resend the same turn
  chat.abort = null;
  setChatBusy(false);
  if (nearBottom(chatLog)) chatLog.scrollTop = chatLog.scrollHeight;
}
$('#chatForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = chatInput.value;
  if (!text.trim() || chat.abort) return;
  chatInput.value = '';
  sendChat(text);
});
chatInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#chatForm').requestSubmit(); }
});
$('#chatStop').addEventListener('click', () => chat.abort?.abort());
$('#chatReset').addEventListener('click', () => {
  chat.abort?.abort();
  chat.messages = [];
  for (const m of $$('.msg', chatLog)) m.remove();
  $('#chatEmpty').hidden = false;
  chatInput.focus();
});
mountPresets('chat', $('#chatPresets'), (text) => { chatInput.value = text; chatInput.focus(); });

// ───────────────────────── agent ─────────────────────────
const agent = { abort: null };
const timeline = $('#agentTimeline');
function setAgentBusy(busy) { $('#agentRun').disabled = busy; $('#agentStop').hidden = !busy; }
async function runAgent(task) {
  if (agent.abort || !task.trim()) return;
  timeline.replaceChildren();
  $('#agentTotals').hidden = true;
  const steps = new Map();
  const stepOf = (n) => {
    if (steps.has(n)) return steps.get(n);
    const title = el('div', { className: 'step-title' }, ['생각하는 중', el('small')]);
    const count = el('span', { className: 'count' });
    const pre = el('pre');
    const scratch = el('details', { className: 'scratch', hidden: true }, [el('summary', {}, ['추론 과정', count]), pre]);
    const body = el('div');
    const li = el('li', { className: 'running' }, [title, scratch, body]);
    timeline.append(li);
    const s = { li, title, scratch, pre, count, body, reasoning: '', content: '', tools: [], draft: null };
    s.paint = throttled(() => {
      if (s.reasoning) { s.scratch.hidden = false; s.pre.textContent = s.reasoning; }
      if (s.draft) s.draft.textContent = s.draftText;
    });
    steps.set(n, s);
    li.scrollIntoView({ block: 'nearest' });
    return s;
  };
  agent.abort = new AbortController();
  setAgentBusy(true);
  try {
    await stream('api/agent', { task }, (ev) => {
      if (ev.type === 'error') throw new Error(ev.message);
      if (ev.type === 'done') {
        const t = ev.totals;
        $('#agentTotals').replaceChildren(
          el('li', {}, ['단계 ', el('b', { textContent: t.steps })]),
          el('li', {}, ['코드 실행 ', el('b', { textContent: `${t.tool_calls}회` })]),
          el('li', {}, ['출력 ', el('b', { textContent: fmt(t.completion_tokens) }), ' 토큰']),
          el('li', {}, ['모델 ', el('b', { textContent: secs(t.model_ms) })]),
          el('li', {}, ['샌드박스 ', el('b', { textContent: secs(t.sandbox_ms) })]),
          el('li', {}, ['전체 ', el('b', { textContent: secs(t.wall_ms) })]),
        );
        $('#agentTotals').hidden = false;
        return;
      }
      const s = stepOf(ev.step);
      if (ev.type === 'reasoning') { s.reasoning += ev.text; s.paint(); }
      else if (ev.type === 'usage') {
        const r = ev.usage.completion_tokens_details?.reasoning_tokens;
        if (r != null) s.count.textContent = `${fmt(r)} 토큰`;
      } else if (ev.type === 'tool_call') {
        // arguments arrive as partial JSON; show them raw until the call is complete
        if (!s.draft) {
          s.title.firstChild.textContent = '코드를 작성하는 중';
          s.draft = el('pre', { className: 'code' });
          s.body.append(el('div', { className: 'io' }, [el('header', {}, ['작성 중인 코드']), s.draft]));
        }
        s.draftText = ev.args; s.paint();
      } else if (ev.type === 'tool_start') {
        s.paint.flush();
        s.title.firstChild.textContent = '코드를 실행하는 중';
        const box = s.draft ? s.draft.parentElement : s.body.appendChild(el('div', { className: 'io' }));
        box.replaceChildren(el('header', {}, ['실행한 코드 (Python)']), codeBlock(ev.code));
        s.draft = null;
      } else if (ev.type === 'tool_result') {
        const r = ev.result;
        const ok = r.exit_code === 0;
        const status = r.error ? '호출 오류' : r.timed_out ? '시간 초과' : ok ? '정상 종료' : `종료 코드 ${r.exit_code}`;
        const head = el('header', {}, ['실행 결과', el('span', { className: ok ? 'ok' : 'ko', textContent: `${status}${r.ms ? ` · ${secs(r.ms)}` : ''}` })]);
        const parts = [head];
        if (r.stdout) parts.push(el('pre', { textContent: r.stdout }));
        if (r.stderr || r.error) parts.push(el('pre', { className: 'err', textContent: r.stderr || r.error }));
        if (!r.stdout && !r.stderr && !r.error) parts.push(el('pre', { textContent: '(출력 없음)' }));
        s.body.append(el('div', { className: 'io' }, parts));
        s.title.firstChild.textContent = ok ? '코드를 실행했습니다' : '실행이 실패해 다시 시도합니다';
      } else if (ev.type === 'step_metrics') {
        s.paint.flush();
        const m = ev.metrics;
        s.title.lastChild.textContent = `${m.tokens_per_sec.toFixed(0)} tok/s, 출력 ${fmt(m.completion_tokens)} 토큰, ${secs(m.total_ms)}, ${m.replica}`;
        s.li.classList.remove('running');
      } else if (ev.type === 'final') {
        s.li.classList.remove('running');
        s.li.classList.add('final');
        s.title.firstChild.textContent = ev.truncated ? '단계 한도에 도달해 멈췄습니다' : '최종 답변';
        if (ev.content) { const out = el('div', { className: 'md' }); renderMd(out, ev.content); s.body.append(out); }
      }
    }, agent.abort.signal);
  } catch (e) {
    timeline.append(el('li', {}, el('div', { className: 'error', textContent: isAbort(e) ? '작업을 중지했습니다.' : `작업이 실패했습니다: ${e.message}` })));
  }
  for (const s of steps.values()) s.li.classList.remove('running');
  agent.abort = null;
  setAgentBusy(false);
}
$('#agentForm').addEventListener('submit', (e) => { e.preventDefault(); runAgent($('#agentInput').value); });
$('#agentStop').addEventListener('click', () => agent.abort?.abort());
mountPresets('agent', $('#agentPresets'), (text) => { $('#agentInput').value = text; $('#agentInput').focus(); });

// ───────────────────────── benchmark ─────────────────────────
const bench = { tasks: null, rows: new Map(), results: new Map(), abort: null };
async function loadBench() {
  if (bench.tasks) return;
  const body = $('#benchTable tbody');
  try {
    bench.tasks = await (await fetch(api('api/bench/tasks'))).json();
  } catch {
    body.replaceChildren(el('tr', { className: 'placeholder' }, el('td', { colSpan: 8, textContent: '과제 목록을 불러오지 못했습니다. 페이지를 새로 고쳐 보세요.' })));
    return;
  }
  for (const t of bench.tasks) {
    const status = el('span', { className: 'tag', textContent: '대기' });
    const cellsRow = { tests: el('td', { className: 'num', textContent: '–' }), tokens: el('td', { className: 'num', textContent: '–' }), tps: el('td', { className: 'num', textContent: '–' }), time: el('td', { className: 'num', textContent: '–' }) };
    const toggle = el('button', { type: 'button', className: 'linklike', textContent: '자세히', hidden: true });
    const tr = el('tr', {}, [
      el('td', {}, [t.title, el('small', { textContent: t.summary })]),
      el('td', { textContent: t.level }), el('td', {}, status),
      cellsRow.tests, cellsRow.tokens, cellsRow.tps, cellsRow.time, el('td', {}, toggle),
    ]);
    const detail = el('tr', { className: 'detail', hidden: true }, el('td', { colSpan: 8 }));
    toggle.addEventListener('click', () => { detail.hidden = !detail.hidden; toggle.textContent = detail.hidden ? '자세히' : '접기'; });
    body.append(tr, detail);
    bench.rows.set(t.id, { status, toggle, detail, ...cellsRow });
  }
}
function benchSummary() {
  const rs = [...bench.results.values()];
  if (!rs.length) return;
  const passedTasks = rs.filter((r) => r.grade.total > 0 && r.grade.passed === r.grade.total).length;
  $('#benchScore').textContent = `${passedTasks} / ${bench.tasks.length}`;
  $('#benchChecks').textContent = `${rs.reduce((a, r) => a + r.grade.passed, 0)} / ${rs.reduce((a, r) => a + r.grade.total, 0)}`;
  const tps = rs.map((r) => r.metrics?.tokens_per_sec).filter((x) => x != null);
  $('#benchTps').textContent = tps.length ? (tps.reduce((a, b) => a + b, 0) / tps.length).toFixed(0) : '–';
  $('#benchTokens').textContent = fmt(rs.reduce((a, r) => a + (r.metrics?.completion_tokens || 0), 0));
}
async function runBenchTask(task, signal) {
  const row = bench.rows.get(task.id);
  const set = (text, cls = 'run') => { row.status.textContent = text; row.status.className = `tag ${cls}`; };
  set('생성 중');
  for (const k of ['tests', 'tokens', 'tps', 'time']) row[k].textContent = '–';
  row.toggle.hidden = true; row.detail.hidden = true; row.toggle.textContent = '자세히';
  let result = null;
  try {
    await stream('api/bench/run', { id: task.id }, (ev) => {
      if (ev.type === 'phase' && ev.phase === 'grading') set('채점 중');
      else if (ev.type === 'usage') row.tokens.textContent = fmt(ev.usage.completion_tokens);
      else if (ev.type === 'result') result = ev;
      else if (ev.type === 'error') throw new Error(ev.message);
    }, signal);
  } catch (e) {
    set(isAbort(e) ? '중지됨' : '오류', isAbort(e) ? '' : 'fail');
    if (!isAbort(e)) { row.detail.firstChild.replaceChildren(el('div', { className: 'error', textContent: e.message })); row.toggle.hidden = false; }
    return;
  }
  if (!result) { set('오류', 'fail'); return; }
  const g = result.grade; const m = result.metrics;
  const allPass = g.total > 0 && g.passed === g.total;
  set(allPass ? '통과' : '실패', allPass ? 'pass' : 'fail');
  row.tests.textContent = g.total ? `${g.passed} / ${g.total}` : '–';
  row.tokens.textContent = fmt(m.completion_tokens);
  row.tps.textContent = m.tokens_per_sec.toFixed(0);
  row.time.textContent = secs(m.total_ms);
  bench.results.set(task.id, result);

  const checks = el('ul', { className: 'checks' }, g.checks.map((c) => el('li', { className: c.ok ? '' : 'ko' }, [c.name, c.why ? el('small', { textContent: ` ${c.why}` }) : ''])));
  const left = el('div', {}, [el('h3', { textContent: 'Ergo가 제출한 코드' }), result.code ? el('div', { className: 'md' }, codeBlock(result.code)) : el('div', { className: 'error', textContent: g.error || '코드 없음' })]);
  const promptBox = el('div', { className: 'md' });
  renderMd(promptBox, task.prompt);
  const right = el('div', {}, [
    el('h3', { textContent: g.error ? '채점 오류' : '숨은 테스트 결과' }),
    g.error ? el('div', { className: 'error', textContent: g.error }) : checks,
    el('h3', { textContent: '과제 설명', style: 'margin-top:16px' }), promptBox,
  ]);
  row.detail.firstChild.replaceChildren(el('div', { className: 'cols' }, [left, right]));
  row.toggle.hidden = false;
  if (!allPass) { row.detail.hidden = false; row.toggle.textContent = '접기'; }
  benchSummary();
}
$('#benchRunAll').addEventListener('click', async () => {
  await loadBench();
  if (!bench.tasks || bench.abort) return;
  bench.abort = new AbortController();
  bench.results.clear();
  for (const id of ['benchScore', 'benchChecks', 'benchTps', 'benchTokens']) $(`#${id}`).textContent = '–';
  $('#benchRunAll').disabled = true; $('#benchStop').hidden = false;
  const queue = [...bench.tasks];
  const worker = async () => { for (let t = queue.shift(); t; t = queue.shift()) { if (bench.abort.signal.aborted) return; await runBenchTask(t, bench.abort.signal); } };
  await Promise.all([worker(), worker(), worker(), worker()]); // 4 tasks at a time
  bench.abort = null;
  $('#benchRunAll').disabled = false; $('#benchStop').hidden = true;
  $('#benchRunAll').textContent = '다시 실행';
});
$('#benchStop').addEventListener('click', () => bench.abort?.abort());

// ───────────────────────── load test ─────────────────────────
const load = { abort: null, series: [], history: [] };
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
function drawChart() {
  const cv = $('#loadChart');
  const w = cv.clientWidth; const h = cv.clientHeight;
  if (!w) return;
  const dpr = window.devicePixelRatio || 1;
  cv.width = w * dpr; cv.height = h * dpr;
  const g = cv.getContext('2d');
  g.scale(dpr, dpr);
  g.clearRect(0, 0, w, h);
  const pad = { l: 52, r: 14, t: 14, b: 26 };
  const pts = load.series;
  const maxT = Math.max(5000, ...pts.map((p) => p.t));
  const rawMax = Math.max(100, ...pts.map((p) => p.tps));
  const stepY = 10 ** Math.floor(Math.log10(rawMax)) / (rawMax / 10 ** Math.floor(Math.log10(rawMax)) < 2.5 ? 2 : 1);
  const maxY = Math.ceil(rawMax / stepY) * stepY;
  const x = (t) => pad.l + ((w - pad.l - pad.r) * t) / maxT;
  const y = (v) => h - pad.b - ((h - pad.t - pad.b) * v) / maxY;
  g.font = `12px ${cssVar('--sans')}`; g.fillStyle = cssVar('--muted'); g.strokeStyle = cssVar('--line'); g.lineWidth = 1;
  g.textAlign = 'right'; g.textBaseline = 'middle';
  for (let v = 0; v <= maxY; v += stepY) {
    g.beginPath(); g.moveTo(pad.l, y(v)); g.lineTo(w - pad.r, y(v)); g.stroke();
    g.fillText(fmt(v), pad.l - 8, y(v));
  }
  g.textAlign = 'center'; g.textBaseline = 'top';
  const stepT = maxT <= 10000 ? 1000 : maxT <= 30000 ? 5000 : 10000;
  for (let t = 0; t <= maxT; t += stepT) g.fillText(`${t / 1000}초`, x(t), h - pad.b + 7);
  if (pts.length < 2) return;
  g.beginPath();
  pts.forEach((p, i) => (i ? g.lineTo(x(p.t), y(p.tps)) : g.moveTo(x(p.t), y(p.tps))));
  g.strokeStyle = cssVar('--accent'); g.lineWidth = 2; g.lineJoin = 'round'; g.stroke();
  g.lineTo(x(pts[pts.length - 1].t), y(0)); g.lineTo(x(pts[0].t), y(0)); g.closePath();
  g.globalAlpha = 0.12; g.fillStyle = cssVar('--accent'); g.fill(); g.globalAlpha = 1;
}
window.addEventListener('resize', drawChart);
function renderLoadHistory() {
  const body = $('#loadTable tbody');
  const max = Math.max(...load.history.map((r) => r.aggregate_tps), 1);
  body.replaceChildren(...load.history.map((r) => el('tr', {}, [
    el('td', { className: 'num', textContent: r.concurrency }),
    el('td', {}, el('div', { className: 'bar' }, [el('i', { style: `width:${Math.max(1, (r.aggregate_tps / max) * 70)}%` }), el('span', { textContent: fmt(Math.round(r.aggregate_tps)) })])),
    el('td', { className: 'num', textContent: r.per_stream_tps_p50 == null ? '–' : r.per_stream_tps_p50.toFixed(0) }),
    el('td', { className: 'num', textContent: secs(r.ttft_ms_p50) }),
    el('td', { className: 'num', textContent: secs(r.ttft_ms_p95) }),
    el('td', { className: 'num' }, [fmt(r.completion_tokens), r.failed ? el('small', { textContent: `실패 ${r.failed}건` }) : '']),
    el('td', { className: 'num', textContent: `${r.wall_s.toFixed(1)}초` }),
  ])));
}
async function runLoad(concurrency) {
  load.series = [{ t: 0, tps: 0 }];
  drawChart();
  let summary = null;
  await stream('api/load', {
    concurrency, max_tokens: Number($('#loadMax').value), enable_thinking: $('#loadThinking').checked,
  }, (ev) => {
    if (ev.type === 'tick') {
      load.series.push({ t: ev.t, tps: ev.tps });
      $('#loadTps').textContent = fmt(Math.round(ev.tps));
      $('#loadActive').textContent = ev.active;
      $('#loadTokens').textContent = fmt(ev.tokens);
      drawChart();
    } else if (ev.type === 'summary') summary = ev.summary;
    else if (ev.type === 'error') throw new Error(ev.message);
  }, load.abort.signal);
  if (summary) {
    $('#loadActive').textContent = '0';
    $('#loadTokens').textContent = fmt(summary.completion_tokens);
    $('#loadTps').textContent = fmt(Math.round(summary.aggregate_tps));
    load.history = load.history.filter((r) => !(r.concurrency === summary.concurrency && r.max_tokens === summary.max_tokens));
    load.history.push(summary);
    load.history.sort((a, b) => a.concurrency - b.concurrency);
    renderLoadHistory();
    if (summary.failed) throw new Error(`${summary.failed}건이 실패했습니다: ${summary.first_error}`);
  }
}
async function loadAction(levels) {
  if (load.abort) { load.abort.abort(); return; }
  load.abort = new AbortController();
  const [runBtn, sweepBtn] = [$('#loadRun'), $('#loadSweep')];
  const labels = [runBtn.textContent, sweepBtn.textContent];
  (levels.length > 1 ? runBtn : sweepBtn).disabled = true;
  (levels.length > 1 ? sweepBtn : runBtn).textContent = '테스트 중지';
  $('#notice').hidden = true;
  try {
    for (const n of levels) await runLoad(n);
  } catch (e) {
    if (!isAbort(e)) { $('#notice').hidden = false; $('#notice').textContent = `부하 테스트 오류: ${e.message}`; }
  }
  load.abort = null;
  runBtn.disabled = false; sweepBtn.disabled = false;
  [runBtn.textContent, sweepBtn.textContent] = labels;
}
$('#loadForm').addEventListener('submit', (e) => { e.preventDefault(); loadAction([Number($('#loadN').value)]); });
$('#loadSweep').addEventListener('click', () => loadAction([1, 2, 4, 8, 16, 32]));

// ───────────────────────── guide ─────────────────────────
// marked does not give headings an id, so the guide's table of contents would have nothing to
// point at. Slug them the way GitHub does, so the same "#3-gpu-인스턴스-띄우기" link works in
// both places, and scroll in place: the page hash is already used to pick the view.
function linkGuideHeadings(body) {
  const seen = new Map();
  for (const h of $$('h1, h2, h3, h4', body)) {
    const slug = h.textContent.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
    const n = seen.get(slug) || 0;
    seen.set(slug, n + 1);
    h.id = n ? `${slug}-${n}` : slug;
  }
  for (const a of $$('a[href^="#"]', body)) {
    a.removeAttribute('target');
    a.addEventListener('click', (e) => {
      e.preventDefault();
      let id = a.getAttribute('href').slice(1);
      try { id = decodeURIComponent(id); } catch { /* not percent-encoded */ }
      document.getElementById(id)?.scrollIntoView(); // smoothness comes from CSS on #view-guide
    });
  }
}
let guideLoaded = false;
async function loadGuide() {
  if (guideLoaded) return;
  try {
    const r = await fetch(api('api/guide'));
    if (!r.ok) throw new Error(String(r.status));
    const body = $('#guideBody');
    renderMd(body, await r.text());
    linkGuideHeadings(body);
    guideLoaded = true;
  } catch {
    $('#guideBody').textContent = '가이드 문서를 찾지 못했습니다. 프로젝트 폴더의 GETTING_STARTED.md를 확인하세요.';
  }
}

show(views.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'chat');
