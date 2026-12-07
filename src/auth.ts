import { google, Auth } from 'googleapis';
import { createServer } from 'node:http';
import { randomBytes, createHash } from 'node:crypto';
import { readFile, mkdir, writeFile, rename, chmod } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { config, type Config } from './config.js';
import { FriendlyError, friendly } from './errors.js';

export const SCOPES = ['https://www.googleapis.com/auth/youtube.readonly', 'https://www.googleapis.com/auth/yt-analytics.readonly'];
async function client(conf: Config, redirect?: string) {
  if (!conf.clientPath) throw new FriendlyError('Set GOOGLE_OAUTH_CLIENT_JSON to a Desktop OAuth client JSON file, then run npm run auth.');
  let installed: { client_id?: string; client_secret?: string } | undefined;
  try { installed = JSON.parse(await readFile(conf.clientPath, 'utf8')).installed; }
  catch { throw new FriendlyError('Cannot read OAuth client JSON; check GOOGLE_OAUTH_CLIENT_JSON and download a Desktop client.'); }
  if (!installed?.client_id || !installed.client_secret) throw new FriendlyError('OAuth client must be type Desktop; download its JSON from Google Cloud.');
  return new google.auth.OAuth2(installed.client_id, installed.client_secret, redirect);
}
async function save(conf: Config, credentials: object) {
  await mkdir(conf.home, { recursive: true, mode: 0o700 });
  const target = join(conf.home, 'token.json'), temp = `${target}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  await writeFile(temp, JSON.stringify(credentials, null, 2), { mode: 0o600 });
  await rename(temp, target);
  await chmod(target, 0o600);
}
export async function ownerAuth(conf: Config) {
  let token: Record<string, unknown>;
  try { token = JSON.parse(await readFile(join(conf.home, 'token.json'), 'utf8')); }
  catch { throw new FriendlyError('Owner OAuth missing; set GOOGLE_OAUTH_CLIENT_JSON and run npm run auth.'); }
  const scopes = typeof token.scope === 'string' ? token.scope.split(' ') : [];
  if (scopes.some(s => !SCOPES.includes(s)) || SCOPES.some(s => !scopes.includes(s)))
    throw new FriendlyError('Stored OAuth scopes differ from the two required read-only scopes; run npm run auth.');
  const oauth = await client(conf);
  oauth.setCredentials(token);
  const identity = createHash('sha256').update(String(token.refresh_token || token.access_token)).digest('hex').slice(0, 24);
  return { identity, accessToken: async () => {
    const result = await oauth.getAccessToken();
    if (!result.token) throw new FriendlyError('OAuth access unavailable; run npm run auth again.');
    if (JSON.stringify(oauth.credentials) !== JSON.stringify(token)) {
      await save(conf, oauth.credentials);
      token = { ...oauth.credentials };
    }
    return result.token;
  } };
}
export async function authorize(conf = config()): Promise<void> {
  // Validate before starting a listener; bind IPv4 loopback only, with state and PKCE.
  await client(conf);
  const state = randomBytes(32).toString('hex');
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const server = createServer();
  await new Promise<void>((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new FriendlyError('Could not start OAuth loopback listener; retry npm run auth.');
    const redirect = `http://127.0.0.1:${address.port}/oauth2callback`;
    const oauth = await client(conf, redirect);
    const url = oauth.generateAuthUrl({ access_type: 'offline', prompt: 'consent', scope: SCOPES, state,
      code_challenge: challenge, code_challenge_method: Auth.CodeChallengeMethod.S256 });
    console.error(`Open this URL in your browser and choose the owner channel:\n${url}`);
    const code = await new Promise<string>((ok, fail) => {
      const timer = setTimeout(() => fail(new FriendlyError('OAuth timed out after five minutes; run npm run auth again.')), 300_000);
      server.on('request', (req, res) => {
        const request = new URL(req.url || '/', redirect);
        if (request.pathname !== '/oauth2callback') { res.writeHead(404).end(); return; }
        if (request.searchParams.get('state') !== state) { res.writeHead(400).end('Invalid OAuth state.'); return; }
        clearTimeout(timer);
        const code = request.searchParams.get('code');
        if (request.searchParams.has('error') || !code) {
          res.writeHead(400).end('Authorization declined. You can close this tab.');
          fail(new FriendlyError('OAuth authorization declined; run npm run auth when ready.')); return;
        }
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end('Authorization received. You can close this tab.');
        ok(code);
      });
    });
    const { tokens } = await oauth.getToken({ code, codeVerifier: verifier, redirect_uri: redirect });
    const granted = (tokens.scope || SCOPES.join(' ')).split(' ');
    if (!tokens.refresh_token || SCOPES.some(s => !granted.includes(s)) || granted.some(s => !SCOPES.includes(s)))
      throw new FriendlyError('Grant exactly the two read-only permissions and retry npm run auth.');
    await save(conf, { ...tokens, scope: granted.join(' ') });
    console.error(`Read-only OAuth token saved to ${join(conf.home, 'token.json')}`);
  } finally { server.closeAllConnections(); server.close(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  authorize().catch(error => { console.error(friendly(error)); process.exitCode = 1; });
}
