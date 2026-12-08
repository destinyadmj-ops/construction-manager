import { randomUUID } from 'node:crypto';
import { Prisma } from '@/generated/prisma';
import { prisma } from '@/server/db/prisma';
import { tryAcquireSharedSyncLock } from '@/server/shared-sync-lock';
import { siteAutoCreateLogKey, type AutoCreateLogEntry } from '@/server/site-auto-create';
import {
  readGlobalJson,
  writeGlobalJson,
  SITE_MERGE_ALIASES_KEY,
  SITE_MERGE_EXCLUDED_KEY,
  SITE_MERGE_LOG_KEY,
  type SiteAlias,
  type SiteKind,
} from '@/server/site-alias';
import { buildSiteMergeGroups, suggestRepresentative, totalRefs, type MergeRefCounts, type MergeTier } from '@/shared/site-merge-candidates';

// 類似名の現場の統合。候補の一覧 → 人の承認 → 実行(取り消し可能)。実行は人が指示したときだけ。
// 参照している予定/打刻/書類/メール送信履歴は代表の現場へ付け替え、現場メンバーは重複を除いて集約し、統合された現場を削除する。
// 旧名は alias として残し、同期が旧名を見ても代表に結び付ける(旧名の現場を作り直さない)。

const LOG_LIMIT = 200;
const CHUNK = 5000;
const SITE_FIELDS = ['companyName', 'address', 'phone', 'contactName', 'notes', 'pace', 'amount', 'detail', 'peopleCount', 'caution', 'defaultWorkMinutes', 'repeatRule'] as const;
type SiteField = (typeof SITE_FIELDS)[number];

export class SiteMergeError extends Error {
  constructor(
    message: string,
    public readonly code: 'invalid' | 'busy' | 'not-found' | 'conflict',
  ) {
    super(message);
  }
}

export type MergeActor = { userId: string | null; name: string | null };

type SiteSnapshot = {
  id: string;
  companyName: string | null;
  name: string;
  kind: SiteKind;
  address: string | null;
  phone: string | null;
  contactName: string | null;
  notes: string | null;
  pace: string | null;
  amount: string | null;
  detail: string | null;
  peopleCount: number | null;
  caution: string | null;
  scheduleLabelColor: string;
  defaultWorkMinutes: number | null;
  depreciationThreshold: number;
  alertsEnabled: boolean;
  repeatRule: unknown;
  createdAt: string;
  updatedAt: string;
};

type MergeLogSource = {
  site: SiteSnapshot;
  workEntryIds: string[];
  timeClockIds: string[];
  documentIds: string[];
  outlookLogIds: string[];
  movedMemberIds: string[];
  droppedMembers: Array<{ userId: string; createdAt: string }>;
};

export type MergeLogEntry = {
  id: string;
  at: string;
  byUserId: string | null;
  byName: string | null;
  kind: SiteKind;
  representativeId: string;
  representativeName: string;
  // 代表の空欄へ補った項目(取り消し時は、まだその値のときだけ元に戻す)
  filled: Array<{ field: SiteField; before: unknown; after: unknown }>;
  sources: MergeLogSource[];
  repointedAliases: Array<{ name: string; kind: SiteKind; from: string }>;
  autoCreateRemoved: AutoCreateLogEntry[];
  undoneAt?: string;
  undoneByName?: string | null;
};

export type MergeCandidateMember = {
  id: string;
  name: string;
  companyName: string | null;
  refs: MergeRefCounts;
  total: number;
  createdAt: string;
  updatedAt: string;
};

export type MergeCandidateGroup = {
  key: string;
  tier: MergeTier;
  suggestedRepresentativeId: string;
  members: MergeCandidateMember[];
};

function isBlank(value: unknown): boolean {
  return value === null || value === undefined || (typeof value === 'string' && value.trim() === '');
}

