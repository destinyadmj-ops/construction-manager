import { getUploadedFile, markUploadSynced, readUploadSynced } from '@/server/shared-upload';
import {
  getCurrentMeta,
  readSyncBaseline,
  readVersion,
  saveVersion,
  snapshotFromExcelFile,
  WorkSlipBookConflictError,
  writeSyncBaseline,
} from '@/server/work-slip-book';
import { hashAllTabs, planBookTabSync } from '@/shared/work-slip-book-sync';

// 取込ロジックを変えた配備後に、同じ原本をもう1度処理させるために上げる。
const BOOK_SYNC_LOGIC_VERSION = 3;

export type BookSyncResult =
  | { status: 'no-upload' | 'no-book' | 'unchanged' | 'conflict' }
  | { status: 'done'; synced: string[]; unchanged: string[]; skippedEdited: string[]; repaired: string[]; warnings: string[] };

// 会社PCから受信した作業伝票の「台帳（工藤用）」以降のタブを、アプリ内ブックへ反映する。アプリ側で編集されたタブは上書きしない。
export async function syncWorkSlipBookFromUpload(): Promise<BookSyncResult> {
  const file = await getUploadedFile('slip');
  if (!file) return { status: 'no-upload' };

  const key = `upload:${file.sha256}:v${BOOK_SYNC_LOGIC_VERSION}`;
  if ((await readUploadSynced('slip', 'book'))?.key === key) return { status: 'unchanged' };

  const meta = await getCurrentMeta();
  const current = meta ? await readVersion(meta.version) : null;
  if (!meta || !current) return { status: 'no-book' };

  // 基準が未記録でも、最後の保存が取込(編集なし)なら現在のブックを基準にできる
  let baseline = await readSyncBaseline();
  if (!baseline && (meta.source === 'import' || meta.source === 'upload')) baseline = hashAllTabs(current);

  const plan = planBookTabSync({ current, imported: snapshotFromExcelFile(file.filePath), baseline });
  if (plan.snapshot) {
    try {
      await saveVersion({
        snapshot: plan.snapshot,
        baseVersion: meta.version,
        user: { id: null, name: '共有同期(会社PC)' },
        source: 'import',
        sourceFileName: file.fileName,
      });
    } catch (error) {
      if (error instanceof WorkSlipBookConflictError) return { status: 'conflict' };
      throw error;
    }
  }
  await writeSyncBaseline(plan.baseline);
  await markUploadSynced('slip', 'book', key);
  return { status: 'done', synced: plan.synced, unchanged: plan.unchanged, skippedEdited: plan.skippedEdited, repaired: plan.repaired, warnings: plan.warnings };
}
