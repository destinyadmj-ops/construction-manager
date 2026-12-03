// 編集セッション(編集中は該当 scope の同期を止める)の定数と純粋関数。web / worker / ブラウザ共通。
export const EDIT_SCOPES = ['schedule', 'book'] as const;
export type EditScope = (typeof EDIT_SCOPES)[number];

// ハートビートは30秒ごと。90秒途切れたら(PC停止・通信断)編集中として数えず、下書きから自動保存する。
export const EDIT_HEARTBEAT_MS = 30_000;
export const EDIT_SESSION_TTL_MS = 90_000;
// 操作が無いまま続いたら自動保存して編集を終了する。
export const EDIT_IDLE_AUTOSAVE_MS = 30 * 60_000;
// 下書き(サーバーへの一時保存)は、変更が止まって数秒後にまとめて送る。連続編集中でも最長この間隔で送る。変更があるときだけ送る。
export const DRAFT_DEBOUNCE_MS = 3_000;
export const DRAFT_MAX_WAIT_MS = 12_000;
// タブを閉じる直前の keepalive 送信は、ブラウザの上限(約64KB)に収まるときだけ試す。
export const DRAFT_KEEPALIVE_MAX_BYTES = 60_000;
// 同期の一時停止がこれを超えたら警告する。
export const EDIT_HOLD_WARN_MS = 2 * 60 * 60_000;

export function isEditScope(value: unknown): value is EditScope {
  return typeof value === 'string' && (EDIT_SCOPES as readonly string[]).includes(value);
}

// 編集 scope と、その編集中に止める同期 scope の対応。週予定の編集は週予定の同期だけ、作業伝票ブックの編集は台帳側の同期だけを止める。
export function syncScopeOfEditScope(scope: EditScope): 'schedule' | 'ledger' {
  return scope === 'schedule' ? 'schedule' : 'ledger';
}

export function editScopeOfSyncScope(scope: 'schedule' | 'ledger'): EditScope {
  return scope === 'schedule' ? 'schedule' : 'book';
}

export type EditHold = { count: number; since: string | null };

export function describeEditHold(hold: EditHold | null, nowMs: number): { active: boolean; warn: boolean; text: string | null } {
  if (!hold || hold.count <= 0) return { active: false, warn: false, text: null };
  const sinceMs = hold.since ? new Date(hold.since).getTime() : Number.NaN;
  const warn = !Number.isNaN(sinceMs) && nowMs - sinceMs > EDIT_HOLD_WARN_MS;
  const base = `編集中のため、同期を一時停止中(${hold.count}人)`;
  return { active: true, warn, text: warn ? `${base} / 停止が ${Math.floor((nowMs - sinceMs) / 3_600_000)} 時間を超えています。編集を終了してください` : base };
}
