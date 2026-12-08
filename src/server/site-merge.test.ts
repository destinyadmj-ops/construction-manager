import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type * as Merge from './site-merge';
import type * as Registry from './site-registry';
import type * as Auto from './site-auto-create';
import type * as Alias from './site-alias';
import type { PrismaClient } from '../generated/prisma';

// 実DBを使う統合テスト。ローカルのテスト用DB(localhost/127.0.0.1)を SITE_MERGE_TEST_DB_URL で明示したときだけ動く(本番DBへは絶対に接続しない)。
// 例: SITE_MERGE_TEST_DB_URL=postgresql://masterhub:masterhub@127.0.0.1:5433/masterhub npx tsx --test src/server/site-merge.test.ts
const testDbUrl = (process.env.SITE_MERGE_TEST_DB_URL ?? '').trim();
function isLocalUrl(value: string): boolean {
  try {
    return ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(new URL(value).hostname);
  } catch {
    return false;
  }
}
const enabled = testDbUrl !== '' && isLocalUrl(testDbUrl);

let merge: typeof Merge;
let registry: typeof Registry;
let auto: typeof Auto;
let alias: typeof Alias;
let prisma: PrismaClient;

const tag = `SMT${Date.now().toString(36)}`;
const actor = { userId: null, name: 'テスト' };
const settingKeys = ['site-merge:aliases', 'site-merge:excluded', 'site-merge:log', 'site-auto-create:log:normal'];
const savedSettings = new Map<string, unknown>();
const createdSiteIds: string[] = [];
const createdUserIds: string[] = [];
let partnerId = '';

before(async () => {
  if (!enabled) return;
  process.env.DATABASE_URL = testDbUrl;
  process.env.DIRECT_URL = testDbUrl;
  ({ prisma } = await import('./db/prisma'));
  merge = await import('./site-merge');
  registry = await import('./site-registry');
  auto = await import('./site-auto-create');
  alias = await import('./site-alias');
  await prisma.user.upsert({ where: { id: alias.GLOBAL_UI_SETTINGS_USER_ID }, create: { id: alias.GLOBAL_UI_SETTINGS_USER_ID, name: 'MASTER_HUB_GLOBAL' }, update: {} });
  for (const key of settingKeys) savedSettings.set(key, await alias.readGlobalJson(key));
  partnerId = (await prisma.partner.create({ data: { name: `${tag}-partner` } })).id;
});

after(async () => {
  if (!enabled) return;
  await prisma.outlookSendLog.deleteMany({ where: { partnerId } });
  await prisma.partner.deleteMany({ where: { id: partnerId } });
  await prisma.workEntry.deleteMany({ where: { userId: { in: createdUserIds } } });
  await prisma.site.deleteMany({ where: { name: { startsWith: tag } } });
  await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
  for (const key of settingKeys) {
    const value = savedSettings.get(key);
    if (value === null || value === undefined) await prisma.userUiSetting.deleteMany({ where: { userId: alias.GLOBAL_UI_SETTINGS_USER_ID, key } });
    else await alias.writeGlobalJson(key, value);
  }
  await prisma.$disconnect();
});

async function setup(label: string) {
  const u1 = await prisma.user.create({ data: { name: `${tag}-u1-${label}` } });
  const u2 = await prisma.user.create({ data: { name: `${tag}-u2-${label}` } });
  createdUserIds.push(u1.id, u2.id);
  const rep = await prisma.site.create({ data: { name: `${tag}${label}現場`, kind: 'NORMAL', address: '代表住所' } });
  const src = await prisma.site.create({ data: { name: `${tag}${label}現場店`, kind: 'NORMAL', phone: '03-0000-0000', companyName: 'テスト会社' } });
  createdSiteIds.push(rep.id, src.id);
  const entry = await prisma.workEntry.create({ data: { userId: u1.id, startAt: new Date('2026-01-01T00:00:00Z'), siteId: src.id } });
  const clock = await prisma.timeClock.create({ data: { userId: u1.id, siteId: src.id, inAt: new Date('2026-01-01T00:00:00Z') } });
  const doc = await prisma.storedDocument.create({ data: { siteId: src.id, kind: 'REPORT', fileName: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 1, storedPath: `${tag}/a.pdf` } });
  const mail = await prisma.outlookSendLog.create({ data: { siteId: src.id, partnerId, kind: 'REPORT', status: 'SENT', toEmail: 'a@example.com', subject: 's' } });
  await prisma.siteMember.createMany({ data: [{ siteId: rep.id, userId: u1.id }, { siteId: src.id, userId: u1.id }, { siteId: src.id, userId: u2.id }] });
  return { u1, u2, rep, src, entry, clock, doc, mail };
}

