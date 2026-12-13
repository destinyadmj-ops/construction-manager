'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useSchedulePermissions } from '../../user-gate';
import type { MergeCandidateGroup, MergeCandidateMember } from '@/server/site-merge';

const btn =
  'rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-xs hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:bg-zinc-800';
const dangerBtn = 'rounded-md border border-rose-400 bg-rose-50 px-3 py-1.5 text-xs text-rose-800 hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-rose-700 dark:bg-rose-950 dark:text-rose-200';

type Kind = 'NORMAL' | 'DAILY';
type LogItem = { id: string; at: string; byName: string | null; representativeName: string; mergedNames: string[]; moved: number; undoneAt: string | null };

const TIER_LABEL = { certain: '確実(表記ゆれのみ)', check: '要確認(ビル付き・括弧書きの違い)' } as const;

function refsText(member: MergeCandidateMember) {
  const r = member.refs;
  return `予定${r.workEntries}・打刻${r.timeClocks}・書類${r.documents}・メール${r.outlookLogs}・担当者${r.members}`;
}

function movedText(members: MergeCandidateMember[], representativeId: string) {
  const moving = members.filter((m) => m.id !== representativeId);
  const sum = (pick: (m: MergeCandidateMember) => number) => moving.reduce((total, m) => total + pick(m), 0);
  return `予定${sum((m) => m.refs.workEntries)}件・打刻${sum((m) => m.refs.timeClocks)}件・書類${sum((m) => m.refs.documents)}件・メール履歴${sum((m) => m.refs.outlookLogs)}件・担当者${sum((m) => m.refs.members)}件`;
}

function describe(group: MergeCandidateGroup, representativeId: string) {
  const rep = group.members.find((m) => m.id === representativeId);
  const others = group.members.filter((m) => m.id !== representativeId);
  return `代表(残す): ${rep?.name}\n統合して消える: ${others.map((m) => m.name).join('、')}\n付け替える件数: ${movedText(group.members, representativeId)}`;
}

