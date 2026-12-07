# Technical reference

Details for developers and curious users. For setup, see the [README](../README.md).

## Tools

| Tool | Inputs and behavior |
| --- | --- |
| `find_outliers` | `query`, `published_within_days=90`, `duration="long"`, optional `region`/`language`, `min_multiplier=3`, `max_search_pages=2`. Searches both viewCount and relevance; pages are per order. `long` is YouTube's >20 min category; choose `medium` for 4–20 min, or `any`. Returns up to 50 matches. |
| `channel_profile` | `channel`: UC ID, @handle, handle URL, `/channel/` URL, or legacy `/user/` URL. Cadence, duration, patterns, and top tens refer to the last 30 available uploads. Legacy `/c/` URLs require a handle or ID. |
| `video_breakdown` | `video_ids`: 1–10 video IDs. Metadata, first 500 description characters, tags, chapter markers, engagement, and first ~90 seconds of captions (capped at 5,000 characters per hook). |
| `get_transcript` | `video_id`, `max_chars=20000` (1–100,000). Text with timestamps roughly every 30 seconds, full character count and truncation flag. |
| `search_suggestions` | `seed`, `expand=true`. Autocomplete plus seed followed by each letter a–z; deduplicated, no Data API quota. |
| `find_gaps` | `query`, optional `region`. Top 20 relevance results, age/view/subscriber medians, old-result share, and explained 0–100 gap heuristic. |
| `audience_questions` | `video_id`, `max=100` (1–500). Examines up to `max` top-level comments and extracts questions or requests, sorted by likes. |
| `my_channel_report` | OAuth; `days=28`. Views, watch hours, average duration/percentage, subscribers gained/lost, top ten by watch time. Thumbnail impressions CTR is explicitly unavailable in the supported Analytics reports. |
| `video_analytics` | OAuth; `video_id`, `days=28`. Retention curve, traffic sources, and up to 25 YouTube search terms. Unsupported or privacy-limited subreports are flagged individually. |
| `ypp_progress` | OAuth; no input. Subscribers, estimated public long-form hours in 365 days, 28-day daily pace, projections for 4,000/8,000 hours plus 1,000 subscribers, and the deadline comparison. |

Video IDs are the 11-character `v` value in a YouTube watch URL. Regions are uppercase ISO 3166-1 country codes; language is a YouTube relevance language code. All `days` inputs cover completed Pacific calendar dates ending yesterday, and Analytics may lag further.

Every successful tool result and handled operational error includes:

```json
{"quota":{"search_used":2,"search_left":98,"units_used":5}}
```

Malformed inputs are rejected by MCP schema validation before tool execution. Missing keys, missing OAuth, and exhausted quota produce one-line actionable errors without stack traces or credential details.

## Quota, cache, and interpretation

- `search.list`: a separate 100-call daily bucket, 1 unit per call. Each page and search order counts separately; defaults consume up to four calls. All other Data API list requests in this server cost 1 unit from the 10,000-unit daily bucket. Failed outbound requests count too. Reservation is atomic across processes sharing the database.
- Quota dates reset at midnight **America/Los_Angeles**, including DST. Local usage tracks calls made through this database, not other applications using the same Cloud project. Confirm actual shared-project limits in Cloud Console. Analytics calls are logged separately and do not consume the Data API bucket; its own service limits still apply. Autocomplete and caption HTTP requests are logged at zero Data API cost.
- Search/autocomplete cache: 24 hours. Video, channel, playlist and comment data: 6 hours. Owner analytics: 1 hour. Successful transcripts: indefinitely; unavailable transcripts are retried. Owner data caches are namespaced by credential identity. Credentials never enter cache keys or request logs. Existing quota logs are retained; cache expiration is checked on reads.
- An outlier is `views / median views of the last 15 available channel uploads`. The baseline includes all formats and can include the candidate if recent. Zero or missing baselines return `null` scores and cannot qualify; no fabricated infinite scores. Scores are not adjusted for upload age; views/day is provided separately. Hidden subscriber/engagement values are `null` where appropriate.
- Gap score is `100 × min(1, log10(1+median_views)/6) × (0.45×min(1,median_age_days/730) + 0.25×share_older_than_730_days + 0.30/(1+median_subs/100000))`. Subscriber medians weight each result's channel; hidden subscriber counts are omitted, and no known counts gives a null score. This is an opportunity heuristic from result views, **not measured search demand**.
- Caption access uses an unofficial read endpoint through `youtube-transcript`, which may fail due to unavailable captions, regional restrictions, or YouTube changes. Hooks and full length are clearly flagged when unavailable. The adapter normalizes both supported caption timestamp formats.
- YPP uses Analytics' supported `creatorContentType` **dimension** and selects `VIDEO_ON_DEMAND` rows locally (the API spelling differs from the informal `videoOnDemand` name). It checks current video visibility through owner-authorized `videos.list`, excludes unavailable/nonpublic videos and Shorts/live content, then aggregates the public videos' daily long-form watch hours. Public eligibility at the time of each view, paid campaigns, deleted content, and other eligibility adjustments cannot be fully reconstructed; **YouTube Studio → Earn is authoritative**. Public VOD-only reporting is conservative for eligible livestreams.
- YPP forecasts preserve a rolling 365-day window, expire historical hours, and assume a constant future 28-day pace. Null projections mean hidden subscribers or no crossing within the next 365 days. Missing Analytics days are treated as zero, which can depress estimates. Current subscriber counts and delayed Analytics periods can be misaligned. Projections are estimates, and meeting numeric thresholds does not guarantee acceptance.
- Current official policy: new applicants need **1,000 subscribers and 4,000 qualified watch hours before February 1, 2027**, rising to **8,000 hours** from that date. The 4,000-hour forecast remains visible after the deadline, while `current_watch_hour_target` changes. Applying and passing YouTube's review are separate from reaching the forecast.

Sources: [quota and Pacific reset](https://developers.google.com/youtube/data/determine_quota_cost), [Analytics channel reports](https://developers.google.com/youtube/analytics/channel_reports), [content type dimension](https://developers.google.com/youtube/analytics/dimensions#creatorContentType), [YPP eligibility](https://support.google.com/youtube/answer/72851), [February 2027 changes](https://support.google.com/youtube/answer/12843009?hl=en), [OAuth refresh-token expiration](https://developers.google.com/identity/protocols/oauth2#expiration).

## Verification and troubleshooting

`npm run build` runs strict TypeScript compilation. `npm test` runs Vitest with network blocked by default and mocked HTTP fixtures. `npm run smoke` spawns `node dist/index.js`, initializes MCP, lists and prints all ten tool names, checks read-only annotations, checks missing-key and missing-OAuth responses and quota, and verifies clean shutdown. It overrides credentials and storage without altering your real token/cache.

If the public key is missing, set `YT_API_KEY` and restart. If OAuth is missing/revoked, verify the Desktop client path and rerun `npm run auth`. For permission failures, verify both enabled APIs, API-key restrictions, account/channel selection, and consent permissions. For exhausted quota, wait until Pacific midnight, use cached requests, or inspect Cloud Console. Keep stdout exclusively for MCP; do not add debugging `console.log` calls to the server.
