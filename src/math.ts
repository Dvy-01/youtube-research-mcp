export function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b), n = sorted.length, mid = Math.floor(n / 2);
  return n % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}
export const round = (n: number, places = 2): number => Number(n.toFixed(places));
export const outlierScore = (views: number, baseline: number): number | null => baseline > 0 ? round(views / baseline) : null;
export function gapScore(views: number, ageDays: number, oldShare: number, subs: number): number {
  // A transparent heuristic, not a measure of search volume.
  const demand = Math.min(1, Math.log10(1 + Math.max(0, views)) / 6);
  const age = Math.min(1, Math.max(0, ageDays) / 730);
  const small = 1 / (1 + Math.max(0, subs) / 100_000);
  return round(100 * demand * (0.45 * age + 0.25 * oldShare + 0.30 * small));
}
export function durationSeconds(iso: string): number {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(iso);
  return m ? Number(m[1] || 0) * 86400 + Number(m[2] || 0) * 3600 + Number(m[3] || 0) * 60 + Number(m[4] || 0) : 0;
}
export function parseChapters(description: string) {
  return description.split(/\r?\n/).flatMap(line => {
    const m = /^\s*(\d{1,3}:\d{2}(?::\d{2})?)\s*[-–—|]?\s+(.+?)\s*$/.exec(line);
    if (!m) return [];
    const p = m[1]!.split(':').map(Number);
    if (p.slice(1).some(n => n > 59)) return [];
    return [{ seconds: p.reduce((s, n) => s * 60 + n, 0), title: m[2]! }];
  });
}
export function parseAutocomplete(body: string): string[] {
  // Google sometimes returns JSONP; extract the JSON array, never execute it.
  const start = body.indexOf('['), end = body.lastIndexOf(']');
  if (start < 0 || end < start) return [];
  try {
    const data: unknown = JSON.parse(body.slice(start, end + 1));
    if (!Array.isArray(data) || !Array.isArray(data[1])) return [];
    return [...new Set(data[1].flatMap((x: unknown) => typeof x === 'string' ? [x] : Array.isArray(x) && typeof x[0] === 'string' ? [x[0]] : []))];
  } catch { return []; }
}
export function titlePatterns(titles: string[]) {
  const stop = new Set('the a an and or of to in for on is are with your you how why what this that it'.split(' '));
  const counts = new Map<string, number>();
  for (const title of titles) for (const word of new Set(title.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []))
    if (word.length > 2 && !stop.has(word)) counts.set(word, (counts.get(word) || 0) + 1);
  return { common_words: [...counts].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([word, count]) => ({ word, count })),
    structures: { questions: titles.filter(t => /\?|^(how|why|what)\b/i.test(t)).length,
      numbered: titles.filter(t => /^\d+\b/.test(t)).length, colon: titles.filter(t => t.includes(':')).length,
      parentheses: titles.filter(t => /\(.+\)/.test(t)).length } };
}