test('候補に出る → 統合で付け替え・重複メンバー集約・Cascadeで消えない → 取り消しで元通り', { skip: !enabled }, async () => {
  const s = await setup('A');
  const { groups } = await merge.listMergeCandidates('NORMAL');
  const group = groups.find((item) => item.members.some((member) => member.id === s.rep.id));
  assert.ok(group, '候補に出る');
  assert.equal(group.members.length, 2);
  assert.equal(group.members.find((member) => member.id === s.src.id)?.total, 6);

  const result = await merge.mergeSites({ kind: 'NORMAL', representativeId: s.rep.id, mergeIds: [s.src.id], actor });
  assert.equal(await prisma.site.count({ where: { id: s.src.id } }), 0);
  assert.equal((await prisma.workEntry.findUnique({ where: { id: s.entry.id } }))?.siteId, s.rep.id);
  assert.equal((await prisma.timeClock.findUnique({ where: { id: s.clock.id } }))?.siteId, s.rep.id);
  assert.equal((await prisma.storedDocument.findUnique({ where: { id: s.doc.id } }))?.siteId, s.rep.id);
  // OutlookSendLog は Cascade 削除の対象。消えずに代表へ付け替わっていること
  assert.equal((await prisma.outlookSendLog.findUnique({ where: { id: s.mail.id } }))?.siteId, s.rep.id);
  const members = await prisma.siteMember.findMany({ where: { siteId: s.rep.id } });
  assert.deepEqual(members.map((m) => m.userId).sort(), [s.u1.id, s.u2.id].sort());
  const repAfter = await prisma.site.findUnique({ where: { id: s.rep.id } });
  assert.equal(repAfter?.address, '代表住所');
  assert.equal(repAfter?.phone, '03-0000-0000');
  assert.equal(repAfter?.companyName, 'テスト会社');

  // 旧名は代表へ結び付き、同期の自動作成でも作り直されない
  const match = await registry.findMatchingSite({ name: `${tag}A現場店`, companyName: 'テスト会社', kind: 'NORMAL' });
  assert.equal(match.site?.id, s.rep.id);
  assert.equal(match.site?.name, `${tag}A現場`);
  const matcher = await registry.createSiteMatcher('NORMAL');
  assert.equal(matcher({ name: `${tag}A現場店`, companyName: 'テスト会社' }).site?.id, s.rep.id);
  const control = await auto.ensureAutoCreatedSites({ kind: 'NORMAL', names: [`${tag}新規ビル`] });
  assert.equal(control.created, 1, '対照: 旧名でない新しい名前は作られる');
  const recreated = await auto.ensureAutoCreatedSites({ kind: 'NORMAL', names: [`${tag}A現場店`] });
  assert.equal(recreated.created, 0);
  assert.equal(await prisma.site.count({ where: { name: `${tag}A現場店` } }), 0);

  const undo = await merge.undoMerge({ logId: result.logId, actor });
  assert.equal(undo.restoredSites, 1);
  const restored = await prisma.site.findUnique({ where: { id: s.src.id } });
  assert.equal(restored?.name, `${tag}A現場店`);
  assert.equal(restored?.phone, '03-0000-0000');
  assert.equal((await prisma.workEntry.findUnique({ where: { id: s.entry.id } }))?.siteId, s.src.id);
  assert.equal((await prisma.timeClock.findUnique({ where: { id: s.clock.id } }))?.siteId, s.src.id);
  assert.equal((await prisma.storedDocument.findUnique({ where: { id: s.doc.id } }))?.siteId, s.src.id);
  assert.equal((await prisma.outlookSendLog.findUnique({ where: { id: s.mail.id } }))?.siteId, s.src.id);
  assert.deepEqual((await prisma.siteMember.findMany({ where: { siteId: s.src.id } })).map((m) => m.userId).sort(), [s.u1.id, s.u2.id].sort());
  assert.deepEqual((await prisma.siteMember.findMany({ where: { siteId: s.rep.id } })).map((m) => m.userId), [s.u1.id]);
  const repRestored = await prisma.site.findUnique({ where: { id: s.rep.id } });
  assert.equal(repRestored?.phone, null);
  assert.equal(repRestored?.companyName, null);
  assert.equal(repRestored?.address, '代表住所');
  // 取り消し後は旧名のaliasが消え、旧名は元の現場に一致する
  assert.equal((await alias.readSiteAliases('NORMAL')).filter((item) => item.name === `${tag}A現場店`).length, 0);
  assert.equal((await registry.findMatchingSite({ name: `${tag}A現場店`, companyName: 'テスト会社', kind: 'NORMAL' })).site?.id, s.src.id);
  await assert.rejects(() => merge.undoMerge({ logId: result.logId, actor }), /既に取り消され/);
});

test('「統合しない」に指定したグループは再び出ず、解除すると出る', { skip: !enabled }, async () => {
  const s = await setup('B');
  const before = (await merge.listMergeCandidates('NORMAL')).groups.find((group) => group.members.some((member) => member.id === s.rep.id));
  assert.ok(before);
  await merge.setGroupExcluded(before.key, true);
  assert.equal((await merge.listMergeCandidates('NORMAL')).groups.some((group) => group.key === before.key), false);
  await merge.setGroupExcluded(before.key, false);
  assert.equal((await merge.listMergeCandidates('NORMAL')).groups.some((group) => group.key === before.key), true);
});

test('不正な指定(代表を統合対象に含む/存在しないID)は何も変えない', { skip: !enabled }, async () => {
  const s = await setup('C');
  await assert.rejects(() => merge.mergeSites({ kind: 'NORMAL', representativeId: s.rep.id, mergeIds: [s.rep.id], actor }), /含められません/);
  await assert.rejects(() => merge.mergeSites({ kind: 'NORMAL', representativeId: s.rep.id, mergeIds: [s.src.id, 'no-such-site'], actor }), /見つかりません/);
  assert.equal(await prisma.site.count({ where: { id: { in: [s.rep.id, s.src.id] } } }), 2);
  assert.equal((await prisma.outlookSendLog.findUnique({ where: { id: s.mail.id } }))?.siteId, s.src.id);
});