export default function SiteMergePage() {
  const { hasScheduleEditPermission, loaded } = useSchedulePermissions();
  const [kind, setKind] = useState<Kind>('NORMAL');
  const [groups, setGroups] = useState<MergeCandidateGroup[]>([]);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [log, setLog] = useState<LogItem[]>([]);
  const [rep, setRep] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const r = await fetch(`/api/sites/merge?kind=${kind === 'DAILY' ? 'daily' : 'normal'}`, { cache: 'no-store' });
      const j = (await r.json().catch(() => null)) as { ok?: boolean; error?: string; groups?: MergeCandidateGroup[]; excluded?: string[]; log?: LogItem[] } | null;
      if (!r.ok || !j?.ok || !j.groups) {
        setMsg(`取得に失敗しました: ${j?.error ?? r.status}`);
        return;
      }
      setGroups(j.groups);
      setExcluded(j.excluded ?? []);
      setLog(j.log ?? []);
      setRep(Object.fromEntries(j.groups.map((g) => [g.key, g.suggestedRepresentativeId])));
      setSelected(new Set());
    } catch (e) {
      setMsg(e instanceof Error ? `取得に失敗しました: ${e.message}` : '取得に失敗しました');
    } finally {
      setBusy(false);
    }
  }, [kind]);

  useEffect(() => {
    if (loaded && hasScheduleEditPermission) void load();
  }, [loaded, hasScheduleEditPermission, load]);

  const post = async (body: unknown): Promise<{ ok: boolean; error?: string }> => {
    const r = await fetch('/api/sites/merge', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return ((await r.json().catch(() => null)) ?? { ok: false, error: String(r.status) }) as { ok: boolean; error?: string };
  };

  const mergeGroups = async (targets: MergeCandidateGroup[]) => {
    const summary = targets.map((g) => describe(g, rep[g.key] ?? g.suggestedRepresentativeId)).join('\n\n');
    if (!window.confirm(`${targets.length}組を統合します。よろしいですか?\n(統合後も履歴から取り消せます)\n\n${summary}`)) return;
    setBusy(true);
    setMsg(null);
    let done = 0;
    const failed: string[] = [];
    for (const g of targets) {
      const representativeId = rep[g.key] ?? g.suggestedRepresentativeId;
      const result = await post({ action: 'merge', kind, representativeId, mergeIds: g.members.filter((m) => m.id !== representativeId).map((m) => m.id) });
      if (result.ok) done += 1;
      else failed.push(`${g.members[0]?.name}: ${result.error ?? '失敗'}`);
    }
    setMsg(`${done}組を統合しました。${failed.length > 0 ? `失敗 ${failed.length}組: ${failed.join(' / ')}` : ''}`);
    await load();
  };

  const exclude = async (key: string, value: boolean) => {
    setBusy(true);
    const result = await post({ action: 'exclude', key, excluded: value });
    setMsg(result.ok ? (value ? '「統合しない」に設定しました。' : '候補に戻しました。') : `失敗しました: ${result.error}`);
    await load();
  };

  const undo = async (item: LogItem) => {
    if (!window.confirm(`統合を取り消します。\n代表: ${item.representativeName}\n元に戻す現場: ${item.mergedNames.join('、')}\n付け替えた ${item.moved} 件を元の現場へ戻します。よろしいですか?`)) return;
    setBusy(true);
    const result = await post({ action: 'undo', logId: item.id });
    setMsg(result.ok ? '統合を取り消しました。' : `取り消せませんでした: ${result.error}`);
    await load();
  };

  const toggle = (key: string) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const selectedGroups = groups.filter((g) => selected.has(g.key));

  return (
    <div className="mx-auto max-w-5xl space-y-4 p-6 text-xs text-zinc-800 dark:text-zinc-200">
      <div className="flex items-center justify-between">
        <h1 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">現場の統合(同じ現場の表記ゆれ)</h1>
        <Link href="/site-ledger/shared-diff" className="text-sky-700 underline dark:text-sky-300">原本との差分へ戻る</Link>
      </div>
      <p className="text-zinc-600 dark:text-zinc-300">
        候補を確認し、承認したものだけ統合します(自動では統合しません)。統合すると、予定・打刻・書類・メール履歴・担当者を代表の現場へ移し、統合された現場は台帳から消えます。旧名は記録され、同期でも代表に結び付くので作り直されません。実行後は下の履歴から取り消せます。作業伝票ブックと原本は変更しません。
      </p>
      {loaded && !hasScheduleEditPermission ? <div className="text-amber-700 dark:text-amber-300">編集権限が必要です。</div> : null}
      <div className="flex flex-wrap items-center gap-2">
        {(['NORMAL', 'DAILY'] as const).map((k) => (
          <button key={k} type="button" className={`${btn} ${kind === k ? 'font-semibold ring-1 ring-sky-500' : ''}`} onClick={() => setKind(k)} disabled={busy}>
            {k === 'NORMAL' ? '通常の現場' : '日雇いの現場'}
          </button>
        ))}
        <button type="button" className={btn} onClick={() => void load()} disabled={busy}>{busy ? '処理中…' : '候補を更新'}</button>
        <button type="button" className={dangerBtn} disabled={busy || selectedGroups.length === 0} onClick={() => void mergeGroups(selectedGroups)} data-testid="merge-selected">
          選択した{selectedGroups.length}組をまとめて統合
        </button>
      </div>
      {msg ? <div className="rounded-md border border-zinc-300 p-2 dark:border-zinc-700" data-testid="merge-message">{msg}</div> : null}

      <div className="space-y-2" data-testid="merge-groups">
        {groups.length === 0 ? <div>統合の候補はありません。</div> : null}
        {groups.map((g) => {
          const repId = rep[g.key] ?? g.suggestedRepresentativeId;
          return (
            <div key={g.key} className="rounded-md border border-zinc-300 p-2 dark:border-zinc-700" data-testid="merge-group">
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1">
                  <input type="checkbox" checked={selected.has(g.key)} onChange={() => toggle(g.key)} disabled={busy} />
                  <span className={g.tier === 'certain' ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-700 dark:text-amber-300'}>{TIER_LABEL[g.tier]}</span>
                </label>
                <span className="flex-1" />
                <button type="button" className={btn} disabled={busy} onClick={() => void exclude(g.key, true)}>統合しない</button>
                <button type="button" className={dangerBtn} disabled={busy} onClick={() => void mergeGroups([g])} data-testid="merge-run">統合を実行</button>
              </div>
              <ul className="mt-1 space-y-0.5">
                {g.members.map((m) => (
                  <li key={m.id}>
                    <label className="flex flex-wrap items-center gap-2">
                      <input type="radio" name={`rep-${g.key}`} checked={repId === m.id} onChange={() => setRep((cur) => ({ ...cur, [g.key]: m.id }))} disabled={busy} />
                      <span className="font-medium">{m.name}</span>
                      {m.companyName ? <span className="text-zinc-500">({m.companyName})</span> : null}
                      {repId === m.id ? <span className="rounded bg-sky-100 px-1 text-sky-800 dark:bg-sky-900 dark:text-sky-100">代表(残す){m.id === g.suggestedRepresentativeId ? '・自動提案' : ''}</span> : <span className="text-zinc-500">→ 代表へ統合</span>}
                      <span className="text-zinc-500">{refsText(m)} / 最終更新 {new Date(m.updatedAt).toLocaleDateString('ja-JP')}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>

      {excluded.length > 0 ? (
        <details className="rounded-md border border-zinc-300 p-2 dark:border-zinc-700">
          <summary className="cursor-pointer font-semibold">「統合しない」にした組({excluded.length}件)</summary>
          <ul className="mt-1 space-y-1">
            {excluded.map((key) => (
              <li key={key} className="flex items-center gap-2">
                <span>{key.replace(/^(NORMAL|DAILY):/, '')}</span>
                <button type="button" className={btn} disabled={busy} onClick={() => void exclude(key, false)}>候補に戻す</button>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      <details className="rounded-md border border-zinc-300 p-2 dark:border-zinc-700" open={log.length > 0}>
        <summary className="cursor-pointer font-semibold">統合の履歴(取り消し可能)({log.length}件)</summary>
        <ul className="mt-1 space-y-1" data-testid="merge-log">
          {log.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center gap-2">
              <span>{new Date(item.at).toLocaleString('ja-JP')}</span>
              <span>{item.mergedNames.join('、')} → <b>{item.representativeName}</b></span>
              <span className="text-zinc-500">付け替え{item.moved}件{item.byName ? ` / 実行: ${item.byName}` : ''}</span>
              {item.undoneAt ? <span className="text-zinc-500">取り消し済み</span> : <button type="button" className={btn} disabled={busy} onClick={() => void undo(item)}>取り消す</button>}
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}
