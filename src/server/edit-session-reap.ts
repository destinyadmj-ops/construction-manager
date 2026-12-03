import { countEditSessions, endEditSession, reapExpiredEditSessions } from '@/server/edit-session';
import { kickSharedSync } from '@/server/shared-sync-kick';
import { autosaveForSession } from '@/server/work-slip-book-draft';
import { reflectBookToLedgerInBackground } from '@/server/work-slip-book-reflect';
import { syncScopeOfEditScope, type EditScope } from '@/shared/edit-session';

// 編集セッションを終わらせる。autosave なら(作業伝票ブックのみ)最後の下書きから自動保存する。終わって 0 人になったら保留中の同期をすぐ動かす。
export async function endAndAutosave(scope: EditScope, sessionId: string, autosave: boolean): Promise<{ count: number; autosaved: string | null }> {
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
  return { count, autosaved };
}

// 期限切れ(ハートビート切れ)のセッションを回収し、作業伝票ブックなら最後の下書きから自動保存する。回収した件数を返す。
// 回収の結果、編集中が0人になったら、保留していた同期をすぐ動かす。
export async function reapAndAutosave(scope: EditScope): Promise<number> {
  const reaped = await reapExpiredEditSessions(scope);
  for (const session of reaped) {
    if (scope !== 'book') continue;
    try {
      const result = await autosaveForSession(session);
      console.log(`[edit-session] expired session autosave: scope=${scope} user=${session.userId ?? '-'} result=${result.status}`);
      if (result.status === 'saved') reflectBookToLedgerInBackground();
    } catch (error) {
      console.error(`[edit-session] autosave failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (reaped.length > 0 && (await countEditSessions(scope)) === 0) await kickSharedSync(syncScopeOfEditScope(scope), 'edit-ended');
  return reaped.length;
}
