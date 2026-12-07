import Database from 'better-sqlite3';
import { mkdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { FriendlyError } from './errors.js';

export type Bucket = 'search' | 'units' | 'analytics' | 'free';
export const TTL = { search: 86_400_000, stats: 21_600_000, analytics: 3_600_000 };
export function pacificDate(date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const get = (type: string) => parts.find(p => p.type === type)!.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}
export class Store {
  readonly db: Database.Database;
  constructor(home: string, private readonly now: () => Date = () => new Date()) {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    this.db = new Database(join(home, 'cache.db'));
    chmodSync(join(home, 'cache.db'), 0o600);
    this.db.pragma('journal_mode = WAL');
    this.db.exec(`CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires INTEGER);
      CREATE TABLE IF NOT EXISTS calls (id INTEGER PRIMARY KEY, date TEXT NOT NULL, at TEXT NOT NULL, bucket TEXT NOT NULL, method TEXT NOT NULL, cost INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS calls_date_bucket ON calls(date, bucket);`);
  }
  get<T>(key: string): T | undefined {
    const row = this.db.prepare('SELECT value, expires FROM cache WHERE key=?').get(key) as { value: string; expires: number | null } | undefined;
    if (!row || (row.expires !== null && row.expires <= this.now().getTime())) return undefined;
    return JSON.parse(row.value) as T;
  }
  set(key: string, value: unknown, ttl: number | null): void {
    this.db.prepare('INSERT OR REPLACE INTO cache VALUES (?, ?, ?)').run(key, JSON.stringify(value), ttl === null ? null : this.now().getTime() + ttl);
  }
  quota() {
    const rows = this.db.prepare('SELECT bucket, SUM(cost) AS used FROM calls WHERE date=? GROUP BY bucket').all(pacificDate(this.now())) as { bucket: Bucket; used: number }[];
    const used = (b: Bucket) => rows.find(r => r.bucket === b)?.used ?? 0;
    return { search_used: used('search'), search_left: Math.max(0, 100 - used('search')), units_used: used('units') };
  }
  // Reserve before sending: failed API requests also consume quota. IMMEDIATE makes this safe across processes.
  record(bucket: Bucket, method: string): void {
    this.db.transaction(() => {
      const q = this.quota();
      if ((bucket === 'search' && q.search_used >= 100) || (bucket === 'units' && q.units_used >= 10_000))
        throw new FriendlyError(`${bucket === 'search' ? 'Search' : 'Data API'} quota exhausted; retry after midnight US Pacific or use cached results.`);
      const now = this.now();
      this.db.prepare('INSERT INTO calls(date,at,bucket,method,cost) VALUES (?,?,?,?,?)').run(pacificDate(now), now.toISOString(), bucket, method, bucket === 'free' ? 0 : 1);
    }).immediate();
  }
  close(): void { this.db.close(); }
}
