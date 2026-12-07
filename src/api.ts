import { YoutubeTranscript } from 'youtube-transcript';
import type { Config } from './config.js';
import { ownerAuth } from './auth.js';
import { FriendlyError } from './errors.js';
import { Store, TTL } from './storage.js';
import { parseAutocomplete } from './math.js';

export type Params = Record<string, string | number | boolean | undefined>;
export type DataMethod = 'search' | 'videos' | 'channels' | 'playlistItems' | 'commentThreads';
export interface Video {
  id: string;
  snippet?: { title?: string; description?: string; channelId?: string; channelTitle?: string; publishedAt?: string; tags?: string[]; liveBroadcastContent?: string; defaultAudioLanguage?: string; defaultLanguage?: string };
  statistics?: { viewCount?: string; likeCount?: string; commentCount?: string };
  contentDetails?: { duration?: string };
  status?: { privacyStatus?: string };
}
export interface Channel {
  id: string; snippet?: { title?: string; customUrl?: string };
  statistics?: { subscriberCount?: string; hiddenSubscriberCount?: boolean; viewCount?: string; videoCount?: string };
  contentDetails?: { relatedPlaylists?: { uploads?: string } };
}
export interface List<T> { items?: T[]; nextPageToken?: string }
export interface Segment { text: string; offset: number; duration: number }
export async function fetchTranscriptNormalized(id: string, http: typeof fetch, onRequest: () => void): Promise<Segment[]> {
  // youtube-transcript 1.3.1 returns milliseconds for srv3, seconds for classic XML.
  // Detect the actual XML format instead of guessing from a video's duration.
  let milliseconds = false;
  const captionHttp: typeof fetch = async (input, init) => {
    onRequest();
    const response = await http(input, { ...init, signal: AbortSignal.timeout(30_000) });
    const body = await response.clone().text();
    if (/<p\s+t="\d+"\s+d="\d+"/.test(body)) milliseconds = true;
    return response;
  };
  const segments = await YoutubeTranscript.fetchTranscript(id, { fetch: captionHttp });
  return segments.map(s => ({ text: s.text, offset: s.offset / (milliseconds ? 1000 : 1), duration: s.duration / (milliseconds ? 1000 : 1) }));
}
export interface Report { columnHeaders?: { name: string }[]; rows?: (string | number)[][] }
export function reportRows(report: Report): Record<string, string | number>[] {
  return (report.rows || []).map(row => Object.fromEntries((report.columnHeaders || []).map((h, i) => [h.name, row[i] ?? 0])));
}
function cacheKey(prefix: string, params: Params): string {
  return `${prefix}:${JSON.stringify(Object.entries(params).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)))}`;
}
export class YouTube {
  private owner?: Awaited<ReturnType<typeof ownerAuth>>;
  constructor(readonly conf: Config, readonly store: Store, private readonly http: typeof fetch = fetch,
    private readonly transcriptFetch?: (id: string) => Promise<Segment[]>) {}
  private async ownerSession() { return this.owner ??= await ownerAuth(this.conf); }
  private async json(url: URL, headers?: HeadersInit): Promise<unknown> {
    const response = await this.http(url, { headers, signal: AbortSignal.timeout(30_000) });
    if (!response.ok) {
      let reason = '';
      try { const body = await response.json() as { error?: { errors?: { reason?: string }[] } }; reason = body.error?.errors?.[0]?.reason || ''; } catch { /* status fallback */ }
      if (/quotaExceeded|dailyLimitExceeded/.test(reason)) throw new FriendlyError('YouTube project quota exhausted; retry after midnight US Pacific or check Cloud Console limits.');
      if (reason === 'commentsDisabled') throw new FriendlyError('Comments are disabled for this video; try another video.');
      if (/keyInvalid|accessNotConfigured|ipRefererBlocked/.test(reason)) throw new FriendlyError('Check YT_API_KEY, its YouTube Data API restriction, and API enablement in Google Cloud.');
      throw Object.assign(new Error('API request failed'), { status: response.status });
    }
    return response.json();
  }
  async data<T>(method: DataMethod, params: Params, own = false, fresh = false): Promise<List<T>> {
    if (!own && !this.conf.apiKey) throw new FriendlyError('Missing YT_API_KEY; add your YouTube Data API key to .env or Claude Desktop env and restart.');
    const owner = own ? await this.ownerSession() : undefined;
    const key = cacheKey(`${owner?.identity || 'public'}:data:${method}`, params);
    const cached = fresh ? undefined : this.store.get<List<T>>(key);
    if (cached !== undefined) return cached;
    const url = new URL(`https://www.googleapis.com/youtube/v3/${method}`);
    for (const [name, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(name, String(value));
    if (!own) url.searchParams.set('key', this.conf.apiKey!);
    const headers = owner ? { Authorization: `Bearer ${await owner.accessToken()}` } : undefined;
    this.store.record(method === 'search' ? 'search' : 'units', `${method}.list`);
    const result = await this.json(url, headers) as List<T>;
    this.store.set(key, result, method === 'search' ? TTL.search : TTL.stats);
    return result;
  }
  async analytics(params: Params): Promise<Report> {
    const owner = await this.ownerSession();
    const key = cacheKey(`${owner.identity}:analytics`, params), cached = this.store.get<Report>(key);
    if (cached !== undefined) return cached;
    const url = new URL('https://youtubeanalytics.googleapis.com/v2/reports');
    url.searchParams.set('ids', 'channel==MINE');
    for (const [name, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(name, String(value));
    const headers = { Authorization: `Bearer ${await owner.accessToken()}` };
    // Analytics uses a separate service quota, not the Data API's daily units.
    this.store.record('analytics', 'reports.query');
    const report = await this.json(url, headers) as Report;
    this.store.set(key, report, TTL.analytics);
    return report;
  }
  async transcript(id: string): Promise<Segment[]> {
    const key = `transcript:v1:${id}`, cached = this.store.get<Segment[]>(key);
    if (cached !== undefined) return cached;
    const result = this.transcriptFetch ? await this.transcriptFetch(id)
      : await fetchTranscriptNormalized(id, this.http, () => this.store.record('free', 'transcript.http'));
    if (!result.length) throw new FriendlyError('Transcript unavailable; captions may be disabled, restricted, or blocked by YouTube.');
    this.store.set(key, result, null);
    return result;
  }
  async suggestions(seed: string, expand: boolean) {
    const queries = [seed, ...(expand ? [...'abcdefghijklmnopqrstuvwxyz'].map(c => `${seed} ${c}`) : [])];
    const suggestions = new Set<string>();
    for (const q of queries) {
      const key = `suggest:${q}`, cached = this.store.get<string[]>(key);
      if (cached) { cached.forEach(s => suggestions.add(s)); continue; }
      const url = new URL('https://suggestqueries.google.com/complete/search');
      for (const [k, v] of Object.entries({ client: 'youtube', ds: 'yt', q })) url.searchParams.set(k, v);
      this.store.record('free', 'autocomplete');
      const response = await this.http(url, { signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw Object.assign(new Error('Autocomplete failed'), { status: response.status });
      const parsed = parseAutocomplete(await response.text());
      this.store.set(key, parsed, TTL.search);
      parsed.forEach(s => suggestions.add(s));
    }
    return [...suggestions];
  }
}
