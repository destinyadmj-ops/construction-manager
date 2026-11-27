import { prisma } from '@/server/db/prisma';
import { listVisibleScheduleUsers } from '@/server/schedule-user-order';
import { loadSharedWorkTableForReport, normalizeKey, normalizeUserKey, toYmdLocal } from '@/server/shared-excel-sync';
import { hasSyncOriginMeta, isAppEditedSyncMeta } from '@/shared/shared-sync-protection';
import { classifySiteName, type SiteNameClass } from '@/shared/site-name-class';
import { readAutoCreateLog, isSiteAutoCreateEnabled, siteAutoCreateKey, type AutoCreateLogEntry } from '@/server/site-auto-create';

// 原本(作業表☆)とアプリの週予定の差分レポート(読み取り専用)。DB は一切変更しない。

export type DiffColor = 'default' | 'red';
export type DiffOrigin = 'sync' | 'sync-edited' | 'unmarked';

export type DiffAppItem = {
  id: string;
  summary: string;
  color: DiffColor;
  origin: DiffOrigin;
  /** 同期の印が無い予定は「旧同期の残り」か「手入力」かを区別できない */
  hint: string | null;
  userVisible: boolean;
};

export type DiffOriginalItem = { name: string; color: DiffColor };

export type DiffCell = {
  userName: string;
  day: string;
  original: DiffOriginalItem[];
  app: DiffAppItem[];
  /** 原本にあり、アプリに無い */
  missing: DiffOriginalItem[];
  /** アプリにあり、原本に無い */
  extra: DiffAppItem[];
  /** 同じ位置の同期済み予定で、原本と内容(文言・色)が違う */
  differs: Array<{ original: DiffOriginalItem; app: DiffAppItem }>;
};

export type DiffUserIssueReason = 'no-user' | 'hidden' | 'beyond-limit';

export type DiffUserIssue = { name: string; reason: DiffUserIssueReason; originalEntryCount: number };

export type SiteNameReviewItem = { name: string; count: number; kind: SiteNameClass; reason: string };

export type SharedSyncDiffReport = {
  source: { fileName: string; mtimeMs: number; kind: 'upload' | 'folder' } | null;
  range: { from: string; to: string } | null;
  counts: { cells: number; missing: number; extra: number; differs: number; extraSync: number; extraSyncEdited: number; extraUnmarked: number };
  userIssues: DiffUserIssue[];
  cells: DiffCell[];
  /** 現場台帳に無い原本の名前(自動作成の候補・要確認・現場ではない語)。作成はしない表示のみ */
  siteNames: { autoCreateEnabled: boolean; certain: SiteNameReviewItem[]; uncertain: SiteNameReviewItem[]; nonSite: SiteNameReviewItem[] };
  autoCreated: AutoCreateLogEntry[];
};

export type DiffInputRow = { dayYmd: string; entries: Array<{ siteName: string; color: DiffColor }>; assignees: Array<{ name: string }> };
export type DiffInputUser = { id: string; name: string | null; showInSchedule: boolean };
export type DiffInputEntry = { id: string; userId: string; startAt: Date; summary: string | null; accountingMeta: unknown };

function readLabelColor(meta: unknown): DiffColor {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return 'default';
  return (meta as Record<string, unknown>).labelColor === 'red' ? 'red' : 'default';
}

function isUnbalancedFragment(summary: string): boolean {
  const open = (summary.match(/[(（]/g) ?? []).length;
  const close = (summary.match(/[)）]/g) ?? []).length;
  return open !== close;
}

function itemKey(name: string, color: DiffColor): string {
  return `${normalizeKey(name)}|${color}`;
}

