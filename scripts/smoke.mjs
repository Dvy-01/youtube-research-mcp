import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';

await mkdir(resolve('.runtime'), { recursive: true });
const home = await mkdtemp(join(resolve('.runtime'), 'smoke-'));
const child = spawn(process.execPath, [resolve('dist/index.js')], {
  cwd: process.cwd(), env: { ...process.env, YT_API_KEY: '', GOOGLE_OAUTH_CLIENT_JSON: '', YT_RESEARCH_HOME: home },
  stdio: ['pipe', 'pipe', 'pipe']
});
const pending = new Map(); let id = 0, stderr = '';
const timeout = setTimeout(() => { child.kill('SIGKILL'); }, 30_000);
child.stderr.on('data', data => { stderr += data.toString(); });
createInterface({ input: child.stdout }).on('line', line => {
  try { const message = JSON.parse(line); if (pending.has(message.id)) { pending.get(message.id).resolve(message); pending.delete(message.id); } }
  catch { for (const p of pending.values()) p.reject(new Error(`Non-JSON stdout: ${line}`)); }
});
const exited = new Promise(resolveExit => child.once('exit', (code, signal) => {
  for (const p of pending.values()) p.reject(new Error(`Server exited (${code ?? signal}): ${stderr}`));
  resolveExit({ code, signal });
}));
child.on('error', error => { for (const p of pending.values()) p.reject(error); });
const send = message => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const request = (method, params) => new Promise((resolve, reject) => { const requestId = ++id; pending.set(requestId, { resolve, reject }); send({ id: requestId, method, params }); });
try {
  const init = await request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'youtube-research-smoke', version: '1.0.0' } });
  assert.equal(init.result?.serverInfo?.name, 'youtube-research');
  send({ method: 'notifications/initialized' });
  const response = await request('tools/list', {});
  const names = response.result.tools.map(t => t.name);
  const expected = ['find_outliers', 'channel_profile', 'video_breakdown', 'get_transcript', 'search_suggestions', 'find_gaps', 'audience_questions', 'my_channel_report', 'video_analytics', 'ypp_progress'];
  assert.deepEqual([...names].sort(), [...expected].sort());
  assert(response.result.tools.every(t => t.annotations.readOnlyHint === true));
  console.log(names.join('\n'));
  const result = await request('tools/call', { name: 'find_outliers', arguments: { query: 'science explained' } });
  assert.equal(result.result?.isError, true);
  const content = JSON.parse(result.result.content[0].text);
  assert.match(content.error, /^Missing YT_API_KEY;/); assert(!content.error.includes('\n'));
  assert.deepEqual(content.quota, { search_used: 0, search_left: 100, units_used: 0 });
  const owner = await request('tools/call', { name: 'ypp_progress', arguments: {} });
  assert.match(JSON.parse(owner.result.content[0].text).error, /^Owner OAuth missing;/);
  console.log('PASS: 10 read-only tools; friendly missing-key and missing-OAuth responses; quota fields; clean stdio.');
} catch (error) { console.error(error.message); process.exitCode = 1; }
finally {
  child.stdin.end();
  const timer = setTimeout(() => child.kill('SIGTERM'), 2000);
  const status = await exited;
  clearTimeout(timer); clearTimeout(timeout);
  if (status.code !== 0) { console.error(`Server shutdown failed: ${JSON.stringify(status)} ${stderr}`); process.exitCode = 1; }
  await rm(home, { recursive: true, force: true });
}
