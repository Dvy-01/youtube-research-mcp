import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SCOPES } from '../src/auth.js';
import { Store } from '../src/storage.js';
import { YouTube } from '../src/api.js';
import { Research, dateRange } from '../src/research.js';
const resources: { home: string; store: Store }[] = [];
const report = (names: string[], rows: (number | string)[][]) => ({ columnHeaders: names.map(name => ({ name })), rows });
afterEach(() => { for (const { home, store } of resources.splice(0)) { store.close(); rmSync(home, { recursive: true }); } });
function setup(http: typeof fetch) {
  const home = mkdtempSync(join(resolve('.runtime'), 'owner-')), store = new Store(home);
  resources.push({ home, store });
  const clientPath = join(home, 'desktop-client.json');
  writeFileSync(clientPath, JSON.stringify({ installed: { client_id: 'offline-test', client_secret: 'offline-test' } }));
  writeFileSync(join(home, 'token.json'), JSON.stringify({ access_token: 'offline-access-token', refresh_token: 'offline-refresh-token', expiry_date: Date.now() + 3_600_000, scope: SCOPES.join(' ') }));
  return { yt: new YouTube({ home, clientPath }, store, http), store };
}
it('uses OAuth without a public API key and logs Analytics outside Data API buckets', async () => {
  const http = vi.fn(async () => Response.json(report(['views'], [[123]])));
  const { yt, store } = setup(http);
  const params = { ...dateRange(28), metrics: 'views' };
  await yt.analytics(params); await yt.analytics(params);
  expect(http).toHaveBeenCalledTimes(1);
  const [input, init] = http.mock.calls[0] as unknown as Parameters<typeof fetch>;
  expect(new URL(String(input)).searchParams.get('ids')).toBe('channel==MINE');
  expect(new Headers(init?.headers).get('authorization')).toBe('Bearer offline-access-token');
  expect(store.quota()).toEqual({ search_used: 0, search_left: 100, units_used: 0 });
  expect(store.db.prepare("SELECT COUNT(*) AS n FROM calls WHERE bucket='analytics'").get()).toEqual({ n: 1 });
});
it('YPP excludes nonpublic videos and Shorts, expires old hours, and does not invent reachable dates', async () => {
  const annual = dateRange(365), recent = dateRange(28);
  const dates = Array.from({ length: 28 }, (_, i) => new Date(Date.parse(recent.startDate) + i * 86_400_000).toISOString().slice(0, 10));
  const http = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
    const u = new URL(String(input));
    if (u.pathname.endsWith('/channels')) return Response.json({ items: [{ id: 'owner', snippet: { title: 'Test Channel' }, statistics: { subscriberCount: '999' } }] });
    if (u.pathname.endsWith('/videos')) return Response.json({ items: [
      { id: 'public00001', status: { privacyStatus: 'public' } }, { id: 'private0001', status: { privacyStatus: 'private' } }
    ] });
    const dimensions = u.searchParams.get('dimensions');
    if (dimensions === 'video,creatorContentType') return Response.json(report(['video', 'creatorContentType', 'estimatedMinutesWatched'], [
      ['public00001', 'VIDEO_ON_DEMAND', 4018 * 60], ['private0001', 'VIDEO_ON_DEMAND', 999999], ['shorts00001', 'SHORTS', 999999]
    ]));
    if (dimensions === 'day,creatorContentType') {
      expect(u.searchParams.get('filters')).toBe('video==public00001');
      return Response.json(report(['day', 'creatorContentType', 'estimatedMinutesWatched'], [
        [annual.startDate, 'VIDEO_ON_DEMAND', 3990 * 60], ...dates.map(day => [day, 'VIDEO_ON_DEMAND', 60]), [dates[0]!, 'SHORTS', 999999]
      ]));
    }
    return Response.json(report(['subscribersGained', 'subscribersLost'], [[28, 0]]));
  });
  const { yt } = setup(http);
  const result = await new Research(yt).yppProgress();
  expect(result.public_long_form_watch_hours_estimate).toBe(4018);
  expect(result.public_long_form_videos).toBe(1);
  expect(result.daily_pace_28d).toEqual({ watch_hours: 1, net_subscribers: 1 });
  // The creator needs one more subscriber, but almost all watch hours expire on the next day.
  expect(result.projected_1000_subs_and_4000_hours).toBeNull();
  expect(result.projected_before_2027_02_01).toBe(false);
  expect(result.projected_1000_subs_and_8000_hours).toBeNull();
});
it('owner scopes are exactly the two required read-only grants', () => {
  expect(SCOPES).toEqual(['https://www.googleapis.com/auth/youtube.readonly', 'https://www.googleapis.com/auth/yt-analytics.readonly']);
});
