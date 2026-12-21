import { Worker } from 'bullmq';
import { createRedisConnectionOrNull, RedisUnavailableError } from './connection';
import { QUEUE_NAMES, getSharedSyncQueue, getSharedSyncScheduleQueue } from './queues';
import { SharedSyncError, getSharedSyncSourceVersion, runSharedSync } from '@/server/shared-excel-sync';
import { recordSharedPollerTick } from '@/server/shared-sync-status';
import { markUploadSynced, readUploadSynced } from '@/server/shared-upload';
import { syncWorkSlipBookFromUpload } from '@/server/work-slip-book-sync';
import { UNCHANGED_RESYNC_MS } from '@/shared/shared-sync-health';
import { describeEditHold, editScopeOfSyncScope } from '@/shared/edit-session';
import { readEditHold } from '@/server/edit-session';
import { reapAndAutosave } from '@/server/edit-session-reap';
import { takeSharedSyncKick } from '@/server/shared-sync-kick';

export function startRemindersWorker() {
  const connection = createRedisConnectionOrNull();
  if (!connection) throw new RedisUnavailableError('REDIS_URL is not set');
  return new Worker(
    QUEUE_NAMES.reminders,
    async (job) => {
      // TODO: implement real reminders (push/email/in-app)
      // This is a smoke-test processor.
      return { ok: true, received: job.data };
    },
    { connection }
  );
}

type SharedSyncScope = 'schedule' | 'ledger' | 'all';

type SharedSyncJobData = {
  kind: 'NORMAL' | 'DAILY';
  targetTerm: number | null;
  sourceKey: string;
  // 未指定(旧ジョブ)は all として扱う
  scope?: SharedSyncScope;
};

// 週予定(作業表☆)と台帳・関係会社(作業伝票)の反映はどちらも5分おき。重い台帳反映が週予定を遅らせないよう、キューもロックも分ける。
const DEFAULT_SCHEDULE_SYNC_INTERVAL_MS = 5 * 60_000;
const DEFAULT_LEDGER_SYNC_INTERVAL_MS = 5 * 60_000;
const KICK_POLL_MS = 3_000;
const REAP_POLL_MS = 30_000;
const MIN_SHARED_SYNC_INTERVAL_MS = 60_000;

function readIntervalMs(envName: string, defaultMs: number) {
  const raw = Number(process.env[envName] ?? defaultMs);
  if (!Number.isFinite(raw) || raw < MIN_SHARED_SYNC_INTERVAL_MS) return defaultMs;
  return Math.floor(raw);
}

// 未設定時は本番(NODE_ENV=production)のみ有効。開発PCの worker が実DBへ書き込まないようにする。
export function isSharedSyncPollEnabled() {
  const raw = (process.env.SHARED_SYNC_POLL_ENABLED ?? '').trim().toLowerCase();
  if (raw === '1' || raw === 'true') return true;
  if (raw === '0' || raw === 'false') return false;
  return process.env.NODE_ENV === 'production';
}

function parseTargetTermByKind(kind: 'NORMAL' | 'DAILY'): number | null {
  const key = kind === 'NORMAL' ? 'SHARED_SYNC_TARGET_TERM_NORMAL' : 'SHARED_SYNC_TARGET_TERM_DAILY';
  const raw = Number(process.env[key] ?? '');
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : null;
}

