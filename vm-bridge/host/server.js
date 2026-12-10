// agy 桥 · 宿主机侧服务
// 职责：接收调用方任务 -> 等虚拟机取走 -> 等虚拟机回传结果 -> 返回给调用方
// 虚拟机主动长轮询这里，所以宿主机不需要开任何进虚拟机的端口。
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DIR = 'E:\\DSH\\agy-bridge';
const PORT = 18899;
const TOKEN_FILE = path.join(DIR, 'token.txt');
const LOG = path.join(DIR, 'server.log');
const POLL_WAIT_MS = 25000;
const TASK_TTL_MS = 900000;

for (const d of [DIR]) { try { fs.mkdirSync(d, { recursive: true }); } catch {} }

let token = '';
try { token = fs.readFileSync(TOKEN_FILE, 'utf8').trim(); } catch {}
if (!token) {
  token = crypto.randomBytes(16).toString('hex');
  fs.writeFileSync(TOKEN_FILE, token, 'utf8');
}

function log(m) {
  const line = new Date().toISOString().replace('T', ' ').slice(0, 19) + '  ' + m + '\r\n';
  try {
    fs.appendFileSync(LOG, line, 'utf8');
    if (fs.statSync(LOG).size > 2 * 1024 * 1024) {
      const all = fs.readFileSync(LOG, 'utf8').split('\r\n');
      fs.writeFileSync(LOG, all.slice(-1500).join('\r\n') + '\r\n', 'utf8');
    }
  } catch {}
}

const pending = new Map();   // id -> {task, createdAt}
const waiters = [];          // 等待任务的 poller
const results = new Map();   // id -> {resolve, timer}

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => resolve(b));
  });
}

function auth(req) {
  const t = req.headers['x-agy-token'] || '';
  return t === token;
}

function dispatch() {
  while (waiters.length > 0 && pending.size > 0) {
    const w = waiters.shift();
    const [id, item] = pending.entries().next().value;
    pending.delete(id);
    clearTimeout(w.timer);
    json(w.res, 200, { id, task: item.task });
    log('dispatch ' + id);
  }
}

const srv = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;

  if (p === '/health') {
    return json(res, 200, { ok: true, pending: pending.size, waiting: waiters.length });
  }

  if (p === '/vmtest') {
    return json(res, 200, { ok: true, from: req.socket.remoteAddress, ts: Date.now() });
  }

  if (!auth(req)) {
    return json(res, 401, { ok: false, error: 'bad token' });
  }

  // 虚拟机长轮询取任务
  if (p === '/poll') {
    if (pending.size > 0) {
      const [id, item] = pending.entries().next().value;
      pending.delete(id);
      log('poll-immediate ' + id);
      return json(res, 200, { id, task: item.task });
    }
    const w = { res, timer: null };
    w.timer = setTimeout(() => {
      const i = waiters.indexOf(w);
      if (i >= 0) waiters.splice(i, 1);
      res.writeHead(204);
      res.end();
    }, POLL_WAIT_MS);
    waiters.push(w);
    return;
  }

  // 虚拟机回传结果
  if (p === '/result' && req.method === 'POST') {
    const body = await readBody(req);
    let data;
    try { data = JSON.parse(body); } catch { return json(res, 400, { ok: false, error: 'bad json' }); }
    const slot = results.get(data.id);
    if (!slot) {
      log('result-unknown ' + (data.id || '?'));
      return json(res, 200, { ok: true, note: 'no waiter' });
    }
    clearTimeout(slot.timer);
    results.delete(data.id);
    log('result ' + data.id + ' code=' + data.code + ' ' + Math.round((data.durationMs || 0) / 1000) + 's');
    slot.resolve(data);
    return json(res, 200, { ok: true });
  }

  // 调用方提交任务（挂起到有结果）
  if (p === '/task' && req.method === 'POST') {
    const body = await readBody(req);
    let data;
    try { data = JSON.parse(body); } catch { return json(res, 400, { ok: false, error: 'bad json' }); }
    const id = Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex');
    const task = {
      prompt: String(data.prompt || ''),
      model: data.model || 'gemini-4-hydrogen',
      effort: data.effort || 'high',
      cwd: data.cwd || 'E:\\destop',
      timeoutSec: Math.min(Math.max(parseInt(data.timeoutSec || '900', 10) || 900, 10), 3600),
      extraArgs: Array.isArray(data.extraArgs) ? data.extraArgs : undefined,
      argsOverride: Array.isArray(data.argsOverride) ? data.argsOverride : undefined,
      skipPermissions: data.skipPermissions !== false,
    };
    const waitMs = (task.timeoutSec + 60) * 1000;
    log('task ' + id + ' model=' + task.model + ' effort=' + task.effort + ' cwd=' + task.cwd + ' prompt=' + task.prompt.slice(0, 60).replace(/\s+/g, ' '));
    const promise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        results.delete(id);
        pending.delete(id);
        reject(new Error('bridge timeout waiting for VM result'));
      }, waitMs);
      results.set(id, { resolve, timer });
    });
    pending.set(id, { task, createdAt: Date.now() });
    dispatch();
    try {
      const r = await promise;
      return json(res, 200, { ok: r.code === 0, ...r });
    } catch (e) {
      return json(res, 504, { ok: false, error: e.message });
    }
  }

  json(res, 404, { ok: false, error: 'not found' });
});

// 清理超时任务
setInterval(() => {
  const now = Date.now();
  for (const [id, item] of pending) {
    if (now - item.createdAt > TASK_TTL_MS) { pending.delete(id); log('expire ' + id); }
  }
}, 60000);

srv.listen(PORT, '0.0.0.0', () => {
  log('server listening ' + PORT + ' tokenLen=' + token.length);
  console.log('agy-bridge listening on ' + PORT);
});
