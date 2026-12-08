import { prisma } from '@/server/db/prisma';
import { readSiteAliases } from '@/server/site-alias';
import { normalizeSiteLookupKey, normalizeTextStrippingReadingParens } from '@/shared/site-lookup';

export type RegistrySiteKind = 'NORMAL' | 'DAILY';

type SiteCandidate = {
  id: string;
  name: string;
  companyName: string | null;
  // 統合済みの旧名で照合する場合の名前(name は代表の現場の名前のまま)
  matchName?: string;
};

type PartnerCandidate = {
  id: string;
  name: string;
};

export function normalizeRegistryText(input: string | null | undefined): string {
  return normalizeTextStrippingReadingParens(input);
}

export function normalizeOptionalRegistryText(input: string | null | undefined): string | null {
  const normalized = normalizeRegistryText(input);
  return normalized || null;
}

function normalizeRegistryKey(input: string | null | undefined): string {
  return normalizeRegistryText(input).replace(/\s+/g, '').toLocaleLowerCase('ja-JP');
}

function normalizeSiteRegistryKey(input: string | null | undefined): string {
  return normalizeSiteLookupKey(input ?? '').replace(/\s+/g, '').toLocaleLowerCase('ja-JP');
}

async function listSiteCandidates(kind: RegistrySiteKind, excludeId?: string): Promise<SiteCandidate[]> {
  const items: SiteCandidate[] = [];
  let cursor: string | null = null;

  for (;;) {
    const args: Parameters<typeof prisma.site.findMany>[0] = {
      where: { kind, ...(excludeId ? { id: { not: excludeId } } : {}) },
      select: { id: true, name: true, companyName: true },
      orderBy: { id: 'asc' },
      take: 1000,
    };

    if (cursor) {
      args.cursor = { id: cursor };
      args.skip = 1;
    }

    const batch = await prisma.site.findMany(args);
    items.push(...batch);
    if (batch.length < 1000) break;
    cursor = batch[batch.length - 1]?.id ?? null;
    if (!cursor) break;
  }

  // 統合で消えた現場の旧名は、代表の現場の別名として照合する(旧名の現場を作り直さないため)
  const aliases = await readSiteAliases(kind);
  if (aliases.length > 0) {
    const byId = new Map(items.map((item) => [item.id, item]));
    for (const alias of aliases) {
      const representative = byId.get(alias.representativeId);
      if (!representative) continue;
      items.push({ id: representative.id, name: representative.name, companyName: alias.companyName, matchName: alias.name });
    }
  }

  return items;
}

async function listPartnerCandidates(excludeId?: string): Promise<PartnerCandidate[]> {
  const items: PartnerCandidate[] = [];
  let cursor: string | null = null;

  for (;;) {
    const args: Parameters<typeof prisma.partner.findMany>[0] = {
      where: excludeId ? { id: { not: excludeId } } : undefined,
      select: { id: true, name: true },
      orderBy: { id: 'asc' },
      take: 1000,
    };

    if (cursor) {
      args.cursor = { id: cursor };
      args.skip = 1;
    }

    const batch = await prisma.partner.findMany(args);
    items.push(...batch);
    if (batch.length < 1000) break;
    cursor = batch[batch.length - 1]?.id ?? null;
    if (!cursor) break;
  }

  return items;
}

type SiteMatch = { site: SiteCandidate | null; matchType: 'exact' | 'name-only' | null };

function pickSiteMatch(candidates: SiteCandidate[], companyName: string | null | undefined): SiteMatch {
  if (candidates.length === 0) {
    return { site: null, matchType: null };
  }

  const companyKey = normalizeRegistryKey(companyName);
  const exactCompany = candidates.find((site) => normalizeRegistryKey(site.companyName) === companyKey);
  if (exactCompany) {
    return { site: exactCompany, matchType: 'exact' };
  }

  const blankCompany = candidates.find((site) => !normalizeRegistryKey(site.companyName));
  if (blankCompany) {
    return { site: blankCompany, matchType: 'name-only' };
  }

  // 会社名が完全一致せず、かつ会社名が空の候補も無い場合は、同名でも別会社の現場の可能性が高いため
  // 妥協的に candidates[0] を選ばず「不一致」として扱う（誤った現場リンクを防止）。
  return { site: null, matchType: null };
}

export async function findMatchingSite(input: {
  companyName?: string | null;
  name: string;
  kind: RegistrySiteKind;
  excludeId?: string;
}): Promise<SiteMatch> {
  const nameKey = normalizeSiteRegistryKey(input.name);
  if (!nameKey) return { site: null, matchType: null };

  const candidates = (await listSiteCandidates(input.kind, input.excludeId)).filter(
    (site) => normalizeSiteRegistryKey(site.matchName ?? site.name) === nameKey,
  );
  return pickSiteMatch(candidates, input.companyName);
}

// 現場一覧を1回だけ読み込み、同じ判定(findMatchingSite と同じ)をメモリ上で行う。大量の行を照合する同期用。
export async function createSiteMatcher(kind: RegistrySiteKind): Promise<(input: { companyName?: string | null; name: string }) => SiteMatch> {
  const byNameKey = new Map<string, SiteCandidate[]>();
  for (const site of await listSiteCandidates(kind)) {
    const key = normalizeSiteRegistryKey(site.matchName ?? site.name);
    const list = byNameKey.get(key);
    if (list) list.push(site);
    else byNameKey.set(key, [site]);
  }
  return (input) => {
    const nameKey = normalizeSiteRegistryKey(input.name);
    if (!nameKey) return { site: null, matchType: null };
    return pickSiteMatch(byNameKey.get(nameKey) ?? [], input.companyName);
  };
}


export async function backfillSiteCompanyName(siteId: string, companyName: string | null | undefined) {
  const normalizedCompanyName = normalizeOptionalRegistryText(companyName);
  if (!normalizedCompanyName) return;

  const current = await prisma.site.findUnique({
    where: { id: siteId },
    select: { id: true, companyName: true },
  });
  if (!current) return;
  if (normalizeRegistryKey(current.companyName)) return;

  await prisma.site.update({
    where: { id: siteId },
    data: { companyName: normalizedCompanyName },
    select: { id: true },
  });
}

export async function findMatchingPartner(name: string, excludeId?: string): Promise<PartnerCandidate | null> {
  const nameKey = normalizeRegistryKey(name);
  if (!nameKey) return null;

  const candidates = await listPartnerCandidates(excludeId);
  return candidates.find((partner) => normalizeRegistryKey(partner.name) === nameKey) ?? null;
}

export async function ensurePartnerByName(name: string | null | undefined) {
  const normalizedName = normalizeOptionalRegistryText(name);
  if (!normalizedName) {
    return { partner: null, created: false } as const;
  }

  const existing = await findMatchingPartner(normalizedName);
  if (existing) {
    return { partner: existing, created: false } as const;
  }

  const created = await prisma.partner.create({
    data: { name: normalizedName },
    select: { id: true, name: true },
  });
  return { partner: created, created: true } as const;
}