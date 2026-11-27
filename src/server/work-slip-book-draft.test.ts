import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import test from 'node:test';

process.env.DATABASE_URL ??= 'postgresql://t:t@127.0.0.1:5432/t';
process.env.REDIS_URL ??= 'redis://localhost:6379';
process.env.MASTER_HUB_STORAGE_DIR = mkdtempSync(path.join(tmpdir(), 'mh-book-'));

const snap = (label: string) => ({ id: 'wb', sheetOrder: ['s1'], sheets: { s1: { id: 's1', name: label, cellData: { 0: { 0: { v: label } } } } } });

// 実 Redis(ローカル docker)が無い環境では skip する
async function redisAvailable() {
  const { withRedis } = await import('./shared-sync-status');
  return (await withRedis(async (r) => r.ping())) === 'PONG';
}

test('下書きの自動保存: 版を置き換え、古い下書き(stale)は上書きしない', async (t) => {
  if (!(await redisAvailable())) return t.skip('Redis なし');
  const { saveVersion, getCurrentMeta, listVersions } = await import('./work-slip-book');
  const { saveDraft, autosaveFromDraft, readDraftMeta, deleteDraft } = await import('./work-slip-book-draft');
  const user = { id: 'test-user-autosave', name: 'テスト' };
  await deleteDraft(user.id);

  const v1 = await saveVersion({ snapshot: snap('v1'), baseVersion: null, user, source: 'edit' });
  const put = (base: number, sessionId: string, label: string) =>
    saveDraft({ userId: user.id, userName: user.name, baseVersion: base, sessionId, gzipBytes: gzipSync(JSON.stringify(snap(label))) });

  // セッション違いの下書きは保存しない
  await put(v1.version, 'old-session', 'x');
  assert.equal((await autosaveFromDraft(user, 'other-session')).status, 'no-draft');

  // 1回目の自動保存 -> v2(autosave)
  await put(v1.version, 's-1', 'a1');
  const r1 = await autosaveFromDraft(user, 's-1');
  assert.equal(r1.status, 'saved');
  assert.equal((await getCurrentMeta())?.source, 'autosave');
  assert.equal(await readDraftMeta(user.id), null);

  // 2回目の自動保存は直前の autosave 版を置き換える(履歴を増やさない)
  const versionsAfter1 = await listVersions();
  await put(2, 's-2', 'a2');
  const r2 = await autosaveFromDraft(user, 's-2');
  assert.equal(r2.status, 'saved');
  const versionsAfter2 = await listVersions();
  assert.equal(versionsAfter2.length, versionsAfter1.length);
  assert.equal((await getCurrentMeta())?.version, 3);

  // 他の人が先に保存(版が進んだ)後に古い下書きを自動保存しようとしても上書きしない・下書きは残る
  await saveVersion({ snapshot: snap('manual'), baseVersion: 3, user: { id: 'someone', name: '別の人' }, source: 'edit' });
  await put(3, 's-3', 'stale-draft');
  const r3 = await autosaveFromDraft(user, 's-3');
  assert.equal(r3.status, 'stale');
  assert.equal((await getCurrentMeta())?.source, 'edit');
  assert.ok(await readDraftMeta(user.id));
  await deleteDraft(user.id);
});
