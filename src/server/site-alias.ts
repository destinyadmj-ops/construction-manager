import { prisma } from '@/server/db/prisma';
import type { Prisma } from '@/generated/prisma';

// 現場の統合(site-merge)で使う全体設定(UserUiSetting のグローバル行にJSON保存。スキーマは変更しない)。
export const GLOBAL_UI_SETTINGS_USER_ID = '__MASTER_HUB_GLOBAL__';
export const SITE_MERGE_ALIASES_KEY = 'site-merge:aliases';
export const SITE_MERGE_EXCLUDED_KEY = 'site-merge:excluded';
export const SITE_MERGE_LOG_KEY = 'site-merge:log';

export type SiteKind = 'NORMAL' | 'DAILY';

// 統合で消えた現場の旧名。同期が旧名を見たら代表の現場として扱い、旧名の現場を作り直さない。
export type SiteAlias = {
  kind: SiteKind;
  name: string;
  companyName: string | null;
  representativeId: string;
  logId: string;
  mergedAt: string;
};

type Db = Pick<Prisma.TransactionClient, 'userUiSetting'>;

export async function readGlobalJson<T>(key: string, db: Db = prisma): Promise<T | null> {
  const row = await db.userUiSetting.findUnique({
    where: { userId_key: { userId: GLOBAL_UI_SETTINGS_USER_ID, key } },
    select: { value: true },
  });
  return (row?.value ?? null) as T | null;
}

// 保存に失敗したら例外にする(統合は取り消せることが前提のため、記録できないなら実行しない)。
export async function writeGlobalJson(key: string, value: unknown, db: Db = prisma): Promise<void> {
  const json = value as Prisma.InputJsonValue;
  await db.userUiSetting.upsert({
    where: { userId_key: { userId: GLOBAL_UI_SETTINGS_USER_ID, key } },
    create: { userId: GLOBAL_UI_SETTINGS_USER_ID, key, value: json },
    update: { value: json },
  });
}

function isAlias(value: unknown): value is SiteAlias {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (v.kind === 'NORMAL' || v.kind === 'DAILY') && typeof v.name === 'string' && typeof v.representativeId === 'string';
}

// 同期など読み取り側は、読めなくても処理を止めない(空として扱う)。
export async function readSiteAliases(kind?: SiteKind, db: Db = prisma): Promise<SiteAlias[]> {
  try {
    const raw = await readGlobalJson<unknown>(SITE_MERGE_ALIASES_KEY, db);
    if (!Array.isArray(raw)) return [];
    return raw.filter(isAlias).filter((alias) => !kind || alias.kind === kind);
  } catch {
    return [];
  }
}