// 純粋関数: 原本の行・ユーザー・アプリの予定から、セル(人×日)ごとの差分を出す。
export function buildSharedSyncDiff(input: {
  rows: DiffInputRow[];
  users: DiffInputUser[];
  visibleUserIds: ReadonlySet<string>;
  entries: DiffInputEntry[];
  range: { from: string; to: string };
}): Pick<SharedSyncDiffReport, 'counts' | 'userIssues' | 'cells'> {
  const { range } = input;
  const inRange = (day: string) => day >= range.from && day <= range.to;

  const userKeyById = new Map<string, string>();
  const usersByKey = new Map<string, DiffInputUser[]>();
  for (const user of input.users) {
    const key = normalizeUserKey(user.name);
    if (!key) continue;
    userKeyById.set(user.id, key);
    const list = usersByKey.get(key) ?? [];
    list.push(user);
    usersByKey.set(key, list);
  }

  // 原本: 人(名前キー)×日 → 項目
  const originalByCell = new Map<string, { userName: string; day: string; items: DiffOriginalItem[] }>();
  const originalCountByUser = new Map<string, { name: string; count: number }>();
  for (const row of input.rows) {
    if (!inRange(row.dayYmd)) continue;
    for (const assignee of row.assignees) {
      const userKey = normalizeUserKey(assignee.name);
      if (!userKey) continue;
      const cellKey = `${userKey}|${row.dayYmd}`;
      const cell = originalByCell.get(cellKey) ?? { userName: assignee.name, day: row.dayYmd, items: [] };
      for (const entry of row.entries) {
        if (cell.items.some((item) => itemKey(item.name, item.color) === itemKey(entry.siteName, entry.color))) continue;
        cell.items.push({ name: entry.siteName, color: entry.color });
      }
      originalByCell.set(cellKey, cell);
      const total = originalCountByUser.get(userKey) ?? { name: assignee.name, count: 0 };
      total.count += row.entries.length;
      originalCountByUser.set(userKey, total);
    }
  }

  // アプリ: 人(名前キー)×日 → 予定(重複ユーザーや非表示ユーザーの予定も含めて名前で束ねる)
  const appByCell = new Map<string, DiffAppItem[]>();
  for (const entry of input.entries) {
    const userKey = userKeyById.get(entry.userId);
    if (!userKey) continue;
    const day = toYmdLocal(entry.startAt);
    if (!inRange(day)) continue;
    const summary = (entry.summary ?? '').trim();
    if (!summary) continue;
    const marked = hasSyncOriginMeta(entry.accountingMeta);
    const origin: DiffOrigin = marked ? (isAppEditedSyncMeta(entry.accountingMeta) ? 'sync-edited' : 'sync') : 'unmarked';
    const hint = isUnbalancedFragment(summary) ? '括弧が閉じていない(旧ロジックの分割断片の疑い)' : null;
    const list = appByCell.get(`${userKey}|${day}`) ?? [];
    list.push({
      id: entry.id,
      summary,
      color: readLabelColor(entry.accountingMeta),
      origin,
      hint,
      userVisible: input.visibleUserIds.has(entry.userId),
    });
    appByCell.set(`${userKey}|${day}`, list);
  }

  const cells: DiffCell[] = [];
  const counts = { cells: 0, missing: 0, extra: 0, differs: 0, extraSync: 0, extraSyncEdited: 0, extraUnmarked: 0 };
  const cellKeys = new Set<string>([...originalByCell.keys(), ...appByCell.keys()]);
  for (const cellKey of Array.from(cellKeys).sort()) {
    const original = originalByCell.get(cellKey);
    const app = appByCell.get(cellKey) ?? [];
    const originalItems = original?.items ?? [];
    const userKey = cellKey.slice(0, cellKey.indexOf('|'));
    const day = cellKey.slice(cellKey.indexOf('|') + 1);

    const usedApp = new Set<string>();
    const unmatchedOriginal: DiffOriginalItem[] = [];
    for (const item of originalItems) {
      const hit = app.find((candidate) => !usedApp.has(candidate.id) && itemKey(candidate.summary, candidate.color) === itemKey(item.name, item.color));
      if (hit) usedApp.add(hit.id);
      else unmatchedOriginal.push(item);
    }
    const unmatchedApp = app.filter((candidate) => !usedApp.has(candidate.id));

    // 文言違い: 同期済みの予定が残っていて、原本にも対応しそうな未対応の項目がある場合は「内容が違う」として組にする
    const differs: DiffCell['differs'] = [];
    const missing: DiffOriginalItem[] = [];
    const pairableApp = unmatchedApp.filter((candidate) => candidate.origin !== 'unmarked');
    for (const item of unmatchedOriginal) {
      const pair = pairableApp.find((candidate) => !differs.some((d) => d.app.id === candidate.id));
      if (pair) differs.push({ original: item, app: pair });
      else missing.push(item);
    }
    const pairedAppIds = new Set(differs.map((d) => d.app.id));
    const extra = unmatchedApp.filter((candidate) => !pairedAppIds.has(candidate.id));

    // 原本の名前の一部だけが残った断片は、分かるようヒントを付ける
    for (const candidate of extra) {
      if (candidate.hint) continue;
      if (originalItems.some((item) => normalizeKey(item.name).includes(normalizeKey(candidate.summary)) && normalizeKey(item.name) !== normalizeKey(candidate.summary))) {
        candidate.hint = '原本の現場名の一部だけが残っている(断片の疑い)';
      }
    }

    if (missing.length === 0 && extra.length === 0 && differs.length === 0) continue;
    const userName = original?.userName ?? (usersByKey.get(userKey)?.[0]?.name ?? userKey);
    cells.push({ userName, day, original: originalItems, app, missing, extra, differs });
    counts.cells += 1;
    counts.missing += missing.length;
    counts.differs += differs.length;
    counts.extra += extra.length;
    for (const candidate of extra) {
      if (candidate.origin === 'sync') counts.extraSync += 1;
      else if (candidate.origin === 'sync-edited') counts.extraSyncEdited += 1;
      else counts.extraUnmarked += 1;
    }
  }

  // 原本に載っている人がアプリの週予定に出ない理由
  const userIssues: DiffUserIssue[] = [];
  for (const [userKey, total] of originalCountByUser) {
    const candidates = usersByKey.get(userKey) ?? [];
    if (candidates.length === 0) {
      userIssues.push({ name: total.name, reason: 'no-user', originalEntryCount: total.count });
    } else if (!candidates.some((user) => user.showInSchedule)) {
      userIssues.push({ name: total.name, reason: 'hidden', originalEntryCount: total.count });
    } else if (!candidates.some((user) => input.visibleUserIds.has(user.id))) {
      userIssues.push({ name: total.name, reason: 'beyond-limit', originalEntryCount: total.count });
    }
  }

  return { counts, userIssues, cells };
}

