'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSchedulePermissions } from '../../user-gate';
import { gzipIfSupported } from '@/shared/gzip-client';
import { DRAFT_DEBOUNCE_MS, DRAFT_KEEPALIVE_MAX_BYTES, DRAFT_MAX_WAIT_MS, EDIT_HEARTBEAT_MS, EDIT_IDLE_AUTOSAVE_MS } from '@/shared/edit-session';
import type { WorkSlipBookSnapshot } from '@/shared/work-slip-book-convert';
import type { WorkSlipBookEditorHandle } from './work-slip-book-editor';

// Univer は巨大なのでブラウザでのみ遅延読み込みする
const WorkSlipBookEditor = dynamic(() => import('./work-slip-book-editor'), {
  ssr: false,
  loading: () => <div className="p-6 text-sm text-zinc-500">エディタを読み込み中…</div>,
});

type Meta = { version: number; updatedAt: string; updatedByName: string | null; source: string; sourceFileName: string | null };

const SOURCE_LABEL: Record<string, string> = { import: '共有フォルダ取込', upload: 'Excelアップロード', edit: '編集', autosave: '自動保存', restore: '履歴から復元' };
const IDLE_MESSAGE = '30分操作がなかったため、自動保存して、編集を終了しました。続けるには、編集を押してください';

type DraftInfo = { baseVersion: number; savedAt: string; stale: boolean };

// 検証用: ?idleMs=ミリ秒(5000以上)で「操作なし」の判定時間を短くできる
function readIdleMs(): number {
  if (typeof window === 'undefined') return EDIT_IDLE_AUTOSAVE_MS;
  const raw = Number(new URLSearchParams(window.location.search).get('idleMs'));
  return Number.isFinite(raw) && raw >= 5000 ? raw : EDIT_IDLE_AUTOSAVE_MS;
}

const SESSION_URL = '/api/edit-session';
const sessionBody = (action: 'start' | 'heartbeat' | 'end', sessionId: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ action, scope: 'book', sessionId, ...extra });
const btn =
  'rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-xs hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:bg-zinc-800';

