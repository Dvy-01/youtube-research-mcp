// Interactive setup: saves your YouTube API key to .env and connects the server
// to Claude Desktop and/or Claude Code. Run with: npm run setup
import { createInterface } from 'node:readline';
import { existsSync, readFileSync, writeFileSync, copyFileSync, mkdirSync, chmodSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir, platform } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const entry = join(root, 'dist', 'index.js');
const envPath = join(root, '.env');
const node = process.execPath;
// Line queue so answers work both typed and piped.
const rl = createInterface({ input: process.stdin, output: process.stdout });
const queued = [], waiting = [];
rl.on('line', line => (waiting.length ? waiting.shift()(line) : queued.push(line)));
rl.on('close', () => { while (waiting.length) waiting.shift()(''); });
const ask = q => { process.stdout.write(q); return queued.length ? Promise.resolve(queued.shift()) : new Promise(r => waiting.push(r)); };
const yes = async q => /^y(es)?$/i.test((await ask(`${q} (y/N) `)).trim());

console.log('\nYouTube Research MCP setup\n');
if (!existsSync(entry)) {
  console.error('dist/index.js is missing. Run "npm install" in this folder first, then run "npm run setup" again.');
  process.exit(1);
}

// 1. API key -> .env (kept on this computer only; .env is in .gitignore)
const current = existsSync(envPath) ? readFileSync(envPath, 'utf8') : '';
const hasKey = /^YT_API_KEY=\S+/m.test(current);
let key = (await ask(hasKey
  ? 'An API key is already saved. Paste a new one to replace it, or press Enter to keep it: '
  : 'Paste your YouTube Data API key (starts with "AIza"): ')).trim();
if (key) {
  if (!/^AIza[0-9A-Za-z_-]{30,}$/.test(key) && !(await yes('That does not look like a YouTube API key. Save it anyway?'))) {
    console.log('Nothing saved. Run "npm run setup" again when you have the key.'); rl.close(); process.exit(1);
  }
  const lines = current.split('\n').filter(l => l && !l.startsWith('YT_API_KEY='));
  writeFileSync(envPath, [`YT_API_KEY=${key}`, ...lines].join('\n') + '\n', { mode: 0o600 });
  try { chmodSync(envPath, 0o600); } catch {}
  console.log('Saved your key to .env (this file stays on your computer).');
} else if (!hasKey) {
  console.log('No key saved. The tools will ask for one until you run "npm run setup" again.');
}

// 2. Claude Desktop
const server = { command: node, args: [entry] };
const desktopConfig = platform() === 'darwin'
  ? join(homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
  : platform() === 'win32'
    ? join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json')
    : join(homedir(), '.config', 'Claude', 'claude_desktop_config.json');

console.log('');
if (await yes('Add it to Claude Desktop?')) {
  let conf = {};
  if (existsSync(desktopConfig)) {
    try { conf = JSON.parse(readFileSync(desktopConfig, 'utf8') || '{}'); }
    catch { console.error(`Could not read ${desktopConfig} (it is not valid JSON). Add the block below by hand.`); conf = null; }
    if (conf) copyFileSync(desktopConfig, `${desktopConfig}.backup`);
  }
  if (conf) {
    conf.mcpServers = { ...(conf.mcpServers || {}), 'youtube-research': server };
    mkdirSync(dirname(desktopConfig), { recursive: true });
    writeFileSync(desktopConfig, JSON.stringify(conf, null, 2) + '\n');
    console.log(`Done. Quit Claude Desktop completely and open it again to load the tools.`);
  }
}

// 3. Claude Code
const hasClaude = spawnSync(platform() === 'win32' ? 'where' : 'which', ['claude'], { stdio: 'ignore' }).status === 0;
const codeCmd = ['claude', 'mcp', 'add', '--scope', 'user', 'youtube-research', '--', node, entry];
if (hasClaude && await yes('Add it to Claude Code?')) {
  const r = spawnSync(codeCmd[0], codeCmd.slice(1), { stdio: 'inherit', shell: platform() === 'win32' });
  if (r.status === 0) console.log('Done. Start a new Claude Code session and run /mcp to check it.');
}

console.log(`
If you prefer to do it by hand:

Claude Desktop (Settings > Developer > Edit Config), inside "mcpServers":
${JSON.stringify({ 'youtube-research': server }, null, 2)}

Claude Code (in a terminal):
${codeCmd.map(a => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}
`);
rl.close();
