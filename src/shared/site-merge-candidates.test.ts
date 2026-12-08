import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSiteMergeGroups, suggestRepresentative, type MergeSiteInput } from './site-merge-candidates';

let seq = 0;
function site(name: string, companyName: string | null = null, kind: 'NORMAL' | 'DAILY' = 'NORMAL'): MergeSiteInput {
  seq += 1;
  return { id: `s${seq}`, name, companyName, kind };
}
function names(groups: Array<{ members: MergeSiteInput[] }>): string[][] {
  return groups.map((group) => group.members.map((member) => member.name).sort());
}

test('末尾の「店」・全角半角・大小の違いは確実な候補になる', () => {
  const { groups } = buildSiteMergeGroups([site('かつや綾瀬'), site('かつや綾瀬店'), site('ＴＳＵＴＡＹＡ下北沢'), site('tsutaya下北沢店')]);
  assert.equal(groups.length, 2);
  assert.ok(groups.every((group) => group.tier === 'certain'));
});

test('ビル付き・休館などの括弧書きの違いは「要確認」の候補になる', () => {
  const { groups } = buildSiteMergeGroups([site('第五太陽'), site('第五太陽ビル'), site('院友会館'), site('院友会館(休館)')]);
  assert.equal(groups.length, 2);
  assert.ok(groups.every((group) => group.tier === 'check'));
});

test('危険な組(A店とA店2号 / 番号違い / 括弧内の店名違い / 含む付き)は候補にしない', () => {
  const { groups } = buildSiteMergeGroups([
    site('魁力屋(一之江店)'),
    site('魁力屋(新宿店)'),
    site('A店'),
    site('A店2号'),
    site('カイズ1'),
    site('カイズ3'),
    site('沼津コース(厚木妻田含む)'),
    site('沼津コース(青葉含む)'),
    site('巣鴨信用金庫本店'),
    site('巣鴨信用金庫大塚支店'),
    site('プラチナタワー'),
    site('プラチナタワー(2号)'),
  ]);
  assert.deepEqual(names(groups), []);
});

test('通常と日雇いは別々に扱い、会社名が違うものは候補にしない', () => {
  assert.equal(buildSiteMergeGroups([site('かつや日吉', null, 'NORMAL'), site('かつや日吉店', null, 'DAILY')]).groups.length, 0);
  const result = buildSiteMergeGroups([site('かつや日吉', 'A社'), site('かつや日吉店', 'B社')]);
  assert.equal(result.groups.length, 0);
  assert.equal(result.cautions.length, 1);
  assert.equal(buildSiteMergeGroups([site('かつや日吉', 'A社'), site('かつや日吉店', null)]).groups.length, 1);
});

test('「統合しない」に指定したグループは出ない', () => {
  const sites = [site('かつや綾瀬'), site('かつや綾瀬店')];
  const first = buildSiteMergeGroups(sites);
  assert.equal(first.groups.length, 1);
  const hidden = buildSiteMergeGroups(sites, { excludedKeys: new Set([first.groups[0].key]) });
  assert.equal(hidden.groups.length, 0);
});

test('代表の提案: 参照が多い → 会社名あり → 入力項目が多い → 古い順', () => {
  const refs = (n: number) => ({ workEntries: n, timeClocks: 0, documents: 0, outlookLogs: 0, members: 0 });
  const base = { companyName: null as string | null, filledFields: 0, createdAt: '2025-01-02T00:00:00.000Z' };
  assert.equal(suggestRepresentative([{ id: 'a', refs: refs(1), ...base }, { id: 'b', refs: refs(5), ...base }]).id, 'b');
  assert.equal(suggestRepresentative([{ id: 'a', refs: refs(1), ...base }, { id: 'b', refs: refs(1), ...base, companyName: 'X社' }]).id, 'b');
  assert.equal(suggestRepresentative([{ id: 'a', refs: refs(1), ...base }, { id: 'b', refs: refs(1), ...base, filledFields: 3 }]).id, 'b');
  assert.equal(suggestRepresentative([{ id: 'a', refs: refs(1), ...base }, { id: 'b', refs: refs(1), ...base, createdAt: '2025-01-01T00:00:00.000Z' }]).id, 'b');
});