function createSharedSyncWorker(queueName: string) {
  const connection = createRedisConnectionOrNull();
  if (!connection) throw new RedisUnavailableError('REDIS_URL is not set');

  return new Worker(
    queueName,
    async (job) => {
      const data = (job.data ?? {}) as Partial<SharedSyncJobData>;
      const kind = data.kind === 'DAILY' ? 'DAILY' : 'NORMAL';
      const scope: SharedSyncScope = data.scope === 'schedule' || data.scope === 'ledger' ? data.scope : 'all';
      const targetTerm = Number.isFinite(data.targetTerm) ? Number(data.targetTerm) : null;
      const sourceKey = typeof data.sourceKey === 'string' ? data.sourceKey : null;
      const startedAt = Date.now();
      try {
        const result = await runSharedSync({ kind, targetTerm, scope });
        // 会社PCから受信した原本を同期した記録(変化がない間は次回以降の同期を省く)。現場の自動作成が連続2回確認待ちの間は記録しない(次の周期で確認する)。
        const pendingConfirm = (result.counts.createPending ?? 0) > 0;
        if (!pendingConfirm) {
          if (scope === 'schedule' && sourceKey?.includes('|upload:')) await markUploadSynced(scope, kind, sourceKey);
          if (scope === 'ledger' && sourceKey?.includes('|book:v')) await markUploadSynced(scope, kind, sourceKey);
        }
        console.log(
          `[worker][shared-sync] success: scope=${scope} kind=${kind} durationMs=${Date.now() - startedAt} counts=${JSON.stringify(result.counts)}${result.warnings.length > 0 ? ` warnings=${JSON.stringify(result.warnings.slice(0, 3))}` : ''}`
        );
        return { ok: true, scope, kind, sourceKey, counts: result.counts };
      } catch (error) {
        if (error instanceof SharedSyncError && error.code === 'BUSY') {
          // 別の同期(手動同期など)が実行中。次の周期で再実行されるが、見落とさないよう warn で残す。
          console.warn(`[worker][shared-sync] skipped (busy): scope=${scope} kind=${kind} reason=${error.message}`);
          return { ok: true, skipped: true, scope, kind, sourceKey };
        }
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[worker][shared-sync] failed: scope=${scope} kind=${kind} durationMs=${Date.now() - startedAt} error=${message}`);
        throw error;
      }
    },
    { connection }
  );
}

// 台帳・関係会社の反映キュー(30分おき・手動同期の従来キュー)
export function startSharedSyncWorker() {
  return createSharedSyncWorker(QUEUE_NAMES.sharedSync);
}

// 週予定の同期キュー(5分おき)。台帳側の長い処理に待たされないよう別キューにする。
export function startSharedSyncScheduleWorker() {
  return createSharedSyncWorker(QUEUE_NAMES.sharedSyncSchedule);
}

// 会社PCから受信した作業伝票をブックへ反映する(失敗しても台帳反映の周期は止めない)
async function syncBookFromUploadSafely() {
  const startedAt = Date.now();
  try {
    const result = await syncWorkSlipBookFromUpload();
    if (result.status === 'done') {
      console.log(`[worker][book-sync] durationMs=${Date.now() - startedAt} synced=${result.synced.length} unchanged=${result.unchanged.length} repaired=${result.repaired.length} skippedEdited=${result.skippedEdited.length}${result.warnings.length > 0 ? ` warnings=${JSON.stringify(result.warnings)}` : ''}`);
    } else if (result.status === 'no-book' || result.status === 'conflict') {
      console.warn(`[worker][book-sync] skipped: ${result.status}`);
    }
  } catch (error) {
    console.error(`[worker][book-sync] failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function startScopePoller(scope: Exclude<SharedSyncScope, 'all'>, queue: ReturnType<typeof getSharedSyncQueue>, intervalMs: number) {
  const kinds: Array<'NORMAL' | 'DAILY'> = ['NORMAL', 'DAILY'];
  let polling = false;

  console.log(`[worker][shared-sync] poller started: scope=${scope} intervalMs=${intervalMs} (sync on start + every interval, regardless of file mtime)`);

  // mtime に関わらず毎回同期する(再実行は冪等)。起動前の更新や過去の失敗後でも必ず追従させるため。
  const tick = async (reason: 'start' | 'interval' | 'kick') => {
    if (polling) return;
    polling = true;
    try {
      // 人が編集中の間はこの系統の同期(ブックへの取込を含む)を一時停止する。受信は保存済みなので、編集終了後にすぐ追従する。
      const hold = await readEditHold(editScopeOfSyncScope(scope));
      if (hold && hold.count > 0) {
        const text = describeEditHold(hold, Date.now()).text;
        console.log(`[worker][shared-sync] hold: scope=${scope} reason=${reason} editors=${hold.count}`);
        for (const kind of kinds) await recordSharedPollerTick(scope, kind, { reason: 'edit-hold', message: text ?? undefined });
        return;
      }
      if (scope === 'ledger') await syncBookFromUploadSafely();
      for (const kind of kinds) {
        const targetTerm = parseTargetTermByKind(kind);
        try {
          const version = await getSharedSyncSourceVersion({ kind, targetTerm, scope });
          if (!version.hasSources || !version.key) {
            const detail = version.accessError ?? `workTable=${version.workTableFileName ?? '-'} workSlip=${version.workSlipFileName ?? '-'}`;
            console.warn(`[worker][shared-sync] skip: scope=${scope} kind=${kind} sources not found dir=${version.sharedDir} ${detail}`);
            await recordSharedPollerTick(scope, kind, {
              reason: 'no-sources',
              message: version.accessError ?? (scope === 'schedule' ? '作業表☆がありません(会社PCからの送信を受信していません)' : '作業伝票ブックも共有フォルダの作業伝票もありません'),
            });
            continue;
          }

          // 会社PCから受信した原本に変化がない間は同期を省く(念のため一定時間ごとには再同期する)
          if ((scope === 'schedule' && version.workTableSource === 'upload') || (scope === 'ledger' && version.key.includes('|book:v'))) {
            const synced = await readUploadSynced(scope, kind);
            if (synced && synced.key === version.key && Date.now() - new Date(synced.at).getTime() < UNCHANGED_RESYNC_MS) {
              await recordSharedPollerTick(scope, kind, { reason: 'unchanged' });
              continue;
            }
          }

          const pending = await queue.getJobs(['waiting', 'active', 'delayed'], 0, 50);
          if (pending.some((job) => (job.data as Partial<SharedSyncJobData> | undefined)?.kind === kind)) {
            console.log(`[worker][shared-sync] skip enqueue: scope=${scope} kind=${kind} previous job still pending`);
            await recordSharedPollerTick(scope, kind, { reason: 'previous-pending' });
            continue;
          }

          await queue.add(
            'shared-sync',
            { kind, targetTerm, sourceKey: version.key, scope } satisfies SharedSyncJobData,
            {
              jobId: `shared-sync-${scope}-${kind}-${Date.now()}`,
              removeOnComplete: 20,
              removeOnFail: 50,
            }
          );
          console.log(`[worker][shared-sync] enqueued: scope=${scope} kind=${kind} reason=${reason} key=${version.key}`);
          await recordSharedPollerTick(scope, kind, { reason: 'enqueued' });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          console.error(`[worker][shared-sync] tick failed: scope=${scope} kind=${kind} reason=${reason} error=${message}`);
          await recordSharedPollerTick(scope, kind, { reason: 'error', message });
        }
      }
    } finally {
      polling = false;
    }
  };

  void tick('start');
  const timer = setInterval(() => {
    void tick('interval');
  }, intervalMs);

  return { stop: () => clearInterval(timer), kick: () => tick('kick') };
}

export function startSharedSyncPoller() {
  const schedule = startScopePoller(
    'schedule',
    getSharedSyncScheduleQueue(),
    readIntervalMs('SHARED_SYNC_SCHEDULE_INTERVAL_MS', DEFAULT_SCHEDULE_SYNC_INTERVAL_MS)
  );
  const ledger = startScopePoller(
    'ledger',
    getSharedSyncQueue(),
    readIntervalMs('SHARED_SYNC_POLL_INTERVAL_MS', DEFAULT_LEDGER_SYNC_INTERVAL_MS)
  );

  // 受信直後・編集終了直後の「今すぐ同期」要求(Redisのキック)を数秒おきに拾い、周期を待たずに実行する。
  const kickRedis = createRedisConnectionOrNull();
  const kickTimer = setInterval(() => {
    if (!kickRedis) return;
    void (async () => {
      try {
        if (await takeSharedSyncKick(kickRedis, 'schedule')) await schedule.kick();
        if (await takeSharedSyncKick(kickRedis, 'ledger')) await ledger.kick();
      } catch (error) {
        console.warn(`[worker][shared-sync] kick failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    })();
  }, KICK_POLL_MS);

  // タブを閉じた・通信が切れた編集セッションを回収し、下書きがあれば自動保存する。
  const reapTimer = setInterval(() => {
    void (async () => {
      try {
        await reapAndAutosave('book');
        await reapAndAutosave('schedule');
      } catch (error) {
        console.warn(`[worker][edit-session] reap failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    })();
  }, REAP_POLL_MS);

  return () => {
    schedule.stop();
    ledger.stop();
    clearInterval(kickTimer);
    clearInterval(reapTimer);
    kickRedis?.disconnect();
  };
}
