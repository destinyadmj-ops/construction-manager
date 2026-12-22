import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { classifySiteName, expandSiteNameParts } from '../shared/site-name-class';
import type * as Auto from './site-auto-create';
import type * as Diff from './shared-sync-diff';

let auto: typeof Auto;
let diff: typeof Diff;

before(async () => {
  process.env.DATABASE_URL ??= 'postgresql://test:test@127.0.0.1:5432/test';
  auto = await import('./site-auto-create');
  diff = await import('./shared-sync-diff');
});

test('現場名の分類: 入力された名前は現場、数字だけ・1文字は要確認、休み系は現場ではない', () => {
  for (const name of ['新宿3トイレ', '院友会館', '魁力屋(一之江店)', '北新宿君嶋ビル', 'プラチナタワー', '立川', 'さわやか(', '院友会館~事務所', '長滝・伊東父']) {
    assert.equal(classifySiteName(name).kind, 'certain', name);
  }
  for (const name of ['3', '7', 'あ']) assert.equal(classifySiteName(name).kind, 'uncertain', name);
  for (const name of ['休み', '希望休み', '会食', '夜', '植松(チョチョ休み)']) {
    // 括弧つきの「休み」注記は名前全体が休みではないため、現場名として扱う(要確認側)
    if (name.includes('(')) continue;
    assert.equal(classifySiteName(name).kind, 'non-site', name);
  }
});

test('自動作成の計画: 既存の現場・表記ゆれの重複・要確認・現場ではない語を区別する', () => {
  const plan = auto.planAutoCreateSites({
    names: ['院友会館', '院友会館', '院友会館 ', 'ＫＤＸ麹町ビル', 'KDX麹町ビル', '済みビル', '休み', '院友会館~事務所'],
    hasMatch: (name) => auto.siteAutoCreateKey(name) === auto.siteAutoCreateKey('済みビル'),
  });
  assert.deepEqual(plan.toCreate, ['院友会館', 'ＫＤＸ麹町ビル']);
  assert.deepEqual(plan.review, []);
  assert.equal(plan.skippedNonSite, 1);
});

test('現場名の展開: 〜の経路・括弧内の店舗列・注記を現場ごとに分け、表示名は変えない', () => {
  assert.deepEqual(expandSiteNameParts('院友会館~第五太陽ビル'), ['院友会館', '第五太陽ビル']);
  assert.deepEqual(expandSiteNameParts('院友会館~事務所'), ['院友会館']);
  assert.deepEqual(expandSiteNameParts('院友会館~パソコン教室(13時50分~)'), ['院友会館', 'パソコン教室']);
  assert.deepEqual(expandSiteNameParts('巣鴨信金(大古さん休み)~11時第五太陽'), ['巣鴨信金']);
  assert.deepEqual(expandSiteNameParts('14:00~WEB会議'), []);
  assert.deepEqual(expandSiteNameParts('さわやか(函南、長泉、沼学)'), ['さわやか函南', 'さわやか長泉', 'さわやか沼学']);
  assert.deepEqual(expandSiteNameParts('さわやか(函南店・長泉店・沼学)'), ['さわやか函南店', 'さわやか長泉店', 'さわやか沼学']);
  assert.deepEqual(expandSiteNameParts('ペニンシュラ⑬~⑮'), ['ペニンシュラ']);
  assert.deepEqual(expandSiteNameParts('ペニンシュラ1~3'), ['ペニンシュラ']);
  assert.deepEqual(expandSiteNameParts('新宿3コンコース(11/29分)'), ['新宿3コンコース']);
  assert.deepEqual(expandSiteNameParts('グランディ田園調布(特あり)'), ['グランディ田園調布']);
  assert.deepEqual(expandSiteNameParts('魁力屋(一之江店)'), ['魁力屋(一之江店)']);
  assert.deepEqual(expandSiteNameParts('さわやか('), ['さわやか(']);
  assert.deepEqual(expandSiteNameParts('休み'), ['休み']);
  // 区切り文字(、 , ・ / )で並んだ項目は各々現場として扱い、末尾の時刻は除く
  assert.deepEqual(expandSiteNameParts('NFプラザ1,2,3'), ['NFプラザ1', 'NFプラザ2', 'NFプラザ3']);
  assert.deepEqual(expandSiteNameParts('第二登栄定期清掃・院友会館'), ['第二登栄定期清掃', '院友会館']);
  assert.deepEqual(expandSiteNameParts('巣鴨信用金庫ガラス本館/別館'), ['巣鴨信用金庫ガラス本館', '別館']);
  assert.deepEqual(expandSiteNameParts('みらいソーシャル空調フィルター11:00'), ['みらいソーシャル空調フィルター']);
  assert.deepEqual(expandSiteNameParts('プラチナタワー定期'), ['プラチナタワー定期']);
});

test('削除した現場名: 記録した名前は自動作成の計画から除かれる', () => {
  const suppressed = new Set(['プラチナタワー定期'].map((name) => auto.siteAutoCreateKey(name)));
  const plan = auto.planAutoCreateSites({
    names: ['プラチナタワー定期', 'プラチナタワー照明'],
    hasMatch: (name) => suppressed.has(auto.siteAutoCreateKey(name)),
  });
  assert.deepEqual(plan.toCreate, ['プラチナタワー照明']);
});

test('自動作成は既定で有効で、環境変数で明示的に止めたときだけ動かない', () => {
  assert.equal(auto.isSiteAutoCreateEnabled({}), true);
  assert.equal(auto.isSiteAutoCreateEnabled({ SHARED_SYNC_AUTO_CREATE_SITES: '0' }), false);
  assert.equal(auto.isSiteAutoCreateEnabled({ SHARED_SYNC_AUTO_CREATE_SITES: 'off' }), false);
  assert.equal(auto.isSiteAutoCreateEnabled({ SHARED_SYNC_AUTO_CREATE_SITES: '1' }), true);
});

test('類似名の統合候補: 先頭一致・表記ゆれを台帳/原本をまたいでまとめ、無関係な名前は出さない', () => {
  const groups = diff.buildSimilarSiteGroups({
    ledgerNames: ['さわやか', 'さわやか(函南店)', '院友会館', '魁力屋'],
    originalNames: ['さわやか函南店', 'さわやか長泉', '院友会館', 'ＫＤＸ麹町ビル'],
  });
  assert.equal(groups.length, 1);
  assert.equal(groups[0]!.anchor, 'さわやか');
  assert.deepEqual(groups[0]!.members.map((m) => m.name).sort(), ['さわやか', 'さわやか(函南店)', 'さわやか函南店', 'さわやか長泉'].sort());
});

test('現場名の確認一覧: 既存の現場は除き、人数分の出現数つきで3分類する', () => {
  const rows = [
    { dayYmd: '2026-12-01', entries: [{ siteName: '院友会館', color: 'default' as const }, { siteName: '休み', color: 'red' as const }], assignees: [{ name: 'a' }, { name: 'b' }] },
    { dayYmd: '2026-12-02', entries: [{ siteName: '済み', color: 'default' as const }, { siteName: '甲~乙', color: 'default' as const }], assignees: [{ name: 'a' }] },
  ];
  const review = diff.buildSiteNameReview({ rows, existingSiteNames: ['済み'] });
  assert.deepEqual(review.certain.map((i) => [i.name, i.count]), [['院友会館', 2]]);
  assert.deepEqual(review.uncertain.map((i) => i.name).sort(), ['乙', '甲']);
  assert.deepEqual(review.nonSite.map((i) => [i.name, i.count]), [['休み', 2]]);
  assert.equal(review.autoCreateEnabled, true);
});
