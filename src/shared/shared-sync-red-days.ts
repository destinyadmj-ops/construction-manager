// 作業表☆の日付見出し(日付・曜日のセル)が赤い日(祝日・日曜など)を、アプリの見出しへそのまま反映するための純関数。
export const RED_DAYS_RETENTION_DAYS = 400;

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

function addDaysYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`;
}

export function parseRedDays(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const days = value.filter((v): v is string => typeof v === 'string' && YMD_RE.test(v));
  return Array.from(new Set(days)).sort();
}

/** 日付セルか曜日セルのどちらかが赤なら、その日は赤の日。 */
export function isRedHeaderDay(dateCellIsRed: boolean, weekdayCellIsRed: boolean): boolean {
  return dateCellIsRed || weekdayCellIsRed;
}

/**
 * 原本が見出しを持つ日(headerDays)は原本が正: 保存済みの赤の日から外し、赤の日(redDays)だけを入れ直す。
 * 原本に無い日は保存済みのまま触らない。保持期間を過ぎた古い日付は整理する。結果は昇順・重複なし。
 */
export function mergeRedDays(stored: string[], header: { days: string[]; redDays: string[] }, todayYmd: string, retentionDays = RED_DAYS_RETENTION_DAYS): string[] {
  const seen = new Set(header.days);
  const next = new Set(stored.filter((day) => !seen.has(day)));
  for (const day of header.redDays) {
    if (seen.has(day)) next.add(day);
  }
  const oldest = addDaysYmd(todayYmd, -retentionDays);
  return Array.from(next)
    .filter((day) => day >= oldest)
    .sort();
}

export function sameDays(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((day, i) => day === b[i]);
}
