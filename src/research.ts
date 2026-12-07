import { YouTube, reportRows, type Channel, type Video, type Params, type Segment } from './api.js';
import { FriendlyError, friendly } from './errors.js';
import { durationSeconds, gapScore, median, outlierScore, parseChapters, round, titlePatterns } from './math.js';
import { pacificDate } from './storage.js';

const DAY = 86_400_000;
const STOPWORDS = new Set('the a an and or of to in for on is are with your you how why what this that it by from as at be was were been will can do does did not no but if about into out up down over under'.split(' '));
const stem = (w: string) => w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w;
const tokens = (text: string) => (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).map(stem);
export function isRelevant(query: string, title: string, description: string, match: 'all' | 'any' = 'all'): boolean {
  const raw = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const filtered = raw.filter(w => !STOPWORDS.has(w));
  const queryTokens = (filtered.length ? filtered : raw).map(stem);
  if (!queryTokens.length) return true;
  const haystack = new Set(tokens(`${title} ${description.slice(0, 300)}`));
  return match === 'any' ? queryTokens.some(t => haystack.has(t)) : queryTokens.every(t => haystack.has(t));
}
export function nonLatinRatio(text: string): number {
  const letters = text.match(/\p{L}/gu);
  if (!letters?.length) return 0;
  const latin = text.match(/\p{Script=Latin}/gu) || [];
  return (letters.length - latin.length) / letters.length;
}
export function matchesLanguage(video: Video, language: string): boolean {
  if (!language || language === 'any') return true;
  const lang = language.toLowerCase();
  const audioLang = video.snippet?.defaultAudioLanguage?.toLowerCase();
  const textLang = video.snippet?.defaultLanguage?.toLowerCase();
  if (audioLang && !audioLang.startsWith(lang)) return false;
  if (textLang && !textLang.startsWith(lang)) return false;
  if (lang === 'en' && nonLatinRatio(video.snippet?.title || '') > 0.4) return false;
  return true;
}
const age = (v: Video) => Math.max(1 / 24, (Date.now() - Date.parse(v.snippet?.publishedAt || new Date().toISOString())) / DAY);
const views = (v: Video) => Number(v.statistics?.viewCount || 0);
const subs = (c?: Channel) => c?.statistics?.hiddenSubscriberCount || c?.statistics?.subscriberCount === undefined ? null : Number(c.statistics.subscriberCount);
const url = (id: string) => `https://www.youtube.com/watch?v=${id}`;
const chunks = <T>(items: T[], size: number): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
export function dateRange(days: number, now = new Date()) {
  // Analytics dates are Pacific calendar days. Use complete days, ending yesterday.
  const today = new Date(`${pacificDate(now)}T00:00:00Z`).getTime();
  return { startDate: new Date(today - days * DAY).toISOString().slice(0, 10), endDate: new Date(today - DAY).toISOString().slice(0, 10) };
}
export function formatTranscript(segments: Segment[], maxChars: number): string {
  let text = '', last = -Infinity;
  for (const s of segments) {
    const second = Math.floor(s.offset), stamp = second - last >= 30;
    const label = `${Math.floor(second / 60)}:${String(second % 60).padStart(2, '0')}`;
    const piece = `${text ? ' ' : ''}${stamp ? `[${label}] ` : ''}${s.text.replace(/\s+/g, ' ').trim()}`;
    text += piece;
    if (stamp) last = second;
    if (text.length >= maxChars) return text.slice(0, maxChars);
  }
  return text;
}
function compact(v: Video, baseline: number, channel?: Channel) {
  const likes = v.statistics?.likeCount, comments = v.statistics?.commentCount;
  return { title: v.snippet?.title || '', url: url(v.id), channel: v.snippet?.channelTitle || channel?.snippet?.title || '',
    subs: subs(channel), views: views(v), baseline, outlier_score: outlierScore(views(v), baseline),
    views_per_day: round(views(v) / age(v)), duration_min: round(durationSeconds(v.contentDetails?.duration || '') / 60),
    published_at: v.snippet?.publishedAt || null,
    like_ratio: likes === undefined || !views(v) ? null : round(Number(likes) / views(v), 4),
    comment_ratio: comments === undefined || !views(v) ? null : round(Number(comments) / views(v), 4),
    like_comment_ratio: likes === undefined || !Number(comments) ? null : round(Number(likes) / Number(comments)) };
}
export class Research {
  constructor(readonly yt: YouTube) {}
  async videos(ids: string[], own = false): Promise<Video[]> {
    const all: Video[] = [];
    for (const batch of chunks([...new Set(ids)], 50)) {
      const result = await this.yt.data<Video>('videos', { part: 'snippet,statistics,contentDetails,status', id: batch.join(',') }, own);
      all.push(...(result.items || []));
    }
    return all;
  }
  async channels(ids: string[]): Promise<Channel[]> {
    const all: Channel[] = [];
    for (const batch of chunks([...new Set(ids)], 50)) {
      const result = await this.yt.data<Channel>('channels', { part: 'snippet,statistics,contentDetails', id: batch.join(',') });
      all.push(...(result.items || []));
    }
    return all;
  }
  async uploads(channel: Channel, count: number) {
    const playlistId = channel.contentDetails?.relatedPlaylists?.uploads;
    if (!playlistId) return [];
    const result = await this.yt.data<{ contentDetails?: { videoId?: string } }>('playlistItems', { part: 'contentDetails', playlistId, maxResults: count });
    return this.videos((result.items || []).flatMap(i => i.contentDetails?.videoId ? [i.contentDetails.videoId] : []));
  }
  async findOutliers(input: { query: string; published_within_days: number; duration: 'long' | 'medium' | 'any'; region?: string; language?: string; min_multiplier: number; max_search_pages: number; min_views?: number; min_channel_subs?: number; min_duration_min?: number; match?: 'all' | 'any'; fresh?: boolean }) {
    const region = input.region ?? 'US';
    const language = input.language ?? 'en';
    const match = input.match ?? 'all';
    const relevanceLanguage = language === 'any' ? undefined : language;
    const minViews = input.min_views ?? 10_000;
    const minChannelSubs = input.min_channel_subs ?? 1_000;
    const minDurationMin = input.min_duration_min ?? (input.duration === 'any' ? 0 : 8);
    const ids = new Set<string>();
    // A stable day boundary lets repeated research queries actually reuse the 24h search cache.
    const publishedAfter = new Date(Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`) - input.published_within_days * DAY).toISOString();
    for (const order of ['viewCount', 'relevance']) {
      let pageToken: string | undefined;
      for (let page = 0; page < input.max_search_pages; page++) {
        const result = await this.yt.data<{ id?: { videoId?: string } }>('search', { part: 'snippet', type: 'video', q: input.query, order,
          publishedAfter, videoDuration: input.duration,
          regionCode: region, relevanceLanguage, maxResults: 50, pageToken }, false, Boolean(input.fresh));
        (result.items || []).forEach(i => { if (i.id?.videoId) ids.add(i.id.videoId); });
        pageToken = result.nextPageToken;
        if (!pageToken) break;
      }
    }
    const videos = await this.videos([...ids]);
    const channels = await this.channels(videos.flatMap(v => v.snippet?.channelId ? [v.snippet.channelId] : []));
    const channelMap = new Map(channels.map(c => [c.id, c]));
    const filtered_out = { shorts: 0, views: 0, duration: 0, channel_subs: 0, relevance: 0, language: 0, total: 0 };
    const kept: Video[] = [];
    for (const v of videos) {
      const title = v.snippet?.title || '', desc = v.snippet?.description || '';
      const ch = channelMap.get(v.snippet?.channelId || '');
      const channelSubs = subs(ch);
      if (/#shorts\b/i.test(`${title}\n${desc}`)) { filtered_out.shorts++; filtered_out.total++; continue; }
      if (views(v) < minViews) { filtered_out.views++; filtered_out.total++; continue; }
      if (durationSeconds(v.contentDetails?.duration || '') / 60 < minDurationMin) { filtered_out.duration++; filtered_out.total++; continue; }
      if (channelSubs !== null && channelSubs < minChannelSubs) { filtered_out.channel_subs++; filtered_out.total++; continue; }
      if (!isRelevant(input.query, title, desc, match)) { filtered_out.relevance++; filtered_out.total++; continue; }
      if (!matchesLanguage(v, language)) { filtered_out.language++; filtered_out.total++; continue; }
      kept.push(v);
    }
    const keptChannelIds = new Set(kept.flatMap(v => v.snippet?.channelId ? [v.snippet.channelId] : []));
    const baselines = new Map<string, number>();
    for (const c of channels) {
      if (!keptChannelIds.has(c.id)) continue;
      const med = median((await this.uploads(c, 15)).map(views));
      baselines.set(c.id, med > 0 ? Math.max(med, 1000) : 0);
    }
    const scored = kept.map(v => compact(v, baselines.get(v.snippet?.channelId || '') || 0, channelMap.get(v.snippet?.channelId || '')));
    return { query: input.query, searched_videos: videos.length, filtered_out,
      outliers: scored.filter(v => v.outlier_score !== null && v.outlier_score >= input.min_multiplier).sort((a, b) => b.outlier_score! - a.outlier_score!).slice(0, 50),
      note: 'Baseline is max(median of last 15 available uploads, 1000); zero/missing baselines are unscored. Up to 50 outliers returned; each order uses up to max_search_pages.' };
  }
  async resolveChannel(input: string): Promise<Channel> {
    let value = input.trim();
    if (/^https?:\/\//.test(value)) {
      let parsed: URL;
      try { parsed = new URL(value); } catch { throw new FriendlyError('Use a YouTube channel ID, @handle, or channel URL.'); }
      if (!['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(parsed.hostname)) throw new FriendlyError('Use a youtube.com channel URL, @handle, or channel ID.');
      const parts = parsed.pathname.split('/').filter(Boolean);
      value = parts[0] === 'channel' || parts[0] === 'user' ? parts[1] || '' : parts[0] || '';
      if (parts[0] === 'c') throw new FriendlyError('Legacy /c/ URLs are ambiguous; use the channel’s @handle or UC channel ID.');
      if (parts[0] === 'user') {
        const r = await this.yt.data<Channel>('channels', { part: 'snippet,statistics,contentDetails', forUsername: value });
        if (r.items?.[0]) return r.items[0];
      }
    }
    const r = await this.yt.data<Channel>('channels', { part: 'snippet,statistics,contentDetails', ...(value.startsWith('@') ? { forHandle: value } : { id: value }) });
    if (!r.items?.[0]) throw new FriendlyError('Channel not found; use its @handle, UC channel ID, or /channel/ URL.');
    return r.items[0];
  }
  async channelProfile(input: string) {
    const channel = await this.resolveChannel(input), uploads = await this.uploads(channel, 30);
    const baseline = median(uploads.map(views)), scored = uploads.map(v => compact(v, baseline, channel));
    const dates = uploads.map(v => Date.parse(v.snippet?.publishedAt || '')).filter(Number.isFinite).sort((a, b) => b - a);
    const gaps = dates.slice(1).map((d, i) => (dates[i]! - d) / DAY);
    return { channel: channel.snippet?.title, channel_id: channel.id, subs: subs(channel), total_views: Number(channel.statistics?.viewCount || 0),
      sampled_uploads: uploads.length, median_views: baseline, median_duration_min: round(median(uploads.map(v => durationSeconds(v.contentDetails?.duration || '') / 60))),
      cadence: { median_days_between_uploads: gaps.length ? round(median(gaps)) : null,
        uploads_per_week: dates.length > 1 && dates[0]! > dates.at(-1)! ? round((dates.length - 1) * 7 * DAY / (dates[0]! - dates.at(-1)!)) : null },
      top_by_views: [...scored].sort((a, b) => b.views - a.views).slice(0, 10),
      top_by_outlier_score: scored.filter(v => v.outlier_score !== null).sort((a, b) => b.outlier_score! - a.outlier_score!).slice(0, 10),
      title_patterns: titlePatterns(uploads.map(v => v.snippet?.title || '')), note: 'Top videos and patterns are within the last 30 available uploads.' };
  }
  async videoBreakdown(ids: string[]) {
    const videos = await this.videos(ids), results = [];
    for (const id of [...new Set(ids)]) {
      const v = videos.find(v => v.id === id);
      if (!v) { results.push({ video_id: id, error: 'Video unavailable or not public.' }); continue; }
      let transcript: { transcript_unavailable: boolean; hook?: string; full_transcript_chars?: number; full_transcript_seconds?: number; transcript_note?: string };
      try {
        const segments = await this.yt.transcript(id);
        transcript = { transcript_unavailable: false, hook: formatTranscript(segments.filter(s => s.offset < 90), 5000),
          full_transcript_chars: segments.map(s => s.text).join(' ').length,
          full_transcript_seconds: round(Math.max(...segments.map(s => s.offset + s.duration))) };
      } catch { transcript = { transcript_unavailable: true, transcript_note: 'Captions unavailable, restricted, or temporarily blocked; retry later.' }; }
      results.push({ video_id: id, title: v.snippet?.title, description: (v.snippet?.description || '').slice(0, 500), tags: (v.snippet?.tags || []).slice(0, 30),
        chapters: parseChapters(v.snippet?.description || ''), duration_min: round(durationSeconds(v.contentDetails?.duration || '') / 60),
        stats: { views: views(v), likes: v.statistics?.likeCount === undefined ? null : Number(v.statistics.likeCount), comments: v.statistics?.commentCount === undefined ? null : Number(v.statistics.commentCount) }, ...transcript });
    }
    return { videos: results };
  }
  async getTranscript(id: string, maxChars: number) {
    let segments: Segment[];
    try { segments = await this.yt.transcript(id); }
    catch { throw new FriendlyError('Transcript unavailable; captions may be disabled, restricted, or temporarily blocked. Try another video or retry later.'); }
    const full = formatTranscript(segments, Number.MAX_SAFE_INTEGER);
    return { video_id: id, text: full.slice(0, maxChars), full_chars: full.length, truncated: full.length > maxChars };
  }
  async findGaps(query: string, region = 'US', language = 'en', match: 'all' | 'any' = 'all') {
    const relevanceLanguage = language === 'any' ? undefined : language;
    const r = await this.yt.data<{ id?: { videoId?: string } }>('search', { part: 'snippet', type: 'video', q: query, order: 'relevance', maxResults: 20, regionCode: region, relevanceLanguage });
    const allVideos = await this.videos((r.items || []).flatMap(i => i.id?.videoId ? [i.id.videoId] : []));
    const videos = allVideos.filter(v => isRelevant(query, v.snippet?.title || '', v.snippet?.description || '', match));
    const channels = await this.channels(videos.flatMap(v => v.snippet?.channelId ? [v.snippet.channelId] : []));
    if (!videos.length) return { query, sampled_videos: 0, gap_score: null, note: 'No public results; broaden the query.' };
    const ages = videos.map(age), medianAge = median(ages), oldShare = ages.filter(d => d > 730).length / videos.length;
    const medianViews = median(videos.map(views));
    const knownSubs = videos.flatMap(v => { const n = subs(channels.find(c => c.id === v.snippet?.channelId)); return n === null ? [] : [n]; });
    const medianSubs = knownSubs.length ? median(knownSubs) : null;
    return { query, sampled_videos: videos.length, median_age_days: round(medianAge), share_older_than_2_years: round(oldShare, 3),
      median_views: medianViews, median_channel_subs: medianSubs, gap_score: medianSubs === null ? null : gapScore(medianViews, medianAge, oldShare, medianSubs),
      explanation: '0–100 heuristic: log-scaled median views × (45% result age + 25% old-result share + 30% small-channel opportunity); views proxy interest, not search volume.',
      results: videos.map(v => ({ title: v.snippet?.title, url: url(v.id), views: views(v), age_days: round(age(v)) })) };
  }
  async audienceQuestions(id: string, max: number) {
    const questions = [], limit = max;
    let pageToken: string | undefined, scanned = 0;
    do {
      const r = await this.yt.data<{ snippet?: { topLevelComment?: { snippet?: { textDisplay?: string; likeCount?: number } } } }>('commentThreads',
        { part: 'snippet', videoId: id, order: 'relevance', textFormat: 'plainText', maxResults: Math.min(100, limit - scanned), pageToken });
      for (const item of r.items || []) {
        const s = item.snippet?.topLevelComment?.snippet, text = s?.textDisplay || '';
        if (/\?|\b(can you|explain|what about)\b/i.test(text)) questions.push({ text: text.slice(0, 1500), likes: s?.likeCount || 0 });
      }
      scanned += r.items?.length || 0; pageToken = r.nextPageToken;
    } while (pageToken && scanned < limit);
    return { video_id: id, scanned, questions: questions.sort((a, b) => b.likes - a.likes), note: 'Only top-level comments in the requested relevance sample are examined.' };
  }
  async myChannel() {
    const r = await this.yt.data<Channel>('channels', { part: 'snippet,statistics,contentDetails', mine: true }, true);
    if (!r.items?.[0]) throw new FriendlyError('No owner channel found; run npm run auth and choose the correct YouTube channel.');
    return r.items[0];
  }
  async myChannelReport(days: number) {
    const range = dateRange(days);
    const summary = reportRows(await this.yt.analytics({ ...range,
      metrics: 'views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,subscribersGained,subscribersLost' }))[0] || {};
    const top = reportRows(await this.yt.analytics({ ...range, dimensions: 'video', metrics: 'views,estimatedMinutesWatched', sort: '-estimatedMinutesWatched', maxResults: 10 }));
    return { ...range, views: Number(summary.views || 0), watch_hours: round(Number(summary.estimatedMinutesWatched || 0) / 60),
      average_view_duration_seconds: Number(summary.averageViewDuration || 0), average_view_percentage: Number(summary.averageViewPercentage || 0),
      subscribers_gained: Number(summary.subscribersGained || 0), subscribers_lost: Number(summary.subscribersLost || 0),
      impressions_ctr: null, impressions_ctr_note: 'Thumbnail impressions CTR is not exposed by the supported YouTube Analytics v2 channel reports; see Studio.',
      top_by_watch_time: top.map(r => ({ video_id: r.video, url: url(String(r.video)), views: r.views, watch_hours: round(Number(r.estimatedMinutesWatched) / 60) })),
      note: 'Analytics can lag by several days; missing or privacy-suppressed rows are not proof of zero activity.' };
  }
  async videoAnalytics(id: string, days: number) {
    const range = dateRange(days), filters = `video==${id}`;
    const result: Record<string, unknown> = { video_id: id, ...range };
    for (const [name, params] of Object.entries({
      retention: { dimensions: 'elapsedVideoTimeRatio', metrics: 'audienceWatchRatio', sort: 'elapsedVideoTimeRatio' },
      traffic_sources: { dimensions: 'insightTrafficSourceType', metrics: 'views,estimatedMinutesWatched', sort: '-views' },
      search_terms: { dimensions: 'insightTrafficSourceDetail', metrics: 'views,estimatedMinutesWatched', sort: '-views', maxResults: 25, filters: `${filters};insightTrafficSourceType==YT_SEARCH` }
    })) {
      try { result[name] = reportRows(await this.yt.analytics({ ...range, filters, ...params })); }
      catch (error) {
        // Missing OAuth is a tool error; unavailable/privacy-limited individual reports remain useful partial results.
        if (error instanceof FriendlyError && /OAuth|GOOGLE_OAUTH/.test(error.message)) throw error;
        result[name] = { unavailable: true, message: friendly(error) };
      }
    }
    return result;
  }
  async yppProgress() {
    const channel = await this.myChannel(), annual = dateRange(365), recent = dateRange(28);
    // creatorContentType is a dimension, not a supported filter in these reports.
    const byVideo: Record<string, string | number>[] = [];
    for (let startIndex = 1; ; startIndex += 200) {
      const rows = reportRows(await this.yt.analytics({ ...annual, dimensions: 'video,creatorContentType', metrics: 'estimatedMinutesWatched', sort: '-estimatedMinutesWatched', maxResults: 200, startIndex }));
      byVideo.push(...rows);
      if (rows.length < 200) break;
    }
    const longRows = byVideo.filter(r => r.creatorContentType === 'VIDEO_ON_DEMAND');
    const videos = await this.videos(longRows.map(r => String(r.video)), true);
    const publicIds = videos.filter(v => v.status?.privacyStatus === 'public').map(v => v.id);
    const daily = new Map<string, number>();
    for (const batch of chunks(publicIds, 500)) {
      const rows = reportRows(await this.yt.analytics({ ...annual, dimensions: 'day,creatorContentType', filters: `video==${batch.join(',')}`,
        metrics: 'estimatedMinutesWatched', sort: 'day' }));
      for (const row of rows) if (row.creatorContentType === 'VIDEO_ON_DEMAND') {
        const date = String(row.day); daily.set(date, (daily.get(date) || 0) + Number(row.estimatedMinutesWatched) / 60);
      }
    }
    const history = Array.from({ length: 365 }, (_, i) => daily.get(new Date(Date.parse(annual.startDate) + i * DAY).toISOString().slice(0, 10)) || 0);
    const watchHours = history.reduce((a, b) => a + b, 0), dailyHours = history.slice(-28).reduce((a, b) => a + b, 0) / 28;
    const net = reportRows(await this.yt.analytics({ ...recent, metrics: 'subscribersGained,subscribersLost' }))[0] || {};
    const subscriberPace = (Number(net.subscribersGained || 0) - Number(net.subscribersLost || 0)) / 28;
    const subscriberCount = subs(channel);
    const forecast = (target: number) => {
      if (subscriberCount === null) return null;
      let rolling = watchHours;
      // Forecast from the last complete reporting date, accounting for the 365-day expiration window.
      for (let d = 0; d <= 365; d++) {
        if (rolling >= target && subscriberCount + subscriberPace * d >= 1000)
          return new Date(Date.parse(annual.endDate) + d * DAY).toISOString().slice(0, 10);
        rolling += dailyHours - (history[d] || 0);
      }
      return null;
    };
    const projected4000 = forecast(4000), projected8000 = forecast(8000), deadline = '2027-02-01';
    return { channel: channel.snippet?.title, subscribers: subscriberCount, ...annual,
      public_long_form_watch_hours_estimate: round(watchHours), public_long_form_videos: publicIds.length,
      daily_pace_28d: { watch_hours: round(dailyHours), net_subscribers: round(subscriberPace) },
      projected_1000_subs_and_4000_hours: projected4000,
      projected_before_2027_02_01: projected4000 !== null && projected4000 < deadline,
      projected_1000_subs_and_8000_hours: projected8000,
      current_watch_hour_target: pacificDate() < deadline ? 4000 : 8000,
      policy: 'New applicants need 1,000 subscribers + 4,000 qualified hours before 2027-02-01; 8,000 hours from that date.',
      policy_source: 'https://support.google.com/youtube/answer/12843009?hl=en',
      estimate_note: 'Currently public VIDEO_ON_DEMAND only; excludes Shorts and live content. Analytics may include paid or otherwise ineligible viewing and reporting lag; Studio Earn is authoritative. Forecast assumes constant 28-day pace and expires old hours; null means no crossing within 365 days or hidden subscribers.' };
  }
}