export default function WorkSlipBookPage() {
  const { hasScheduleEditPermission, loaded } = useSchedulePermissions();
  const [meta, setMeta] = useState<Meta | null>(null);
  const [snapshot, setSnapshot] = useState<WorkSlipBookSnapshot | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [sharedMissing, setSharedMissing] = useState(false);
  const [versions, setVersions] = useState<number[]>([]);
  const [restoreVersion, setRestoreVersion] = useState('');
  const handleRef = useRef<WorkSlipBookEditorHandle | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [editing, setEditing] = useState(false);
  const [editorCount, setEditorCount] = useState(0);
  const [draft, setDraft] = useState<DraftInfo | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const baseVersionRef = useRef<number | null>(null);
  const dirtyTickRef = useRef(0);
  const draftSentTickRef = useRef(0);
  const lastChangeAtRef = useRef(0);
  const firstUnsentAtRef = useRef<number | null>(null);
  const lastActivityRef = useRef(Date.now());
  const draftBusyRef = useRef(false);
  const finishingRef = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [r, v] = await Promise.all([
        fetch('/api/work-slip-book', { cache: 'no-store' }),
        fetch('/api/work-slip-book/versions', { cache: 'no-store' }),
      ]);
      const j = (await r.json().catch(() => null)) as { ok?: boolean; meta?: Meta | null; snapshot?: WorkSlipBookSnapshot | null; error?: string } | null;
      if (!r.ok || !j?.ok) {
        setMsg(r.status === 403 ? '編集権限が必要です。' : `読み込みに失敗しました: ${j?.error ?? r.status}`);
        return;
      }
      handleRef.current = null;
      setMeta(j.meta ?? null);
      baseVersionRef.current = j.meta?.version ?? null;
      setSnapshot(j.snapshot ?? null);
      setEditorKey((k) => k + 1);
      setDirty(false);
      setConflict(false);
      const vj = (await v.json().catch(() => null)) as { versions?: number[] } | null;
      setVersions(vj?.versions ?? []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (loaded && hasScheduleEditPermission) void load();
    else if (loaded) setLoading(false);
  }, [loaded, hasScheduleEditPermission, load]);

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  const save = useCallback(async () => {
    const data = handleRef.current?.getSnapshot();
    const baseVersion = baseVersionRef.current ?? meta?.version;
    if (!data || !meta || baseVersion == null || busy || !editing) return;
    setBusy(true);
    setMsg(null);
    try {
      const json = new Blob([JSON.stringify({ baseVersion, snapshot: data })], { type: 'application/json' });
      const { blob, gzipped } = await gzipIfSupported(json);
      const r = await fetch('/api/work-slip-book', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...(gzipped ? { 'X-Body-Encoding': 'gzip' } : {}) },
        body: blob,
      });
      const j = (await r.json().catch(() => null)) as { ok?: boolean; meta?: Meta; error?: string; currentVersion?: number } | null;
      if (r.status === 409) {
        setConflict(true);
        setMsg(`他の人が先に保存しました(現在 v${j?.currentVersion ?? '?'}、この画面は v${baseVersion} から始まっています)。保存はできません。「下書きを別のブックとして保存」でこの内容をExcelに残してから、「最新を読み込む」を押してください。`);
        return;
      }
      if (r.status === 403 && j?.error === 'EDIT_SESSION_REQUIRED') {
        setMsg('編集中ではないため保存できません。編集を押してください(通信が長く途切れた場合は、自動保存されています)。');
        return;
      }
      if (!r.ok || !j?.ok || !j.meta) {
        setMsg(`保存に失敗しました: ${j?.error ?? (r.status === 413 ? '413 送信サイズが大きすぎます（サーバー前段の上限）' : r.status)}`);
        return;
      }
      setMeta(j.meta);
      baseVersionRef.current = j.meta.version;
      setDirty(false);
      setVersions((prev) => [j.meta!.version, ...prev]);
      // 保存で編集を終え、閲覧のみに戻す(下書きはサーバーで破棄済み)
      const sid = sessionIdRef.current;
      sessionIdRef.current = null;
      setEditing(false);
      if (sid) await fetch(SESSION_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: sessionBody('end', sid) }).catch(() => null);
      setDraft(null);
      setMsg('保存しました。現場台帳・関係会社へ反映中です。');
    } finally {
      setBusy(false);
    }
  }, [busy, meta, editing]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void save();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [save]);

  const markDirty = useCallback(() => {
    dirtyTickRef.current += 1;
    const now = Date.now();
    lastActivityRef.current = now;
    lastChangeAtRef.current = now;
    firstUnsentAtRef.current ??= now;
    setDirty(true);
  }, []);

  // 編集中の下書きをサーバーへ送る(変更がなければ送らない)。保存先はユーザーごとに最新1件。
  const uploadDraft = useCallback(async (): Promise<boolean> => {
    const sid = sessionIdRef.current;
    const baseVersion = baseVersionRef.current;
    const data = handleRef.current?.getSnapshot();
    if (!sid || baseVersion == null || !data || draftBusyRef.current) return false;
    draftBusyRef.current = true;
    const tick = dirtyTickRef.current;
    try {
      const { blob, gzipped } = await gzipIfSupported(new Blob([JSON.stringify(data)], { type: 'application/json' }));
      const r = await fetch('/api/work-slip-book/draft', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'x-base-version': String(baseVersion), 'x-session-id': sid, ...(gzipped ? { 'x-body-encoding': 'gzip' } : {}) },
        body: blob,
      });
      if (r.ok) {
        draftSentTickRef.current = tick;
        firstUnsentAtRef.current = dirtyTickRef.current > tick ? Date.now() : null;
      }
      return r.ok;
    } catch {
      return false;
    } finally {
      draftBusyRef.current = false;
    }
  }, []);

  const startEditing = useCallback(async () => {
    if (!meta || busy || editing) return;
    const sid = crypto.randomUUID();
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch(SESSION_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: sessionBody('start', sid, { baseVersion: meta.version }) });
      const j = (await r.json().catch(() => null)) as { ok?: boolean; count?: number; error?: string } | null;
      if (!r.ok || !j?.ok) {
        setMsg(`編集を開始できません: ${j?.error ?? r.status}`);
        return;
      }
      sessionIdRef.current = sid;
      baseVersionRef.current = meta.version;
      lastActivityRef.current = Date.now();
      dirtyTickRef.current = 0;
      draftSentTickRef.current = 0;
      firstUnsentAtRef.current = null;
      setEditorCount(j.count ?? 1);
      setEditing(true);
    } finally {
      setBusy(false);
    }
  }, [meta, busy, editing]);

  // 編集終了(保存せず): 未保存の変更と下書きを破棄して最新を読み直す
  const stopEditing = useCallback(async () => {
    if (!editing || busy) return;
    if (dirty && !window.confirm('未保存の変更があります。破棄して編集を終了しますか？')) return;
    const sid = sessionIdRef.current;
    sessionIdRef.current = null;
    setEditing(false);
    if (sid) await fetch(SESSION_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: sessionBody('end', sid) }).catch(() => null);
    await fetch('/api/work-slip-book/draft', { method: 'DELETE' }).catch(() => null);
    setDraft(null);
    await load();
    setMsg('編集を終了しました。');
  }, [editing, busy, dirty, load]);

  // 操作が無い・通信が途切れた・タブを閉じた: 最新の下書きを自動保存して編集を終える
  const finishByAutosave = useCallback(
    async (message: string) => {
      const sid = sessionIdRef.current;
      if (!sid || finishingRef.current) return;
      finishingRef.current = true;
      try {
        if (dirtyTickRef.current > draftSentTickRef.current) await uploadDraft();
        sessionIdRef.current = null;
        setEditing(false);
        let autosaved: string | null = null;
        try {
          const r = await fetch(SESSION_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: sessionBody('end', sid, { autosave: true }) });
          autosaved = ((await r.json().catch(() => null)) as { autosaved?: string | null } | null)?.autosaved ?? null;
        } catch {
          autosaved = 'failed';
        }
        await load();
        setMsg(autosaved === 'stale' ? '他の人が先に保存していたため自動保存できませんでした。下書きは残してあります。' : autosaved === 'failed' ? '自動保存に失敗しました。下書きは残してあります。' : message);
      } finally {
        finishingRef.current = false;
      }
    },
    [load, uploadDraft],
  );

  // ハートビート(30秒)。サーバーが回収済み(通信途切れ)なら編集を終えた表示にする。
  useEffect(() => {
    if (!editing) return;
    const timer = window.setInterval(async () => {
      const sid = sessionIdRef.current;
      if (!sid) return;
      try {
        const r = await fetch(SESSION_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: sessionBody('heartbeat', sid) });
        const j = (await r.json().catch(() => null)) as { alive?: boolean; count?: number } | null;
        if (j && typeof j.count === 'number') setEditorCount(j.count);
        if (j && j.alive === false) {
          sessionIdRef.current = null;
          setEditing(false);
          await load();
          setMsg('通信が途切れたため、自動保存して、編集を終了しました。続けるには、編集を押してください');
        }
      } catch {
        // 一時的な通信失敗は次の周期で再試行する
      }
    }, EDIT_HEARTBEAT_MS);
    return () => window.clearInterval(timer);
  }, [editing, load]);

  // 下書き送信: 変更が止まって数秒後、または連続編集中でも最長で一定間隔ごとにまとめて送る。
  useEffect(() => {
    if (!editing) return;
    const timer = window.setInterval(() => {
      if (dirtyTickRef.current <= draftSentTickRef.current) return;
      const now = Date.now();
      const quiet = now - lastChangeAtRef.current >= DRAFT_DEBOUNCE_MS;
      const waited = firstUnsentAtRef.current != null && now - firstUnsentAtRef.current >= DRAFT_MAX_WAIT_MS;
      if (quiet || waited) void uploadDraft();
    }, 1000);
    return () => window.clearInterval(timer);
  }, [editing, uploadDraft]);

  // 操作が無い時間(既定30分)を超えたら自動保存して終了。操作の記録はキー・ポインタ・スクロール。
  useEffect(() => {
    if (!editing) return;
    const idleMs = readIdleMs();
    const touch = () => {
      lastActivityRef.current = Date.now();
    };
    const events = ['keydown', 'pointerdown', 'wheel'] as const;
    events.forEach((name) => window.addEventListener(name, touch, { passive: true }));
    const timer = window.setInterval(() => {
      if (Date.now() - lastActivityRef.current >= idleMs) void finishByAutosave(IDLE_MESSAGE);
    }, Math.min(5000, idleMs));
    return () => {
      events.forEach((name) => window.removeEventListener(name, touch));
      window.clearInterval(timer);
    };
  }, [editing, finishByAutosave]);

  // タブを閉じる/離れる: 最後に送った下書きを自動保存して終了(keepalive)。未送信の変更は、約64KBに収まる小さなブックのときだけ一緒に送る。
  useEffect(() => {
    if (!editing) return;
    const onPageHide = () => {
      const sid = sessionIdRef.current;
      if (!sid) return;
      const baseVersion = baseVersionRef.current;
      const data = dirtyTickRef.current > draftSentTickRef.current ? handleRef.current?.getSnapshot() : null;
      if (data && baseVersion != null) {
        const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
        if (blob.size <= DRAFT_KEEPALIVE_MAX_BYTES) {
          void fetch('/api/work-slip-book/draft', {
            method: 'PUT',
            keepalive: true,
            headers: { 'Content-Type': 'application/json', 'x-base-version': String(baseVersion), 'x-session-id': sid, 'x-end-session': '1' },
            body: blob,
          });
          return;
        }
      }
      void fetch(SESSION_URL, { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: sessionBody('end', sid, { autosave: true }) });
    };
    window.addEventListener('pagehide', onPageHide);
    return () => window.removeEventListener('pagehide', onPageHide);
  }, [editing]);

  // 編集中の人数(閲覧中も30秒ごとに更新)と、自分の下書きの有無
  useEffect(() => {
    if (!loaded || !hasScheduleEditPermission) return;
    const refresh = async () => {
      const r = await fetch(`${SESSION_URL}?scope=book`, { cache: 'no-store' }).catch(() => null);
      const j = (await r?.json().catch(() => null)) as { count?: number } | null;
      if (j && typeof j.count === 'number') setEditorCount(j.count);
    };
    void refresh();
    const timer = window.setInterval(() => {
      if (!sessionIdRef.current) void refresh();
    }, EDIT_HEARTBEAT_MS);
    return () => window.clearInterval(timer);
  }, [loaded, hasScheduleEditPermission]);

  useEffect(() => {
    if (!loaded || !hasScheduleEditPermission) return;
    void (async () => {
      const r = await fetch('/api/work-slip-book/draft', { cache: 'no-store' }).catch(() => null);
      const j = (await r?.json().catch(() => null)) as { draft?: DraftInfo | null } | null;
      if (j?.draft) setDraft(j.draft);
    })();
  }, [loaded, hasScheduleEditPermission]);

  const restoreDraft = useCallback(async () => {
    if (!draft || busy || editing) return;
    if (draft.baseVersion !== meta?.version && !window.confirm(`この下書きは、v${draft.baseVersion} から始まっています。現在は v${meta?.version ?? '?'} です。他の人の保存と競合するため、復元しても保存はできません(内容の確認と、Excelへの書き出し用)。復元しますか？`)) return;
    setBusy(true);
    try {
      const r = await fetch('/api/work-slip-book/draft?full=1', { cache: 'no-store' });
      const j = (await r.json().catch(() => null)) as { draft?: (DraftInfo & { snapshot?: WorkSlipBookSnapshot }) | null } | null;
      if (!r.ok || !j?.draft?.snapshot) {
        setMsg('下書きを読み込めませんでした。');
        return;
      }
      const sid = crypto.randomUUID();
      const s = await fetch(SESSION_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: sessionBody('start', sid, { baseVersion: j.draft.baseVersion }) });
      if (!s.ok) {
        setMsg('編集を開始できないため、下書きを復元できません。');
        return;
      }
      sessionIdRef.current = sid;
      // 保存時は下書きの元の版を基準にする(他の人が先に保存していれば 409 で上書きを防ぐ)
      baseVersionRef.current = j.draft.baseVersion;
      lastActivityRef.current = Date.now();
      dirtyTickRef.current = 1;
      draftSentTickRef.current = 0;
      firstUnsentAtRef.current = Date.now();
      lastChangeAtRef.current = Date.now();
      handleRef.current = null;
      setSnapshot(j.draft.snapshot);
      setEditorKey((k) => k + 1);
      setEditing(true);
      setDirty(true);
      setDraft(null);
      setMsg(j.draft.stale ? `下書きを復元しました(v${j.draft.baseVersion} から始まっています、現在は v${meta?.version ?? '?'})。他の人が先に保存しているため、保存すると競合します。「下書きを別のブックとして保存」でExcelに残せます。` : '下書きを復元しました。内容を確認して保存してください。');
    } finally {
      setBusy(false);
    }
  }, [draft, busy, editing, meta]);

  // 保存できない編集内容を、サーバーのブックを変えずに Excel として受け取る
  const downloadDraftAsBook = useCallback(async () => {
    const data = handleRef.current?.getSnapshot();
    if (!data) return;
    const { blob, gzipped } = await gzipIfSupported(new Blob([JSON.stringify(data)], { type: 'application/json' }));
    const r = await fetch('/api/work-slip-book/download', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(gzipped ? { 'X-Body-Encoding': 'gzip' } : {}) }, body: blob }).catch(() => null);
    if (!r?.ok) {
      setMsg('Excelへの保存に失敗しました。');
      return;
    }
    const url = URL.createObjectURL(await r.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = 'work-slip-book-draft.xlsx';
    a.click();
    URL.revokeObjectURL(url);
  }, []);

  const discardDraft = useCallback(async () => {
    if (!window.confirm('下書きを破棄します。よろしいですか？')) return;
    await fetch('/api/work-slip-book/draft', { method: 'DELETE' }).catch(() => null);
    setDraft(null);
  }, []);

  const post = useCallback(
    async (url: string, init: RequestInit, done: string) => {
      setBusy(true);
      setMsg(url.endsWith('/import') ? '取込中です。数十秒かかることがあります。画面を閉じずにお待ちください…' : null);
      setSharedMissing(false);
      try {
        const r = await fetch(url, init);
        const j = (await r.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
        if (!r.ok || !j?.ok) {
          setSharedMissing(r.status === 404 && url.endsWith('/import') && !init.body);
          setMsg(`失敗しました: ${j?.error ?? (r.status === 413 ? '413 送信サイズが大きすぎます（サーバー前段の上限）' : r.status)}`);
          return;
        }
        await load();
        setMsg(done);
      } finally {
        setBusy(false);
      }
    },
    [load],
  );

  const confirmDiscard = () => !dirty || window.confirm('未保存の変更があります。破棄して続けますか？');

  const importExcelFile = async (f: File) => {
    if (!confirmDiscard()) return;
    if (meta && !window.confirm('現在のブックの、セルの内容をこのExcelの内容に更新します。列幅・書式などの設定は維持されます（履歴に残ります）。行・列が挿入/削除されている場合、内容は位置どおりに入るためずれます。よろしいですか？')) return;
    const { blob, gzipped } = await gzipIfSupported(f);
    const fd = new FormData();
    fd.append('file', blob, f.name);
    if (gzipped) fd.append('encoding', 'gzip');
    void post('/api/work-slip-book/import', { method: 'POST', body: fd }, 'Excelで置き換えました。');
  };

  // 通常の <input type=file> は「前回開いたフォルダ」(共有フォルダ等)から開くため、読み込み待ちで固まることがある。
  // showOpenFilePicker(id なし)は startIn の位置(デスクトップ)から開くので、対応環境ではそれを使い、未対応/失敗時は従来の入力へ戻す。
  const openImportPicker = async () => {
    const picker = (window as unknown as {
      showOpenFilePicker?: (o: unknown) => Promise<Array<{ getFile: () => Promise<File> }>>;
    }).showOpenFilePicker;
    if (typeof picker !== 'function') {
      fileRef.current?.click();
      return;
    }
    try {
      const [h] = await picker.call(window, {
        startIn: 'desktop',
        multiple: false,
        types: [{ description: 'Excel', accept: { 'application/vnd.ms-excel': ['.xls'], 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'] } }],
      });
      if (h) void importExcelFile(await h.getFile());
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return;
      fileRef.current?.click();
    }
  };

  // 共通のファイル選択ダイアログが共有フォルダ等で固まる環境向けに、ドロップでも取り込めるようにする
  const canImportFile = !busy && (editing || sharedMissing || !snapshot);
  const onDropFile = (e: React.DragEvent) => {
    const f = e.dataTransfer.files?.[0];
    if (!f) return;
    e.preventDefault();
    if (!/\.xlsx?$/i.test(f.name)) { setMsg('Excel(.xls / .xlsx)ファイルをドロップしてください。'); return; }
    if (!canImportFile) { setMsg('取り込むには、先に「編集」を押してください。'); return; }
    void importExcelFile(f);
  };

  if (loaded && !hasScheduleEditPermission) {
    return (
      <main className="mx-auto max-w-screen-md px-4 py-10 text-sm" data-testid="work-slip-book-denied">
        作業伝票ブックは編集権限を持つ方のみ開けます。
        <div className="mt-3">
          <Link href="/site-ledger" className="text-sky-600 underline">現場台帳へ戻る</Link>
        </div>
      </main>
    );
  }

  return (
    <main
      className="flex h-[calc(100dvh-4rem)] w-full flex-col gap-1 px-1 py-1"
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
      onDrop={onDropFile}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Link href="/site-ledger" className="text-xs text-sky-600 underline">← 現場台帳</Link>
        <h1 className="text-sm font-semibold">作業伝票ブック（第32期・全体）</h1>
        {meta ? (
          <span className="text-[11px] text-zinc-500" data-testid="work-slip-book-meta">
            v{meta.version} / {new Date(meta.updatedAt).toLocaleString('ja-JP')} / {meta.updatedByName ?? '不明'} / {SOURCE_LABEL[meta.source] ?? meta.source}
            {dirty ? ' / 未保存の変更あり' : ''}
          </span>
        ) : null}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {editorCount > 0 ? <span className="text-[11px] text-amber-700 dark:text-amber-300" data-testid="work-slip-book-editor-count">現在 {editorCount} 人が編集中</span> : null}
          {editing ? (
            <button type="button" className={btn} disabled={busy} onClick={() => void stopEditing()} data-testid="work-slip-book-stop-edit">編集終了</button>
          ) : (
            <button type="button" className={btn} disabled={busy || !meta} onClick={() => void startEditing()} data-testid="work-slip-book-edit">編集</button>
          )}
          <button type="button" className={btn} disabled={!editing || !dirty || busy || !meta || conflict} onClick={() => void save()}>保存 (Ctrl+S)</button>
          <a className={`${btn} ${meta ? '' : 'pointer-events-none opacity-50'}`} href="/api/work-slip-book/download">Excelでダウンロード</a>
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.xls"
            className="hidden"
            onChange={(e) => {
              const f = e.currentTarget.files?.[0];
              e.currentTarget.value = '';
              if (f) void importExcelFile(f);
            }}
          />
          <button type="button" className={btn} disabled={busy || !editing} onClick={() => void openImportPicker()}>Excelで置き換え</button>
          <button
            type="button"
            className={btn}
            disabled={busy || !editing}
            onClick={() => {
              if (!confirmDiscard()) return;
              if (meta && !window.confirm('現在のブックの、セルの内容を共有フォルダの作業伝票の内容に更新します。列幅・書式などの設定は維持されます（履歴に残ります）。行・列が挿入/削除されている場合、内容は位置どおりに入るためずれます。よろしいですか？')) return;
              void post('/api/work-slip-book/import', { method: 'POST' }, '共有フォルダの作業伝票を取り込みました。');
            }}
          >
            共有フォルダから取込
          </button>
          <select className={btn} value={restoreVersion} onChange={(e) => setRestoreVersion(e.target.value)} aria-label="履歴の版">
            <option value="">履歴…</option>
            {versions.map((v) => <option key={v} value={v}>v{v}{v === meta?.version ? '（現在）' : ''}</option>)}
          </select>
          <button
            type="button"
            className={btn}
            disabled={busy || !editing || !restoreVersion || Number(restoreVersion) === meta?.version}
            onClick={() => {
              if (!confirmDiscard() || !window.confirm(`v${restoreVersion} を新しい版として復元します。よろしいですか？`)) return;
              void post('/api/work-slip-book/versions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version: Number(restoreVersion) }) }, `v${restoreVersion} を復元しました。`);
            }}
          >
            復元
          </button>
          {conflict ? (
            <>
              <button type="button" className={btn} onClick={() => void downloadDraftAsBook()} data-testid="work-slip-book-download-draft">下書きを別のブックとして保存(ダウンロード)</button>
              <button type="button" className={btn} onClick={() => void load()}>最新を読み込む</button>
            </>
          ) : null}
        </div>
      </div>
      {msg ? <div className="text-xs text-zinc-600 dark:text-zinc-300" role="status">{msg}</div> : null}
      {draft && !editing ? (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-sky-300 bg-sky-50 px-3 py-2 text-xs text-sky-900 dark:border-sky-700 dark:bg-sky-950 dark:text-sky-100" data-testid="work-slip-book-draft-banner">
              <span>
                下書きがあります({new Date(draft.savedAt).toLocaleString('ja-JP')}保存、v{draft.baseVersion} から)。{draft.stale ? `現在は v${meta?.version ?? '?'} です。他の人が先に保存しているため、保存すると競合します(内容の確認用)。` : ''}
              </span>
          <button type="button" className={btn} disabled={busy} onClick={() => void restoreDraft()}>復元</button>
          <button type="button" className={btn} disabled={busy} onClick={() => void discardDraft()}>破棄</button>
        </div>
      ) : null}
      {sharedMissing ? (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100" data-testid="work-slip-book-shared-missing">
          <span>このPCから共有フォルダ（\\192.168.0.210\guest\共有フォルダ）の「第32期作業伝票」を直接選んで作成できます。選択画面が固まる場合は、Excelファイルをこの画面へドラッグ&ドロップしてください。</span>
          <button type="button" className={btn} disabled={busy} onClick={() => void openImportPicker()}>
            このPCのExcelを選んで作成
          </button>
        </div>
      ) : null}
      <div className="text-[11px] text-zinc-500">
        Excelの取り込みは、ファイルをこの画面へドラッグ&ドロップしても行えます（選択画面が遅い場合に便利です）。共有フォルダは取込元（一方向）で、このブックが正本です。保存すると現場台帳・関係会社へ自動反映されます。書式（フォント・色・罫線・塗り・列幅・固定行）は、ブックを初めて作るときに .xls から引き継ぎます。2回目以降の取り込みはセルの内容だけを更新し、列幅・行高・書式は維持します（Excel ダウンロードには書式は含まれません）。
      </div>

      <div className="min-h-0 flex-1 overflow-hidden rounded-sm border border-zinc-200 dark:border-zinc-800">
        {loading ? (
          <div className="p-6 text-sm text-zinc-500">読み込み中…</div>
        ) : snapshot ? (
          <WorkSlipBookEditor
            key={editorKey}
            snapshot={snapshot}
            readOnly={!editing}
            onDirty={markDirty}
            onReady={(h) => {
              handleRef.current = h;
            }}
          />
        ) : (
          <div className="p-6 text-sm">
            まだブックがありません。
            <button type="button" className={`${btn} ml-2`} disabled={busy} onClick={() => void post('/api/work-slip-book/import', { method: 'POST' }, '共有フォルダの作業伝票を取り込みました。')}>
              共有フォルダの作業伝票から作成
            </button>
            <button type="button" className={`${btn} ml-2`} disabled={busy} onClick={() => void openImportPicker()}>
              Excelファイルを選んで作成
            </button>
          </div>
        )}
      </div>
    </main>
  );
}
