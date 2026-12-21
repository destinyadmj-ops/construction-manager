import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WorkSlipBookSnapshot } from './work-slip-book-convert';
import { hashAllTabs, planBookTabSync, selectSyncTabNames, tabContentHash } from './work-slip-book-sync';

type Cells = Record<string, string | number>;

function book(tabs: Record<string, Cells>): WorkSlipBookSnapshot {
  const sheets: WorkSlipBookSnapshot['sheets'] = {};
  const sheetOrder: string[] = [];
  Object.entries(tabs).forEach(([name, cells], i) => {
    const id = `sheet-${i + 1}`;
    sheetOrder.push(id);
    const cellData: Record<string, Record<string, { v: string | number; t: number }>> = {};
    for (const [addr, v] of Object.entries(cells)) {
      const [r, c] = addr.split(',').map(Number);
      (cellData[r] ??= {})[c] = { v, t: typeof v === 'number' ? 2 : 1 };
    }
    sheets[id] = { id, name, rowCount: 100, columnCount: 26, cellData };
  });
  return { id: 'b', name: 'b', appVersion: '1', locale: 'jaJP', styles: {}, sheetOrder, sheets };
}

const valueAt = (snap: WorkSlipBookSnapshot, name: string, r: number, c: number) => {
  const sheet = Object.values(snap.sheets).find((s) => s.name === name) as { cellData?: Record<string, Record<string, { v?: unknown }>> };
  return sheet.cellData?.[r]?.[c]?.v;
};

test('開始タブ(全角括弧・空白ゆれを吸収)から右側すべてを選ぶ', () => {
  const names = ['（旧）台帳', '解約', '台帳 (工藤用)', 'オリジナル番号', '作業伝票2026年7月'];
  assert.deepEqual(selectSyncTabNames(names), ['台帳 (工藤用)', 'オリジナル番号', '作業伝票2026年7月']);
  assert.equal(selectSyncTabNames(['解約']), null);
});

test('内容ハッシュ: 書式や値の型表現が違っても内容が同じなら一致する', () => {
  const a = book({ x: { '0,0': 1, '1,0': 'あ' } });
  const b = book({ x: { '0,0': '1', '1,0': 'あ' } });
  assert.equal(tabContentHash(a.sheets['sheet-1']), tabContentHash(b.sheets['sheet-1']));
  const c = book({ x: { '0,0': 2, '1,0': 'あ' } });
  assert.notEqual(tabContentHash(a.sheets['sheet-1']), tabContentHash(c.sheets['sheet-1']));
});

test('未編集のタブは同期し、手前のタブ(解約など)には触れない', () => {
  const current = book({ 解約: { '0,0': 'keep' }, '台帳（工藤用）': { '0,0': 'old' }, 作業伝票2026年7月: { '0,0': 'a' } });
  const imported = book({ 解約: { '0,0': 'IGNORED' }, '台帳（工藤用）': { '0,0': 'new' }, 作業伝票2026年7月: { '0,0': 'b' } });
  const plan = planBookTabSync({ current, imported, baseline: hashAllTabs(current) });
  assert.deepEqual(plan.synced, ['台帳（工藤用）', '作業伝票2026年7月']);
  assert.ok(plan.snapshot);
  assert.equal(valueAt(plan.snapshot, '解約', 0, 0), 'keep');
  assert.equal(valueAt(plan.snapshot, '台帳（工藤用）', 0, 0), 'new');
  assert.equal(valueAt(plan.snapshot, '作業伝票2026年7月', 0, 0), 'b');
  assert.equal(plan.baseline['作業伝票2026年7月'], tabContentHash(imported.sheets['sheet-3']));
});

test('アプリで編集されたタブはスキップし、基準も更新しない', () => {
  const base = book({ '台帳（工藤用）': { '0,0': 'x' }, 作業伝票2026年7月: { '0,0': 'a' } });
  const baseline = hashAllTabs(base);
  const current = book({ '台帳（工藤用）': { '0,0': 'x' }, 作業伝票2026年7月: { '0,0': 'edited in app' } });
  const imported = book({ '台帳（工藤用）': { '0,0': 'x2' }, 作業伝票2026年7月: { '0,0': 'b' } });
  const plan = planBookTabSync({ current, imported, baseline });
  assert.deepEqual(plan.synced, ['台帳（工藤用）']);
  assert.deepEqual(plan.skippedEdited, ['作業伝票2026年7月']);
  assert.ok(plan.snapshot);
  assert.equal(valueAt(plan.snapshot, '作業伝票2026年7月', 0, 0), 'edited in app');
  assert.equal(plan.baseline['作業伝票2026年7月'], baseline['作業伝票2026年7月']);
  assert.equal(plan.warnings.length, 1);
});

test('基準が無い場合は違いのあるタブをスキップし、同一内容は変更なし扱い', () => {
  const current = book({ '台帳（工藤用）': { '0,0': 'same' }, 作業伝票2026年7月: { '0,0': 'a' } });
  const imported = book({ '台帳（工藤用）': { '0,0': 'same' }, 作業伝票2026年7月: { '0,0': 'b' } });
  const plan = planBookTabSync({ current, imported, baseline: null });
  assert.deepEqual(plan.unchanged, ['台帳（工藤用）']);
  assert.deepEqual(plan.skippedEdited, ['作業伝票2026年7月']);
  assert.equal(plan.snapshot, null);
});

test('ブックに無いタブは追加し、開始タブが原本に無ければ何もしない', () => {
  const current = book({ '台帳（工藤用）': { '0,0': 'a' } });
  const imported = book({ '台帳（工藤用）': { '0,0': 'a' }, 作業伝票2027年3月: { '0,0': 'new tab' } });
  const plan = planBookTabSync({ current, imported, baseline: hashAllTabs(current) });
  assert.deepEqual(plan.synced, ['作業伝票2027年3月']);
  assert.ok(plan.snapshot);
  assert.equal(valueAt(plan.snapshot, '作業伝票2027年3月', 0, 0), 'new tab');

  const none = planBookTabSync({ current, imported: book({ 解約: { '0,0': 'x' } }), baseline: null });
  assert.equal(none.snapshot, null);
  assert.equal(none.warnings.length, 1);
});

test('内容が同じタブでも書式(日付形式など)が欠けていれば原本から補い、欠けが無ければ何もしない', () => {
  const current = book({ '台帳（工藤用）': { '0,0': 'a' }, 作業伝票2026年12月: { '0,0': 46361 } });
  const imported = book({ '台帳（工藤用）': { '0,0': 'a' }, 作業伝票2026年12月: { '0,0': 46361 } });
  imported.styles.d = { fs: 18, n: { pattern: 'm"月"d"日"' } };
  (imported.sheets['sheet-2'] as { cellData: Record<string, Record<string, { s?: string }>> }).cellData[0][0].s = 'd';

  const plan = planBookTabSync({ current, imported, baseline: hashAllTabs(current) });
  assert.deepEqual(plan.repaired, ['作業伝票2026年12月']);
  assert.ok(plan.snapshot);
  const sheet = Object.values(plan.snapshot.sheets).find((s) => s.name === '作業伝票2026年12月') as { cellData: Record<string, Record<string, { s?: string }>> };
  assert.deepEqual(plan.snapshot.styles[sheet.cellData[0][0].s ?? ''], { fs: 18, n: { pattern: 'm"月"d"日"' } });

  const again = planBookTabSync({ current: plan.snapshot, imported, baseline: plan.baseline });
  assert.deepEqual(again.repaired, []);
  assert.equal(again.snapshot, null);
});
