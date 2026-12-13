import { cookies } from 'next/headers';
import { z } from 'zod';
import { requireScheduleEditor } from '@/server/auth/schedule-edit';
import { prisma } from '@/server/db/prisma';
import { listMergeCandidates, mergeSites, readMergeLog, setGroupExcluded, SiteMergeError, undoMerge, type MergeActor } from '@/server/site-merge';

export const runtime = 'nodejs';

const QuerySchema = z.object({ kind: z.enum(['normal', 'daily']).default('normal') });
const BodySchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('merge'),
    kind: z.enum(['NORMAL', 'DAILY']),
    representativeId: z.string().min(1),
    mergeIds: z.array(z.string().min(1)).min(1).max(50),
  }),
  z.object({ action: z.literal('undo'), logId: z.string().min(1) }),
  z.object({ action: z.literal('exclude'), key: z.string().min(1).max(500), excluded: z.boolean() }),
]);

async function currentActor(): Promise<MergeActor> {
  const jar = await cookies();
  const userId = (jar.get('masterHub.uid')?.value ?? '').trim();
  if (!userId) return { userId: null, name: null };
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, name: true } });
  return { userId: user?.id ?? null, name: user?.name ?? null };
}

// 現場の統合候補(読み取り専用)と取り消し用の履歴。
export async function GET(request: Request) {
  const authError = await requireScheduleEditor(request);
  if (authError) return authError;
  const query = QuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams.entries()));
  if (!query.success) return Response.json({ ok: false, error: 'Invalid query' }, { status: 400 });
  const kind = query.data.kind === 'daily' ? 'DAILY' : 'NORMAL';
  try {
    const { groups, excluded } = await listMergeCandidates(kind);
    const log = (await readMergeLog())
      .filter((entry) => entry.kind === kind)
      .slice(-30)
      .reverse()
      .map((entry) => ({
        id: entry.id,
        at: entry.at,
        byName: entry.byName,
        representativeId: entry.representativeId,
        representativeName: entry.representativeName,
        mergedNames: entry.sources.map((source) => source.site.name),
        moved: entry.sources.reduce((sum, source) => sum + source.workEntryIds.length + source.timeClockIds.length + source.documentIds.length + source.outlookLogIds.length, 0),
        undoneAt: entry.undoneAt ?? null,
      }));
    return Response.json({ ok: true, kind, groups, excluded, log }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof Error ? error.message : '候補の取得に失敗しました' }, { status: 500 });
  }
}

// 実行(merge)・取り消し(undo)・「統合しない」(exclude)。いずれも人が画面で承認したときだけ呼ばれる。
export async function POST(request: Request) {
  const authError = await requireScheduleEditor(request);
  if (authError) return authError;
  const body = BodySchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return Response.json({ ok: false, error: 'Invalid body' }, { status: 400 });

  try {
    const actor = await currentActor();
    if (body.data.action === 'merge') {
      const result = await mergeSites({ kind: body.data.kind, representativeId: body.data.representativeId, mergeIds: body.data.mergeIds, actor });
      return Response.json({ ok: true, ...result });
    }
    if (body.data.action === 'undo') {
      const result = await undoMerge({ logId: body.data.logId, actor });
      return Response.json({ ok: true, ...result });
    }
    await setGroupExcluded(body.data.key, body.data.excluded);
    return Response.json({ ok: true });
  } catch (error) {
    if (error instanceof SiteMergeError) {
      const status = error.code === 'busy' ? 409 : error.code === 'not-found' ? 404 : error.code === 'conflict' ? 409 : 400;
      return Response.json({ ok: false, error: error.message, code: error.code }, { status });
    }
    return Response.json({ ok: false, error: error instanceof Error ? error.message : '処理に失敗しました' }, { status: 500 });
  }
}