// 現場台帳に無い原本の名前を、「確実」「要確認」「現場ではない語」に分けて出現数つきで一覧にする(純粋関数)。
export function buildSiteNameReview(input: { rows: DiffInputRow[]; existingSiteNames: Iterable<string> }): SharedSyncDiffReport['siteNames'] {
  const existing = new Set(Array.from(input.existingSiteNames, (name) => siteAutoCreateKey(name)));
  const counts = new Map<string, { name: string; count: number }>();
  for (const row of input.rows) {
    for (const entry of row.entries) {
      const key = siteAutoCreateKey(entry.siteName);
      if (!key || existing.has(key)) continue;
      const hit = counts.get(key) ?? { name: entry.siteName, count: 0 };
      hit.count += row.assignees.length;
      counts.set(key, hit);
    }
  }
  const result: SharedSyncDiffReport['siteNames'] = { autoCreateEnabled: isSiteAutoCreateEnabled(), certain: [], uncertain: [], nonSite: [] };
  for (const { name, count } of counts.values()) {
    const cls = classifySiteName(name);
    const item: SiteNameReviewItem = { name, count, kind: cls.kind, reason: cls.reason };
    (cls.kind === 'certain' ? result.certain : cls.kind === 'uncertain' ? result.uncertain : result.nonSite).push(item);
  }
  for (const list of [result.certain, result.uncertain, result.nonSite]) list.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ja'));
  return result;
}

function addDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export async function createSharedSyncDiffReport(input: {
  kind: 'NORMAL' | 'DAILY';
  from?: string | null;
  to?: string | null;
}): Promise<SharedSyncDiffReport> {
  const loaded = await loadSharedWorkTableForReport();
  if (!loaded) {
    return {
      source: null,
      range: null,
      counts: { cells: 0, missing: 0, extra: 0, differs: 0, extraSync: 0, extraSyncEdited: 0, extraUnmarked: 0 },
      userIssues: [],
      cells: [],
      siteNames: { autoCreateEnabled: isSiteAutoCreateEnabled(), certain: [], uncertain: [], nonSite: [] },
      autoCreated: [],
    };
  }
  const covered = loaded.extraction.coveredRange;
  const today = toYmdLocal(new Date());
  const from = input.from ?? addDays(today, -14);
  const to = input.to ?? covered?.maxDay ?? addDays(today, 60);
  const range = { from, to };

  const [users, visible] = await Promise.all([
    prisma.user.findMany({ where: { kind: input.kind }, select: { id: true, name: true, showInSchedule: true } }),
    listVisibleScheduleUsers(input.kind),
  ]);
  const entries = await prisma.workEntry.findMany({
    where: {
      kind: input.kind,
      startAt: { gte: new Date(`${addDays(from, -1)}T00:00:00.000Z`), lt: new Date(`${addDays(to, 2)}T00:00:00.000Z`) },
    },
    select: { id: true, userId: true, startAt: true, summary: true, accountingMeta: true },
    orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
  });

  const diff = buildSharedSyncDiff({
    rows: loaded.extraction.rows,
    users,
    visibleUserIds: new Set(visible.map((user) => user.id)),
    entries,
    range,
  });
  const [existingSites, autoCreated] = await Promise.all([
    prisma.site.findMany({ where: { kind: input.kind }, select: { name: true } }),
    readAutoCreateLog(input.kind),
  ]);
  const siteNames = buildSiteNameReview({ rows: loaded.extraction.rows, existingSiteNames: existingSites.map((site) => site.name) });
  return { source: { fileName: loaded.fileName, mtimeMs: loaded.mtimeMs, kind: loaded.source }, range, ...diff, siteNames, autoCreated: autoCreated.slice(-100) };
}