function fieldValue(site: Record<string, unknown>, field: SiteField): unknown {
  const value = site[field];
  if (field === 'amount' && value !== null && value !== undefined) return String(value);
  return value ?? null;
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function snapshotOf(site: {
  id: string;
  companyName: string | null;
  name: string;
  kind: SiteKind;
  address: string | null;
  phone: string | null;
  contactName: string | null;
  notes: string | null;
  pace: string | null;
  amount: Prisma.Decimal | null;
  detail: string | null;
  peopleCount: number | null;
  caution: string | null;
  scheduleLabelColor: string;
  defaultWorkMinutes: number | null;
  depreciationThreshold: number;
  alertsEnabled: boolean;
  repeatRule: Prisma.JsonValue | null;
  createdAt: Date;
  updatedAt: Date;
}): SiteSnapshot {
  return {
    ...site,
    amount: site.amount === null ? null : site.amount.toString(),
    repeatRule: site.repeatRule ?? null,
    createdAt: site.createdAt.toISOString(),
    updatedAt: site.updatedAt.toISOString(),
  };
}

async function readArray<T>(key: string, db: Pick<Prisma.TransactionClient, 'userUiSetting'> = prisma): Promise<T[]> {
  const raw = await readGlobalJson<unknown>(key, db);
  return Array.isArray(raw) ? (raw as T[]) : [];
}

// ---- 候補の一覧(読み取りのみ) ----

export async function readExcludedKeys(): Promise<string[]> {
  try {
    return (await readArray<string>(SITE_MERGE_EXCLUDED_KEY)).filter((key) => typeof key === 'string');
  } catch {
    return [];
  }
}

export async function setGroupExcluded(key: string, excluded: boolean): Promise<void> {
  const current = await readArray<string>(SITE_MERGE_EXCLUDED_KEY);
  const next = excluded ? Array.from(new Set([...current, key])) : current.filter((item) => item !== key);
  await writeGlobalJson(SITE_MERGE_EXCLUDED_KEY, next);
}

async function countRefs(ids: string[]): Promise<Map<string, MergeRefCounts>> {
  const out = new Map<string, MergeRefCounts>(ids.map((id) => [id, { workEntries: 0, timeClocks: 0, documents: 0, outlookLogs: 0, members: 0 }]));
  if (ids.length === 0) return out;
  const apply = (rows: Array<{ siteId: string | null }>, field: keyof MergeRefCounts) => {
    for (const row of rows) {
      const refs = row.siteId ? out.get(row.siteId) : undefined;
      if (refs) refs[field] += 1;
    }
  };
  const where = { siteId: { in: ids } };
  const select = { siteId: true } as const;
  apply(await prisma.workEntry.findMany({ where, select }), 'workEntries');
  apply(await prisma.timeClock.findMany({ where, select }), 'timeClocks');
  apply(await prisma.storedDocument.findMany({ where, select }), 'documents');
  apply(await prisma.outlookSendLog.findMany({ where, select }), 'outlookLogs');
  apply(await prisma.siteMember.findMany({ where, select }), 'members');
  return out;
}

export async function listMergeCandidates(kind: SiteKind): Promise<{ groups: MergeCandidateGroup[]; excluded: string[] }> {
  const sites = await prisma.site.findMany({
    where: { kind },
    select: {
      id: true, name: true, companyName: true, kind: true, createdAt: true, updatedAt: true,
      address: true, phone: true, contactName: true, notes: true, pace: true, amount: true, detail: true, peopleCount: true, caution: true, defaultWorkMinutes: true, repeatRule: true,
    },
  });
  const excluded = await readExcludedKeys();
  const { groups } = buildSiteMergeGroups(sites, { excludedKeys: new Set(excluded) });
  const refs = await countRefs(groups.flatMap((group) => group.members.map((member) => member.id)));
  const result: MergeCandidateGroup[] = groups.map((group) => {
    const members = group.members.map((site) => {
      const r = refs.get(site.id) as MergeRefCounts;
      return {
        member: {
          id: site.id,
          name: site.name,
          companyName: site.companyName,
          refs: r,
          total: totalRefs(r),
          createdAt: site.createdAt.toISOString(),
          updatedAt: site.updatedAt.toISOString(),
        },
        filledFields: SITE_FIELDS.filter((field) => !isBlank(fieldValue(site as unknown as Record<string, unknown>, field))).length,
      };
    });
    const best = suggestRepresentative(members.map((item) => ({ ...item.member, filledFields: item.filledFields })));
    return {
      key: group.key,
      tier: group.tier,
      suggestedRepresentativeId: best.id,
      members: members.map((item) => item.member),
    };
  });
  return { groups: result, excluded: excluded.filter((key) => key.startsWith(`${kind}:`)) };
}

export async function readMergeLog(): Promise<MergeLogEntry[]> {
  try {
    return await readArray<MergeLogEntry>(SITE_MERGE_LOG_KEY);
  } catch {
    return [];
  }
}

// ---- 実行 ----

async function acquireMergeLock(): Promise<() => Promise<void>> {
  // 同期の実行中は待つ(最長 約60秒)。取れなければ実行しない。
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const release = await tryAcquireSharedSyncLock('all');
    if (release) return release;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new SiteMergeError('同期が実行中のため統合できませんでした。同期の終了後にもう一度実行してください。', 'busy');
}

type Tx = Prisma.TransactionClient;
type MovedRows = Pick<MergeLogSource, 'workEntryIds' | 'timeClockIds' | 'documentIds' | 'outlookLogIds'>;

function chunks<T>(items: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
}

async function moveReferences(tx: Tx, fromId: string, toId: string): Promise<MovedRows> {
  const moved: MovedRows = { workEntryIds: [], timeClockIds: [], documentIds: [], outlookLogIds: [] };
  // 付け替え中に増えた行も拾うため、残りが無くなるまで繰り返す(何も残さず削除する=Cascadeを起こさせないため)。
  for (let round = 0; round < 5; round += 1) {
    const workEntries = (await tx.workEntry.findMany({ where: { siteId: fromId }, select: { id: true } })).map((r) => r.id);
    const timeClocks = (await tx.timeClock.findMany({ where: { siteId: fromId }, select: { id: true } })).map((r) => r.id);
    const documents = (await tx.storedDocument.findMany({ where: { siteId: fromId }, select: { id: true } })).map((r) => r.id);
    const outlookLogs = (await tx.outlookSendLog.findMany({ where: { siteId: fromId }, select: { id: true } })).map((r) => r.id);
    if (workEntries.length + timeClocks.length + documents.length + outlookLogs.length === 0) break;
    for (const ids of chunks(workEntries)) await tx.workEntry.updateMany({ where: { id: { in: ids } }, data: { siteId: toId } });
    for (const ids of chunks(timeClocks)) await tx.timeClock.updateMany({ where: { id: { in: ids } }, data: { siteId: toId } });
    for (const ids of chunks(documents)) await tx.storedDocument.updateMany({ where: { id: { in: ids } }, data: { siteId: toId } });
    for (const ids of chunks(outlookLogs)) await tx.outlookSendLog.updateMany({ where: { id: { in: ids } }, data: { siteId: toId } });
    moved.workEntryIds.push(...workEntries);
    moved.timeClockIds.push(...timeClocks);
    moved.documentIds.push(...documents);
    moved.outlookLogIds.push(...outlookLogs);
  }
  return moved;
}

export async function mergeSites(input: { kind: SiteKind; representativeId: string; mergeIds: string[]; actor: MergeActor }): Promise<{ logId: string; moved: MergeRefCounts; mergedSites: number }> {
  const mergeIds = Array.from(new Set(input.mergeIds));
  if (mergeIds.length === 0 || mergeIds.length > 50) throw new SiteMergeError('統合する現場の数が不正です。', 'invalid');
  if (mergeIds.includes(input.representativeId)) throw new SiteMergeError('代表の現場を統合対象に含められません。', 'invalid');

  const release = await acquireMergeLock();
  try {
    return await prisma.$transaction(
      async (tx) => {
        const rep = await tx.site.findUnique({ where: { id: input.representativeId } });
        const sources = await tx.site.findMany({ where: { id: { in: mergeIds } } });
        if (!rep || sources.length !== mergeIds.length) throw new SiteMergeError('対象の現場が見つかりません(既に変更されています)。一覧を更新してください。', 'not-found');
        if (rep.kind !== input.kind || sources.some((site) => site.kind !== input.kind)) throw new SiteMergeError('通常/日雇いの区分が異なる現場は統合できません。', 'invalid');

        const logId = randomUUID();
        const now = new Date();
        const repRecord = rep as unknown as Record<string, unknown>;
        const filled: MergeLogEntry['filled'] = [];
        const logSources: MergeLogSource[] = [];
        const moved: MergeRefCounts = { workEntries: 0, timeClocks: 0, documents: 0, outlookLogs: 0, members: 0 };
        const repMemberUserIds = new Set((await tx.siteMember.findMany({ where: { siteId: rep.id }, select: { userId: true } })).map((m) => m.userId));
        const fillData: Record<string, unknown> = {};

        for (const source of sources) {
          const rows = await moveReferences(tx, source.id, rep.id);
          const members = await tx.siteMember.findMany({ where: { siteId: source.id } });
          const movedMemberIds: string[] = [];
          const droppedMembers: MergeLogSource['droppedMembers'] = [];
          for (const member of members) {
            if (repMemberUserIds.has(member.userId)) {
              await tx.siteMember.delete({ where: { id: member.id } });
              droppedMembers.push({ userId: member.userId, createdAt: member.createdAt.toISOString() });
            } else {
              await tx.siteMember.update({ where: { id: member.id }, data: { siteId: rep.id } });
              repMemberUserIds.add(member.userId);
              movedMemberIds.push(member.id);
            }
          }
          for (const field of SITE_FIELDS) {
            if (!isBlank(repRecord[field]) || isBlank((source as unknown as Record<string, unknown>)[field])) continue;
            if (field in fillData) continue;
            const after = (source as unknown as Record<string, unknown>)[field];
            fillData[field] = after;
            filled.push({ field, before: fieldValue(repRecord, field), after: fieldValue({ [field]: after }, field) });
          }
          moved.workEntries += rows.workEntryIds.length;
          moved.timeClocks += rows.timeClockIds.length;
          moved.documents += rows.documentIds.length;
          moved.outlookLogs += rows.outlookLogIds.length;
          moved.members += movedMemberIds.length;
          logSources.push({ site: snapshotOf(source as Parameters<typeof snapshotOf>[0]), ...rows, movedMemberIds, droppedMembers });
        }

        if (Object.keys(fillData).length > 0) {
          const data: Record<string, unknown> = { ...fillData };
          if ('repeatRule' in data) data.repeatRule = data.repeatRule as Prisma.InputJsonValue;
          await tx.site.update({ where: { id: rep.id }, data: data as Prisma.SiteUpdateInput });
        }

        // 消す前に、紐づきが残っていないことを確認(残っていれば中止=全体をロールバック)。
        for (const source of sources) {
          const left =
            (await tx.workEntry.count({ where: { siteId: source.id } })) +
            (await tx.timeClock.count({ where: { siteId: source.id } })) +
            (await tx.storedDocument.count({ where: { siteId: source.id } })) +
            (await tx.outlookSendLog.count({ where: { siteId: source.id } }));
          if (left > 0) throw new SiteMergeError('付け替えできない参照が残っているため中止しました。', 'conflict');
        }
        await tx.site.deleteMany({ where: { id: { in: mergeIds } } });

        // 旧名(alias)を記録。以前に統合された旧名が今回消える現場を指していたら、代表へ付け替える。
        const aliasList = await readArray<SiteAlias>(SITE_MERGE_ALIASES_KEY, tx);
        const repointedAliases: MergeLogEntry['repointedAliases'] = [];
        const nextAliases = aliasList.map((alias) => {
          if (mergeIds.includes(alias.representativeId)) {
            repointedAliases.push({ name: alias.name, kind: alias.kind, from: alias.representativeId });
            return { ...alias, representativeId: rep.id };
          }
          return alias;
        });
        for (const source of sources) {
          nextAliases.push({ kind: input.kind, name: source.name, companyName: source.companyName, representativeId: rep.id, logId, mergedAt: now.toISOString() });
        }
        await writeGlobalJson(SITE_MERGE_ALIASES_KEY, nextAliases, tx);

        // 自動作成の記録から統合した現場を外す(代表が「自動作成の取り消し」で消えないように)。
        const autoKey = siteAutoCreateLogKey(input.kind);
        const autoLog = await readArray<AutoCreateLogEntry>(autoKey, tx);
        const touched = new Set([rep.id, ...mergeIds]);
        const autoCreateRemoved = autoLog.filter((entry) => touched.has(entry.siteId));
        if (autoCreateRemoved.length > 0) await writeGlobalJson(autoKey, autoLog.filter((entry) => !touched.has(entry.siteId)), tx);

        const entry: MergeLogEntry = {
          id: logId,
          at: now.toISOString(),
          byUserId: input.actor.userId,
          byName: input.actor.name,
          kind: input.kind,
          representativeId: rep.id,
          representativeName: rep.name,
          filled,
          sources: logSources,
          repointedAliases,
          autoCreateRemoved,
        };
        await writeGlobalJson(SITE_MERGE_LOG_KEY, [...(await readArray<MergeLogEntry>(SITE_MERGE_LOG_KEY, tx)), entry].slice(-LOG_LIMIT), tx);
        return { logId, moved, mergedSites: sources.length };
      },
      { timeout: 120_000, maxWait: 20_000 },
    );
  } finally {
    await release();
  }
}

// 人が指示したときだけ呼ぶ取り消し。統合された現場を元のID・内容で作り直し、付け替えた行を戻す。
export async function undoMerge(input: { logId: string; actor: MergeActor }): Promise<{ restoredSites: number }> {
  const release = await acquireMergeLock();
  try {
    return await prisma.$transaction(
      async (tx) => {
        const log = await readArray<MergeLogEntry>(SITE_MERGE_LOG_KEY, tx);
        const entry = log.find((item) => item.id === input.logId);
        if (!entry) throw new SiteMergeError('取り消す統合の記録が見つかりません。', 'not-found');
        if (entry.undoneAt) throw new SiteMergeError('この統合は既に取り消されています。', 'conflict');
        const rep = await tx.site.findUnique({ where: { id: entry.representativeId } });
        if (!rep) throw new SiteMergeError('代表の現場が既に無いため取り消せません(後の統合を先に取り消してください)。', 'conflict');
        const existing = await tx.site.count({ where: { id: { in: entry.sources.map((s) => s.site.id) } } });
        if (existing > 0) throw new SiteMergeError('統合前の現場IDが既に存在するため取り消せません。', 'conflict');

        for (const source of entry.sources) {
          const s = source.site;
          await tx.site.create({
            data: {
              id: s.id,
              companyName: s.companyName,
              name: s.name,
              kind: s.kind,
              address: s.address,
              phone: s.phone,
              contactName: s.contactName,
              notes: s.notes,
              pace: s.pace,
              amount: s.amount,
              detail: s.detail,
              peopleCount: s.peopleCount,
              caution: s.caution,
              scheduleLabelColor: s.scheduleLabelColor,
              defaultWorkMinutes: s.defaultWorkMinutes,
              depreciationThreshold: s.depreciationThreshold,
              alertsEnabled: s.alertsEnabled,
              ...(s.repeatRule === null || s.repeatRule === undefined ? {} : { repeatRule: s.repeatRule as Prisma.InputJsonValue }),
              createdAt: new Date(s.createdAt),
              updatedAt: new Date(s.updatedAt),
            },
          });
          for (const ids of chunks(source.workEntryIds)) await tx.workEntry.updateMany({ where: { id: { in: ids }, siteId: rep.id }, data: { siteId: s.id } });
          for (const ids of chunks(source.timeClockIds)) await tx.timeClock.updateMany({ where: { id: { in: ids }, siteId: rep.id }, data: { siteId: s.id } });
          for (const ids of chunks(source.documentIds)) await tx.storedDocument.updateMany({ where: { id: { in: ids }, siteId: rep.id }, data: { siteId: s.id } });
          for (const ids of chunks(source.outlookLogIds)) await tx.outlookSendLog.updateMany({ where: { id: { in: ids }, siteId: rep.id }, data: { siteId: s.id } });
          for (const ids of chunks(source.movedMemberIds)) await tx.siteMember.updateMany({ where: { id: { in: ids }, siteId: rep.id }, data: { siteId: s.id } });
          for (const dropped of source.droppedMembers) {
            const user = await tx.user.findUnique({ where: { id: dropped.userId }, select: { id: true } });
            if (!user) continue;
            await tx.siteMember.upsert({
              where: { siteId_userId: { siteId: s.id, userId: dropped.userId } },
              create: { siteId: s.id, userId: dropped.userId, createdAt: new Date(dropped.createdAt) },
              update: {},
            });
          }
        }

        // 代表の補った項目は、まだ統合時の値のままのときだけ元に戻す(その後の編集は残す)。
        const repRecord = rep as unknown as Record<string, unknown>;
        const restore: Record<string, unknown> = {};
        for (const item of entry.filled) {
          if (!sameValue(fieldValue(repRecord, item.field), item.after)) continue;
          restore[item.field] = item.before === null || item.before === undefined ? (item.field === 'repeatRule' ? Prisma.DbNull : null) : item.before;
        }
        if (Object.keys(restore).length > 0) await tx.site.update({ where: { id: rep.id }, data: restore as Prisma.SiteUpdateInput });

        const aliases = await readArray<SiteAlias>(SITE_MERGE_ALIASES_KEY, tx);
        const nextAliases = aliases
          .filter((alias) => alias.logId !== entry.id)
          .map((alias) => {
            const repointed = entry.repointedAliases.find((item) => item.name === alias.name && item.kind === alias.kind);
            return repointed && alias.representativeId === rep.id ? { ...alias, representativeId: repointed.from } : alias;
          });
        await writeGlobalJson(SITE_MERGE_ALIASES_KEY, nextAliases, tx);

        if (entry.autoCreateRemoved.length > 0) {
          const autoKey = siteAutoCreateLogKey(entry.kind);
          const autoLog = await readArray<AutoCreateLogEntry>(autoKey, tx);
          const present = new Set(autoLog.map((item) => item.siteId));
          await writeGlobalJson(autoKey, [...autoLog, ...entry.autoCreateRemoved.filter((item) => !present.has(item.siteId))], tx);
        }

        const updated = log.map((item) => (item.id === entry.id ? { ...item, undoneAt: new Date().toISOString(), undoneByName: input.actor.name } : item));
        await writeGlobalJson(SITE_MERGE_LOG_KEY, updated, tx);
        return { restoredSites: entry.sources.length };
      },
      { timeout: 120_000, maxWait: 20_000 },
    );
  } finally {
    await release();
  }
}
