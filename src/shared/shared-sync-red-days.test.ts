import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isRedHeaderDay, mergeRedDays, parseRedDays, sameDays } from './shared-sync-red-days';

const TODAY = '2026-11-20';

test('日付セルか曜日セルのどちらかが赤なら赤の日', () => {
  assert.equal(isRedHeaderDay(true, false), true);
  assert.equal(isRedHeaderDay(false, true), true);
  assert.equal(isRedHeaderDay(true, true), true);
  assert.equal(isRedHeaderDay(false, false), false);
});

test('原本が見出しを持つ日は原本が正(赤でなくなった日は外す)', () => {
  const stored = ['2026-11-03', '2026-11-23'];
  const merged = mergeRedDays(stored, { days: ['2026-11-23', '2026-11-24'], redDays: ['2026-11-24'] }, TODAY);
  assert.deepEqual(merged, ['2026-11-03', '2026-11-24']);
});

test('原本に無い日は何も保存せず、保存済みの日も触らない', () => {
  assert.deepEqual(mergeRedDays([], { days: ['2026-11-24'], redDays: [] }, TODAY), []);
  assert.deepEqual(mergeRedDays(['2026-12-23'], { days: ['2026-11-24'], redDays: [] }, TODAY), ['2026-12-23']);
  // 見出しを持たない日(redDays のみ)は保存しない
  assert.deepEqual(mergeRedDays([], { days: [], redDays: ['2026-11-23'] }, TODAY), []);
});

test('冪等: 同じ原本を2回反映しても差分なし', () => {
  const header = { days: ['2026-11-22', '2026-11-23', '2026-11-24'], redDays: ['2026-11-22', '2026-11-23'] };
  const once = mergeRedDays([], header, TODAY);
  const twice = mergeRedDays(once, header, TODAY);
  assert.deepEqual(once, ['2026-11-22', '2026-11-23']);
  assert.equal(sameDays(once, twice), true);
});

test('保持期間(400日)を過ぎた日付は整理する', () => {
  const merged = mergeRedDays(['2025-10-01', '2025-10-17', '2026-11-03'], { days: [], redDays: [] }, TODAY);
  // 2026-11-20 の 400 日前は 2025-10-16
  assert.deepEqual(merged, ['2025-10-17', '2026-11-03']);
});

test('保存値の読み込みは不正な値を捨てる', () => {
  assert.deepEqual(parseRedDays(['2026-11-23', '2026-11-23', 'x', 5, '2026-1-1', '2026-11-03']), ['2026-11-03', '2026-11-23']);
  assert.deepEqual(parseRedDays(null), []);
  assert.deepEqual(parseRedDays({ a: 1 }), []);
});
