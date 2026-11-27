// 週予定(作業表☆)の項目名を「現場として確実」「要確認」「現場ではない語」に分類する純粋関数。
// 現場の自動作成(SHARED_SYNC_AUTO_CREATE_SITES=1 のときだけ)は「確実」だけを対象にし、迷うものは作らず要確認へ回す。

export type SiteNameClass = 'certain' | 'uncertain' | 'non-site';

export type SiteNameClassification = { kind: SiteNameClass; reason: string };

const NON_SITE_EXACT = new Set(
  [
    '休み',
    '休',
    '希望休み',
    '希望休',
    '有給',
    '有休',
    '公休',
    '振休',
    '代休',
    '半休',
    '午前休',
    '午後休',
    '夏季休暇',
    '特別休暇',
    '会食',
    '事務所',
    '社内会議',
    '会議',
    '面接',
    '研修',
    '夜',
    '昼',
    '昼夜',
    '夜勤',
  ].map((word) => word.toLowerCase()),
);

const CIRCLED_NUMBER = /[\u2460-\u2487\u24EA\u2776-\u277F\u3251-\u325F\u32B1-\u32BF]/;

function isUnbalancedParens(name: string): boolean {
  const open = (name.match(/[(（]/g) ?? []).length;
  const close = (name.match(/[)）]/g) ?? []).length;
  return open !== close;
}

function stripParenBlocks(name: string): string {
  let out = '';
  let depth = 0;
  for (const ch of name) {
    if (ch === '(' || ch === '（') depth += 1;
    else if ((ch === ')' || ch === '）') && depth > 0) depth -= 1;
    else if (depth === 0) out += ch;
  }
  return out;
}

export function classifySiteName(rawName: string): SiteNameClassification {
  const name = rawName.normalize('NFKC').trim();
  if (!name) return { kind: 'non-site', reason: '空' };
  const compact = name.replace(/\s+/g, '').toLowerCase();
  if (NON_SITE_EXACT.has(compact)) return { kind: 'non-site', reason: '現場ではない語(休み・会議など)' };
  if (/(休み|休暇)$/.test(compact) || /^(有給|有休)/.test(compact)) return { kind: 'non-site', reason: '現場ではない語(休み系)' };

  if (/[~〜～]/.test(name)) return { kind: 'uncertain', reason: '〜でつないだ移動・続き(現場を2つ含む可能性)' };
  if (isUnbalancedParens(rawName.normalize('NFKC'))) return { kind: 'uncertain', reason: '括弧が閉じていない' };
  if (CIRCLED_NUMBER.test(rawName)) return { kind: 'uncertain', reason: '丸数字(階・番号などの注記の可能性)' };
  if (/[(（]\s*\d{1,2}\s*[\/月]\s*\d{1,2}/.test(name)) return { kind: 'uncertain', reason: '括弧内に日付(注記の可能性)' };
  if (/[(（][^)）]*[、,，・\/／][^)）]*[)）]/.test(name)) return { kind: 'uncertain', reason: '括弧内に複数の名前(1現場か複数現場か)' };
  if (/^\d{1,2}\s*[:時]/.test(name) || /\d{1,2}:\d{2}/.test(name)) return { kind: 'uncertain', reason: '時刻つき(予定・会議の可能性)' };
  if (/^\d+$/.test(compact) || [...compact].length <= 2) return { kind: 'uncertain', reason: '短すぎる/数字だけ' };
  if (/[、,，・\/／]/.test(stripParenBlocks(name))) return { kind: 'uncertain', reason: '区切り文字を含む(複数名の可能性)' };
  return { kind: 'certain', reason: '' };
}
