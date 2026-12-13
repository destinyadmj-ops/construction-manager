'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useSchedulePermissions } from '../../user-gate';
import type { DiffAppItem, DiffCell, SharedSyncDiffReport } from '@/server/shared-sync-diff';

const btn =
  'rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-xs hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:bg-zinc-800';
const input = 'rounded-md border border-zinc-300 bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-900';

const ORIGIN_LABEL: Record<DiffAppItem['origin'], string> = {
  sync: '同期済み(次回同期で原本に揃う)',
  'sync-edited': 'アプリで編集した同期予定(保護)',
  unmarked: '印なし(旧同期の残りか手入力。区別不可)',
};

const USER_REASON_LABEL = {
  'no-user': 'ユーザーが存在しない',
  hidden: 'ユーザーはいるが週予定に表示しない設定',
  'beyond-limit': '表示人数の上限(200人)を超えて一覧から外れている',
} as const;

function itemLabel(name: string, color: 'default' | 'red') {
  return color === 'red' ? `${name}(赤)` : name;
}

function AppItemView({ item }: { item: DiffAppItem }) {
  return (
    <span>
      {itemLabel(item.summary, item.color)}
      <span className="ml-1 text-zinc-500">[{ORIGIN_LABEL[item.origin]}{item.userVisible ? '' : ' / 非表示ユーザー'}]</span>
      {item.hint ? <span className="ml-1 text-amber-700 dark:text-amber-300">{item.hint}</span> : null}
    </span>
  );
}

function CellView({ cell }: { cell: DiffCell }) {
  return (
    <tr className="border-t border-zinc-200 align-top dark:border-zinc-800">
      <td className="px-2 py-1 whitespace-nowrap">{cell.userName}</td>
      <td className="px-2 py-1 whitespace-nowrap">{cell.day}</td>
      <td className="px-2 py-1">{cell.original.map((i) => itemLabel(i.name, i.color)).join(' / ') || '-'}</td>
      <td className="px-2 py-1">{cell.app.map((i) => itemLabel(i.summary, i.color)).join(' / ') || '-'}</td>
      <td className="px-2 py-1 space-y-0.5">
        {cell.missing.map((i) => (
          <div key={`m-${i.name}-${i.color}`} className="text-rose-700 dark:text-rose-300">原本にあり・アプリに無い: {itemLabel(i.name, i.color)}</div>
        ))}
        {cell.extra.map((i) => (
          <div key={`e-${i.id}`} className="text-sky-700 dark:text-sky-300">アプリにあり・原本に無い: <AppItemView item={i} /></div>
        ))}
        {cell.differs.map((d) => (
          <div key={`d-${d.app.id}`} className="text-amber-700 dark:text-amber-300">
            内容が違う: 原本「{itemLabel(d.original.name, d.original.color)}」 / アプリ「{itemLabel(d.app.summary, d.app.color)}」
          </div>
        ))}
      </td>
    </tr>
  );
}

