import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import * as XLSX from 'xlsx';
import type * as Sync from './shared-excel-sync';

let mod: typeof Sync;

before(async () => {
  process.env.DATABASE_URL ??= 'postgresql://test:test@127.0.0.1:5432/test';
  mod = await import('./shared-excel-sync');
});

const serial = (y: number, m: number, d: number) => Math.round(Date.UTC(y, m - 1, d) / 86_400_000) + 25569;
const WEEK = ['月', '火', '水', '木', '金', '土', '日'];

function weekSheet(firstSerial: number, people: Array<[string, Array<string | undefined>]>): XLSX.WorkSheet {
  const header: unknown[] = [undefined];
  for (let i = 0; i < 7; i += 1) header.push(firstSerial + i);
  return XLSX.utils.aoa_to_sheet([[], header, [undefined, ...WEEK], ...people.map(([name, cells]) => [name, ...cells])]);
}

function bookOf(sheet: XLSX.WorkSheet): XLSX.WorkBook {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet, 'w');
  return wb;
}

test('括弧内の区切り(、 , /)では現場を分割せず、括弧の外だけで分割する', () => {
  const split = (text: string) => mod.splitSiteEntriesFromCell({ v: text, t: 's' }, text).map((x) => x.siteName);
  assert.deepEqual(split('甲店（東口、西口）、乙ビル'), ['甲店(東口、西口)', '乙ビル']);
  assert.deepEqual(split('丙ビル（6/9中止分）～丁ビル'), ['丙ビル(6/9中止分)~丁ビル']);
  assert.deepEqual(split('戊ビル（4F,3F専有部あり）己ビル'), ['戊ビル(4F,3F専有部あり)己ビル']);
  assert.deepEqual(split('庚、辛  壬'), ['庚', '辛', '壬']);
  // 閉じ括弧が無くても改行で区切りへ戻る
  assert.deepEqual(split('癸（\n子ビル'), ['癸(', '子ビル']);
});

test('日付セルの年が古くても、曜日行に合う年へ揃える(翌年1月の週)', () => {
  const base = new Date(2026, 10, 19);
  assert.equal(mod.alignYmdToWeekday('2026-01-04', '月', base), '2027-01-04');
  assert.equal(mod.alignYmdToWeekday('2026-11-16', '月', base), '2026-11-16');
  assert.equal(mod.alignYmdToWeekday('2026-11-16', undefined, base), '2026-11-16');
  assert.equal(mod.alignYmdToWeekday('2026-11-16', '？', base), '2026-11-16');

  const stale = bookOf(weekSheet(serial(2026, 1, 4), [['甲 乙', ['丙ビル', undefined, undefined, undefined, undefined, '丁ビル', undefined]]]));
  const { rows, coveredRange } = mod.extractWorkTable(stale, base);
  assert.deepEqual(rows.map((r) => r.dayYmd), ['2027-01-04', '2027-01-09']);
  assert.deepEqual(coveredRange, { minDay: '2027-01-04', maxDay: '2027-01-10' });
});

test('希望休み・休みも原本の文言のまま予定として取り込む', () => {
  const wb = bookOf(weekSheet(serial(2026, 11, 16), [['甲 乙', ['希望休み', '休み', undefined, undefined, undefined, undefined, undefined]]]));
  const { rows } = mod.extractWorkTable(wb, new Date(2026, 10, 19));
  assert.deepEqual(rows.map((r) => [r.dayYmd, r.entries.map((e) => e.siteName)]), [
    ['2026-11-16', ['希望休み']],
    ['2026-11-17', ['休み']],
  ]);
});

function paint(sheet: XLSX.WorkSheet, address: string, rgb: string) {
  (sheet[address] as unknown as Record<string, unknown>).mhFont = { rgb, palette: { theme: [], indexed: [] } };
}

test('見出しの赤の日: 日付セルか曜日セルのどちらかが赤なら赤の日(祝日・日曜)、土曜は赤でなければ赤にしない', () => {
  const sheet = weekSheet(serial(2026, 11, 23), []);
  paint(sheet, 'B2', 'FF0000'); // 11/23 日付セルだけ赤
  paint(sheet, 'C3', 'FF0000'); // 11/24 曜日セルだけ赤
  paint(sheet, 'D2', 'FF0000'); // 11/25 両方赤
  paint(sheet, 'D3', 'FF0000');
  paint(sheet, 'E2', '000000'); // 11/26 どちらも赤でない
  paint(sheet, 'G3', '000000'); // 11/28 土曜は黒
  paint(sheet, 'H3', 'FF0000'); // 11/29 日曜(曜日セルが赤)
  const { headerDays, redDays } = mod.extractWorkTable(bookOf(sheet), new Date(2026, 10, 19));
  assert.deepEqual(headerDays, ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29']);
  assert.deepEqual(redDays, ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-29']);
});

test('見出しの赤の日: 赤が無い週は赤の日なし(原本が正)、日付見出しの無いシートは何も返さない。再抽出しても同じ(冪等)', () => {
  const plain = bookOf(weekSheet(serial(2026, 11, 30), []));
  const first = mod.extractWorkTable(plain, new Date(2026, 10, 19));
  assert.equal(first.headerDays.length, 7);
  assert.deepEqual(first.redDays, []);
  const second = mod.extractWorkTable(plain, new Date(2026, 10, 19));
  assert.deepEqual([second.headerDays, second.redDays], [first.headerDays, first.redDays]);

  const noDates = bookOf(XLSX.utils.aoa_to_sheet([['メモ'], ['甲', '乙']]));
  const empty = mod.extractWorkTable(noDates, new Date(2026, 10, 19));
  assert.deepEqual([empty.headerDays, empty.redDays], [[], []]);
});
