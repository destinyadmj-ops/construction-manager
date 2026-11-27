import type { Redis } from 'ioredis';
import { withRedis } from '@/server/shared-sync-status';

// web から worker へ「今すぐ同期して」と伝える合図(原本を受信した・編集が全員終わった)。worker が数秒おきに取り出す。
export type KickScope = 'schedule' | 'ledger';

const kickKey = (scope: KickScope) => `masterhub:shared-sync:kick:${scope}`;

export async function kickSharedSync(scope: KickScope, reason: string): Promise<void> {
  await withRedis(async (redis) => {
    await redis.set(kickKey(scope), JSON.stringify({ reason, at: new Date().toISOString() }), 'EX', 600);
  });
}

// 合図があれば取り出して消す(あれば true)。worker の常駐接続から呼ぶ。
export async function takeSharedSyncKick(redis: Redis, scope: KickScope): Promise<boolean> {
  const results = await redis.multi().get(kickKey(scope)).del(kickKey(scope)).exec();
  const value = results?.[0]?.[1];
  return typeof value === 'string' && value.length > 0;
}
