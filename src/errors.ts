export class FriendlyError extends Error {}
export function friendly(error: unknown): string {
  if (error instanceof FriendlyError) return error.message.replace(/[\r\n]+/g, ' ');
  const e = error as { status?: number; code?: string | number; response?: { status?: number }; message?: string };
  const status = e?.status ?? e?.response?.status;
  if (status === 401 || /invalid_grant/i.test(e?.message || '')) return 'OAuth expired or revoked; run npm run auth again.';
  if (status === 403) return 'YouTube denied this read request; check API enablement, key restrictions, OAuth access, and Cloud Console quota.';
  if (status === 429) return 'YouTube rate limit reached; wait and retry, or check your project quota in Cloud Console.';
  if (status === 400) return 'YouTube does not support this report or input; check the channel/video and report availability.';
  if (status === 404) return 'Channel, video, or report not found; check its ID and visibility.';
  return 'Request failed; check your connection, configuration, and YouTube API availability, then retry.';
}
