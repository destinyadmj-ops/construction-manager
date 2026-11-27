// 週予定(作業表☆)の項目名を「現場として確実」「要確認」「現場ではない語」に分類する純粋関数。
// 現場の自動作成(既定有効、SHARED_SYNC_AUTO_CREATE_SITES=0 で停止)は「確実」だけを対象にし、迷うものは作らず要確認へ回す。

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

const PAREN_BLOCK = /[(（]([^()（）]*)[)）]/g;
const ANNOTATION_PAREN = /^\s*\d{1,2}\s*[\/月]\s*\d{1,2}|\d\s*(?:時|分|:)|休み|特あり|予定|午前|午後|変更|確認|済|^\s*仮\s*$/;
const TIME_PREFIX = /^\d{1,2}(?::\d{2}|時(?:\d{1,2}分|半)?)\s*/;
const LIST_DELIMITER = /[、,，・\/／]/;

// セル内の1項目を「現場台帳に載せる現場名」へ展開する(表示名は変えない)。
// 丸数字以降・日付/時刻/休み等の括弧注記・数字範囲を除き、〜の経路と括弧内の店舗列を現場ごとに分ける。展開が無ければ元の名前だけを返す。
export function expandSiteNameParts(rawName: string): string[] {
  const original = rawName.trim();
  if (!original) return [];
  let name = original;
  const circledAt = name.search(CIRCLED_NUMBER);
  if (circledAt > 0) name = name.slice(0, circledAt).trim();
  name = name
    .replace(PAREN_BLOCK, (block, inner: string) => (ANNOTATION_PAREN.test(inner) ? '' : block))
    .replace(/\d+\s*[~〜～]\s*\d+/g, '')
    .trim();

  const parts: string[] = [];
  const pieces = name.split(/[~〜～]/).map((piece) => piece.trim());
  for (let index = 0; index < pieces.length; index += 1) {
    const piece = pieces[index]!;
    if (!piece) continue;
    if (TIME_PREFIX.test(piece)) {
      // 時刻だけの断片は、続く予定(会議・現調など)も現場ではないとみなして捨てる
      if (!piece.replace(TIME_PREFIX, '').trim()) index += 1;
      continue;
    }
    const listed = piece.match(/^(.+?)[(（]([^()（）]+)[)）]$/);
    const stores = listed ? listed[2]!.split(LIST_DELIMITER).map((store) => store.trim()).filter(Boolean) : [];
    if (listed && stores.length >= 2) parts.push(...stores.map((store) => `${listed[1]!.trim()}${store}`));
    else parts.push(piece);
  }
  const unique = Array.from(new Set(parts));
  if (unique.length === 1 && unique[0] === original) return unique;
  return unique.filter((part) => classifySiteName(part).kind !== 'non-site');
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
