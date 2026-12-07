import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { config } from './config.js';
import { Store } from './storage.js';
import { YouTube } from './api.js';
import { Research } from './research.js';
import { friendly } from './errors.js';

const videoId = z.string().regex(/^[A-Za-z0-9_-]{11}$/, 'Use an 11-character YouTube video ID.');
const query = z.string().trim().min(1).max(250);
const region = z.string().regex(/^[A-Z]{2}$/).default('US');
const language = z.string().min(2).max(12).default('en');
const days = z.number().int().min(1).max(3650).default(28);
async function main() {
  const conf = config(), store = new Store(conf.home), research = new Research(new YouTube(conf, store));
  const server = new McpServer({ name: 'youtube-research', version: '1.0.0' });
  const register = <T extends z.ZodRawShape>(name: string, description: string, inputSchema: T,
    run: (args: z.infer<z.ZodObject<T>>) => Promise<unknown>) => {
    // SDK validates input before dispatch; strict parsing also provides a stable type at the handler boundary.
    server.registerTool<z.ZodRawShape, z.ZodRawShape>(name, { description, inputSchema, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } },
      async (args: unknown) => {
        try {
          const result = await run(z.object(inputSchema).parse(args));
          return { content: [{ type: 'text' as const, text: JSON.stringify({ ...(result as object), quota: store.quota() }) }] };
        } catch (error) {
          return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: friendly(error), quota: store.quota() }) }] };
        }
      });
  };
  register('find_outliers', 'Find videos outperforming their channel’s median last 15 uploads; long >20 min, medium 4–20 min. Max pages applies to each of two search orders.', {
    query, published_within_days: z.number().int().min(1).max(3650).default(90), duration: z.enum(['long', 'medium', 'any']).default('long'),
    region, language, min_multiplier: z.number().positive().default(3), max_search_pages: z.number().int().min(1).max(5).default(2),
    min_views: z.number().int().min(0).default(10_000), min_channel_subs: z.number().int().min(0).default(1_000),
    min_duration_min: z.number().min(0).optional(), match: z.enum(['all', 'any']).default('all'), fresh: z.boolean().optional()
  }, a => research.findOutliers(a));
  register('channel_profile', 'Profile a channel and title patterns in its last 30 available uploads.', { channel: z.string().trim().min(1).max(500) }, a => research.channelProfile(a.channel));
  register('video_breakdown', 'Summarize metadata, chapters, stats, and first ~90 seconds of captions for up to 10 videos.', { video_ids: z.array(videoId).min(1).max(10) }, a => research.videoBreakdown(a.video_ids));
  register('get_transcript', 'Fetch captions as text with timestamps about every 30 seconds; transcripts are cached indefinitely.', { video_id: videoId, max_chars: z.number().int().min(1).max(100_000).default(20_000) }, a => research.getTranscript(a.video_id, a.max_chars));
  register('search_suggestions', 'YouTube autocomplete, optionally expanded with letters a–z; no Data API quota.', { seed: query, expand: z.boolean().default(true) }, async a => ({ suggestions: await research.yt.suggestions(a.seed, a.expand) }));
  register('find_gaps', 'Score opportunities from age, views, and channel size in the top 20 relevance results; heuristic, not keyword search volume.', { query, region, language, match: z.enum(['all', 'any']).default('all') }, a => research.findGaps(a.query, a.region, a.language, a.match));
  register('audience_questions', 'Extract questions and requests from a relevance-ranked sample of top-level comments.', { video_id: videoId, max: z.number().int().min(1).max(500).default(100) }, a => research.audienceQuestions(a.video_id, a.max));
  register('my_channel_report', 'Owner OAuth: channel views, watch time, engagement, subscribers, and top videos.', { days }, a => research.myChannelReport(a.days));
  register('video_analytics', 'Owner OAuth: video retention curve, traffic sources, and YouTube search terms.', { video_id: videoId, days }, a => research.videoAnalytics(a.video_id, a.days));
  register('ypp_progress', 'Owner OAuth: estimated public long-form watch hours, subscriber pace, rolling-window projection, and February 2027 deadline.', {}, () => research.yppProgress());
  let closing = false;
  const close = async () => { if (closing) return; closing = true; await server.close(); store.close(); };
  process.once('SIGINT', () => { void close(); });
  process.once('SIGTERM', () => { void close(); });
  const transport = new StdioServerTransport();
  await server.connect(transport);
  const originalClose = transport.onclose;
  transport.onclose = () => { originalClose?.(); if (!closing) { closing = true; store.close(); } };
}
main().catch(error => { console.error(friendly(error)); process.exitCode = 1; });
