import { z } from 'zod';
import { gunzipLimited } from '@/server/gzip-body';
import { userHasActiveEditSession } from '@/server/edit-session';
import { getCurrentMeta, readVersion, saveVersion, WorkSlipBookConflictError } from '@/server/work-slip-book';
import { guardWorkSlipBook } from '@/server/work-slip-book-auth';
import { deleteDraft } from '@/server/work-slip-book-draft';
import { reflectBookToLedgerInBackground } from '@/server/work-slip-book-reflect';
import { normalizeSnapshotFormats } from '@/shared/work-slip-book-convert';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PutSchema = z.object({ baseVersion: z.number().int().min(0), snapshot: z.unknown(), autosave: z.boolean().optional() });

export async function GET(request: Request) {
  const guard = await guardWorkSlipBook(request);
  if (guard.response) return guard.response;

  const meta = await getCurrentMeta();
  if (!meta) return Response.json({ ok: true, meta: null, snapshot: null }, { headers: { 'Cache-Control': 'no-store' } });
  const stored = await readVersion(meta.version);
  const snapshot = stored ? normalizeSnapshotFormats(stored) : null;
  return Response.json({ ok: true, meta, snapshot }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function PUT(request: Request) {
  const guard = await guardWorkSlipBook(request);
  if (guard.response) return guard.response;

  const body = await (async () => {
    const bytes = Buffer.from(await request.arrayBuffer());
    const text = request.headers.get('x-body-encoding') === 'gzip' ? gunzipLimited(bytes) : bytes;
    return JSON.parse(text.toString('utf8')) as unknown;
  })().catch(() => null);
  const parsed = PutSchema.safeParse(body);
  if (!parsed.success) return Response.json({ ok: false, error: 'Invalid body' }, { status: 400 });

  // 保存できるのは、編集を押して有効な編集セッションを持つユーザーだけ(画面の制御をサーバー側でも強制する)
  const active = guard.user.id ? await userHasActiveEditSession('book', guard.user.id) : false;
  if (active === null) return Response.json({ ok: false, error: '編集の状態を確認できません(Redis に接続できません)' }, { status: 503 });
  if (!active) return Response.json({ ok: false, error: 'EDIT_SESSION_REQUIRED' }, { status: 403 });

  try {
    const meta = await saveVersion({
      snapshot: parsed.data.snapshot,
      baseVersion: parsed.data.baseVersion,
      user: guard.user,
      source: parsed.data.autosave ? 'autosave' : 'edit',
      replacePreviousAutosave: parsed.data.autosave === true,
    });
    if (guard.user.id) await deleteDraft(guard.user.id);
    reflectBookToLedgerInBackground();
    return Response.json({ ok: true, meta });
  } catch (error) {
    if (error instanceof WorkSlipBookConflictError) {
      return Response.json({ ok: false, error: 'CONFLICT', currentVersion: error.currentVersion }, { status: 409 });
    }
    return Response.json({ ok: false, error: error instanceof Error ? error.message : 'Save failed' }, { status: 400 });
  }
}
