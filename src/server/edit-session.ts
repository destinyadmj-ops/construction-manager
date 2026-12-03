import { withRedis } from '@/server/shared-sync-status';
import { EDIT_SESSION_TTL_MS, type EditHold, type EditScope } from '@/shared/edit-session';

// 編集セッションは Redis の sorted set(member=セッションID, score=期限ms)で管理する。期限切れは数えないため、PC停止でも自己修復する。
export type EditSessionInfo = {
  sessionId: string;
  scope: EditScope;
  userId: string | null;
  userName: string | null;
  baseVersion: number | null;
  startedAt: string;
};

// ioredis の一部だけを使う(テストでは同じ形のメモリ実装を渡す)
export interface EditRedis {
  zadd(key: string, score: number, member: string): Promise<unknown>;
  zscore(key: string, member: string): Promise<string | null>;
  zrem(key: string, member: string): Promise<number>;
  zcount(key: string, min: number | string, max: number | string): Promise<number>;
  zrangebyscore(key: string, min: number | string, max: number | string): Promise<string[]>;
  hset(key: string, field: string, value: string): Promise<unknown>;
  hget(key: string, field: string): Promise<string | null>;
  hdel(key: string, field: string): Promise<unknown>;
}

const zKey = (scope: EditScope) => `masterhub:edit-session:${scope}:z`;
const infoKey = (scope: EditScope) => `masterhub:edit-session:${scope}:info`;

function parseInfo(text: string | null): EditSessionInfo | null {
  if (!text) return null;
  try {
    return JSON.parse(text) as EditSessionInfo;
  } catch {
    return null;
  }
}

export async function coreStart(r: EditRedis, info: EditSessionInfo, nowMs: number): Promise<void> {
  await r.hset(infoKey(info.scope), info.sessionId, JSON.stringify(info));
  await r.zadd(zKey(info.scope), nowMs + EDIT_SESSION_TTL_MS, info.sessionId);
}

// まだ登録が残っているセッションだけ延長する。回収済み(期限切れで自動保存済み)なら false を返し、画面側へ知らせる。
export async function coreHeartbeat(r: EditRedis, scope: EditScope, sessionId: string, nowMs: number): Promise<boolean> {
  if ((await r.zscore(zKey(scope), sessionId)) == null) return false;
  await r.zadd(zKey(scope), nowMs + EDIT_SESSION_TTL_MS, sessionId);
  return true;
}

export async function coreCount(r: EditRedis, scope: EditScope, nowMs: number): Promise<number> {
  return await r.zcount(zKey(scope), nowMs, '+inf');
}

// 終了。zrem が 1 を返した呼び出しだけが「終了させた側」になる(二重処理防止)。
export async function coreEnd(r: EditRedis, scope: EditScope, sessionId: string): Promise<EditSessionInfo | null> {
  const info = parseInfo(await r.hget(infoKey(scope), sessionId));
  const removed = await r.zrem(zKey(scope), sessionId);
  await r.hdel(infoKey(scope), sessionId);
  return removed > 0 ? (info ?? { sessionId, scope, userId: null, userName: null, baseVersion: null, startedAt: new Date().toISOString() }) : null;
}

// 期限切れ(ハートビートが途切れた)セッションを回収して返す。呼び出し側が下書きの自動保存を行う。
export async function coreReapExpired(r: EditRedis, scope: EditScope, nowMs: number): Promise<EditSessionInfo[]> {
  const ids = await r.zrangebyscore(zKey(scope), '-inf', `(${nowMs}`);
  const reaped: EditSessionInfo[] = [];
  for (const id of ids) {
    const info = await coreEnd(r, scope, id);
    if (info) reaped.push(info);
  }
  return reaped;
}

export async function coreListActive(r: EditRedis, scope: EditScope, nowMs: number): Promise<EditSessionInfo[]> {
  const ids = await r.zrangebyscore(zKey(scope), nowMs, '+inf');
  const list: EditSessionInfo[] = [];
  for (const id of ids) {
    const info = parseInfo(await r.hget(infoKey(scope), id));
    if (info) list.push(info);
  }
  return list;
}

// そのユーザーが、有効な(期限内の)編集セッションを持っているか
export async function coreUserHasActive(r: EditRedis, scope: EditScope, userId: string, nowMs: number): Promise<boolean> {
  return (await coreListActive(r, scope, nowMs)).some((s) => s.userId === userId);
}

export async function startEditSession(info: EditSessionInfo): Promise<boolean> {
  return (await withRedis(async (redis) => {
    await coreStart(redis as unknown as EditRedis, info, Date.now());
    return true;
  })) ?? false;
}

export async function heartbeatEditSession(scope: EditScope, sessionId: string): Promise<boolean> {
  return (await withRedis(async (redis) => coreHeartbeat(redis as unknown as EditRedis, scope, sessionId, Date.now()))) ?? false;
}

export async function endEditSession(scope: EditScope, sessionId: string): Promise<EditSessionInfo | null> {
  return (await withRedis(async (redis) => coreEnd(redis as unknown as EditRedis, scope, sessionId))) ?? null;
}

// Redis に接続できないときは 0 を返す(同期を止めない側に倒す)
export async function countEditSessions(scope: EditScope): Promise<number> {
  return (await withRedis(async (redis) => coreCount(redis as unknown as EditRedis, scope, Date.now()))) ?? 0;
}

// Redis に接続できないときは null(呼び出し側で「確認できない」として扱う)
export async function userHasActiveEditSession(scope: EditScope, userId: string): Promise<boolean | null> {
  return await withRedis(async (redis) => coreUserHasActive(redis as unknown as EditRedis, scope, userId, Date.now()));
}

export async function reapExpiredEditSessions(scope: EditScope): Promise<EditSessionInfo[]> {
  return (await withRedis(async (redis) => coreReapExpired(redis as unknown as EditRedis, scope, Date.now()))) ?? [];
}

export async function listActiveEditSessions(scope: EditScope): Promise<EditSessionInfo[]> {
  return (await withRedis(async (redis) => coreListActive(redis as unknown as EditRedis, scope, Date.now()))) ?? [];
}

// 編集中の人数と、いちばん古い編集開始時刻(停止が長引いていないかの警告に使う)
export async function readEditHold(scope: EditScope): Promise<EditHold | null> {
  return await withRedis(async (redis) => {
    const active = await coreListActive(redis as unknown as EditRedis, scope, Date.now());
    if (active.length === 0) return null;
    const since = active.map((s) => s.startedAt).sort()[0] ?? null;
    return { count: active.length, since };
  });
}