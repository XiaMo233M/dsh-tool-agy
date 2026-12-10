// agy 桥 · 虚拟机侧代理
// 主动连宿主机长轮询取任务 -> 在本机跑 agy 官方 CLI -> 结果通过 HTTP 回传宿主机
// 只做出站连接，不需要宿主机连进来。
const fs = require('fs');
const http = require('http');
const { spawn } = require('child_process');

const HOST = '192.168.1.100';   // TODO: 改成你宿主机的局域网 IP
const PORT = 18899;
const TOKEN_FILE = 'C:\\dsh\\agy-bridge\\token.txt';
const AGY = 'C:\\Users\\Administrator\\AppData\\Local\\agy\\bin\\agy.exe';
const LOG = 'C:\\dsh\\agy-bridge\\agent.log';
const HB = 'C:\\dsh\\agy-bridge\\agent-heartbeat.txt';
const DEFAULT_CWD = 'E:\\destop';

try { fs.mkdirSync('C:\\dsh\\agy-bridge', { recursive: true }); } catch {}

let token = '';
try { token = fs.readFileSync(TOKEN_FILE, 'utf8').trim(); } catch {}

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

function req(method, path, body, timeoutMs) {
  return new Promise((resolve) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const r = http.request({
      host: HOST, port: PORT, path, method,
      headers: {
        'x-agy-token': token,
        'content-type': 'application/json',
        ...(payload ? { 'content-length': payload.length } : {}),
      },
    }, (res) => {
      let b = '';
      res.on('data', (c) => { b += c; });
      res.on('end', () => {
        if (res.statusCode === 204) return resolve({ status: 204, body: null });
        try { resolve({ status: res.statusCode, body: JSON.parse(b) }); }
        catch { resolve({ status: res.statusCode, body: b }); }
      });
    });
    r.on('error', (e) => resolve({ status: 0, error: e.message }));
    r.setTimeout(timeoutMs || 30000, () => { r.destroy(new Error('client timeout')); });
    if (payload) r.write(payload);
    r.end();
  });
}

function runAgy(task) {
  return new Promise((resolve) => {
    let args;
    if (Array.isArray(task.argsOverride) && task.argsOverride.length > 0) {
      args = task.argsOverride.map(String);
    } else {
      args = ['--print', String(task.prompt || '')];
    }
    if (!Array.isArray(task.argsOverride)) {
    if (task.model) args.push('--model', String(task.model));
    if (task.effort) args.push('--effort', String(task.effort));
    args.push('--output-format', 'text');
    if (task.skipPermissions !== false) args.push('--dangerously-skip-permissions');
    if (Array.isArray(task.extraArgs)) for (const x of task.extraArgs) args.push(String(x));
    }

    const cwd = task.cwd && fs.existsSync(task.cwd) ? task.cwd : DEFAULT_CWD;
    const t0 = Date.now();
    let out = '', err = '', done = false;
    let child;
    const finish = (code, note) => {
      if (done) return;
      done = true;
      resolve({ code, stdout: out, stderr: err, durationMs: Date.now() - t0, note: note || '' });
    };
    try {
      child = spawn(AGY, args, { cwd, windowsHide: true, env: process.env });
    } catch (e) {
      return finish(-1, 'spawn failed: ' + e.message);
    }
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish(-2, 'timeout');
    }, Math.max(10, Number(task.timeoutSec) || 900) * 1000);
    child.stdout.on('data', (b) => { out += b.toString('utf8'); });
    child.stderr.on('data', (b) => { err += b.toString('utf8'); });
    child.on('error', (e) => { clearTimeout(timer); finish(-1, 'error: ' + e.message); });
    child.on('close', (c) => { clearTimeout(timer); finish(c === null ? -1 : c, ''); });
  });
}

async function loop() {
  if (!token) {
    try { token = fs.readFileSync(TOKEN_FILE, 'utf8').trim(); } catch {}
    if (!token) {
      log('no token yet, retry in 3s');
      return setTimeout(loop, 3000);
    }
  }
  const hb = new Date().toISOString() + '\r\n';
  try { fs.writeFileSync(HB, hb, 'utf8'); } catch {}

  const poll = await req('GET', '/poll', undefined, 40000);
  if (poll.status === 0) {
    log('poll error: ' + (poll.error || 'unknown') + ' -> retry 3s');
    return setTimeout(loop, 3000);
  }
  if (poll.status === 204 || !poll.body || !poll.body.id) {
    return loop();
  }

  const { id, task } = poll.body;
  log('got ' + id + ' model=' + (task.model || '-') + ' cwd=' + (task.cwd || '-'));
  const r = await runAgy(task);
  log('agy done ' + id + ' code=' + r.code + ' ' + Math.round(r.durationMs / 1000) + 's' +
      (r.stderr ? ' stderr=' + r.stderr.slice(0, 120).replace(/\s+/g, ' ') : ''));
  const post = await req('POST', '/result', { id, ...r }, 60000);
  if (post.status !== 200) log('result post failed ' + id + ' status=' + post.status);
  loop();
}

log('agent started pid=' + process.pid + ' host=' + HOST + ':' + PORT + ' token=' + (token ? 'yes' : 'no'));
loop();
