import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { YouTube, fetchTranscriptNormalized } from '../src/api.js';
import { Store } from '../src/storage.js';
import { Research } from '../src/research.js';
const resources: { home: string; store: Store }[] = [];
function setup(http: typeof fetch, key: string | undefined = 'test-key', transcript?: ConstructorParameters<typeof YouTube>[3]) {
  const home = mkdtempSync(join(resolve('.runtime'), 'api-')), store = new Store(home);
  resources.push({ home, store });
  return { store, yt: new YouTube({ apiKey: key, home }, store, http, transcript) };
}
afterEach(() => { for (const { home, store } of resources.splice(0)) { store.close(); rmSync(home, { recursive: true }); } });
describe('offline API integration', () => {
  it('returns actionable missing-key error without HTTP or quota consumption', async () => {
    const http = vi.fn(), { yt, store } = setup(http, '');
    await expect(yt.data('search', { q: 'science' })).rejects.toThrow('Missing YT_API_KEY');
    expect(http).not.toHaveBeenCalled(); expect(store.quota().search_used).toBe(0);
  });
  it('caches equivalent requests, charges only actual calls, and never caches the key', async () => {
    const http = vi.fn(async () => Response.json({ items: [{ id: 'x' }] })), { yt, store } = setup(http);
    await yt.data('search', { q: 'science', type: 'video' });
    await yt.data('search', { type: 'video', q: 'science' });
    await yt.data('videos', { id: 'x' });
    expect(http).toHaveBeenCalledTimes(2); expect(store.quota()).toEqual({ search_used: 1, search_left: 99, units_used: 1 });
    expect(JSON.stringify(store.db.prepare('SELECT * FROM cache').all())).not.toContain('test-key');
  });
  it('counts failed calls and stops exhausted requests before HTTP', async () => {
    const http = vi.fn(async () => Response.json({ error: { errors: [{ reason: 'quotaExceeded' }] } }, { status: 403 }));
    const { yt, store } = setup(http);
    await expect(yt.data('search', { q: 'science' })).rejects.toThrow('quota exhausted');
    expect(store.quota().search_used).toBe(1);
    for (let i = 1; i < 100; i++) store.record('search', 'fixture');
    await expect(yt.data('search', { q: 'other' })).rejects.toThrow('quota exhausted');
    expect(http).toHaveBeenCalledTimes(1);
  });
  it('parses autocomplete via mocked HTTP, dedupes 27 expansions, and uses no quota', async () => {
    const http = vi.fn(async () => new Response('window.google.ac.h(["seed",[["science explained",0],["science for beginners",0]]]);'));
    const { yt, store } = setup(http, '');
    expect(await yt.suggestions('science', true)).toEqual(['science explained', 'science for beginners']);
    expect(http).toHaveBeenCalledTimes(27);
    const requested = new URL(String(http.mock.calls[0]?.[0]));
    expect(requested.searchParams.get('client')).toBe('youtube'); expect(requested.searchParams.get('ds')).toBe('yt');
    await yt.suggestions('science', true); expect(http).toHaveBeenCalledTimes(27);
    expect(store.quota()).toEqual({ search_used: 0, search_left: 100, units_used: 0 });
  });
  it('caches successful transcripts indefinitely, with no negative caching', async () => {
    const transcript = vi.fn().mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValue([{ text: 'hello', offset: 0, duration: 1 }]);
    const { yt } = setup(vi.fn(), '', transcript);
    await expect(yt.transcript('abcdefghijk')).rejects.toThrow('Unavailable');
    expect(await yt.transcript('abcdefghijk')).toHaveLength(1);
    await yt.transcript('abcdefghijk'); expect(transcript).toHaveBeenCalledTimes(2);
  });
  it.each([
    ['<timedtext><body><p t="32000" d="3000"><s>Hello</s></p></body></timedtext>', 32, 3],
    ['<transcript><text start="32" dur="3">Hello</text></transcript>', 32, 3]
  ])('normalizes transcript XML timing without live HTTP', async (xml, offset, duration) => {
    const http = vi.fn(async (input: Parameters<typeof fetch>[0]) => String(input).includes('timedtext')
      ? new Response(xml) : Response.json({ captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ baseUrl: 'https://www.youtube.com/api/timedtext', languageCode: 'en' }] } } }));
    const record = vi.fn();
    const segments = await fetchTranscriptNormalized('abcdefghijk', http, record);
    expect(segments).toEqual([{ text: 'Hello', offset, duration }]); expect(record).toHaveBeenCalledTimes(2);
  });
  it('deduplicates two search orders, fetches one baseline per channel, and scores outliers', async () => {
    const http = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const u = new URL(String(input)), method = u.pathname.split('/').at(-1);
      if (method === 'search') return Response.json({ items: [{ id: { videoId: 'outlier0001' } }] });
      if (method === 'channels') return Response.json({ items: [{ id: 'channel', statistics: { subscriberCount: '5000' }, contentDetails: { relatedPlaylists: { uploads: 'uploads' } } }] });
      if (method === 'playlistItems') return Response.json({ items: [1, 2, 3].map(n => ({ contentDetails: { videoId: `baseline${n}` } })) });
      const ids = u.searchParams.get('id')!.split(',');
      return Response.json({ items: ids.map(id => ({ id, snippet: { channelId: 'channel', title: `science ${id}`, publishedAt: '2026-11-01T00:00:00Z' },
        statistics: { viewCount: id === 'outlier0001' ? '30000' : '10000' }, contentDetails: { duration: 'PT30M' } })) });
    });
    const { yt, store } = setup(http);
    const result = await new Research(yt).findOutliers({ query: 'science', published_within_days: 90, duration: 'medium', min_multiplier: 3, max_search_pages: 2 });
    expect(result.outliers).toHaveLength(1); expect(result.outliers[0]?.outlier_score).toBe(3);
    expect(result.outliers[0]?.duration_min).toBe(30); expect(store.quota().search_used).toBe(2);
    expect(result.filtered_out.total).toBe(0);
    const searchUrls = http.mock.calls.map(([u]) => new URL(String(u))).filter(u => u.pathname.endsWith('search'));
    expect(searchUrls.every(u => u.searchParams.get('videoDuration') === 'medium' && u.searchParams.get('regionCode') === 'US' && u.searchParams.get('relevanceLanguage') === 'en')).toBe(true);
    expect(http.mock.calls.filter(([u]) => String(u).includes('/playlistItems?'))).toHaveLength(1);
    await new Research(yt).findOutliers({ query: 'science', published_within_days: 90, duration: 'medium', min_multiplier: 3, max_search_pages: 2 });
    expect(store.quota().search_used).toBe(2);
    await new Research(yt).findOutliers({ query: 'science', published_within_days: 90, duration: 'medium', min_multiplier: 3, max_search_pages: 2, fresh: true });
    expect(store.quota().search_used).toBe(4);
  });
  it('filters shorts/off-topic/non-English videos and caps tiny baselines at 1000', async () => {
    const http = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const u = new URL(String(input)), method = u.pathname.split('/').at(-1);
      if (method === 'search') return Response.json({ items: ['good0000001', 'short000002', 'offtopic003', 'nonlatin004'].map(videoId => ({ id: { videoId } })) });
      if (method === 'channels') return Response.json({ items: [{ id: 'ch1', statistics: { subscriberCount: '2000' }, contentDetails: { relatedPlaylists: { uploads: 'up1' } } }] });
      if (method === 'playlistItems') return Response.json({ items: [{ contentDetails: { videoId: 'base0000001' } }] });
      const ids = u.searchParams.get('id')!.split(',');
      const meta: Record<string, { title: string; views: string; duration: string }> = {
        good0000001: { title: 'Mental Models Explained', views: '15000', duration: 'PT15M' },
        short000002: { title: 'Mental Models #shorts', views: '50000', duration: 'PT10M' },
        offtopic003: { title: 'Unrelated Cooking Vlog', views: '50000', duration: 'PT15M' },
        nonlatin004: { title: 'Mental Models 解説ガイド動画テスト', views: '50000', duration: 'PT15M' },
        base0000001: { title: 'Older upload', views: '200', duration: 'PT15M' }
      };
      return Response.json({ items: ids.map(id => ({ id, snippet: { channelId: 'ch1', title: meta[id]!.title, publishedAt: '2026-11-01T00:00:00Z' },
        statistics: { viewCount: meta[id]!.views }, contentDetails: { duration: meta[id]!.duration } })) });
    });
    const { yt } = setup(http);
    const result = await new Research(yt).findOutliers({ query: 'mental models', published_within_days: 180, duration: 'long', min_multiplier: 3, max_search_pages: 1 });
    expect(result.filtered_out).toEqual({ shorts: 1, views: 0, duration: 0, channel_subs: 0, relevance: 1, language: 1, total: 3 });
    expect(result.outliers).toHaveLength(1);
    expect(result.outliers[0]?.baseline).toBe(1000);
    expect(result.outliers[0]?.outlier_score).toBe(15);
  });
  it('owner tools give clear missing-OAuth errors before any HTTP', async () => {
    const http = vi.fn(), { yt } = setup(http);
    await expect(new Research(yt).yppProgress()).rejects.toThrow('Owner OAuth missing');
    await expect(new Research(yt).myChannelReport(28)).rejects.toThrow('Owner OAuth missing');
    await expect(new Research(yt).videoAnalytics('abcdefghijk', 28)).rejects.toThrow('Owner OAuth missing');
    expect(http).not.toHaveBeenCalled();
  });
});
