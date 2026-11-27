import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import type * as Diff from './shared-sync-diff';

let mod: typeof Diff;

before(async () => {
  process.env.DATABASE_URL ??= 'postgresql://test:test@127.0.0.1:5432/test';
  mod = await import('./shared-sync-diff');
});

const range = { from: '2026-11-30', to: '2026-12-06' };
const at = (ymd: string) => new Date(`${ymd}T12:00:00.000Z`);
const syncMeta = (extra: Record<string, unknown> = {}) => ({ sharedExcelSync: { rowKey: 'k' }, labelColor: 'default', ...extra });

test('差分: 原本のみ・アプリのみ(同期済み/印なし)・内容違いを分類し、一致するセルは出さない', () => {
  const report = mod.buildSharedSyncDiff({
    rows: [
      { dayYmd: '2026-11-30', entries: [{ siteName: '新宿3コンコース(11/29分)', color: 'red' }], assignees: [{ name: '飛田 史宏' }] },
      { dayYmd: '2026-12-01', entries: [{ siteName: '甲ビル', color: 'default' }], assignees: [{ name: '飛田 史宏' }, { name: '相原 雄一' }] },
    ],
    users: [
      { id: 'u1', name: '飛田 史宏', showInSchedule: true },
      { id: 'u2', name: '相原　雄一', showInSchedule: false },
    ],
    visibleUserIds: new Set(['u1']),
    entries: [
      { id: 'e1', userId: 'u1', startAt: at('2026-11-30'), summary: '29分)', accountingMeta: syncMeta({ labelColor: 'red' }) },
      { id: 'e2', userId: 'u1', startAt: at('2026-12-01'), summary: '甲ビル', accountingMeta: syncMeta() },
      { id: 'e3', userId: 'u1', startAt: at('2026-12-01'), summary: '手入力の予定', accountingMeta: null },
    ],
    range,
  });

  const hida1130 = report.cells.find((c) => c.day === '2026-11-30');
  assert.ok(hida1130);
  assert.equal(hida1130.differs.length, 1);
  assert.equal(hida1130.differs[0]!.app.summary, '29分)');
  assert.ok(hida1130.differs[0]!.app.hint);

  const hida1201 = report.cells.find((c) => c.userName === '飛田 史宏' && c.day === '2026-12-01');
  assert.ok(hida1201);
  assert.deepEqual(hida1201.extra.map((e) => [e.summary, e.origin]), [['手入力の予定', 'unmarked']]);
  assert.equal(hida1201.missing.length, 0);

  // 表示しない設定のユーザーは「原本のみ」と理由つきで出る
  const aihara = report.cells.find((c) => c.userName === '相原 雄一');
  assert.deepEqual(aihara?.missing.map((m) => m.name), ['甲ビル']);
  assert.deepEqual(report.userIssues, [{ name: '相原 雄一', reason: 'hidden', originalEntryCount: 1 }]);
  assert.equal(report.counts.extraUnmarked, 1);
});

test('差分: ユーザーが存在しない人・範囲外の日・一致のみのセルは差分にならない', () => {
  const report = mod.buildSharedSyncDiff({
    rows: [
      { dayYmd: '2026-12-02', entries: [{ siteName: '乙ビル', color: 'default' }], assignees: [{ name: '新人 太郎' }] },
      { dayYmd: '2026-12-20', entries: [{ siteName: '丙ビル', color: 'default' }], assignees: [{ name: '飛田 史宏' }] },
    ],
    users: [{ id: 'u1', name: '飛田 史宏', showInSchedule: true }],
    visibleUserIds: new Set(['u1']),
    entries: [],
    range,
  });
  assert.deepEqual(report.userIssues, [{ name: '新人 太郎', reason: 'no-user', originalEntryCount: 1 }]);
  assert.equal(report.cells.length, 1);
  assert.equal(report.cells[0]!.userName, '新人 太郎');
});

test('差分: 表示人数の上限で一覧から外れたユーザーを beyond-limit として示す', () => {
  const report = mod.buildSharedSyncDiff({
    rows: [{ dayYmd: '2026-12-01', entries: [{ siteName: '甲ビル', color: 'default' }], assignees: [{ name: '相原 雄一' }] }],
    users: [{ id: 'u9', name: '相原 雄一', showInSchedule: true }],
    visibleUserIds: new Set(),
    entries: [{ id: 'e1', userId: 'u9', startAt: at('2026-12-01'), summary: '甲ビル', accountingMeta: syncMeta() }],
    range,
  });
  assert.deepEqual(report.userIssues.map((u) => u.reason), ['beyond-limit']);
  assert.equal(report.cells.length, 0);
});
