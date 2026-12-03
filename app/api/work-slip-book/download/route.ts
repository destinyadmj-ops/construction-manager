import * as XLSX from 'xlsx';
import { gunzipLimited } from '@/server/gzip-body';
import { snapshotToSheetJs, type WorkSlipBookSnapshot } from '@/shared/work-slip-book-convert';
import { getCurrentMeta, readVersion } from '@/server/work-slip-book';
import { guardWorkSlipBook } from '@/server/work-slip-book-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function xlsxResponse(snapshot: WorkSlipBookSnapshot, fileName: string) {
  const buffer = XLSX.write(snapshotToSheetJs(snapshot), { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  return new Response(new Uint8Array(buffer), {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${fileName}"`,
      'Cache-Control': 'no-store',
    },
  });
}

// 画面で編集中の内容(保存できなかった下書き)を、別のブックとして Excel で受け取る。サーバーのブックは変更しない。
export async function POST(request: Request) {
  const guard = await guardWorkSlipBook(request);
  if (guard.response) return guard.response;
  const snapshot = await (async () => {
    const bytes = Buffer.from(await request.arrayBuffer());
    const text = request.headers.get('x-body-encoding') === 'gzip' ? gunzipLimited(bytes) : bytes;
    return JSON.parse(text.toString('utf8')) as Partial<WorkSlipBookSnapshot>;
  })().catch(() => null);
  if (!snapshot || !Array.isArray(snapshot.sheetOrder) || !snapshot.sheets || typeof snapshot.sheets !== 'object') {
    return Response.json({ ok: false, error: 'Invalid snapshot' }, { status: 400 });
  }
  return xlsxResponse(snapshot as WorkSlipBookSnapshot, 'work-slip-book-draft.xlsx');
}

export async function GET(request: Request) {
  const guard = await guardWorkSlipBook(request);
  if (guard.response) return guard.response;

  const meta = await getCurrentMeta();
  const snapshot = meta ? await readVersion(meta.version) : null;
  if (!meta || !snapshot) return Response.json({ ok: false, error: 'Not found' }, { status: 404 });

  return xlsxResponse(snapshot, `work-slip-book-v${meta.version}.xlsx`);
}
