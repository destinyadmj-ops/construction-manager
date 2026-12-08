import { normalizeSiteLookupKey } from './site-lookup';

// 類似名の統合候補(純粋関数)。統合は「同じ現場の表記ゆれ」だけを候補にし、別の現場の可能性があるものは出さない。
// - 確実: 全角半角・大小・空白・読み仮名括弧・末尾の「店/支店/営業所」を除くと同じ名前
// - 要確認: さらに末尾の「ビル」と、現場の識別でない括弧書き(例: (休館))を除くと同じ名前
// どちらも、数字の並びが違うもの(番号違い)、括弧内に店/号/階などが入るもの、会社名が違うものは候補にしない。

export type MergeSiteInput = { id: string; name: string; companyName: string | null; kind: 'NORMAL' | 'DAILY' };
export type MergeTier = 'certain' | 'check';
export type MergeGroup<T extends MergeSiteInput = MergeSiteInput> = { key: string; tier: MergeTier; members: T[] };
export type MergeCaution<T extends MergeSiteInput = MergeSiteInput> = { key: string; reason: 'company-mismatch'; members: T[] };

export function siteNameBase(name: string): string {
  return normalizeSiteLookupKey(name).replace(/\s+/g, '').toLocaleLowerCase('ja-JP');
}

function companyKey(name: string | null | undefined): string {
  return siteNameBase(name ?? '');
}

const PAREN = /[(（]([^)）]*)[)）]/g;
const IDENTITY_IN_PAREN = /[店号階棟0-9含及・、,]|支店|営業所/;

function stripTrailingStore(key: string): string {
  return key.replace(/(支店|営業所|店)$/, '');
}

export function strongMergeKey(name: string): string {
  return stripTrailingStore(siteNameBase(name));
}

export function looseMergeKey(name: string): string {
  const stripped = siteNameBase(name).replace(PAREN, (whole, inner: string) => (IDENTITY_IN_PAREN.test(inner) ? whole : ''));
  return stripTrailingStore(stripped).replace(/ビル$/, '');
}

function digitSignature(name: string): string {
  return (siteNameBase(name).match(/[0-9]+/g) ?? []).join(',');
}

export function buildSiteMergeGroups<T extends MergeSiteInput>(sites: T[], options: { excludedKeys?: ReadonlySet<string> } = {}): { groups: MergeGroup<T>[]; cautions: MergeCaution<T>[] } {
  const excluded = options.excludedKeys ?? new Set<string>();
  const buckets = new Map<string, T[]>();
  for (const site of sites) {
    const key = looseMergeKey(site.name);
    if ([...key].length < 3) continue;
    const bucketKey = `${site.kind}:${key}`;
    const list = buckets.get(bucketKey);
    if (list) list.push(site);
    else buckets.set(bucketKey, [site]);
  }

  const groups: MergeGroup<T>[] = [];
  const cautions: MergeCaution<T>[] = [];
  for (const [bucketKey, list] of buckets) {
    if (list.length < 2) continue;
    // 番号違いは別の現場: 数字の並びが同じものだけをまとめる
    const bySignature = new Map<string, T[]>();
    for (const site of list) {
      const signature = digitSignature(site.name);
      const members = bySignature.get(signature);
      if (members) members.push(site);
      else bySignature.set(signature, [site]);
    }
    for (const [signature, sameDigits] of bySignature) {
      if (sameDigits.length < 2) continue;
      const key = signature ? `${bucketKey}#${signature}` : bucketKey;
      if (excluded.has(key)) continue;
      const companies = new Set(sameDigits.map((site) => companyKey(site.companyName)).filter(Boolean));
      if (companies.size > 1) {
        cautions.push({ key, reason: 'company-mismatch', members: sameDigits });
        continue;
      }
      const strongKeys = new Set(sameDigits.map((site) => strongMergeKey(site.name)));
      groups.push({ key, tier: strongKeys.size === 1 ? 'certain' : 'check', members: sameDigits });
    }
  }
  const order = (a: { key: string }, b: { key: string }) => a.key.localeCompare(b.key, 'ja');
  groups.sort((a, b) => (a.tier === b.tier ? order(a, b) : a.tier === 'certain' ? -1 : 1));
  cautions.sort(order);
  return { groups, cautions };
}

export type MergeRefCounts = { workEntries: number; timeClocks: number; documents: number; outlookLogs: number; members: number };

export function totalRefs(refs: MergeRefCounts): number {
  return refs.workEntries + refs.timeClocks + refs.documents + refs.outlookLogs + refs.members;
}

// 代表(残す現場)の自動提案: 参照が多い → 会社名がある → 詳細の入力が多い → 古い(先に作られた)もの
export function suggestRepresentative<T extends { id: string; companyName: string | null; refs: MergeRefCounts; filledFields: number; createdAt: string }>(members: T[]): T {
  return [...members].sort(
    (a, b) =>
      totalRefs(b.refs) - totalRefs(a.refs) ||
      Number(Boolean(companyKey(b.companyName))) - Number(Boolean(companyKey(a.companyName))) ||
      b.filledFields - a.filledFields ||
      a.createdAt.localeCompare(b.createdAt) ||
      a.id.localeCompare(b.id),
  )[0];
}
