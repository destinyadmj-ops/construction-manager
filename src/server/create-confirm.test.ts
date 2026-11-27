import assert from 'node:assert/strict';
import test from 'node:test';
import { splitByPreviousRun } from './create-confirm';
import { evaluateSharedSyncHealth } from '../shared/shared-sync-health';

test('連続2回の確認: 前回も出た名前だけ確定し、初出は保留', () => {
  const first = splitByPreviousRun([], ['A現場', 'B現場']);
  assert.deepEqual(first.confirmed, []);
  assert.deepEqual(first.pending, ['A現場', 'B現場']);
  const second = splitByPreviousRun(first.pending, ['A現場', 'C現場']);
  assert.deepEqual(second.confirmed, ['A現場']);
  assert.deepEqual(second.pending, ['C現場']);
});

test('編集中の一時停止は健全性を警告にしない', () => {
  const now = Date.now();
  const health = evaluateSharedSyncHealth({
    scope: 'ledger',
    run: { at: new Date(now - 3 * 3600_000).toISOString(), result: 'success', lastSuccessAt: new Date(now - 3 * 3600_000).toISOString() } as never,
    poller: { at: new Date(now - 60_000).toISOString(), reason: 'edit-hold' },
    nowMs: now,
  });
  assert.equal(health.level, 'ok');
});
