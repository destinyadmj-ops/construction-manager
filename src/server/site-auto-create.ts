import { prisma } from '@/server/db/prisma';
import { Prisma } from '@/generated/prisma';
import { classifySiteName, expandSiteNameParts } from '@/shared/site-name-class';
import { normalizeSiteLookupKey } from '@/shared/site-lookup';
import { confirmCandidates } from '@/server/create-confirm';
import { readSiteAliases } from '@/server/site-alias';

// 作業表☆に出てくる現場名のうち「現場として確実」なものだけ、現場台帳(Site)へ名前だけで自動作成する。
// 既定は有効(ユーザー指示 2026-11-27)。SHARED_SYNC_AUTO_CREATE_SITES=0|false|off で止められる。迷う名前(要確認)・現場ではない語は作らない。
// 作成記録は UserUiSetting(全体設定)の JSON に残し、一括取り消しは undoAutoCreatedSites を人が指示したときだけ呼ぶ(自動では呼ばない)。

type Kind = 'NORMAL' | 'DAILY';
const GLOBAL_UI_SETTINGS_USER_ID = '__MASTER_HUB_GLOBAL__';
const LOG_LIMIT = 5000;

export type AutoCreateLogEntry = { siteId: string; name: string; kind: Kind; createdAt: string };

export function isSiteAutoCreateEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const value = String(env.SHARED_SYNC_AUTO_CREATE_SITES ?? '').trim().toLowerCase();
  return !['0', 'false', 'off', 'no'].includes(value);
}

function logKey(kind: Kind) {
  return `site-auto-create:log:${kind.toLowerCase()}`;
}

export function siteAutoCreateLogKey(kind: Kind) {
  return logKey(kind);
}

// 現場詳細から削除された名前。同期が同じ名前を見ても自動で作り直さない(手動の追加はできる)。
function suppressedKey(kind: Kind) {
  return `site-auto-create:suppressed:${kind.toLowerCase()}`;
}

