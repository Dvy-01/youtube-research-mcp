import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';

const child = spawn(process.execPath, [resolve('dist/index.js')], {
  cwd: process.cwd(),
  env: { ...process.env },
  stdio: ['pipe', 'pipe', 'pipe']
});

const pending = new Map();
let id = 0;
let stderr = '';
const timeout = setTimeout(() => { child.kill('SIGKILL'); }, 120_000);

child.stderr.on('data', data => { stderr += data.toString(); });
createInterface({ input: child.stdout }).on('line', line => {
  try {
    const message = JSON.parse(line);
    if (pending.has(message.id)) {
      pending.get(message.id).resolve(message);
      pending.delete(message.id);
    }
  } catch {
    for (const p of pending.values()) p.reject(new Error(`Non-JSON stdout: ${line}`));
  }
});

const exited = new Promise(resolveExit => child.once('exit', (code, signal) => {
  for (const p of pending.values()) p.reject(new Error(`Server exited (${code ?? signal}): ${stderr}`));
  resolveExit({ code, signal });
}));
child.on('error', error => { for (const p of pending.values()) p.reject(error); });

const send = message => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const request = (method, params) => new Promise((resolveReq, rejectReq) => {
  const requestId = ++id;
  pending.set(requestId, { resolve: resolveReq, reject: rejectReq });
  send({ id: requestId, method, params });
});

function truncateLines(text, maxLines = 25) {
  const lines = text.split('\n');
  if (lines.length <= maxLines) return text;
  return [...lines.slice(0, maxLines), `... (${lines.length - maxLines} more lines truncated)`].join('\n');
}

const calls = [
  { name: 'find_outliers', arguments: { query: 'mental models', published_within_days: 180, fresh: true } }
];

try {
  const init = await request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'youtube-research-live', version: '1.0.0' }
  });
  if (init.error) throw new Error(`initialize failed: ${JSON.stringify(init.error)}`);
  send({ method: 'notifications/initialized' });

  let failed = false;
  for (const call of calls) {
    console.log(`\n=== ${call.name} ===`);
    const res = await request('tools/call', call);
    if (res.error) {
      console.error(`RPC error: ${JSON.stringify(res.error)}`);
      failed = true;
      continue;
    }
    const text = res.result?.content?.[0]?.text ?? '';
    let parsed;
    try { parsed = JSON.parse(text); } catch { parsed = null; }
    const pretty = parsed ? JSON.stringify(parsed, null, 2) : text;
    console.log(truncateLines(pretty, 25));
    if (res.result?.isError) {
      console.error(`Tool ${call.name} returned isError=true`);
      failed = true;
    } else if (parsed) {
      console.log(`QUOTA: ${JSON.stringify(parsed.quota)}`);
      if (call.name === 'find_outliers' && Array.isArray(parsed.outliers)) {
        const top5 = parsed.outliers.slice(0, 5).map(o => ({ title: o.title, channel: o.channel, views: o.views, outlier_score: o.outlier_score }));
        console.log(`FILTERED_OUT: ${JSON.stringify(parsed.filtered_out)}`);
        console.log(`TOP_5_OUTLIERS: ${JSON.stringify(top5, null, 2)}`);
      }
    }
  }
  if (failed) process.exitCode = 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  child.stdin.end();
  const timer = setTimeout(() => child.kill('SIGTERM'), 2000);
  const status = await exited;
  clearTimeout(timer);
  clearTimeout(timeout);
  if (status.code !== 0) {
    console.error(`Server shutdown failed: ${JSON.stringify(status)} ${stderr}`);
    process.exitCode = 1;
  }
}
