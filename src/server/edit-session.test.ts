import assert from 'node:assert/strict';
import test from 'node:test';
import type { EditRedis, EditSessionInfo } from '../server/edit-session';

process.env.DATABASE_URL ??= 'postgresql://t:t@127.0.0.1:5432/t';

// ioredis の sorted set / hash の最小限のメモリ実装
class FakeRedis implements EditRedis {
  z = new Map<string, Map<string, number>>();
  h = new Map<string, Map<string, string>>();
  async zadd(key: string, score: number, member: string) {
    if (!this.z.has(key)) this.z.set(key, new Map());
    this.z.get(key)!.set(member, score);
  }
  async zscore(key: string, member: string) {
    const v = this.z.get(key)?.get(member);
    return v == null ? null : String(v);
  }
  async zrem(key: string, member: string) {
    return this.z.get(key)?.delete(member) ? 1 : 0;
  }
  private range(key: string, min: number | string, max: number | string) {
    const lo = min === '-inf' ? -Infinity : typeof min === 'string' && min.startsWith('(') ? Number(min.slice(1)) + 1e-9 : Number(min);
    const hi = max === '+inf' ? Infinity : typeof max === 'string' && max.startsWith('(') ? Number(max.slice(1)) - 1e-9 : Number(max);
    return [...(this.z.get(key) ?? [])].filter(([, s]) => s >= lo && s <= hi).map(([m]) => m);
  }
  async zcount(key: string, min: number | string, max: number | string) {
    return this.range(key, min, max).length;
  }
  async zrangebyscore(key: string, min: number | string, max: number | string) {
    return this.range(key, min, max);
  }
  async hset(key: string, field: string, value: string) {
    if (!this.h.has(key)) this.h.set(key, new Map());
    this.h.get(key)!.set(field, value);
  }
  async hget(key: string, field: string) {
    return this.h.get(key)?.get(field) ?? null;
  }
  async hdel(key: string, field: string) {
    this.h.get(key)?.delete(field);
  }
}

const info = (sessionId: string, scope: 'schedule' | 'book' = 'book', userId = 'u1'): EditSessionInfo => ({
  sessionId,
  scope,
  userId,
  userName: userId,
  baseVersion: 3,
  startedAt: new Date(0).toISOString(),
});

test('編集人数: 複数人を数え、期限切れは数えない(自己修復)', async () => {
  const s = await import('../server/edit-session');
  const r = new FakeRedis();
  await s.coreStart(r, info('aaaaaaaa1', 'book', 'u1'), 1_000);
  await s.coreStart(r, info('bbbbbbbb2', 'book', 'u2'), 1_000);
  assert.equal(await s.coreCount(r, 'book', 1_000), 2);
  // 90秒後: ハートビートが無ければ数えない
  assert.equal(await s.coreCount(r, 'book', 1_000 + 90_000 + 1), 0);
  // 片方だけ延長
  assert.equal(await s.coreHeartbeat(r, 'book', 'aaaaaaaa1', 60_000), true);
  assert.equal(await s.coreCount(r, 'book', 100_000), 1);
});

test('保存の許可: 期限内の編集セッションを持つユーザーだけ', async () => {
  const s = await import('../server/edit-session');
  const r = new FakeRedis();
  await s.coreStart(r, info('aaaaaaaa1', 'book', 'u1'), 1_000);
  await s.coreStart(r, info('cccccccc3', 'schedule', 'u3'), 1_000);
  assert.equal(await s.coreUserHasActive(r, 'book', 'u1', 2_000), true);
  assert.equal(await s.coreUserHasActive(r, 'book', 'u2', 2_000), false);
  // 別 scope の編集中では、ブックを保存できない
  assert.equal(await s.coreUserHasActive(r, 'book', 'u3', 2_000), false);
  // ハートビート切れ(90秒超)は無効
  assert.equal(await s.coreUserHasActive(r, 'book', 'u1', 1_000 + 90_000 + 1), false);
  await s.coreEnd(r, 'book', 'aaaaaaaa1');
  assert.equal(await s.coreUserHasActive(r, 'book', 'u1', 2_000), false);
});

test('scope は独立して数える', async () => {
  const s = await import('../server/edit-session');
  const r = new FakeRedis();
  await s.coreStart(r, info('aaaaaaaa1', 'schedule'), 0);
  assert.equal(await s.coreCount(r, 'schedule', 1), 1);
  assert.equal(await s.coreCount(r, 'book', 1), 0);
  assert.equal((await s.coreEnd(r, 'book', 'aaaaaaaa1')), null);
  assert.equal(await s.coreCount(r, 'schedule', 1), 1);
  assert.ok(await s.coreEnd(r, 'schedule', 'aaaaaaaa1'));
  assert.equal(await s.coreCount(r, 'schedule', 1), 0);
});

test('終了は1回だけ有効(二重処理しない)・回収済みのハートビートは false', async () => {
  const s = await import('../server/edit-session');
  const r = new FakeRedis();
  await s.coreStart(r, info('aaaaaaaa1'), 0);
  assert.ok(await s.coreEnd(r, 'book', 'aaaaaaaa1'));
  assert.equal(await s.coreEnd(r, 'book', 'aaaaaaaa1'), null);
  assert.equal(await s.coreHeartbeat(r, 'book', 'aaaaaaaa1', 10), false);
});

test('期限切れの回収: 切れたものだけ返し、生きているものは残す', async () => {
  const s = await import('../server/edit-session');
  const r = new FakeRedis();
  await s.coreStart(r, info('aaaaaaaa1', 'book', 'u1'), 0);
  await s.coreStart(r, info('bbbbbbbb2', 'book', 'u2'), 80_000);
  const reaped = await s.coreReapExpired(r, 'book', 100_000);
  assert.deepEqual(reaped.map((x) => x.userId), ['u1']);
  assert.equal(await s.coreCount(r, 'book', 100_000), 1);
  assert.deepEqual(await s.coreReapExpired(r, 'book', 100_000), []);
});

test('同期の保留表示: 人数と2時間超の警告', async () => {
  const e = await import('../shared/edit-session');
  assert.equal(e.describeEditHold(null, 0).active, false);
  const now = Date.parse('2026-11-27T12:00:00Z');
  const fresh = e.describeEditHold({ count: 2, since: '2026-11-27T11:30:00Z' }, now);
  assert.equal(fresh.text, '編集中のため、同期を一時停止中(2人)');
  assert.equal(fresh.warn, false);
  assert.equal(e.describeEditHold({ count: 1, since: '2026-11-27T09:00:00Z' }, now).warn, true);
  assert.equal(e.syncScopeOfEditScope('book'), 'ledger');
  assert.equal(e.syncScopeOfEditScope('schedule'), 'schedule');
});
