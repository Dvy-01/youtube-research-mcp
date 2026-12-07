import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { Store, TTL, pacificDate } from '../src/storage.js';
const stores: { home: string; store: Store }[] = [];
function setup(now?: () => Date) {
  const home = mkdtempSync(join(resolve('.runtime'), 'quota-')), store = new Store(home, now);
  stores.push({ home, store }); return store;
}
afterEach(() => { for (const { home, store } of stores.splice(0)) { store.close(); rmSync(home, { recursive: true }); } });
describe('Pacific quota accounting', () => {
  it('uses separate buckets, logs free/analytics, and limits search at 100', () => {
    const store = setup();
    store.record('units', 'videos.list'); store.record('analytics', 'reports.query'); store.record('free', 'autocomplete');
    for (let i = 0; i < 100; i++) store.record('search', 'search.list');
    expect(store.quota()).toEqual({ search_used: 100, search_left: 0, units_used: 1 });
    expect(() => store.record('search', 'search.list')).toThrow('quota exhausted');
    expect(store.db.prepare('SELECT COUNT(*) as n FROM calls').get()).toEqual({ n: 103 });
  });
  it('enforces the 10,000 unit ceiling separately', () => {
    const store = setup();
    store.db.prepare('INSERT INTO calls(date,at,bucket,method,cost) VALUES (?,?,?,?,?)').run(pacificDate(), new Date().toISOString(), 'units', 'fixture', 10_000);
    expect(() => store.record('units', 'videos.list')).toThrow('quota exhausted');
    expect(() => store.record('search', 'search.list')).not.toThrow();
  });
  it('resets at midnight Pacific in winter and summer, not UTC midnight', () => {
    expect(pacificDate(new Date('2026-07-02T06:59:59Z'))).toBe('2026-07-01');
    expect(pacificDate(new Date('2026-07-02T07:00:00Z'))).toBe('2026-07-02');
    let now = new Date('2026-11-27T23:59:00Z'); const store = setup(() => now);
    store.record('search', 'search.list'); now = new Date('2026-11-28T07:59:59Z');
    expect(store.quota().search_used).toBe(1); now = new Date('2026-11-28T08:00:00Z');
    expect(store.quota().search_used).toBe(0);
  });
  it('expires stats and searches at their TTL, keeps transcripts forever, persists on reopen', () => {
    let now = new Date('2026-01-01T00:00:00Z'); const store = setup(() => now);
    store.set('search', ['search'], TTL.search); store.set('stats', 42, TTL.stats); store.set('transcript', 'forever', null);
    now = new Date(now.getTime() + TTL.stats);
    expect(store.get('stats')).toBeUndefined(); expect(store.get('search')).toEqual(['search']);
    now = new Date(now.getTime() + TTL.search * 1000);
    expect(store.get('search')).toBeUndefined(); expect(store.get('transcript')).toBe('forever');
    const path = stores.at(-1)!.home, second = new Store(path, () => now);
    expect(second.get('transcript')).toBe('forever'); second.close();
  });
});