export async function readSuppressedAutoCreateNames(kind: Kind): Promise<string[]> {
  try {
    const row = await prisma.userUiSetting.findUnique({
      where: { userId_key: { userId: GLOBAL_UI_SETTINGS_USER_ID, key: suppressedKey(kind) } },
      select: { value: true },
    });
    return Array.isArray(row?.value) ? (row.value as unknown[]).filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

// 削除を妨げないよう、保存に失敗しても例外にしない。
export async function suppressAutoCreateName(kind: Kind, name: string): Promise<void> {
  try {
    const names = await readSuppressedAutoCreateNames(kind);
    if (names.some((existing) => siteAutoCreateKey(existing) === siteAutoCreateKey(name))) return;
    const value = [...names, name].slice(-LOG_LIMIT) as unknown as Prisma.InputJsonValue;
    await prisma.userUiSetting.upsert({
      where: { userId_key: { userId: GLOBAL_UI_SETTINGS_USER_ID, key: suppressedKey(kind) } },
      create: { userId: GLOBAL_UI_SETTINGS_USER_ID, key: suppressedKey(kind), value },
      update: { value },
      select: { id: true },
    });
  } catch (error) {
    console.warn('[site] 削除した現場名の記録を保存できませんでした:', error instanceof Error ? error.message : error);
  }
}

// 表記ゆれ(全角半角・大小・空白・読み仮名括弧)を同じ名前として束ねるキー
export function siteAutoCreateKey(name: string): string {
  return normalizeSiteLookupKey(name).replace(/\s+/g, '').toLocaleLowerCase('ja-JP');
}

export type AutoCreatePlan = { toCreate: string[]; review: Array<{ name: string; reason: string }>; skippedNonSite: number };

// 純粋関数: 既存の現場に当たらなかった名前のうち、作成するもの・要確認を決める(表記ゆれは1件にまとめる)
export function planAutoCreateSites(input: { names: Iterable<string>; hasMatch: (name: string) => boolean }): AutoCreatePlan {
  const toCreate: string[] = [];
  const review: AutoCreatePlan['review'] = [];
  const seen = new Set<string>();
  let skippedNonSite = 0;
  for (const rawName of input.names) {
    const candidates = expandSiteNameParts(rawName);
    if (candidates.length === 0) skippedNonSite += 1;
    for (const name of candidates) {
      const key = siteAutoCreateKey(name);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      if (input.hasMatch(name)) continue;
      const cls = classifySiteName(name);
      if (cls.kind === 'non-site') skippedNonSite += 1;
      else if (cls.kind === 'uncertain') review.push({ name, reason: cls.reason });
      else toCreate.push(name);
    }
  }
  return { toCreate, review, skippedNonSite };
}

export async function readAutoCreateLog(kind: Kind): Promise<AutoCreateLogEntry[]> {
  try {
    const row = await prisma.userUiSetting.findUnique({
      where: { userId_key: { userId: GLOBAL_UI_SETTINGS_USER_ID, key: logKey(kind) } },
      select: { value: true },
    });
    return Array.isArray(row?.value) ? (row.value as unknown as AutoCreateLogEntry[]) : [];
  } catch {
    return [];
  }
}

async function writeAutoCreateLog(kind: Kind, value: AutoCreateLogEntry[]): Promise<boolean> {
  try {
    await prisma.userUiSetting.upsert({
      where: { userId_key: { userId: GLOBAL_UI_SETTINGS_USER_ID, key: logKey(kind) } },
      create: { userId: GLOBAL_UI_SETTINGS_USER_ID, key: logKey(kind), value: value as unknown as Prisma.InputJsonValue },
      update: { value: value as unknown as Prisma.InputJsonValue },
      select: { id: true },
    });
    return true;
  } catch (error) {
    console.warn('[shared-sync] 現場の自動作成記録を保存できませんでした:', error instanceof Error ? error.message : error);
    return false;
  }
}

// 同期の中から呼ぶ。作成した件数と要確認の名前を返す(無効時は何もしない)。
export async function ensureAutoCreatedSites(input: {
  kind: Kind;
  names: Iterable<string>;
  /** true のとき、連続2回の同期で候補に出た名前だけ作る(1回目は保留) */
  confirm?: boolean;
}): Promise<{ created: number; review: AutoCreatePlan['review']; pending: number }> {
  if (!isSiteAutoCreateEnabled()) return { created: 0, review: [], pending: 0 };
  // 会社名が違っても同じ名前の現場が既にあれば作らない(同名の重複を作らない)
  const existingKeys = new Set((await prisma.site.findMany({ where: { kind: input.kind }, select: { name: true } })).map((site) => siteAutoCreateKey(site.name)));
  // 統合で消えた現場の旧名も「既にある名前」として扱い、旧名の現場を作り直さない
  for (const alias of await readSiteAliases(input.kind)) existingKeys.add(siteAutoCreateKey(alias.name));
  // 現場詳細から削除された名前も作り直さない
  for (const name of await readSuppressedAutoCreateNames(input.kind)) existingKeys.add(siteAutoCreateKey(name));
  const plan = planAutoCreateSites({ names: input.names, hasMatch: (name) => existingKeys.has(siteAutoCreateKey(name)) });
  let toCreate = plan.toCreate;
  let pending = 0;
  if (input.confirm) {
    const result = await confirmCandidates(`auto:${input.kind}`, plan.toCreate.map(siteAutoCreateKey));
    toCreate = plan.toCreate.filter((name) => result.confirmed.has(siteAutoCreateKey(name)));
    pending = result.pending.length;
  }
  const added: AutoCreateLogEntry[] = [];
  for (const name of toCreate) {
    const site = await prisma.site.create({ data: { name, kind: input.kind }, select: { id: true, name: true } });
    added.push({ siteId: site.id, name: site.name, kind: input.kind, createdAt: new Date().toISOString() });
  }
  if (added.length > 0) await writeAutoCreateLog(input.kind, [...(await readAutoCreateLog(input.kind)), ...added].slice(-LOG_LIMIT));
  return { created: added.length, review: plan.review, pending };
}

// 人が指示したときだけ呼ぶ一括取り消し。作成記録にある現場へ紐づいた予定の現場リンクを外し、現場を削除する。
export async function undoAutoCreatedSites(kind: Kind): Promise<{ removed: number; failed: string[] }> {
  const log = await readAutoCreateLog(kind);
  const failed: string[] = [];
  let removed = 0;
  const remaining: AutoCreateLogEntry[] = [];
  for (const entry of log) {
    try {
      await prisma.$transaction([
        prisma.workEntry.updateMany({ where: { siteId: entry.siteId }, data: { siteId: null } }),
        prisma.site.delete({ where: { id: entry.siteId } }),
      ]);
      removed += 1;
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      if (code === 'P2025') continue; // 既に無い
      failed.push(entry.name);
      remaining.push(entry);
    }
  }
  await writeAutoCreateLog(kind, remaining);
  return { removed, failed };
}
