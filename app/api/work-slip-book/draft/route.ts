import { gzipSync } from 'node:zlib';
import { gunzipLimited } from '@/server/gzip-body';
import { guardWorkSlipBook } from '@/server/work-slip-book-auth';
import { DRAFT_MAX_BYTES, deleteDraft, readDraft, saveDraft } from '@/server/work-slip-book-draft';
import { getCurrentMeta } from '@/server/work-slip-book';
import { normalizeSnapshotFormats } from '@/shared/work-slip-book-convert';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const noStore = { 'Cache-Control': 'no-store' };

// 編集中の下書き(ユーザーごとに最新1件)。クライアントが約30秒ごとに gzip で送る。
export async function PUT(request: Request) {
  const guard = await guardWorkSlipBook(request);
  if (guard.response) return guard.response;
  if (!guard.user.id) return Response.json({ ok: false, error: 'User required' }, { status: 401 });

  const baseVersion = Number(request.headers.get('x-base-version') ?? '');
  const sessionId = (request.headers.get('x-session-id') ?? '').trim().slice(0, 80) || null;
  if (!Number.isInteger(baseVersion) || baseVersion < 0) return Response.json({ ok: false, error: 'x-base-version is required' }, { status: 400 });

  const raw = Buffer.from(await request.arrayBuffer());
  if (raw.length === 0 || raw.length > DRAFT_MAX_BYTES) return Response.json({ ok: false, error: 'Invalid draft size' }, { status: 413 });
  const gzipped = request.headers.get('x-body-encoding') === 'gzip';
  let gzipBytes: Buffer;
  try {
    const text = (gzipped ? gunzipLimited(raw) : raw).toString('utf8');
    const parsed = JSON.parse(text) as { sheetOrder?: unknown; sheets?: unknown };
    if (!Array.isArray(parsed.sheetOrder) || !parsed.sheets || typeof parsed.sheets !== 'object') throw new Error('not a snapshot');
    gzipBytes = gzipped ? raw : gzipSync(raw);
  } catch {
    return Response.json({ ok: false, error: 'Invalid snapshot' }, { status: 400 });
  }

  const meta = await saveDraft({ userId: guard.user.id, userName: guard.user.name, baseVersion, sessionId, gzipBytes });
  if (!meta) return Response.json({ ok: false, error: '下書きの保存先(Redis)に接続できません' }, { status: 503 });
  return Response.json({ ok: true, savedAt: meta.savedAt }, { headers: noStore });
}

// 自分の下書き。baseVersion が現在の版と同じなら復元でき、違えば他の人が先に保存している(stale)。
export async function GET(request: Request) {
  const guard = await guardWorkSlipBook(request);
  if (guard.response) return guard.response;
  if (!guard.user.id) return Response.json({ ok: true, draft: null }, { headers: noStore });

  const draft = await readDraft(guard.user.id);
  if (!draft) return Response.json({ ok: true, draft: null }, { headers: noStore });
  const current = (await getCurrentMeta())?.version ?? 0;
  const stale = draft.meta.baseVersion !== current;
  const info = { baseVersion: draft.meta.baseVersion, savedAt: draft.meta.savedAt, stale };
  // 本体(約1.4MB)は復元するときだけ(?full=1)返す
  if (new URL(request.url).searchParams.get('full') !== '1') return Response.json({ ok: true, draft: info }, { headers: noStore });
  const snapshot = normalizeSnapshotFormats(draft.snapshot as Parameters<typeof normalizeSnapshotFormats>[0]);
  return Response.json({ ok: true, draft: { ...info, snapshot } }, { headers: noStore });
}

export async function DELETE(request: Request) {
  const guard = await guardWorkSlipBook(request);
  if (guard.response) return guard.response;
  if (guard.user.id) await deleteDraft(guard.user.id);
  return Response.json({ ok: true }, { headers: noStore });
}
