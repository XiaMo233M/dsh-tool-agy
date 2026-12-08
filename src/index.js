/**
 * `agy` tool + settings page for DeepSeek Harness.
 *
 * Host half. Provides two things:
 *   1. the `agy` tool — delegates one task to the official Antigravity CLI over
 *      ACP and returns its answer, reasoning and tool summary;
 *   2. the settings-page backend — `agy/usage` returns live subscription quota
 *      and `agy/settings` reads and writes the defaults the tool uses.
 *
 * The Antigravity harness keeps its own agent loop, reads its own files and
 * finishes the task itself; this module only consumes what that agent emits and
 * never requests per-step completions.
 *
 * @module dsh-tool-agy
 */
import { execFile, spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const name = 'tool-agy';

/** Model short name -> `agy` model family prefix. Effort is appended per call. */
const MODEL_IDS = {
  neon: 'gemini-4-neon',
  hydrogen: 'gemini-4-hydrogen',
  carbon: 'gemini-4-carbon',
  'claude-sonnet': 'claude-sonnet-5-5',
  'claude-opus': 'claude-opus-5-5',
};

const EFFORTS = ['low', 'medium', 'high', 'xhigh'];

/** Hard ceiling on concurrent delegations (abuse guard). */
const MAX_CONCURRENT = 2;

/** ACP request ceiling per prompt turn. */
const DEFAULT_TURN_TIMEOUT_MS = 300_000;

/** Caps on what one result may carry. */
const MAX_ANSWER_CHARS = 40_000;
const MAX_THINKING_CHARS = 20_000;

/** Usage query ceiling. */
const USAGE_TIMEOUT_MS = 60_000;

/**
 * Resolve a package from the harness pnpm store that is running this plugin.
 *
 * Store entries look like `@scope+name@version_hash`, so the package path is
 * recovered from the part before the first `@` that follows the name, i.e. the
 * scope/name pair is everything up to the second `+` segment boundary.
 *
 * @param {string} scope - package scope, e.g. `@deepseek-ai`.
 * @param {string} pkgName - package name without scope, e.g. `dsh-tools`.
 * @param {string} entryPath - path inside the package, e.g. `lib/index.js`.
 * @returns {Promise<any>} the imported module.
 */
async function importFromHarness(scope, pkgName, entryPath) {
  const { readdirSync } = await import('node:fs');
  const scriptPath = process.argv[1];
  if (scriptPath === undefined) throw new Error('tool-agy: cannot determine the harness entry point');

  let cursor = resolve(scriptPath, '..');
  let storeDir;
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = resolve(cursor, 'node_modules', '.pnpm');
    try {
      if (readdirSync(candidate).length >= 0) { storeDir = candidate; break; }
    } catch {
      // keep walking up
    }
    const parent = resolve(cursor, '..');
    if (parent === cursor) break;
    cursor = parent;
  }
  if (storeDir === undefined) throw new Error('tool-agy: cannot locate the harness pnpm store');

  // Store entries are named `@scope+name@version_hash` — the leading `@` stays.
  const storePrefix = `${scope}+${pkgName}@`;
  for (const entry of readdirSync(storeDir)) {
    if (!entry.startsWith(storePrefix)) continue;
    const target = resolve(storeDir, entry, 'node_modules', scope, pkgName, ...entryPath.split('/'));
    try {
      return await import(pathToFileURL(target).href);
    } catch {
      // try the next store entry
    }
  }
  throw new Error(`tool-agy: cannot import ${scope}/${pkgName} from the harness store`);
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function readConfig(config) {
  const raw = config ?? {};
  return {
    command: typeof raw.command === 'string' ? raw.command : 'agy',
    defaultCwd: typeof raw.defaultCwd === 'string' ? raw.defaultCwd : process.cwd(),
    defaultModel: typeof raw.defaultModel === 'string' ? raw.defaultModel : 'hydrogen',
    defaultEffort: typeof raw.defaultEffort === 'string' ? raw.defaultEffort : 'high',
    turnTimeoutMs: typeof raw.turnTimeoutMs === 'number' && raw.turnTimeoutMs > 0 ? raw.turnTimeoutMs : DEFAULT_TURN_TIMEOUT_MS,
    env: raw.env !== null && typeof raw.env === 'object' ? raw.env : {},
  };
}

/** Pull the text out of one ACP content block. */
function blockText(block) {
  if (block === null || typeof block !== 'object') return '';
  if (block.type !== 'text') return '';
  return typeof block.text === 'string' ? block.text : '';
}

/**
 * Parse `agy usage` stdout into rows.
 *
 * Each line looks like:
 *   `Gemini Models\tWeekly Limit Remaining\t100%\t2026-12-14T05:59:10Z`
 *
 * @param {string} stdout - raw command output.
 * @returns {Array<{group: string, window: string, percent: number, resetsAt: string}>} rows.
 */
function parseUsage(stdout) {
  const rows = [];
  for (const line of String(stdout).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const parts = trimmed.split('\t').map((part) => part.trim()).filter((part) => part.length > 0);
    if (parts.length < 3) continue;
    const percentMatch = parts[2].match(/(\d+)\s*%/);
    if (percentMatch === null) continue;
    rows.push({
      group: parts[0],
      window: parts[1],
      percent: Math.max(0, Math.min(100, Number.parseInt(percentMatch[1], 10))),
      resetsAt: parts[3] ?? '',
    });
  }
  return rows;
}

/**
 * One ACP session against `agy acp`.
 *
 * Only `initialize`, `session/new`, `session/set_model`, `session/prompt` and
 * `session/cancel` are used. Notifications are collected, never answered.
 */
class AgySession {
  constructor(resolved, cwd) {
    this.config = resolved;
    this.cwd = cwd;
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = '';
    this.child = undefined;
    this.sessionId = undefined;
    this.exited = false;
    this.answer = [];
    this.thinking = [];
    this.tools = new Map();
  }

  start() {
    this.child = spawn(this.config.command, ['acp'], {
      cwd: this.cwd,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...this.config.env },
    });

    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk) => this.onData(chunk));
    this.child.stderr.on('data', () => {
      // Stderr is diagnostic only; it never reaches the model.
    });
    this.child.on('exit', () => {
      this.exited = true;
      for (const [, entry] of this.pending) entry.reject(new Error('agy: the ACP session exited'));
      this.pending.clear();
    });
    return this;
  }

  onData(chunk) {
    this.buffer += chunk;
    let index;
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (line.length === 0) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.id !== undefined && this.pending.has(message.id)) {
        const entry = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error !== undefined) entry.reject(new Error(`agy: ACP error: ${String(message.error?.message ?? 'unknown')}`));
        else entry.resolve(message.result);
        continue;
      }
      if (message.method === 'session/update') this.onUpdate(message.params?.update);
    }
  }

  onUpdate(update) {
    if (update === null || typeof update !== 'object') return;
    const kind = update.sessionUpdate;
    if (kind === 'agent_message_chunk') {
      const text = blockText(update.content);
      if (text.length > 0) this.answer.push(text);
      return;
    }
    if (kind === 'agent_thought_chunk') {
      const text = blockText(update.content);
      if (text.length > 0) this.thinking.push(text);
      return;
    }
    if (kind === 'tool_call' || kind === 'tool_call_update') {
      const id = typeof update.toolCallId === 'string' ? update.toolCallId : undefined;
      if (id === undefined) return;
      const title = typeof update.title === 'string' ? update.title : '';
      const toolName = typeof update.name === 'string' ? update.name : '';
      const status = typeof update.status === 'string' ? update.status : '';
      this.tools.set(id, `${toolName || title || 'tool'}${status ? ` (${status})` : ''}`.trim());
    }
  }

  request(method, params, timeoutMs) {
    if (this.exited) return Promise.reject(new Error('agy: the ACP session is not running'));
    const id = this.nextId++;
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          rejectPromise(new Error(`agy: ${method} timed out after ${timeoutMs}ms`));
        }
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolvePromise(value); },
        reject: (error) => { clearTimeout(timer); rejectPromise(error); },
      });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  async open() {
    await this.request('initialize', { protocolVersion: 1, clientCapabilities: {} }, 60_000);
    const created = await this.request('session/new', { cwd: this.cwd, mcpServers: [] }, 60_000);
    this.sessionId = created?.sessionId;
    if (typeof this.sessionId !== 'string') throw new Error('agy: the ACP session did not return a session id');
    return this;
  }

  async selectModel(modelId) {
    try {
      await this.request('session/set_model', { sessionId: this.sessionId, modelId }, 30_000);
      return true;
    } catch {
      return false;
    }
  }

  async prompt(text) {
    return this.request(
      'session/prompt',
      { sessionId: this.sessionId, prompt: [{ type: 'text', text }] },
      this.config.turnTimeoutMs,
    );
  }

  summary() {
    return {
      answer: this.answer.join('').trim(),
      thinking: this.thinking.join('').trim(),
      tools: [...this.tools.values()],
    };
  }

  dispose() {
    try {
      this.child?.stdin.end();
    } catch {
      // already closed
    }
    try {
      this.child?.kill();
    } catch {
      // already gone
    }
  }
}

