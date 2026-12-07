import { describe, it, expect } from 'vitest';
import { median, outlierScore, gapScore, parseAutocomplete, parseChapters, durationSeconds } from '../src/math.js';
import { dateRange, formatTranscript, isRelevant, matchesLanguage, nonLatinRatio } from '../src/research.js';

describe('outlier math', () => {
  it('handles odd/even, empty, zero baselines, and does not mutate', () => {
    const values = [900, 100, 300];
    expect(median(values)).toBe(300); expect(values).toEqual([900, 100, 300]);
    expect(median([100, 200, 300, 400])).toBe(250); expect(median([])).toBe(0);
    expect(outlierScore(3000, 1000)).toBe(3); expect(outlierScore(10, 0)).toBeNull();
  });
});
describe('gap opportunity heuristic', () => {
  it('is bounded, zero without views, higher for old results and small channels', () => {
    expect(gapScore(0, 900, 1, 10)).toBe(0);
    const opportunity = gapScore(100_000, 900, 1, 500);
    expect(opportunity).toBeGreaterThan(gapScore(100_000, 1, 0, 1_000_000));
    expect(opportunity).toBeGreaterThan(gapScore(100, 900, 1, 500));
    expect(gapScore(1e15, 1e5, 1, 0)).toBe(100);
  });
});
describe('autocomplete', () => {
  it('parses JSON, nested YouTube JSONP, and duplicates without evaluating code', () => {
    expect(parseAutocomplete('["seed",["one","two","one"]]')).toEqual(['one', 'two']);
    expect(parseAutocomplete('window.google.ac.h(["seed",[["first",0],["second",0]]]);')).toEqual(['first', 'second']);
    expect(parseAutocomplete('alert("no")')).toEqual([]);
    expect(parseAutocomplete('["seed",[17,null,[false]]]')).toEqual([]);
  });
});
describe('chapter and duration parsing', () => {
  it('recognizes timestamp lines, hours, and separators, ignoring prose and invalid seconds', () => {
    expect(parseChapters('Intro\n0:00 Introduction\n03:20 - Economics\n1:02:03 | History\nLook at 05:00 today\n4:99 Bad')).toEqual([
      { seconds: 0, title: 'Introduction' }, { seconds: 200, title: 'Economics' }, { seconds: 3723, title: 'History' }
    ]);
    expect(durationSeconds('P1DT2H3M4S')).toBe(93784); expect(durationSeconds('PT21M')).toBe(1260);
  });
  it('formats ~30 second timestamp intervals and truncates by characters', () => {
    const s = [0, 10, 32, 65].map(offset => ({ offset, duration: 2, text: 'hello' }));
    expect(formatTranscript(s, 1000)).toBe('[0:00] hello hello [0:32] hello [1:05] hello');
    expect(formatTranscript(s, 10)).toHaveLength(10);
  });
  it('uses complete Pacific dates across DST', () => {
    expect(dateRange(28, new Date('2026-11-01T07:30:00Z'))).toEqual({ startDate: '2026-10-04', endDate: '2026-10-31' });
  });
});
describe('outlier relevance and language filters', () => {
  it('matches query tokens with stopword removal, simple trailing-s stemming, and 300-char description window', () => {
    expect(isRelevant('the mental models', 'Best Mental Model for Decisions', '')).toBe(true);
    expect(isRelevant('mental models', 'How to Think Better', 'We cover key mental model frameworks in this episode.')).toBe(true);
    expect(isRelevant('mental models', 'SUPER MODEL', '')).toBe(false);
    expect(isRelevant('mental models', 'SUPER MODEL', '', 'any')).toBe(true);
    expect(isRelevant('mental models', 'How to Think Better', 'We cover key model frameworks in this episode.', 'any')).toBe(true);
    expect(isRelevant('mental models', 'Cooking Pasta', `${'x'.repeat(305)} mental models`)).toBe(false);
    expect(isRelevant('the and of', 'The Best Video', '', 'any')).toBe(true);
  });
  it('computes non-Latin ratio and enforces language checks unless language is any', () => {
    expect(nonLatinRatio('Mental Models 101')).toBe(0);
    expect(nonLatinRatio('멘탈 모델 설명')).toBe(1);
    expect(nonLatinRatio('Mental モデル解説ガイド')).toBeGreaterThan(0.4);
    expect(matchesLanguage({ id: '1', snippet: { title: 'Mental Models', defaultAudioLanguage: 'en-US' } }, 'en')).toBe(true);
    expect(matchesLanguage({ id: '2', snippet: { title: 'Mental Models', defaultAudioLanguage: 'hi' } }, 'en')).toBe(false);
    expect(matchesLanguage({ id: '3', snippet: { title: 'Mental Models', defaultLanguage: 'es' } }, 'en')).toBe(false);
    expect(matchesLanguage({ id: '4', snippet: { title: '멘탈 모델 설명' } }, 'en')).toBe(false);
    expect(matchesLanguage({ id: '5', snippet: { title: '멘탈 모델 설명', defaultAudioLanguage: 'ko' } }, 'any')).toBe(true);
  });
});
