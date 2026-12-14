#!/usr/bin/env node
import { closeSync, fstatSync, lstatSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { compile, ensure, sample, system, validate } from './contract.mjs';
import { doctor, model, send } from './harness.mjs';

const help = `node flash.mjs doctor [--stored]                 本机模拟，不用真实凭据
node flash.mjs plan JOB.json [PROMPT.txt]       离线检查，按需导出手动交接单
node flash.mjs send JOB.json TAG OUT.json [--stored]   唯一会请求付费模型的命令
node flash.mjs accept JOB.json TAG REPLY.txt OUT.json  离线核对手动回执
node flash.mjs sample JOB.json OUT.json [N]     离线抽看不同正文，默认 4 条
JOB 为 UTF-8，包含 task 和 items，示例见 references/dispatch.md。`;

function read(path, maxMiB = 1) {
  const file = statSync(path);
  ensure(file.isFile() && file.size > 0 && file.size <= maxMiB * 1024 * 1024, 'BAD_INPUT_FILE');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path)); }
  catch { ensure(false, 'BAD_INPUT_ENCODING'); }
}

// Reserve before any paid request, so concurrent attempts cannot bill the same output twice.
async function output(path, make) {
  const fd = openSync(path, 'wx', 0o600);
  const own = fstatSync(fd);
  let written = false;
  try {
    const result = await make();
    writeFileSync(fd, result + '\n');
    written = true;
  } finally {
    closeSync(fd);
    if (!written) {
      const now = lstatSync(path, { throwIfNoEntry: false });
      if (now && now.ino === own.ino && now.dev === own.dev && !now.size) unlinkSync(path);
    }
  }
}

async function main([action, ...args]) {
  if (!action || ['-h','--help','help'].includes(action)) return help;
  const stored = args.at(-1) === '--stored';
  if (stored) args.pop();
  const valid = { doctor: [0], plan: [1, 2], send: [3], accept: [4], sample: [2, 3] };
  ensure(Object.hasOwn(valid, action) && valid[action].includes(args.length) &&
    !args.some(s => s.startsWith('--')) && (!stored || ['doctor', 'send'].includes(action)), 'USAGE');
  if (action === 'doctor') return doctor(stored);
  const job = compile(read(args[0]));
  if (action === 'sample') return sample(job, read(args[1], 8), Number(args[2] ?? 4));
  if (action === 'plan') {
    if (args[1]) await output(args[1], async () => system + '\n' + job.prompt);
    return { status: 'offline', ...job.plan, manualPrompt: Boolean(args[1]),
      envKeySet: Boolean(process.env.DEEPSEEK_API_KEY?.trim()) };
  }
  ensure(args[1] === job.tag, 'PLAN_CHANGED');
  const live = action === 'send';
  let summary;
  await output(args.at(-1), async () => {
    const source = live ? 'dsh' : 'manual';
    let answer, report;
    try {
      answer = live ? await send(job, stored) : { text: read(args[2]), usage: null };
      report = validate(job, answer.text);
    }
    catch (err) {
      if (!live || (!answer && !err.attempted)) throw err;
      // Keep a receipt even for timeout or truncation. Prevent a blind repeat to the same path.
      report = { tag: job.tag, status: answer ? 'rejected' : 'stopped', error: err.safeCode || 'DSH_FAILED',
        results: [], review: job.items.map(([id]) => [id, 'rejected']) };
      answer ??= { usage: err.usage ?? null };
      process.exitCode = report.status === 'rejected' ? 2 : 1;
    }
    summary = { status: report.status, tag: report.tag, source, requestedModel: live ? model : null,
      readyCount: report.results.length, reviewCount: report.review.length, usage: answer.usage,
      ...(report.error && { error: report.error }) };
    return JSON.stringify({ ...summary, results: report.results, review: report.review });
  });
  return summary;
}

try {
  const result = await main(process.argv.slice(2));
  console.log(typeof result === 'string' ? result : JSON.stringify(result));
} catch (err) {
  // Never echo task contents, paths, raw provider errors, or credentials to the parent model.
  const local = { EEXIST: 'OUTPUT_EXISTS', ENOENT: 'FILE_NOT_FOUND', EACCES: 'ACCESS_DENIED',
    EPERM: 'ACCESS_DENIED', ENOSPC: 'DISK_FULL' };
  console.error(JSON.stringify({ status: 'stopped', error: err.safeCode || local[err.code] || 'LOCAL_FAILURE' }));
  process.exitCode = 1;
}
