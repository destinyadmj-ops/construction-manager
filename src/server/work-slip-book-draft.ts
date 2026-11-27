import { gunzipLimited } from '@/server/gzip-body';
import { withRedis } from '@/server/shared-sync-status';
import { getCurrentMeta, saveVersion, WorkSlipBookConflictError, type WorkSlipBookMeta } from '@/server/work-slip-book';
import type { EditSessionInfo } from '@/server/edit-session';

// 編集中の下書き(ユーザーごとに最新1件)。約1.4MBのブックを gzip で Redis に置く。baseVersion が現在の版と同じ間だけ自動保存できる。
export type DraftMeta = {
  userId: string;
  userName: string | null;
  baseVersion: number;
  savedAt: string;
  sessionId: string | null;
  sizeBytes: number;
};

export const DRAFT_MAX_BYTES = 40 * 1024 * 1024;
const DRAFT_KEEP_SECONDS = 14 * 24 * 60 * 60;

const metaKey = (userId: string) => `masterhub:book-draft:${userId}:meta`;
const dataKey = (userId: string) => `masterhub:book-draft:${userId}:data`;

export async function saveDraft(input: { userId: string; userName: string | null; baseVersion: number; sessionId: string | null; gzipBytes: Buffer }): Promise<DraftMeta | null> {
  const meta: DraftMeta = {
    userId: input.userId,
    userName: input.userName,
    baseVersion: input.baseVersion,
    savedAt: new Date().toISOString(),
    sessionId: input.sessionId,
    sizeBytes: input.gzipBytes.length,
  };
  const ok = await withRedis(async (redis) => {
    await redis.multi().set(dataKey(input.userId), input.gzipBytes, 'EX', DRAFT_KEEP_SECONDS).set(metaKey(input.userId), JSON.stringify(meta), 'EX', DRAFT_KEEP_SECONDS).exec();
    return true;
  });
  return ok ? meta : null;
}

export async function readDraftMeta(userId: string): Promise<DraftMeta | null> {
  const text = await withRedis(async (redis) => redis.get(metaKey(userId)));
  if (!text) return null;
  try {
    return JSON.parse(text) as DraftMeta;
  } catch {
    return null;
  }
}

export async function readDraft(userId: string): Promise<{ meta: DraftMeta; snapshot: unknown } | null> {
  const meta = await readDraftMeta(userId);
  if (!meta) return null;
  const bytes = await withRedis(async (redis) => redis.getBuffer(dataKey(userId)));
  if (!bytes) return null;
  try {
    return { meta, snapshot: JSON.parse(gunzipLimited(bytes).toString('utf8')) as unknown };
  } catch {
    return null;
  }
}

export async function deleteDraft(userId: string): Promise<void> {
  await withRedis(async (redis) => {
    await redis.del(metaKey(userId), dataKey(userId));
  });
}

export type AutosaveResult =
  | { status: 'saved'; meta: WorkSlipBookMeta }
  | { status: 'no-draft' }
  // 他の人が先に保存していたため上書きしなかった(下書きは残す)
  | { status: 'stale'; draftBaseVersion: number; currentVersion: number };

// 下書きを新しい版として自動保存する。baseVersion が現在の版と違えば上書きしない。成功したら下書きを消す。
// sessionId を渡すと、そのセッションで作られた下書きだけを対象にする(前回の取り残しを勝手に保存しない)。
export async function autosaveFromDraft(user: { id: string; name: string | null }, sessionId?: string): Promise<AutosaveResult> {
  const draft = await readDraft(user.id);
  if (!draft || (sessionId && draft.meta.sessionId !== sessionId)) return { status: 'no-draft' };
  const current = (await getCurrentMeta())?.version ?? 0;
  if (draft.meta.baseVersion !== current) return { status: 'stale', draftBaseVersion: draft.meta.baseVersion, currentVersion: current };
  try {
    const meta = await saveVersion({
      snapshot: draft.snapshot,
      baseVersion: draft.meta.baseVersion,
      user: { id: user.id, name: user.name },
      source: 'autosave',
      replacePreviousAutosave: true,
    });
    await deleteDraft(user.id);
    return { status: 'saved', meta };
  } catch (error) {
    if (error instanceof WorkSlipBookConflictError) return { status: 'stale', draftBaseVersion: draft.meta.baseVersion, currentVersion: error.currentVersion };
    throw error;
  }
}

// 編集セッションの終了(画面を閉じた・ハートビート切れ)時の自動保存。誰の下書きかはセッション情報から決める。
export async function autosaveForSession(session: EditSessionInfo): Promise<AutosaveResult> {
  if (!session.userId) return { status: 'no-draft' };
  return await autosaveFromDraft({ id: session.userId, name: session.userName }, session.sessionId);
}
