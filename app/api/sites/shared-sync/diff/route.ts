import { requireScheduleEditor } from '@/server/auth/schedule-edit';
import { createSharedSyncDiffReport } from '@/server/shared-sync-diff';
import { z } from 'zod';

export const runtime = 'nodejs';

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const QuerySchema = z.object({
  kind: z.enum(['normal', 'daily']).optional(),
  from: ymd.optional(),
  to: ymd.optional(),
});

// 原本(作業表☆)とアプリの週予定の差分レポート。読み取り専用(DB は変更しない)。
export async function GET(request: Request) {
  const authError = await requireScheduleEditor(request);
  if (authError) return authError;

  const url = new URL(request.url);
  const query = QuerySchema.safeParse(Object.fromEntries(url.searchParams.entries()));
  if (!query.success) return Response.json({ ok: false, error: 'Invalid query', issues: query.error.issues }, { status: 400 });

  try {
    const report = await createSharedSyncDiffReport({
      kind: query.data.kind === 'daily' ? 'DAILY' : 'NORMAL',
      from: query.data.from ?? null,
      to: query.data.to ?? null,
    });
    return Response.json({ ok: true, ...report }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : '差分レポートの作成に失敗しました';
    return Response.json({ ok: false, error: message }, { status: 500 });
  }
}
