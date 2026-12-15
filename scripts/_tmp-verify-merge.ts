import { prisma } from '@/server/db/prisma';
import { listMergeCandidates, mergeSites, readMergeLog, undoMerge } from '@/server/site-merge';
import { readSiteAliases } from '@/server/site-alias';
import { runSharedSync } from '@/server/shared-excel-sync';
import { readAutoCreateLog } from '@/server/site-auto-create';

const actor = { userId: null, name: 'verify' };

async function counts() {
  return {
    sites: await prisma.site.count({ where: { kind: 'NORMAL' } }),
    sitesAll: await prisma.site.count(),
    entriesWithSite: await prisma.workEntry.count({ where: { siteId: { not: null } } }),
    entries: await prisma.workEntry.count(),
    autoLog: (await readAutoCreateLog('NORMAL')).length,
    aliases: (await readSiteAliases('NORMAL')).length,
  };
}

async function main() {
  const phase = process.argv[2] ?? 'all';
  console.log('start', JSON.stringify(await counts()));
  const { groups, excluded } = await listMergeCandidates('NORMAL');
  console.log('candidates', groups.length, 'excluded', excluded.length, 'tiers', groups.filter((g) => g.tier === 'certain').length, groups.filter((g) => g.tier === 'check').length);
  if (phase === 'list') return;

  const logIds: string[] = [];
  for (const g of groups) {
    const rep = g.suggestedRepresentativeId;
    const result = await mergeSites({ kind: 'NORMAL', representativeId: rep, mergeIds: g.members.filter((m) => m.id !== rep).map((m) => m.id), actor });
    logIds.push(result.logId);
  }
  console.log('after merge', JSON.stringify(await counts()));
  console.log('candidates after merge', (await listMergeCandidates('NORMAL')).groups.length);

  const before = await counts();
  try {
    const sync = await runSharedSync({ kind: 'NORMAL', scope: 'all' });
    console.log('sync ok', JSON.stringify(sync.counts), 'warnings', sync.warnings.slice(0, 3));
  } catch (e) {
    console.log('sync error', e instanceof Error ? e.message : e);
  }
  const afterSync = await counts();
  console.log('after sync', JSON.stringify(afterSync), 'site delta', afterSync.sites - before.sites);
  console.log('candidates after sync', (await listMergeCandidates('NORMAL')).groups.length);

  for (const id of [...logIds].reverse()) await undoMerge({ logId: id, actor });
  console.log('after undo', JSON.stringify(await counts()));
  const log = await readMergeLog();
  console.log('log entries', log.length, 'undone', log.filter((l) => l.undoneAt).length);
}

main()
  .catch((e) => console.log('ERROR', e))
  .finally(() => prisma.$disconnect());
