import { prisma } from '@/server/db/prisma';
import { Prisma } from '@/generated/prisma';
import { mergeRedDays, parseRedDays, sameDays } from '@/shared/shared-sync-red-days';

// 作業表☆の日付見出しで赤の日(祝日・日曜など)を、既存の全体設定(UserUiSetting)の JSON へ保存する(マイグレーション不要)。
type ScheduleKind = 'NORMAL' | 'DAILY';

const GLOBAL_UI_SETTINGS_USER_ID = '__MASTER_HUB_GLOBAL__';

function settingKey(kind: ScheduleKind): string {
  return `shared-sync:${kind === 'DAILY' ? 'daily' : 'normal'}:red-days`;
}

function localYmd(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

async function readStored(kind: ScheduleKind): Promise<string[]> {
  const setting = await prisma.userUiSetting.findUnique({
    where: { userId_key: { userId: GLOBAL_UI_SETTINGS_USER_ID, key: settingKey(kind) } },
    select: { value: true },
  });
  return parseRedDays(setting?.value);
}

export async function readSyncRedDays(kind: ScheduleKind): Promise<string[]> {
  try {
    return await readStored(kind);
  } catch (error) {
    console.warn('[shared-sync] 赤の日の読み込みに失敗しました(赤の日なしで続行):', error instanceof Error ? error.message : error);
    return [];
  }
}

/** 原本の見出しを保存済みへ反映する。変化があれば true。保存に失敗しても予定の同期は止めない。 */
export async function saveSyncRedDays(kind: ScheduleKind, header: { days: string[]; redDays: string[] }): Promise<boolean> {
  if (header.days.length === 0) return false;
  try {
    const key = settingKey(kind);
    const stored = await readStored(kind);
    const next = mergeRedDays(stored, header, localYmd(new Date()));
    if (sameDays(stored, next)) return false;
    const value = next as unknown as Prisma.InputJsonValue;
    await prisma.userUiSetting.upsert({
      where: { userId_key: { userId: GLOBAL_UI_SETTINGS_USER_ID, key } },
      create: { userId: GLOBAL_UI_SETTINGS_USER_ID, key, value },
      update: { value },
    });
    return true;
  } catch (error) {
    console.warn('[shared-sync] 赤の日の保存に失敗しました:', error instanceof Error ? error.message : error);
    return false;
  }
}