/** Read live quota by running `agy usage`. */
function queryUsage(resolved) {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(
      resolved.command,
      ['usage'],
      {
        windowsHide: true,
        timeout: USAGE_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, ...resolved.env },
      },
      (error, stdout, stderr) => {
        if (error !== null) {
          const detail = String(stderr || '').trim().slice(0, 500);
          rejectPromise(new Error(`agy: usage failed (${error.code ?? 'unknown'}): ${detail || error.message}`));
          return;
        }
        resolvePromise(parseUsage(stdout));
      },
    );
  });
}

export async function apply(ctx, config) {
  const resolved = readConfig(config);
  const { defineTool } = await importFromHarness('@deepseek-ai', 'dsh-tools', 'lib/index.js');
  let running = 0;

  // Mutable defaults, seeded from config. The settings page edits these.
  const defaults = {
    model: resolved.defaultModel,
    effort: resolved.defaultEffort,
    cwd: resolved.defaultCwd,
  };

  const definition = defineTool({
    name: 'agy',
    description:
      'Delegate one self-contained task to Google Antigravity (Gemini 4 or Claude) running as an '
      + 'independent agent, and return its answer together with the delegated agent\'s reasoning and '
      + 'a short list of the tools it used. The delegated agent reads files and runs commands inside '
      + 'the working directory by itself. Call this only when the user explicitly asks for "agy", '
      + '"Antigravity" or "Gemini".',
    parameters: {
      task: {
        type: 'string',
        description:
          'One self-contained task for the delegated agent. Keep it a task description: do not '
          + 'paste whole files, do not forward the conversation history, and never ask it to emit '
          + 'raw single-step model output.',
      },
      cwd: {
        type: 'string',
        description: 'Working directory the delegated agent may read and edit.',
      },
      model: {
        type: 'string',
        enum: Object.keys(MODEL_IDS),
        description: 'Model family: neon plans, hydrogen implements, carbon is fast.',
      },
      effort: {
        type: 'string',
        enum: EFFORTS,
        description: 'Reasoning effort for this delegation.',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          answer: { type: 'string' },
          thinking: { type: 'string' },
          tools: { type: 'array', items: { type: 'string' } },
          footer: { type: 'string' },
        },
        additionalProperties: false,
      },
      render(_args, value) {
        const answer = typeof value?.answer === 'string' ? value.answer : '';
        const thinking = typeof value?.thinking === 'string' ? value.thinking : '';
        const tools = Array.isArray(value?.tools) ? value.tools : [];
        const footer = typeof value?.footer === 'string' ? value.footer : '';
        const blocks = [{ type: 'text', text: answer }];
        if (thinking.length > 0) blocks.push({ type: 'text', text: `Thinking:\n${thinking}` });
        if (tools.length > 0) blocks.push({ type: 'text', text: `Tools: ${tools.join(' · ')}` });
        if (footer.length > 0) blocks.push({ type: 'text', text: footer });
        return blocks;
      },
    },
    async execute(args) {
      const task = typeof args?.task === 'string' ? args.task.trim() : '';
      if (task.length === 0) throw new Error('agy: `task` must be a non-empty string');
      if (task.length > 8000) {
        throw new Error('agy: `task` is too long (max 8000 chars); pass a working directory and let the agent read files itself');
      }

      const modelKey = args?.model ?? defaults.model;
      const baseModel = MODEL_IDS[modelKey];
      if (baseModel === undefined) {
        throw new Error(`agy: unknown model "${String(modelKey)}"; expected one of ${Object.keys(MODEL_IDS).join(', ')}`);
      }
      const effort = args?.effort ?? defaults.effort;
      if (!EFFORTS.includes(effort)) {
        throw new Error(`agy: unknown effort "${String(effort)}"; expected one of ${EFFORTS.join(', ')}`);
      }

      const cwd = resolve(typeof args?.cwd === 'string' && args.cwd.length > 0 ? args.cwd : defaults.cwd);
      if (!isDirectory(cwd)) throw new Error(`agy: working directory does not exist or is not a directory: ${cwd}`);

      if (running >= MAX_CONCURRENT) {
        throw new Error(`agy: ${MAX_CONCURRENT} delegations already running; wait for one to finish`);
      }

      const modelId = `${baseModel}-${effort}`;
      running += 1;
      const startedAt = Date.now();
      const session = new AgySession(resolved, cwd);
      try {
        await session.open();
        await session.selectModel(modelId);
        await session.prompt(task);
        const { answer, thinking, tools } = session.summary();
        if (answer.length === 0) throw new Error('agy: the delegated agent returned an empty answer');

        const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);

        return {
          answer: answer.slice(0, MAX_ANSWER_CHARS),
          thinking: thinking.length > MAX_THINKING_CHARS
            ? `${thinking.slice(0, MAX_THINKING_CHARS)}\n[truncated]`
            : thinking,
          tools,
          footer: `---\nagy · ${modelId} · ${seconds}s`,
        };
      } finally {
        session.dispose();
        running -= 1;
      }
    },
  });

  ctx.tools.register(definition);

  // --- HTTP route for the client half -------------------------------------
  // A static bundle reaches its browser half over ordinary HTTP: the web GUI's
  // `ctx.webServer` lets any plugin register a named route, which the client
  // then fetches with a plain request. No RPC bridge or generated artifact is
  // involved.
  const webServer = ctx.webServer;
  if (webServer === undefined || typeof webServer.register !== 'function') {
    return;
  }

  /** Write one JSON response on a raw Node response. */
  function sendJson(res, status, body) {
    const payload = JSON.stringify(body ?? null);
    res.statusCode = status;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.end(payload);
  }

  ctx.effect(() => webServer.register({
    kind: 'exact',
    path: '/plugins/agy/quota',
    async handler(req, res) {
      try {
        const rows = await queryUsage(resolved);
        sendJson(res, 200, { rows, fetchedAt: Date.now() });
      } catch (error) {
        sendJson(res, 503, { error: String(error?.message ?? error) });
      }
    },
  }), 'tool-agy: quota route');

  ctx.effect(() => webServer.register({
    kind: 'exact',
    path: '/plugins/agy/settings',
    async handler(req, res) {
      // A POST body `{ model, effort, cwd }` writes the defaults; a GET reads.
      if (req.method === 'POST') {
        let raw = '';
        try {
          for await (const chunk of req) raw += chunk;
          const patch = raw.length > 0 ? JSON.parse(raw) : {};
          if (patch !== null && typeof patch === 'object') {
            if (Object.hasOwn(patch, 'model') && Object.hasOwn(MODEL_IDS, patch.model)) defaults.model = patch.model;
            if (Object.hasOwn(patch, 'effort') && EFFORTS.includes(patch.effort)) defaults.effort = patch.effort;
            if (typeof patch.cwd === 'string') defaults.cwd = patch.cwd.length > 0 ? patch.cwd : resolved.defaultCwd;
          }
        } catch (error) {
          sendJson(res, 400, { error: String(error?.message ?? error) });
          return;
        }
      }
      sendJson(res, 200, {
        model: defaults.model,
        effort: defaults.effort,
        cwd: defaults.cwd,
        models: Object.keys(MODEL_IDS),
        efforts: EFFORTS,
        command: resolved.command,
        defaultCwd: resolved.defaultCwd,
        turnTimeoutMs: resolved.turnTimeoutMs,
        proxied: Object.keys(resolved.env ?? {}).some((key) => key.toUpperCase().endsWith('_PROXY')),
      });
    },
  }), 'tool-agy: settings route');
}

export const inject = ['tools', 'webServer'];
