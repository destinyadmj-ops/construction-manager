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

test('指示書㉒: 飛田11/30のセル「新宿３コンコース(11/29分）」(全角数字・括弧の種類混在)は1件のまま、赤で取り込む', () => {
  const text = '新宿３コンコース(11/29分）';
  const cell = { v: text, t: 's', mhFont: { rgb: 'FFFF0000', palette: { theme: [], indexed: [] } } };
  const split = mod.splitSiteEntriesFromCell(cell, text);
  assert.deepEqual(split.map((x) => [x.siteName, x.color]), [['新宿3コンコース(11/29分)', 'red']]);
  // 再実行しても同じ(冪等)
  assert.deepEqual(mod.splitSiteEntriesFromCell(cell, text), split);
});

test('指示書㉒: 括弧内の / ・ 、 と括弧内の日付は分割しない。括弧の外では従来どおり分割する', () => {
  const split = (text: string) => mod.splitSiteEntriesFromCell({ v: text, t: 's' }, text).map((x) => x.siteName);
  assert.deepEqual(split('かつや(伊勢原・綾瀬・相模大野)'), ['かつや(伊勢原・綾瀬・相模大野)']);
  assert.deepEqual(split('さわやか(函南、長泉、沼学)、乙ビル/丙ビル'), ['さわやか(函南、長泉、沼学)', '乙ビル', '丙ビル']);
  assert.deepEqual(split('北新宿君嶋ビル(6月15日の雨天延期分)'), ['北新宿君嶋ビル(6月15日の雨天延期分)']);
  assert.deepEqual(split('八重洲ヒロセビル(6/9中止分)～広尾建物(屋上)'), ['八重洲ヒロセビル(6/9中止分)~広尾建物(屋上)']);
  // 全角の ／ ・ 括弧の中でも同様
  assert.deepEqual(split('甲（東／西・北）'), ['甲(東/西・北)']);
});

test('指示書㉒: 丸数字は表示名でそのまま残す(数字へ崩さない)', () => {
  const split = (text: string) => mod.splitSiteEntriesFromCell({ v: text, t: 's' }, text).map((x) => x.siteName);
  assert.deepEqual(split('ペニンシュラ⑦～⑨①⑳'), ['ペニンシュラ⑦~⑨①⑳']);
  assert.deepEqual(split('ペニンシュラ⑩～⑫①⑳　岩盤会'), ['ペニンシュラ⑩~⑫①⑳ 岩盤会']);
  assert.deepEqual(split('ホテル観月荘、ペニンシュラ⑲⑯～⑲下部'), ['ホテル観月荘', 'ペニンシュラ⑲⑯~⑲下部']);
  assert.deepEqual(split('甲ビル'), ['甲ビル']);
});

test('指示書㉒: 数字だけの断片(「NFプラザ1，2，3」)は直前の名前へ結合する。別の名前や別色は結合しない', () => {
  const split = (text: string) => mod.splitSiteEntriesFromCell({ v: text, t: 's' }, text).map((x) => x.siteName);
  assert.deepEqual(split('ＮＦプラザ1，2，3'), ['NFプラザ1,2,3']);
  assert.deepEqual(split('ＮＦプラザ1，2，3、ペニンシュラ夜勤'), ['NFプラザ1,2,3', 'ペニンシュラ夜勤']);
  assert.deepEqual(split('甲ビル、2'), ['甲ビル', '2']);
});

test('指示書㉒: 色の違う続きは別の項目に分け、同じ名前・同じ色は1件へまとめる', () => {
  const rich = '<r><rPr><color rgb="FF000000"/></rPr><t>神谷町トラストタワー~</t></r><r><rPr><color rgb="FFFF0000"/></rPr><t>SI下北沢西口店</t></r>';
  const cell = { v: '神谷町トラストタワー~SI下北沢西口店', t: 's', r: rich, mhFont: { rgb: 'FF000000', palette: { theme: [], indexed: [] } } };
  const split = mod.splitSiteEntriesFromCell(cell, cell.v).map((x) => [x.siteName, x.color]);
  assert.deepEqual(split, [['神谷町トラストタワー~', 'default'], ['SI下北沢西口店', 'red']]);
  const dup = mod.splitSiteEntriesFromCell({ v: '甲、甲', t: 's' }, '甲、甲');
  assert.equal(dup.length, 1);
});
