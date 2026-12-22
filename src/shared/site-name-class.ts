// 週予定(作業表☆)の項目名を「現場として確実」「要確認」「現場ではない語」に分類する純粋関数。
// 現場の自動作成(既定有効、SHARED_SYNC_AUTO_CREATE_SITES=0 で停止)は「確実」だけを対象にする。
// 入力された名前は原則として現場とみなす(休み系は除く・数字だけ/1文字は要確認)。不要な現場は現場詳細から削除できる。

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

const PAREN_BLOCK = /[(（]([^()（）]*)[)）]/g;
const ANNOTATION_PAREN = /^\s*\d{1,2}\s*[\/月]\s*\d{1,2}|\d\s*(?:時|分|:)|休み|特あり|予定|午前|午後|変更|確認|済|^\s*仮\s*$/;
const TIME_PREFIX = /^\d{1,2}(?::\d{2}|時(?:\d{1,2}分|半)?)\s*/;
const LIST_DELIMITER = /[、,，・\/／]/;
const TRAILING_TIME = /\s*(?:\d{1,2}:\d{2}|\d{1,2}時(?:\d{1,2}分|半)?)\s*$/;

// 括弧の外にある区切り文字で分ける(括弧内の列は別処理)。
function splitTopLevel(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of text) {
    if (ch === '(' || ch === '（') depth += 1;
    else if ((ch === ')' || ch === '）') && depth > 0) depth -= 1;
    if (depth === 0 && LIST_DELIMITER.test(ch)) {
      out.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  out.push(current);
  return out.map((part) => part.trim()).filter(Boolean);
}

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
    const cleaned = piece.replace(TRAILING_TIME, '').trim();
    if (!cleaned) continue;
    const listed = cleaned.match(/^(.+?)[(（]([^()（）]+)[)）]$/);
    const stores = listed ? listed[2]!.split(LIST_DELIMITER).map((store) => store.trim()).filter(Boolean) : [];
    if (listed && stores.length >= 2) {
      parts.push(...stores.map((store) => `${listed[1]!.trim()}${store}`));
      continue;
    }
    const fragments = splitTopLevel(cleaned);
    if (fragments.length <= 1) {
      parts.push(cleaned);
      continue;
    }
    // 「NFプラザ1,2,3」のように数字だけの断片は直前の名前の末尾の数字と差し替える
    let previous = '';
    for (const fragment of fragments) {
      if (/^\d+$/.test(fragment) && /[^\d]\d+$/.test(previous)) {
        const next = previous.replace(/\d+$/, fragment);
        parts.push(next);
        previous = next;
      } else {
        parts.push(fragment);
        previous = fragment;
      }
    }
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

  if (/^\d+$/.test(compact) || [...compact].length <= 1) return { kind: 'uncertain', reason: '短すぎる/数字だけ' };
  return { kind: 'certain', reason: '' };
}
