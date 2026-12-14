import { spawn, spawnSync } from 'node:child_process';
import { accessSync, closeSync, constants, mkdtempSync, openSync, readFileSync, readSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { ensure, system, readEvents } from './contract.mjs';

const windows = process.platform === 'win32';
export const model = 'deepseek-flash';
const env = process.env;
const names = windows ? ['dsh.exe', 'dsh.cmd'] : ['dsh'];
const isFile = p => {
  try { return statSync(p).isFile(); } catch { return false; }
};

function binary() {
  // Use a trusted installed launcher. Never download it or search the project.
  const dirs = (env.PATH ?? '').split(delimiter).filter(d => isAbsolute(d) && resolve(d) !== process.cwd());
  const candidates = dirs.flatMap(d => names.map(n => join(d, n)));
  if (windows) {
    const roots = ['E:\\dsh', join(env.LOCALAPPDATA || homedir(), 'Programs', 'DeepSeek Harness'),
      join(env.ProgramFiles || 'C:\\Program Files', 'DeepSeek Harness')];
    for (const d of roots) if (isFile(join(d, 'DeepSeek Harness.exe'))) {
      candidates.push(join(d, 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd'));
    }
  }
  const file = env.DSH_BIN || candidates.find(isFile);
  ensure(file && isAbsolute(file) && isFile(file) && !/[%!"\r\n]/.test(file), 'NO_TRUSTED_DSH');
  if (windows) ensure(/\\dsh\.(?:cmd|exe)$/i.test(file), 'BAD_DSH_BIN');
  else accessSync(file, constants.X_OK);
  return file;
}

// Disable the tool plugins and *also* check the outgoing request in a local canary run.
// New DSH builds with a different payload fail the canary before receiving real work.
const disabled = `
plugin-manager tool-plugin-manager session-log-deepseek session-title-llm
plugin-package-inventory-deepseek llm-retry config-editor settings session-telemetry-otel
working-directory tool-working-directory tool-bash tool-pwsh tool-jobs tool-fs tool-fs-search
agent-instructions skill-filesystem tool-skill command-feedback goal-round-driver command-goal
plan-mode command-compact subagent subagent-fork-in-process subagent-spawn-in-process
tool-subagent-control tool-subagent-list-agents tool-subagent tool-subagent-fork workflow-ptc
tool-workflow tool-result-pruner tool-todo tool-goal web-search-deepseek web-deepseek-api
web-fetch-http tool-web llm-deepseek-account`.trim().split(/\s+/);

function overlay(limit, keyFile, baseURL) {
  return [
    ...disabled.map(id => ({ id, disabled: true })),
    { id: 'credentials', disabled: !keyFile, ...(keyFile ? { config: { path: keyFile, watch: false } } : {}) },
    { id: 'system-prompt', config: { includeHarnessIdentity: false, includeRuntimeContext: false, personaPrefix: system } },
    { id: 'agent-default-model', config: { provider: 'deepseek-official', model, reasoningEffort: 'off' } },
    { id: 'llm-deepseek', config: {
      ...(baseURL && { baseURL }), thinking: 'disabled', reasoningEffort: 'off',
      maxTokens: limit, retryPolicy: { mode: 'normal', maxRetries: 0 },
      apiKeyEnv: keyFile ? 'DEEPSEEK_API_KEY' : 'FLASH_RUN_KEY',
      models: [{ id: model, name: 'DeepSeek Flash', maxTokens: limit, inputModalities: ['text'] }]
    } }
  ];
}

function command(file) {
  const args = ['--profile','headless','--patch','flash.yml','--json','-'];
  if (!windows || !/\.cmd$/i.test(file)) return [file, args];
  // Windows .cmd needs cmd.exe. Only the verified launcher path and constants enter this string.
  return [join(env.SystemRoot, 'System32', 'cmd.exe'),
    ['/d','/s','/v:off','/c','""' + file + '" ' + args.join(' ') + '"']];
}

async function run(file, { prompt, limit, key, keyFile, baseURL }) {
  const dir = mkdtempSync(join(tmpdir(), 'flash-'));
  try {
    writeFileSync(join(dir, 'flash.yml'), JSON.stringify(overlay(limit, keyFile, baseURL)), { mode: 0o600 });
    const childEnv = Object.fromEntries(Object.entries(env).filter(([k]) =>
      /^(SystemRoot|WinDir|ComSpec|SystemDrive|LocalAppData|AppData|Path|Temp|Tmp|Home|UserProfile|PATHEXT|LANG|LC_ALL)$/i.test(k)));
    Object.assign(childEnv, { TMP: dir, TEMP: dir, TMPDIR: dir,
      DSH_HOME: join(dir, 'home'), DSH_TELEMETRY_MODE: 'DISABLED',
      DSH_PERMISSION_MODE: 'read-only', ...(key && { FLASH_RUN_KEY: key }) });
    const [cmd, args] = command(file);
    const child = spawn(cmd, args, { cwd: dir, env: childEnv, windowsHide: true,
      windowsVerbatimArguments: windows && /\.cmd$/i.test(file), stdio: ['pipe','pipe','ignore'] });
    let stopped, size = 0;
    const chunks = [];
    function stop(code) {
      if (stopped || !child.pid || child.exitCode !== null) return;
      stopped = code;
      if (windows) spawnSync(join(env.SystemRoot, 'System32', 'taskkill.exe'),
        ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore', timeout: 5000 });
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    const timer = setTimeout(() => stop('DSH_TIMEOUT'), baseURL ? 20000 : 90000);
    try {
      child.stdout.on('data', buf => {
        size += buf.length;
        if (size > 1024 * 1024) stop('EVENT_LIMIT');
        else chunks.push(buf);
      });
      child.stdin.on('error', () => {}); // early CLI failure is reported by exit code/events
      const closed = once(child, 'close');
      child.stdin.end(prompt, 'utf8');
      const [exitCode] = await closed;
      ensure(!stopped, stopped);
      return readEvents(Buffer.concat(chunks).toString('utf8'), exitCode);
    } finally { clearTimeout(timer); }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

// A synthetic Messages stream tests this exact CLI and credential route. No real key or job here.
async function probe(file, stored, limit) {
  const prompt = '只返回 FLASH_OK。', key = 'test-' + randomUUID();
  const dir = mkdtempSync(join(tmpdir(), 'flash-check-'));
  const keyFile = stored ? join(dir, 'dummy.yml') : undefined;
  const dummy = 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: ' + key + '\n';
  const expected = { model, stream: true, max_tokens: limit, thinking: { type: 'disabled' }, system,
    messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }] };
  let requests = 0, matched = false;
  const server = createServer((req, res) => {
    const chunks = [];
    let size = 0;
    req.on('data', buf => { if ((size += buf.length) <= 65536) chunks.push(buf); });
    req.on('end', () => {
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* mismatch */ }
      matched = ++requests === 1 && req.method === 'POST' && req.url === '/v1/messages' &&
        req.headers['x-api-key'] === key && size <= 65536 && isDeepStrictEqual(body, expected);
      if (!matched) { res.writeHead(400).end(); return; }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const event = (type, fields) => res.write('event: ' + type + '\ndata: ' +
        JSON.stringify({ type, ...fields }) + '\n\n');
      event('message_start', { message: { id: 'msg_dummy', type: 'message', role: 'assistant',
        content: [], model, stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } });
      event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
      event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'FLASH_OK' } });
      event('content_block_stop', { index: 0 });
      event('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null },
        usage: { input_tokens: 1, output_tokens: 1 } });
      event('message_stop', {});
      res.end();
    });
  });
  try {
    if (stored) writeFileSync(keyFile, dummy, { mode: 0o600 });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const baseURL = 'http://127.0.0.1:' + server.address().port;
    const answer = await run(file, { prompt, limit, keyFile, key: stored ? undefined : key, baseURL });
    ensure(requests === 1 && matched && answer.text === 'FLASH_OK', 'PROBE_MISMATCH');
    if (stored) ensure(readFileSync(keyFile, 'utf8') === dummy, 'PROBE_STORE_MIGRATED');
  } catch { ensure(false, 'PROBE_FAILED'); }
  finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

export async function doctor(stored) {
  await probe(binary(), stored, 256);
  return { offline: true, route: stored ? 'stored' : 'env', model, requestsToLocalMock: 1,
    tools: 0, thinking: false, realCredentialsTested: false };
}

export async function send(job, stored) {
  const file = binary();
  let keyFile;
  if (stored) {
    const home = env.DSH_HOME || join(homedir(), '.dsh');
    ensure(isAbsolute(home), 'BAD_DSH_HOME');
    keyFile = join(home, '.credentials.yaml');
    ensure(isFile(keyFile) && realpathSync(keyFile) === join(realpathSync(home), '.credentials.yaml'),
      'NO_STORED_CREDENTIAL_FILE');
  } else ensure(env.DEEPSEEK_API_KEY?.trim(), 'NO_ENV_KEY');
  await probe(file, stored, job.limit);
  // DSH upgrades unversioned files in place. Only check the format header, never parse a key.
  if (stored) {
    const fd = openSync(keyFile, 'r');
    const header = Buffer.alloc(12);
    try {
      readSync(fd, header, 0, header.length, 0);
      ensure(/^version: 1\r?\n/.test(header.toString('latin1')), 'UNSUPPORTED_STORE_FORMAT');
    } finally { header.fill(0); closeSync(fd); }
  }
  try {
    return await run(file, { prompt: job.prompt, limit: job.limit, keyFile,
      key: stored ? undefined : env.DEEPSEEK_API_KEY });
  } catch (error) {
    error.attempted = true;
    throw error;
  }
}
