import { createHash } from 'node:crypto';
import { mergeImportedValues, type WorkSlipBookSnapshot } from './work-slip-book-convert';

// 会社PCの作業伝票から、アプリ内ブックの「台帳（工藤用）」タブ以降(右側すべて)を定時同期するための純粋関数群。
// アプリ側で編集されたタブは上書きしない(最後の取込時点の内容ハッシュと現在が違えば編集済み)。
export const BOOK_SYNC_START_TAB = '台帳（工藤用）';

type RawCell = { v?: unknown; f?: unknown; p?: { body?: { dataStream?: unknown } } };
type RawSheet = { name?: string; cellData?: Record<string, Record<string, RawCell>> };

function normalizeTabName(name: string): string {
  return name.normalize('NFKC').replace(/\s+/g, '');
}

function sheetsOf(snapshot: WorkSlipBookSnapshot): Array<{ id: string; name: string; sheet: RawSheet }> {
  const out: Array<{ id: string; name: string; sheet: RawSheet }> = [];
  for (const id of snapshot.sheetOrder) {
    const sheet = snapshot.sheets[id] as RawSheet | undefined;
    if (sheet && typeof sheet.name === 'string') out.push({ id, name: sheet.name, sheet });
  }
  return out;
}

// 開始タブから右側(タブ順の後ろ)すべて。開始タブが無ければ null。
export function selectSyncTabNames(sheetNames: string[], startTab: string = BOOK_SYNC_START_TAB): string[] | null {
  const want = normalizeTabName(startTab);
  const index = sheetNames.findIndex((name) => normalizeTabName(name) === want);
  return index < 0 ? null : sheetNames.slice(index);
}

function cellKey(cell: RawCell): string | null {
  const stream = cell.p?.body?.dataStream;
  const text = cell.v != null && cell.v !== '' ? String(cell.v) : typeof stream === 'string' ? stream.replace(/\r\n$/, '').replace(/\r/g, '\n') : '';
  const formula = typeof cell.f === 'string' ? cell.f : '';
  return text === '' && formula === '' ? null : `${text}\u0000${formula}`;
}

// セルの内容(値・数式)だけのハッシュ。書式や型の保存形式の違いでは変わらない。
export function tabContentHash(sheet: unknown): string {
  const rows = (sheet as RawSheet | undefined)?.cellData ?? {};
  const parts: Array<[number, number, string]> = [];
  for (const [r, row] of Object.entries(rows)) {
    for (const [c, cell] of Object.entries(row ?? {})) {
      const key = cellKey(cell);
      if (key != null) parts.push([Number(r), Number(c), key]);
    }
  }
  parts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const hash = createHash('sha256');
  for (const [r, c, key] of parts) hash.update(`${r}:${c}:${key}\n`);
  return hash.digest('hex');
}

export function hashAllTabs(snapshot: WorkSlipBookSnapshot): Record<string, string> {
  return Object.fromEntries(sheetsOf(snapshot).map(({ name, sheet }) => [name, tabContentHash(sheet)]));
}

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

export type BookTabSyncPlan = {
  /** 反映後のブック。変更が無ければ null */
  snapshot: WorkSlipBookSnapshot | null;
  synced: string[];
  unchanged: string[];
  skippedEdited: string[];
  /** 内容は同じだが書式(表示形式・罫線・フォント)の欠けを原本から補ったタブ */
  repaired: string[];
  /** 反映後の「最後に同期した内容」ハッシュ。スキップしたタブは以前の値のまま */
  baseline: Record<string, string>;
  warnings: string[];
};

export function planBookTabSync(input: {
  current: WorkSlipBookSnapshot;
  imported: WorkSlipBookSnapshot;
  baseline: Record<string, string> | null;
}): BookTabSyncPlan {
  const { current, imported } = input;
  const baseline: Record<string, string> = { ...(input.baseline ?? {}) };
  const plan: BookTabSyncPlan = { snapshot: null, synced: [], unchanged: [], skippedEdited: [], repaired: [], baseline, warnings: [] };

  const importedSheets = sheetsOf(imported);
  const names = selectSyncTabNames(importedSheets.map((s) => s.name));
  if (!names) {
    plan.warnings.push(`作業伝票にタブ「${BOOK_SYNC_START_TAB}」が見つからないため、ブックの定時同期を行いません。`);
    return plan;
  }

  const currentByName = new Map(sheetsOf(current).map((s) => [s.name, s]));
  const importedByName = new Map(importedSheets.map((s) => [s.name, s]));
  const syncIds: string[] = [];
  const unchangedIds: Array<{ name: string; id: string }> = [];

  for (const name of names) {
    const src = importedByName.get(name)!;
    const importedHash = tabContentHash(src.sheet);
    const dst = currentByName.get(name);
    if (!dst) {
      plan.synced.push(name);
      syncIds.push(src.id);
      baseline[name] = importedHash;
      continue;
    }
    const currentHash = tabContentHash(dst.sheet);
    if (currentHash === importedHash) {
      plan.unchanged.push(name);
      unchangedIds.push({ name, id: src.id });
      baseline[name] = importedHash;
      continue;
    }
    if (input.baseline?.[name] === currentHash) {
      plan.synced.push(name);
      syncIds.push(src.id);
      baseline[name] = importedHash;
      continue;
    }
    plan.skippedEdited.push(name);
  }

  if (plan.skippedEdited.length > 0) {
    plan.warnings.push(`アプリ側で編集されている(または基準が未確定の)ためスキップしたタブ: ${plan.skippedEdited.join(' / ')}`);
  }
  if (syncIds.length === 0 && unchangedIds.length === 0) return plan;

  // 内容が同じタブも一度合成し、書式が変わる(=欠けていた)場合だけ修復扱いにする
  const mergeIds = [...syncIds, ...unchangedIds.map((u) => u.id)];
  const subset: WorkSlipBookSnapshot = {
    ...imported,
    sheetOrder: mergeIds,
    sheets: Object.fromEntries(mergeIds.map((id) => [id, imported.sheets[id]])),
  };
  const merged = mergeImportedValues(current, subset);
  const mergedByName = new Map(sheetsOf(merged).map((s) => [s.name, s]));
  for (const { name } of unchangedIds) {
    const before = currentByName.get(name)?.sheet.cellData;
    const after = mergedByName.get(name)?.sheet.cellData;
    if (stableJson(before) !== stableJson(after)) plan.repaired.push(name);
  }
  if (syncIds.length > 0 || plan.repaired.length > 0) plan.snapshot = merged;
  return plan;
}
