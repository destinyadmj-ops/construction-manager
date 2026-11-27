import { withRedis } from '@/server/shared-sync-status';

// 誤った名前の現場を作らないための「連続2回の確認」。前回の同期でも候補に入っていた名前だけを確定とし、1回きりの名前(入力途中・打ち間違い)は作らない。
const KEEP_SECONDS = 24 * 60 * 60;
const memory = new Map<string, string[]>();

// 純粋関数: 今回の候補のうち、前回の候補にも入っていたものを確定、そうでないものを保留にする。
export function splitByPreviousRun(previous: Iterable<string>, current: Iterable<string>): { confirmed: string[]; pending: string[] } {
  const prev = new Set(previous);
  const confirmed: string[] = [];
  const pending: string[] = [];
  for (const key of new Set(current)) (prev.has(key) ? confirmed : pending).push(key);
  return { confirmed, pending };
}

const redisKey = (scopeKey: string) => `masterhub:create-confirm:${scopeKey}`;

// scopeKey 単位で、前回の候補を読み、今回の候補を保存する。候補が無い回は記録を空にする(途切れたら連続ではない)。
export async function confirmCandidates(scopeKey: string, current: string[]): Promise<{ confirmed: Set<string>; pending: string[] }> {
  const stored = await withRedis(async (redis) => {
    const raw = await redis.get(redisKey(scopeKey));
    return raw ? (JSON.parse(raw) as string[]) : [];
  });
  const previous = stored ?? memory.get(scopeKey) ?? [];
  const { confirmed, pending } = splitByPreviousRun(previous, current);
  // 確定したものは作成されるので、次回の候補からは外す。保留は次回の確認のために残す。
  const next = pending;
  memory.set(scopeKey, next);
  await withRedis(async (redis) => {
    await redis.set(redisKey(scopeKey), JSON.stringify(next), 'EX', KEEP_SECONDS);
  });
  return { confirmed: new Set(confirmed), pending };
}