// 原本(作業表☆)とアプリの週予定を突き合わせる読み取り専用の確認ページ。削除や更新はしない。
function NameList({ title, items }: { title: string; items: SharedSyncDiffReport['siteNames']['certain'] }) {
  if (items.length === 0) return null;
  return (
    <details className="rounded-md border border-zinc-300 p-2 dark:border-zinc-700">
      <summary className="cursor-pointer font-semibold">{title}({items.length}件)</summary>
      <ul className="mt-1 max-h-80 overflow-y-auto pl-4">
        {items.map((i) => (
          <li key={i.name}>
            {i.name} <span className="text-zinc-500">×{i.count}{i.reason ? ` / ${i.reason}` : ''}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

function SimilarGroups({ groups }: { groups: SharedSyncDiffReport['similarGroups'] }) {
  if (groups.length === 0) return null;
  const label = { ledger: '台帳', original: '原本のみ', both: '台帳+原本' } as const;
  return (
    <details className="rounded-md border border-zinc-300 p-2 dark:border-zinc-700">
      <summary className="cursor-pointer font-semibold">名前の先頭が同じ組({groups.length}組・要注意: 別の現場の可能性が高く、ここからは統合できません)</summary>
      <div className="mt-1 max-h-96 space-y-2 overflow-y-auto">
        {groups.map((g) => (
          <div key={g.anchor}>
            <div className="font-medium">{g.anchor}</div>
            <ul className="pl-4">
              {g.members.map((m) => (
                <li key={m.name}>{m.name} <span className="text-zinc-500">{label[m.source]}</span></li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </details>
  );
}

function SiteNameSection({ names, autoCreated, similarGroups }: { names: SharedSyncDiffReport['siteNames']; autoCreated: SharedSyncDiffReport['autoCreated']; similarGroups: SharedSyncDiffReport['similarGroups'] }) {
  return (
    <div className="space-y-2">
      <div className="font-semibold">
        現場台帳に無い原本の名前(自動作成: {names.autoCreateEnabled ? '有効' : '無効(表示のみ・作成しません、SHARED_SYNC_AUTO_CREATE_SITES=0)'})
      </div>
      <NameList title="自動作成の候補(確実)" items={names.certain} />
      <NameList title="要確認(作成しない)" items={names.uncertain} />
      <NameList title="現場ではない語(作成しない)" items={names.nonSite} />
      <div>
        同じ現場の表記ゆれの統合候補は <Link href="/site-ledger/site-merge" className="text-sky-700 underline dark:text-sky-300">現場の統合画面</Link> で確認・承認します(承認したものだけ統合・取り消し可)。
      </div>
      <SimilarGroups groups={similarGroups} />
      {autoCreated.length > 0 ? (
        <details className="rounded-md border border-zinc-300 p-2 dark:border-zinc-700">
          <summary className="cursor-pointer font-semibold">自動作成の記録(直近 {autoCreated.length} 件)</summary>
          <ul className="mt-1 max-h-60 overflow-y-auto pl-4">
            {autoCreated.map((a) => (
              <li key={a.siteId}>{a.name} <span className="text-zinc-500">{a.createdAt}</span></li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

// 原本(作業表☆)とアプリの週予定を突き合わせる読み取り専用の確認ページ。削除や更新はしない。
export default function SharedDiffPage() {
  const { hasScheduleEditPermission, loaded } = useSchedulePermissions();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [report, setReport] = useState<SharedSyncDiffReport | null>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [user, setUser] = useState('');

  const load = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const qs = new URLSearchParams();
      if (from) qs.set('from', from);
      if (to) qs.set('to', to);
      const r = await fetch(`/api/sites/shared-sync/diff?${qs.toString()}`, { cache: 'no-store' });
      const j = (await r.json().catch(() => null)) as (SharedSyncDiffReport & { ok?: boolean; error?: string }) | null;
      if (!r.ok || !j?.ok) {
        setMsg(`取得に失敗しました: ${j?.error ?? r.status}`);
        return;
      }
      setReport(j);
      if (!j.source) setMsg('原本(作業表☆)が見つかりません。');
    } catch (e) {
      setMsg(e instanceof Error ? `取得に失敗しました: ${e.message}` : '取得に失敗しました');
    } finally {
      setBusy(false);
    }
  };

  const cells = report ? report.cells.filter((c) => !user.trim() || c.userName.replace(/\s+/g, '').includes(user.replace(/\s+/g, ''))) : [];

  return (
    <div className="mx-auto max-w-6xl space-y-4 p-6">
      <div className="flex items-center justify-between">
        <h1 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">原本とアプリの差分(読み取り専用)</h1>
        <Link href="/site-ledger" className="text-xs text-sky-700 underline dark:text-sky-300">
          現場台帳へ戻る
        </Link>
      </div>
      <p className="text-xs text-zinc-600 dark:text-zinc-300">
        同期と同じ入手元の原本とアプリの週予定を比べます。表示するだけで、予定の削除・更新はしません。
      </p>
      {loaded && !hasScheduleEditPermission ? (
        <div className="text-xs text-amber-700 dark:text-amber-300">編集権限が必要です。</div>
      ) : (
        <div className="flex flex-wrap items-end gap-2 text-xs">
          <label className="flex flex-col gap-1">開始日<input type="date" className={input} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="flex flex-col gap-1">終了日<input type="date" className={input} value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <label className="flex flex-col gap-1">人名で絞り込み<input className={input} value={user} onChange={(e) => setUser(e.target.value)} placeholder="例: 相原" /></label>
          <button type="button" className={btn} disabled={busy || !loaded} onClick={() => void load()} data-testid="shared-diff-load">
            {busy ? '取得中…' : '差分を取得'}
          </button>
        </div>
      )}
      {msg ? <div className="text-xs text-zinc-700 dark:text-zinc-200">{msg}</div> : null}
      {report?.source ? (
        <div className="space-y-3 text-xs text-zinc-800 dark:text-zinc-200" data-testid="shared-diff-result">
          <div>
            原本: {report.source.fileName}({report.source.kind === 'upload' ? '会社PCから受信' : '共有フォルダ'} / 更新 {new Date(report.source.mtimeMs).toLocaleString('ja-JP')}) / 期間 {report.range?.from} 〜 {report.range?.to}
          </div>
          <div>
            差分のあるセル {report.counts.cells} / 原本のみ {report.counts.missing} / アプリのみ {report.counts.extra}
            (同期済み {report.counts.extraSync}・編集済み {report.counts.extraSyncEdited}・印なし {report.counts.extraUnmarked}) / 内容違い {report.counts.differs}
          </div>
          {report.userIssues.length > 0 ? (
            <div className="rounded-md border border-amber-300 p-2 dark:border-amber-700">
              <div className="font-semibold">原本に載っているのに週予定の一覧に出ない人</div>
              <ul className="list-disc pl-5">
                {report.userIssues.map((u) => (
                  <li key={u.name}>{u.name}: {USER_REASON_LABEL[u.reason]}(原本の予定 {u.originalEntryCount} 件)</li>
                ))}
              </ul>
            </div>
          ) : null}
          <SiteNameSection names={report.siteNames} autoCreated={report.autoCreated} similarGroups={report.similarGroups} />
          <div className="overflow-x-auto">
            <table className="w-full min-w-[800px] text-left">
              <thead>
                <tr className="text-zinc-500">
                  <th className="px-2 py-1">人</th>
                  <th className="px-2 py-1">日</th>
                  <th className="px-2 py-1">原本</th>
                  <th className="px-2 py-1">アプリ</th>
                  <th className="px-2 py-1">差分</th>
                </tr>
              </thead>
              <tbody>
                {cells.map((c) => (
                  <CellView key={`${c.userName}|${c.day}`} cell={c} />
                ))}
              </tbody>
            </table>
            {cells.length === 0 ? <div className="p-2">差分はありません。</div> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
