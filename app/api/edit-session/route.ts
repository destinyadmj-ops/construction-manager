import { z } from 'zod';
import { cookies } from 'next/headers';
import { requireScheduleEditor } from '@/server/auth/schedule-edit';
import { prisma } from '@/server/db/prisma';
import { autosaveForSession } from '@/server/work-slip-book-draft';
import { reflectBookToLedgerInBackground } from '@/server/work-slip-book-reflect';
import { countEditSessions, endEditSession, heartbeatEditSession, readEditHold, startEditSession } from '@/server/edit-session';
import { reapAndAutosave } from '@/server/edit-session-reap';
import { kickSharedSync } from '@/server/shared-sync-kick';
import { isEditScope, syncScopeOfEditScope, type EditScope } from '@/shared/edit-session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const BodySchema = z.object({
  action: z.enum(['start', 'heartbeat', 'end']),
  scope: z.string(),
  sessionId: z.string().min(8).max(80).regex(/^[\w-]+$/),
  baseVersion: z.number().int().min(0).nullable().optional(),
  // 画面を閉じた・操作が無かった: 最後の下書きを自動保存して終了する
  autosave: z.boolean().optional(),
});

const noStore = { 'Cache-Control': 'no-store' };

async function currentUser() {
  const jar = await cookies();
  const id = (jar.get('masterHub.uid')?.value ?? '').trim() || null;
  const row = id ? await prisma.user.findUnique({ where: { id }, select: { name: true, email: true } }) : null;
  return { id, name: row?.name ?? row?.email ?? null };
}

// 編集中の人数(期限切れは数えない)。表示と、画面側の保存前の確認に使う。
export async function GET(request: Request) {
  const denied = await requireScheduleEditor(request);
  if (denied) return denied;
  const scope = new URL(request.url).searchParams.get('scope');
  if (!isEditScope(scope)) return Response.json({ ok: false, error: 'Invalid scope' }, { status: 400 });
  await reapAndAutosave(scope);
  const hold = await readEditHold(scope);
  return Response.json({ ok: true, scope, count: hold?.count ?? 0, since: hold?.since ?? null }, { headers: noStore });
}

export async function POST(request: Request) {
  const denied = await requireScheduleEditor(request);
  if (denied) return denied;

  const parsed = BodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !isEditScope(parsed.data.scope)) return Response.json({ ok: false, error: 'Invalid body' }, { status: 400 });
  const { action, sessionId, baseVersion, autosave } = parsed.data;
  const scope = parsed.data.scope as EditScope;

  if (action === 'start') {
    const user = await currentUser();
    const ok = await startEditSession({
      sessionId,
      scope,
      userId: user.id,
      userName: user.name,
      baseVersion: baseVersion ?? null,
      startedAt: new Date().toISOString(),
    });
    if (!ok) return Response.json({ ok: false, error: '編集セッションを開始できません(Redis に接続できません)' }, { status: 503 });
    await reapAndAutosave(scope);
    return Response.json({ ok: true, count: await countEditSessions(scope) }, { headers: noStore });
  }

  if (action === 'heartbeat') {
    const alive = await heartbeatEditSession(scope, sessionId);
    // 回収済み(ハートビートが90秒以上途切れて自動保存済み)の場合は alive=false。画面側が編集を終えた表示にする。
    return Response.json({ ok: true, alive, count: await countEditSessions(scope) }, { headers: noStore });
  }

  const ended = await endEditSession(scope, sessionId);
  let autosaved: string | null = null;
  if (ended && autosave && scope === 'book') {
    try {
      const result = await autosaveForSession(ended);
      autosaved = result.status;
      if (result.status === 'saved') reflectBookToLedgerInBackground();
    } catch (error) {
      console.error(`[edit-session] autosave on end failed: ${error instanceof Error ? error.message : String(error)}`);
      autosaved = 'failed';
    }
  }
  const count = await countEditSessions(scope);
  if (count === 0) await kickSharedSync(syncScopeOfEditScope(scope), 'edit-ended');
  return Response.json({ ok: true, count, autosaved }, { headers: noStore });
}
