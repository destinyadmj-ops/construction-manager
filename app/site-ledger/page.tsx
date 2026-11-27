'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useHeaderActions } from '../header-actions';
import { useSchedulePermissions } from '../user-gate';

function scheduleLabelDotClass(color: string | null | undefined): string {
  const c = (color ?? 'default').toString();
  if (c === 'default') return 'bg-zinc-300 dark:bg-zinc-700';
  if (c === 'red') return 'bg-red-500 dark:bg-red-400';
  if (c === 'orange') return 'bg-orange-500 dark:bg-orange-400';
  if (c === 'yellow') return 'bg-yellow-400 dark:bg-yellow-300';
  if (c === 'green') return 'bg-green-500 dark:bg-green-400';
  if (c === 'blue') return 'bg-blue-500 dark:bg-blue-400';
  if (c === 'purple') return 'bg-purple-500 dark:bg-purple-400';
  if (c === 'pink') return 'bg-pink-500 dark:bg-pink-400';
  return 'bg-zinc-300 dark:bg-zinc-700';
}

function scheduleLabelHighlightClass(color: string | null | undefined): string {
  const c = (color ?? 'default').toString();
  if (c === 'default') return 'border-red-200 bg-red-50/80 dark:border-red-800 dark:bg-red-950/30';
  if (c === 'red') return 'border-red-200 bg-red-50/80 dark:border-red-800 dark:bg-red-950/30';
  if (c === 'orange') return 'border-orange-200 bg-orange-50/80 dark:border-orange-800 dark:bg-orange-950/30';
  if (c === 'yellow') return 'border-amber-200 bg-amber-50/85 dark:border-amber-700 dark:bg-amber-950/30';
  if (c === 'green') return 'border-green-200 bg-green-50/80 dark:border-green-800 dark:bg-green-950/30';
  if (c === 'blue') return 'border-blue-200 bg-blue-50/80 dark:border-blue-800 dark:bg-blue-950/30';
  if (c === 'purple') return 'border-violet-200 bg-violet-50/80 dark:border-violet-800 dark:bg-violet-950/30';
  if (c === 'pink') return 'border-pink-200 bg-pink-50/80 dark:border-pink-800 dark:bg-pink-950/30';
  return 'border-red-200 bg-red-50/80 dark:border-red-800 dark:bg-red-950/30';
}

function scheduleLabelHighlightStyle(color: string | null | undefined): CSSProperties {
  const c = (color ?? 'default').toString();
  const vars =
    c === 'red'
      ? {
          lightBorder: 'rgb(254 202 202)',
          lightBackground: 'rgba(254, 242, 242, 0.88)',
          darkBorder: 'rgb(127 29 29)',
          darkBackground: 'rgba(69, 10, 10, 0.45)',
        }
      : c === 'orange'
        ? {
            lightBorder: 'rgb(254 215 170)',
            lightBackground: 'rgba(255, 247, 237, 0.9)',
            darkBorder: 'rgb(154 52 18)',
            darkBackground: 'rgba(67, 20, 7, 0.45)',
          }
        : c === 'yellow'
          ? {
              lightBorder: 'rgb(253 230 138)',
              lightBackground: 'rgba(254, 252, 232, 0.92)',
              darkBorder: 'rgb(133 77 14)',
              darkBackground: 'rgba(66, 32, 6, 0.5)',
            }
          : c === 'green'
            ? {
                lightBorder: 'rgb(187 247 208)',
                lightBackground: 'rgba(240, 253, 244, 0.9)',
                darkBorder: 'rgb(22 101 52)',
                darkBackground: 'rgba(5, 46, 22, 0.45)',
              }
            : c === 'blue'
              ? {
                  lightBorder: 'rgb(191 219 254)',
                  lightBackground: 'rgba(239, 246, 255, 0.9)',
                  darkBorder: 'rgb(30 64 175)',
                  darkBackground: 'rgba(23, 37, 84, 0.45)',
                }
              : c === 'purple'
                ? {
                    lightBorder: 'rgb(221 214 254)',
                    lightBackground: 'rgba(245, 243, 255, 0.9)',
                    darkBorder: 'rgb(91 33 182)',
                    darkBackground: 'rgba(46, 16, 101, 0.45)',
                  }
                : c === 'pink'
                  ? {
                      lightBorder: 'rgb(251 207 232)',
                      lightBackground: 'rgba(253, 242, 248, 0.9)',
                      darkBorder: 'rgb(157 23 77)',
                      darkBackground: 'rgba(80, 7, 36, 0.45)',
                    }
                  : {
                      lightBorder: 'rgb(254 202 202)',
                      lightBackground: 'rgba(254, 242, 242, 0.88)',
                      darkBorder: 'rgb(127 29 29)',
                      darkBackground: 'rgba(69, 10, 10, 0.45)',
                    };

  return {
    '--mh-button-border-light': vars.lightBorder,
    '--mh-button-bg-light': vars.lightBackground,
    '--mh-button-border-dark': vars.darkBorder,
    '--mh-button-bg-dark': vars.darkBackground,
    boxShadow: `inset 0 0 0 1px ${vars.lightBorder}`,
  } as CSSProperties;
}

type ApiSite = {
  id: string;
  companyName: string | null;
  name: string;
  scheduleLabelColor: string;
  depreciationThreshold: number;
  alertsEnabled: boolean;
  caution: string | null;
  invoiceIssuedThisMonth: boolean | undefined;
  reportIssuedThisMonth: boolean | undefined;
  paceExpectedThisMonth: number | undefined;
  paceActualThisMonth: number | undefined;
  paceNotConsumedAlert: boolean | undefined;
  unassignedThisMonth: boolean | undefined;
  createdAt: string;
  updatedAt: string;
  repeatRule: unknown;
};

type DeprItem = { siteId: string; count: number; threshold: number; alert: boolean };

type PhotoFolderSummary = {
  siteId: string;
  name: string;
  companyName: string | null;
  latestDate: string | null;
  photoCount: number;
};

type SharedSyncPreview = {
  sharedDir: string;
  selected: {
    workTable: { fileName: string; mtimeIso: string } | null;
    workSlip: { fileName: string; mtimeIso: string; term: number | null; period: string | null } | null;
  };
  warnings: string[];
};

type SharedSyncRunStatusView = {
  at: string;
  result: 'success' | 'failed' | 'skipped';
  message: string | null;
  lastSuccessAt: string | null;
  counts: Record<string, number> | null;
};

type SharedSyncHealthView = { level: 'ok' | 'warn'; reasons: string[]; cause?: string };

type SharedSyncUploadView = {
  meta: { fileName: string; receivedAt: string; via: string } | null;
  lastContactAt: string | null;
  health: SharedSyncHealthView;
};

type SharedSyncStatusView = {
  schedule: SharedSyncRunStatusView | null;
  ledger: SharedSyncRunStatusView | null;
  health: { schedule: SharedSyncHealthView | null; ledger: SharedSyncHealthView | null };
  upload: SharedSyncUploadView | null;
  slipUpload?: { fileName: string; receivedAt: string; via: string } | null;
  editHold?: { schedule: { active: boolean; warn: boolean; text: string | null }; ledger: { active: boolean; warn: boolean; text: string | null } };
};

function formatSyncTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function describeSharedSyncStatus(label: string, status: SharedSyncRunStatusView | null, health?: SharedSyncHealthView | null): string {
  if (!status) {
    if (health?.cause === 'folder-unreachable') return `${label}: 実行記録なし(worker は動作中ですが共有フォルダが見えません)`;
    if (health?.cause === 'no-files') return `${label}: 実行記録なし(同期元のファイルがありません)`;
    if (health?.cause === 'no-worker') return `${label}: 実行記録なし(worker が動いていない、または Redis に接続できません)`;
    return `${label}: 実行記録なし`;
  }
  if (status.result === 'success') return `${label}: ${formatSyncTime(status.at)} 成功`;
  if (status.result === 'skipped') return `${label}: ${formatSyncTime(status.at)} 見送り(${status.message ?? '実行中'})`;
  const lastSuccess = status.lastSuccessAt ? `最終成功 ${formatSyncTime(status.lastSuccessAt)}` : '成功実績なし';
  return `${label}: ${formatSyncTime(status.at)} 失敗(${status.message ?? '原因不明'}) / ${lastSuccess}`;
}

type SharedSyncResult = SharedSyncPreview & {
  counts: {
    sitesCreated: number;
    sitesUpdated: number;
    sitesMatched: number;
    sitesSkipped: number;
    scheduleCreated: number;
    scheduleUpdated: number;
    scheduleDeleted: number;
    scheduleSkipped: number;
    workSlipsCreated: number;
    workSlipsSkipped: number;
    unknownUsers: number;
  };
};

type ScheduleKind = 'normal' | 'daily';

function generateDateSearchTokens(dateYmd: string | null | undefined): string[] {
  if (!dateYmd) return [];
  const match = dateYmd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return [dateYmd];
  const [, year, month, day] = match;
  const monthNum = String(Number(month));
  const dayNum = String(Number(day));
  const tokens = new Set<string>();
  const push = (value: string | null | undefined) => {
    if (value) tokens.add(value);
  };

  push(`${year}-${month}-${day}`);
  push(`${year}-${monthNum}-${dayNum}`);
  push(`${year}/${month}/${day}`);
  push(`${year}/${monthNum}/${dayNum}`);
  push(`${year}年${month}月${day}日`);
  push(`${year}年${monthNum}月${dayNum}日`);
  push(`${month}/${day}`);
  push(`${monthNum}/${dayNum}`);
  push(`${month}/${dayNum}`);
  push(`${monthNum}/${day}`);
  push(`${month}月${day}日`);
  push(`${monthNum}月${dayNum}日`);
  push(`${month}月${dayNum}日`);
  push(`${monthNum}月${day}日`);
  return Array.from(tokens);
}

function formatPhotoDateLabel(dateYmd: string | null | undefined): string {
  if (!dateYmd) return '日付未設定';
  const match = dateYmd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return dateYmd;
  const [, year, month, day] = match;
  return `${year}年${Number(month)}月${Number(day)}日`;
}

function todayYmd(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function currentMonthKey(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

export default function SiteLedgerPage() {
  const { setAddAction, setUndoAction, setRedoAction } = useHeaderActions();
  const router = useRouter();
  const searchParams = useSearchParams();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [sites, setSites] = useState<ApiSite[]>([]);
  const [q, setQ] = useState('');
  const [compactHighlightQuery, setCompactHighlightQuery] = useState('');

  const [photoSites, setPhotoSites] = useState<PhotoFolderSummary[]>([]);
  const [photoLoading, setPhotoLoading] = useState(false);
  const [photoStatusMsg, setPhotoStatusMsg] = useState<string | null>(null);
  const [photoQuery, setPhotoQuery] = useState('');
  const [selectedPhotoSiteId, setSelectedPhotoSiteId] = useState<string | null>(null);
  const [selectedSiteDates, setSelectedSiteDates] = useState<string[]>([]);
  const [datesLoading, setDatesLoading] = useState(false);
  const [datesError, setDatesError] = useState<string | null>(null);

  const [isImporting, setIsImporting] = useState(false);
  const [importMsg, setImportMsg] = useState<string | null>(null);
  const [sharedSyncPreview, setSharedSyncPreview] = useState<SharedSyncPreview | null>(null);
  const [sharedSyncMsg, setSharedSyncMsg] = useState<string | null>(null);
  const [sharedSyncStatus, setSharedSyncStatus] = useState<SharedSyncStatusView | null>(null);
  const [isSharedSyncing, setIsSharedSyncing] = useState(false);

  // 削除機能関連のstate
  const [selectedSites, setSelectedSites] = useState<Set<string>>(new Set());
  const [isDeleteMode, setIsDeleteMode] = useState(false);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  const scheduleKind = useMemo<ScheduleKind>(() => {
    const kindParam = (searchParams.get('kind') ?? '').trim().toLowerCase();
    return kindParam === 'daily' ? 'daily' : 'normal';
  }, [searchParams]);
  const monthParam = useMemo(() => {
    const value = (searchParams.get('month') ?? '').trim();
    return /^\d{4}-\d{2}$/.test(value) ? value : null;
  }, [searchParams]);
  const apiKind = useMemo(() => (scheduleKind === 'daily' ? 'DAILY' : 'NORMAL'), [scheduleKind]);

  const [deprMonthByKind, setDeprMonthByKind] = useState<{ normal: string; daily: string }>(() => {
    const fallbackMonth = currentMonthKey();
    const initialMonth = monthParam ?? fallbackMonth;
    return scheduleKind === 'daily'
      ? { normal: fallbackMonth, daily: initialMonth }
      : { normal: initialMonth, daily: fallbackMonth };
  });
  const deprMonth = deprMonthByKind[scheduleKind];
  const [deprMap, setDeprMap] = useState<Record<string, DeprItem>>({});
  const [deprStatus, setDeprStatus] = useState<string | null>(null);

  const [newCompanyName, setNewCompanyName] = useState('');
  const [newName, setNewName] = useState('');
  const [newThreshold, setNewThreshold] = useState('10');
  const { hasScheduleEditPermission, canGrantScheduleEdit } = useSchedulePermissions();
  const canEditSite = hasScheduleEditPermission;
  const canDeleteSite = canGrantScheduleEdit;

  const handleCompactHighlightInput = useCallback((event: FormEvent<HTMLInputElement>) => {
    setCompactHighlightQuery(event.currentTarget.value);
  }, []);

  useEffect(() => {
    if (!monthParam) return;
    setDeprMonthByKind((prev) => {
      if (prev[scheduleKind] === monthParam) return prev;
      return { ...prev, [scheduleKind]: monthParam };
    });
  }, [monthParam, scheduleKind]);

  useEffect(() => {
    setSelectedSites(new Set());
    setIsDeleteMode(false);
    setShowDeleteDialog(false);
  }, [scheduleKind]);

  useEffect(() => {
    if (canDeleteSite) return;
    setIsDeleteMode(false);
    setSelectedSites(new Set());
    setShowDeleteDialog(false);
  }, [canDeleteSite]);

  const replaceLedgerLocation = useCallback(
    (nextKind: ScheduleKind, nextMonth: string) => {
      const sp = new URLSearchParams();
      sp.set('kind', nextKind);
      if (nextMonth) sp.set('month', nextMonth);
      router.replace(`/site-ledger?${sp.toString()}`);
    },
    [router],
  );

  const handleDeprMonthChange = useCallback(
    (nextMonth: string) => {
      setDeprMonthByKind((prev) => {
        if (prev[scheduleKind] === nextMonth) return prev;
        return { ...prev, [scheduleKind]: nextMonth };
      });
      replaceLedgerLocation(scheduleKind, nextMonth);
    },
    [replaceLedgerLocation, scheduleKind],
  );

  const buildSiteDetailHref = useCallback(
    (siteId: string) => {
      const sp = new URLSearchParams();
      sp.set('kind', scheduleKind);
      if (deprMonth) sp.set('month', deprMonth);
      return `/site-ledger/${encodeURIComponent(siteId)}?${sp.toString()}`;
    },
    [deprMonth, scheduleKind],
  );

  const buildSitePhotoHref = useCallback(
    (siteId: string, dateYmd?: string | null) => {
      const sp = new URLSearchParams();
      sp.set('kind', scheduleKind);
      sp.set('date', dateYmd ?? todayYmd());
      return `/site-ledger/${encodeURIComponent(siteId)}/photos?${sp.toString()}`;
    },
    [scheduleKind],
  );

  const loadSites = useCallback(async () => {
    setStatusMsg(null);
    setIsLoading(true);
    try {
      const r = await fetch(`/api/sites?month=${encodeURIComponent(deprMonth)}&kind=${encodeURIComponent(scheduleKind)}`);
      const j = (await r.json().catch(() => null)) as unknown;
      const obj = j && typeof j === 'object' ? (j as Record<string, unknown>) : null;
      if (!r.ok || obj?.ok !== true) {
        throw new Error((obj?.error as string) || `HTTP ${r.status}`);
      }

      const raw = Array.isArray(obj.sites) ? (obj.sites as unknown[]) : [];
      const parsed = raw
        .map((x) => (x && typeof x === 'object' ? (x as Record<string, unknown>) : null))
        .map((o): ApiSite | null => {
          const id = typeof o?.id === 'string' ? o.id : null;
          const name = typeof o?.name === 'string' ? o.name : null;
          const companyName = typeof o?.companyName === 'string' ? o.companyName : o?.companyName === null ? null : null;
          const scheduleLabelColor = typeof o?.scheduleLabelColor === 'string' ? o.scheduleLabelColor : 'default';
          const depreciationThreshold = typeof o?.depreciationThreshold === 'number' ? o.depreciationThreshold : 10;
          const alertsEnabled = typeof o?.alertsEnabled === 'boolean' ? o.alertsEnabled : true;
          const caution = typeof o?.caution === 'string' ? o.caution : o?.caution === null ? null : null;
          const createdAt = typeof o?.createdAt === 'string' ? o.createdAt : new Date().toISOString();
          const updatedAt = typeof o?.updatedAt === 'string' ? o.updatedAt : createdAt;
          const repeatRule = o?.repeatRule;

          const invoiceIssuedThisMonth = typeof o?.invoiceIssuedThisMonth === 'boolean' ? o.invoiceIssuedThisMonth : undefined;
          const reportIssuedThisMonth = typeof o?.reportIssuedThisMonth === 'boolean' ? o.reportIssuedThisMonth : undefined;
          const paceExpectedThisMonth = typeof o?.paceExpectedThisMonth === 'number' ? o.paceExpectedThisMonth : undefined;
          const paceActualThisMonth = typeof o?.paceActualThisMonth === 'number' ? o.paceActualThisMonth : undefined;
          const paceNotConsumedAlert = typeof o?.paceNotConsumedAlert === 'boolean' ? o.paceNotConsumedAlert : undefined;
          const unassignedThisMonth = typeof o?.unassignedThisMonth === 'boolean' ? o.unassignedThisMonth : undefined;
          if (!id || !name) return null;
          return {
            id,
            companyName,
            name,
            scheduleLabelColor,
            depreciationThreshold,
            alertsEnabled,
            caution,
            invoiceIssuedThisMonth,
            reportIssuedThisMonth,
            paceExpectedThisMonth,
            paceActualThisMonth,
            paceNotConsumedAlert,
            unassignedThisMonth,
            createdAt,
            updatedAt,
            repeatRule,
          };
        })
        .filter((x): x is ApiSite => !!x);

      setSites(parsed);
    } catch (e) {
      setSites([]);
      setStatusMsg(e instanceof Error ? `読み込みに失敗: ${e.message}` : '読み込みに失敗しました');
    } finally {
      setIsLoading(false);
    }
  }, [deprMonth, scheduleKind]);

  const loadDeprCounts = useCallback(async () => {
    setDeprStatus(null);
    try {
      const r = await fetch(
        `/api/sites/depreciation-counts?month=${encodeURIComponent(deprMonth)}&kind=${encodeURIComponent(scheduleKind)}`,
      );
      const j = (await r.json().catch(() => null)) as unknown;
      const obj = j && typeof j === 'object' ? (j as Record<string, unknown>) : null;
      if (!r.ok || obj?.ok !== true) {
        throw new Error((obj?.error as string) || `HTTP ${r.status}`);
      }

      const items = Array.isArray(obj.items) ? (obj.items as unknown[]) : [];
      const next: Record<string, DeprItem> = {};
      for (const it of items) {
        const o = it && typeof it === 'object' ? (it as Record<string, unknown>) : null;
        const siteId = typeof o?.siteId === 'string' ? o.siteId : null;
        if (!siteId) continue;
        const count = typeof o?.count === 'number' ? o.count : 0;
        const threshold = typeof o?.threshold === 'number' ? o.threshold : 10;
        const alert = typeof o?.alert === 'boolean' ? o.alert : false;
        next[siteId] = { siteId, count, threshold, alert };
      }
      setDeprMap(next);
    } catch (e) {
      setDeprMap({});
      setDeprStatus(e instanceof Error ? `取得に失敗: ${e.message}` : '取得に失敗しました');
    }
  }, [deprMonth, scheduleKind]);

  const loadPhotoSites = useCallback(async () => {
    setPhotoStatusMsg(null);
    setPhotoLoading(true);
    try {
      const r = await fetch(`/api/sites/photos/summary?kind=${encodeURIComponent(scheduleKind)}`);
      const j = (await r.json().catch(() => null)) as unknown;
      const obj = j && typeof j === 'object' ? (j as Record<string, unknown>) : null;
      if (!r.ok || obj?.ok !== true) {
        throw new Error((obj?.error as string) || `HTTP ${r.status}`);
      }
      const raw = Array.isArray(obj.sites) ? (obj.sites as unknown[]) : [];
      const parsed = raw
        .map((x) => (x && typeof x === 'object' ? (x as Record<string, unknown>) : null))
        .map((o) => {
          if (!o) return null;
          const siteId = typeof o.siteId === 'string' ? o.siteId : '';
          const name = typeof o.name === 'string' ? o.name : '';
          const companyName = typeof o.companyName === 'string' ? o.companyName : o.companyName === null ? null : null;
          const latestDate = typeof o.latestDate === 'string' ? o.latestDate : null;
          const photoCount = typeof o.photoCount === 'number' ? o.photoCount : 0;
          if (!siteId || !name) return null;
          return { siteId, name, companyName, latestDate, photoCount } as PhotoFolderSummary;
        })
        .filter((x): x is PhotoFolderSummary => !!x);
      parsed.sort((a, b) => {
        if (!a.latestDate && !b.latestDate) return 0;
        if (!a.latestDate) return 1;
        if (!b.latestDate) return -1;
        return b.latestDate.localeCompare(a.latestDate);
      });
      setPhotoSites(parsed);
      setSelectedPhotoSiteId((prev) => {
        if (prev && parsed.some((item) => item.siteId === prev)) return prev;
        if (parsed.length === 0) {
          setSelectedSiteDates([]);
          return null;
        }
        return parsed[0].siteId;
      });
    } catch (e) {
      setPhotoSites([]);
      setSelectedPhotoSiteId(null);
      setSelectedSiteDates([]);
      setPhotoStatusMsg(e instanceof Error ? `写真フォルダの取得に失敗: ${e.message}` : '写真フォルダの取得に失敗しました');
    } finally {
      setPhotoLoading(false);
    }
  }, [scheduleKind]);

  const loadSharedSyncPreview = useCallback(async () => {
    try {
      const r = await fetch(`/api/sites/shared-sync?kind=${encodeURIComponent(scheduleKind)}`, { cache: 'no-store' });
      const j = (await r.json().catch(() => null)) as unknown;
      const obj = j && typeof j === 'object' ? (j as Record<string, unknown>) : null;
      if (!r.ok || obj?.ok !== true) {
        throw new Error((obj?.error as string) || `HTTP ${r.status}`);
      }

      const selectedRaw = obj?.selected && typeof obj.selected === 'object' ? (obj.selected as Record<string, unknown>) : null;
      const workTableRaw = selectedRaw?.workTable && typeof selectedRaw.workTable === 'object'
        ? (selectedRaw.workTable as Record<string, unknown>)
        : null;
      const workSlipRaw = selectedRaw?.workSlip && typeof selectedRaw.workSlip === 'object'
        ? (selectedRaw.workSlip as Record<string, unknown>)
        : null;
      const warningsRaw = Array.isArray(obj?.warnings) ? (obj.warnings as unknown[]) : [];

      setSharedSyncPreview({
        sharedDir: typeof obj?.sharedDir === 'string' ? obj.sharedDir : '',
        selected: {
          workTable: workTableRaw
            ? {
                fileName: typeof workTableRaw.fileName === 'string' ? workTableRaw.fileName : '',
                mtimeIso: typeof workTableRaw.mtimeIso === 'string' ? workTableRaw.mtimeIso : '',
              }
            : null,
          workSlip: workSlipRaw
            ? {
                fileName: typeof workSlipRaw.fileName === 'string' ? workSlipRaw.fileName : '',
                mtimeIso: typeof workSlipRaw.mtimeIso === 'string' ? workSlipRaw.mtimeIso : '',
                term: typeof workSlipRaw.term === 'number' ? workSlipRaw.term : null,
                period: typeof workSlipRaw.period === 'string' ? workSlipRaw.period : null,
              }
            : null,
        },
        warnings: warningsRaw.filter((x): x is string => typeof x === 'string'),
      });

      const parseRunStatus = (raw: unknown): SharedSyncRunStatusView | null => {
        if (!raw || typeof raw !== 'object') return null;
        const item = raw as Record<string, unknown>;
        if (typeof item.at !== 'string') return null;
        return {
          at: item.at,
          result: item.result === 'success' ? 'success' : item.result === 'skipped' ? 'skipped' : 'failed',
          message: typeof item.message === 'string' ? item.message : null,
          lastSuccessAt: typeof item.lastSuccessAt === 'string' ? item.lastSuccessAt : null,
          counts: item.counts && typeof item.counts === 'object' ? (item.counts as Record<string, number>) : null,
        };
      };
      const statusRaw = obj?.status && typeof obj.status === 'object' ? (obj.status as Record<string, unknown>) : null;
      const parseHealth = (raw: unknown): SharedSyncHealthView | null => {
        if (!raw || typeof raw !== 'object') return null;
        const item = raw as Record<string, unknown>;
        const reasons = Array.isArray(item.reasons) ? item.reasons.filter((x): x is string => typeof x === 'string') : [];
        return { level: item.level === 'warn' ? 'warn' : 'ok', reasons };
      };
      const healthRaw = obj?.health && typeof obj.health === 'object' ? (obj.health as Record<string, unknown>) : null;
      const uploadRaw = obj?.upload && typeof obj.upload === 'object' ? (obj.upload as Record<string, unknown>) : null;
      const uploadMetaRaw = uploadRaw?.meta && typeof uploadRaw.meta === 'object' ? (uploadRaw.meta as Record<string, unknown>) : null;
      const uploadHealth = parseHealth(uploadRaw?.health);
      setSharedSyncStatus({
        schedule: parseRunStatus(statusRaw?.schedule),
        ledger: parseRunStatus(statusRaw?.ledger),
        health: { schedule: parseHealth(healthRaw?.schedule), ledger: parseHealth(healthRaw?.ledger) },
        upload:
          uploadRaw && uploadHealth
            ? {
                meta:
                  uploadMetaRaw && typeof uploadMetaRaw.fileName === 'string' && typeof uploadMetaRaw.receivedAt === 'string'
                    ? { fileName: uploadMetaRaw.fileName, receivedAt: uploadMetaRaw.receivedAt, via: typeof uploadMetaRaw.via === 'string' ? uploadMetaRaw.via : 'agent' }
                    : null,
                lastContactAt: typeof uploadRaw.lastContactAt === 'string' ? uploadRaw.lastContactAt : null,
                health: uploadHealth,
              }
            : null,
      });
    } catch (e) {
      setSharedSyncPreview(null);
      setSharedSyncMsg(e instanceof Error ? `共有同期の候補確認に失敗: ${e.message}` : '共有同期の候補確認に失敗しました');
    }
  }, [scheduleKind]);

  const runSharedSync = useCallback(async () => {
    if (!canEditSite) return;
    setSharedSyncMsg(null);
    setIsSharedSyncing(true);
    try {
      const r = await fetch('/api/sites/shared-sync', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: apiKind }),
      });
      const j = (await r.json().catch(() => null)) as unknown;
      const obj = j && typeof j === 'object' ? (j as Record<string, unknown>) : null;
      if (!r.ok || obj?.ok !== true) {
        throw new Error((obj?.error as string) || `HTTP ${r.status}`);
      }

      const countsRaw = obj?.counts && typeof obj.counts === 'object' ? (obj.counts as Record<string, unknown>) : null;
      const result: SharedSyncResult = {
        sharedDir: typeof obj?.sharedDir === 'string' ? obj.sharedDir : '',
        selected: {
          workTable:
            obj?.selected &&
            typeof obj.selected === 'object' &&
            (obj.selected as Record<string, unknown>).workTable &&
            typeof (obj.selected as Record<string, unknown>).workTable === 'object'
              ? {
                  fileName:
                    typeof ((obj.selected as Record<string, unknown>).workTable as Record<string, unknown>).fileName === 'string'
                      ? (((obj.selected as Record<string, unknown>).workTable as Record<string, unknown>).fileName as string)
                      : '',
                  mtimeIso:
                    typeof ((obj.selected as Record<string, unknown>).workTable as Record<string, unknown>).mtimeIso === 'string'
                      ? (((obj.selected as Record<string, unknown>).workTable as Record<string, unknown>).mtimeIso as string)
                      : '',
                }
              : null,
          workSlip:
            obj?.selected &&
            typeof obj.selected === 'object' &&
            (obj.selected as Record<string, unknown>).workSlip &&
            typeof (obj.selected as Record<string, unknown>).workSlip === 'object'
              ? {
                  fileName:
                    typeof ((obj.selected as Record<string, unknown>).workSlip as Record<string, unknown>).fileName === 'string'
                      ? (((obj.selected as Record<string, unknown>).workSlip as Record<string, unknown>).fileName as string)
                      : '',
                  mtimeIso:
                    typeof ((obj.selected as Record<string, unknown>).workSlip as Record<string, unknown>).mtimeIso === 'string'
                      ? (((obj.selected as Record<string, unknown>).workSlip as Record<string, unknown>).mtimeIso as string)
                      : '',
                  term:
                    typeof ((obj.selected as Record<string, unknown>).workSlip as Record<string, unknown>).term === 'number'
                      ? (((obj.selected as Record<string, unknown>).workSlip as Record<string, unknown>).term as number)
                      : null,
                  period:
                    typeof ((obj.selected as Record<string, unknown>).workSlip as Record<string, unknown>).period === 'string'
                      ? (((obj.selected as Record<string, unknown>).workSlip as Record<string, unknown>).period as string)
                      : null,
                }
              : null,
        },
        warnings: Array.isArray(obj?.warnings)
          ? (obj.warnings as unknown[]).filter((x): x is string => typeof x === 'string')
          : [],
        counts: {
          sitesCreated: typeof countsRaw?.sitesCreated === 'number' ? countsRaw.sitesCreated : 0,
          sitesUpdated: typeof countsRaw?.sitesUpdated === 'number' ? countsRaw.sitesUpdated : 0,
          sitesMatched: typeof countsRaw?.sitesMatched === 'number' ? countsRaw.sitesMatched : 0,
          sitesSkipped: typeof countsRaw?.sitesSkipped === 'number' ? countsRaw.sitesSkipped : 0,
          scheduleCreated: typeof countsRaw?.scheduleCreated === 'number' ? countsRaw.scheduleCreated : 0,
          scheduleUpdated: typeof countsRaw?.scheduleUpdated === 'number' ? countsRaw.scheduleUpdated : 0,
          scheduleDeleted: typeof countsRaw?.scheduleDeleted === 'number' ? countsRaw.scheduleDeleted : 0,
          scheduleSkipped: typeof countsRaw?.scheduleSkipped === 'number' ? countsRaw.scheduleSkipped : 0,
          workSlipsCreated: typeof countsRaw?.workSlipsCreated === 'number' ? countsRaw.workSlipsCreated : 0,
          workSlipsSkipped: typeof countsRaw?.workSlipsSkipped === 'number' ? countsRaw.workSlipsSkipped : 0,
          unknownUsers: typeof countsRaw?.unknownUsers === 'number' ? countsRaw.unknownUsers : 0,
        },
      };

      setSharedSyncMsg(
        `共有同期: 現場 新規${result.counts.sitesCreated} / 補完${result.counts.sitesUpdated} / 既存${result.counts.sitesMatched} / スキップ${result.counts.sitesSkipped} | 週予定 追加${result.counts.scheduleCreated} / 更新${result.counts.scheduleUpdated} / 削除${result.counts.scheduleDeleted} / 変更なし${result.counts.scheduleSkipped} | 作業伝票 追加${result.counts.workSlipsCreated} / 既存${result.counts.workSlipsSkipped}`,
      );

      if (result.warnings.length > 0) {
        setSharedSyncMsg((prev) => `${prev ?? ''}${prev ? ' / ' : ''}${result.warnings.join(' / ')}`);
      }

      await Promise.all([loadSites(), loadDeprCounts(), loadPhotoSites(), loadSharedSyncPreview()]);
    } catch (e) {
      setSharedSyncMsg(e instanceof Error ? `共有同期に失敗: ${e.message}` : '共有同期に失敗しました');
    } finally {
      setIsSharedSyncing(false);
    }
  }, [apiKind, canEditSite, loadDeprCounts, loadPhotoSites, loadSharedSyncPreview, loadSites]);

  const openPhotoFolder = useCallback(
    (siteId: string, dateYmd?: string | null) => {
      router.push(buildSitePhotoHref(siteId, dateYmd));
    },
    [buildSitePhotoHref, router],
  );

  useEffect(() => {
    void loadSites();
  }, [loadSites]);
  useEffect(() => {
    void loadPhotoSites();
  }, [loadPhotoSites]);
  useEffect(() => {
    void loadSharedSyncPreview();
  }, [loadSharedSyncPreview]);
  useEffect(() => {
    if (!selectedPhotoSiteId) {
      setSelectedSiteDates([]);
      setDatesError(null);
      setDatesLoading(false);
      return;
    }
    let canceled = false;
    setDatesLoading(true);
    setDatesError(null);
    (async () => {
      try {
        const r = await fetch(`/api/sites/${encodeURIComponent(selectedPhotoSiteId)}/folder/dates`);
        const j = (await r.json().catch(() => null)) as unknown;
        const obj = j && typeof j === 'object' ? (j as Record<string, unknown>) : null;
        if (!r.ok || obj?.ok !== true) {
          throw new Error((obj?.error as string) || `HTTP ${r.status}`);
        }
        const rawDates = Array.isArray(obj.dates) ? (obj.dates as unknown[]) : [];
        const parsedDates = rawDates
          .map((x) => (x && typeof x === 'object' ? (x as Record<string, unknown>) : null))
          .map((o) => (typeof o?.dateYmd === 'string' ? o.dateYmd : null))
          .filter((d): d is string => !!d);
        if (!canceled) setSelectedSiteDates(parsedDates);
      } catch (e) {
        if (!canceled) {
          setDatesError(e instanceof Error ? `日付一覧の取得に失敗: ${e.message}` : '日付一覧の取得に失敗しました');
          setSelectedSiteDates([]);
        }
      } finally {
        if (!canceled) {
          setDatesLoading(false);
        }
      }
    })();
    return () => {
      canceled = true;
    };
  }, [selectedPhotoSiteId]);

  useEffect(() => {
    void loadDeprCounts();
  }, [loadDeprCounts]);

  const visibleSites = useMemo(() => {
    const v = q.trim().toLowerCase();
    return !v
      ? sites
      : sites.filter((s) => {
          const a = `${s.companyName ?? ''} ${s.name}`.toLowerCase();
          return a.includes(v);
        });
  }, [q, sites]);

  const compactHighlightedSiteIds = useMemo(() => {
    const needle = compactHighlightQuery.trim().toLowerCase();
    if (!needle) return new Set<string>();
    return new Set(
      visibleSites
        .filter((site) => `${site.companyName ?? ''} ${site.name}`.toLowerCase().includes(needle))
        .map((site) => site.id),
    );
  }, [compactHighlightQuery, visibleSites]);

  useEffect(() => {
    for (const site of visibleSites.slice(0, 12)) {
      router.prefetch(buildSiteDetailHref(site.id));
    }
  }, [buildSiteDetailHref, router, visibleSites]);

      const filteredPhotoSites = useMemo(() => {
        const needle = photoQuery.trim().toLowerCase();
        if (!needle) return photoSites;
        return photoSites.filter((site) => {
          const tokens = [site.name, site.companyName ?? '', ...generateDateSearchTokens(site.latestDate)].map((token) =>
            token.toLowerCase(),
          );
          return tokens.some((token) => token.includes(needle));
        });
      }, [photoQuery, photoSites]);

      const selectedPhotoSite = useMemo(() => {
        if (!selectedPhotoSiteId) return null;
        return photoSites.find((site) => site.siteId === selectedPhotoSiteId) ?? null;
      }, [photoSites, selectedPhotoSiteId]);

  const addSite = useCallback(async () => {
    const name = newName.trim();
    if (!name) return;
    const companyName = newCompanyName.trim() || null;
    const threshold = Number(newThreshold);
    setStatusMsg(null);
    try {
      const r = await fetch('/api/sites', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name,
          companyName,
          depreciationThreshold: Number.isFinite(threshold) ? threshold : undefined,
          kind: apiKind,
        }),
      });
      const j = (await r.json().catch(() => null)) as unknown;
      const obj = j && typeof j === 'object' ? (j as Record<string, unknown>) : null;
      if (!r.ok || obj?.ok !== true) throw new Error((obj?.error as string) || `HTTP ${r.status}`);
      setNewName('');
      setNewCompanyName('');
      setNewThreshold('10');
      await loadSites();
    } catch (e) {
      setStatusMsg(e instanceof Error ? `追加に失敗: ${e.message}` : '追加に失敗しました');
    }
  }, [apiKind, loadSites, newCompanyName, newName, newThreshold]);

  const importSchedule = useCallback(
    async (file: File | null) => {
      if (!file) return;
      setImportMsg(null);
      setIsImporting(true);
      try {
        const fd = new FormData();
        fd.set('file', file);
        const r = await fetch(`/api/sites/import-schedule?kind=${encodeURIComponent(scheduleKind)}`, {
          method: 'POST',
          body: fd,
        });
        const j = (await r.json().catch(() => null)) as unknown;
        const obj = j && typeof j === 'object' ? (j as Record<string, unknown>) : null;
        if (!r.ok || obj?.ok !== true) throw new Error((obj?.error as string) || `HTTP ${r.status}`);
        const created = typeof obj?.created === 'number' ? (obj.created as number) : 0;
        const matched = typeof obj?.matched === 'number' ? (obj.matched as number) : 0;
        const updated = typeof obj?.updated === 'number' ? (obj.updated as number) : 0;
        const total = typeof obj?.total === 'number' ? (obj.total as number) : 0;
        const partnersCreated = typeof obj?.partnersCreated === 'number' ? (obj.partnersCreated as number) : 0;
        const companyBackfilled = typeof obj?.companyBackfilled === 'number' ? (obj.companyBackfilled as number) : 0;
        setImportMsg(
          `予定取り込み: 現場 ${created}件追加 / 既存 ${matched}件 / 詳細更新 ${updated}件 / 会社 ${partnersCreated}件連携 / 会社補完 ${companyBackfilled}件 / ${total}件抽出`,
        );
        await loadSites();
      } catch (e) {
        setImportMsg(e instanceof Error ? `予定取り込みに失敗: ${e.message}` : '予定取り込みに失敗しました');
      } finally {
        setIsImporting(false);
      }
    },
      [loadSites, scheduleKind],
  );

  // 削除関連の関数
  const handleSelectSite = useCallback((siteId: string, selected: boolean) => {
    if (!canDeleteSite || !isDeleteMode) return;
    setSelectedSites(prev => {
      const next = new Set(prev);
      if (selected) {
        next.add(siteId);
      } else {
        next.delete(siteId);
      }
      return next;
    });
  }, [canDeleteSite, isDeleteMode]);

  const handleEnterDeleteMode = useCallback(() => {
    if (!canDeleteSite) return;
    setSelectedSites(new Set());
    setShowDeleteDialog(false);
    setIsDeleteMode(true);
  }, [canDeleteSite]);

  const handleExitDeleteMode = useCallback(() => {
    setSelectedSites(new Set());
    setShowDeleteDialog(false);
    setIsDeleteMode(false);
  }, []);

  const handleSelectAll = useCallback(() => {
    if (!canDeleteSite || !isDeleteMode) return;
    setSelectedSites(new Set(visibleSites.map(s => s.id)));
  }, [canDeleteSite, isDeleteMode, visibleSites]);

  const handleDeselectAll = useCallback(() => {
    if (!canDeleteSite || !isDeleteMode) return;
    setSelectedSites(new Set());
  }, [canDeleteSite, isDeleteMode]);

  const handleDeleteSelected = useCallback(async () => {
    if (!canDeleteSite) return;
    const idsToDelete = Array.from(selectedSites);
    if (idsToDelete.length === 0) return;

    setIsDeleting(true);
    try {
      const promises = idsToDelete.map(id =>
        fetch(`/api/sites/${id}`, { method: 'DELETE' })
      );
      const results = await Promise.allSettled(promises);
      const failed = results.filter(r => r.status === 'rejected').length;
      const succeeded = results.length - failed;

      if (failed > 0) {
        setStatusMsg(`削除に失敗: ${succeeded}件成功 / ${failed}件失敗`);
      } else {
        setStatusMsg(`${succeeded}件の現場を削除しました`);
      }

      setSelectedSites(new Set());
      setShowDeleteDialog(false);
      setIsDeleteMode(false);
      await loadSites();
    } catch (e) {
      setStatusMsg(e instanceof Error ? `削除に失敗: ${e.message}` : '削除に失敗しました');
    } finally {
      setIsDeleting(false);
    }
  }, [canDeleteSite, loadSites, selectedSites]);

  useEffect(() => {
    setAddAction(canEditSite ? { onClick: addSite, disabled: !newName.trim(), title: '追加（現場）' } : undefined);
    return () => {
      setAddAction(undefined);
    };
  }, [addSite, canEditSite, newName, setAddAction]);

  useEffect(() => {
    if (!canEditSite) {
      setSelectedSites(new Set());
      setShowDeleteDialog(false);
    }
  }, [canEditSite]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    const isEditable = (el: Element | null) => {
      if (!el) return false;
      if (el instanceof HTMLTextAreaElement) return !el.disabled && !el.readOnly;
      if (el instanceof HTMLInputElement) {
        const t = (el.type || '').toLowerCase();
        const isTextLike = t === 'text' || t === 'search' || t === 'email' || t === 'number' || t === 'date' || t === 'month';
        return isTextLike && !el.disabled && !el.readOnly;
      }
      return false;
    };

    const enable = () => {
      setUndoAction({
        onClick: () => {
          try {
            document.execCommand('undo');
          } catch {
            // ignore
          }
        },
        title: '入力を取り消し',
      });
      setRedoAction({
        onClick: () => {
          try {
            document.execCommand('redo');
          } catch {
            // ignore
          }
        },
        title: '入力をやり直し',
      });
    };

    const maybeClear = () => {
      const active = document.activeElement;
      if (!(active instanceof Element) || !root.contains(active) || !isEditable(active)) {
        setUndoAction(undefined);
        setRedoAction(undefined);
      }
    };

    const onFocusIn = (e: FocusEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      if (!isEditable(target)) return;
      enable();
    };

    const onFocusOut = () => {
      queueMicrotask(() => maybeClear());
    };

    root.addEventListener('focusin', onFocusIn);
    root.addEventListener('focusout', onFocusOut);
    return () => {
      root.removeEventListener('focusin', onFocusIn);
      root.removeEventListener('focusout', onFocusOut);
      setUndoAction(undefined);
      setRedoAction(undefined);
    };
  }, [setRedoAction, setUndoAction]);

  return (
    <main className="mx-auto w-full max-w-screen-2xl px-4 py-4 lg:px-6">
      <div
        id="site-ledger"
        ref={rootRef}
        className="space-y-4"
      >
        <div className="rounded-3xl border border-sky-200 bg-[linear-gradient(135deg,rgba(14,165,233,0.14),rgba(34,211,238,0.18),rgba(255,255,255,0.92))] p-4 shadow-sm dark:border-sky-900/70 dark:bg-[linear-gradient(135deg,rgba(12,74,110,0.45),rgba(21,94,117,0.34),rgba(9,9,11,0.88))]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">作業伝票</div>
              <div className="mt-1 text-xs text-zinc-600 dark:text-zinc-300">
                現場台帳・関係会社は「作業伝票」ブック（当該月タブ＋作業伝票オリジナル）から反映されます。共有フォルダの 作業表☆ は読み取り専用で週予定へ一方向同期します。
              </div>
              <div className="mt-2 text-[11px] text-zinc-600 dark:text-zinc-300">
                作業表: {sharedSyncPreview?.selected.workTable?.fileName ?? '未検出'} / 作業伝票: {sharedSyncPreview?.selected.workSlip?.fileName ?? '未検出'}
              </div>
              {sharedSyncPreview?.selected.workSlip?.period ? (
                <div className="mt-1 text-[11px] text-zinc-600 dark:text-zinc-300">
                  対象期間: {sharedSyncPreview.selected.workSlip.period}
                </div>
              ) : null}
              {sharedSyncPreview?.warnings?.length ? (
                <div className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">{sharedSyncPreview.warnings.join(' / ')}</div>
              ) : null}
              {sharedSyncMsg ? <div className="mt-2 text-[11px] text-zinc-600 dark:text-zinc-300">{sharedSyncMsg}</div> : null}
              {canEditSite && sharedSyncStatus ? (
                <div className="mt-1 text-[11px] text-zinc-600 dark:text-zinc-300" data-testid="shared-sync-status">
                  {describeSharedSyncStatus('週予定の同期(5分おき)', sharedSyncStatus.schedule, sharedSyncStatus.health.schedule)}
                  <br />
                  {describeSharedSyncStatus('台帳・関係会社の反映(5分おき)', sharedSyncStatus.ledger, sharedSyncStatus.health.ledger)}
                  {sharedSyncStatus.upload ? (
                    <div data-testid="shared-sync-upload-status">
                      会社PCからの原本送信: {sharedSyncStatus.upload.meta ? `最終受信 ${formatSyncTime(sharedSyncStatus.upload.meta.receivedAt)}(${sharedSyncStatus.upload.meta.via === 'manual' ? '手動' : '自動'})` : '受信なし'}
                      {sharedSyncStatus.upload.lastContactAt ? ` / 最終連絡 ${formatSyncTime(sharedSyncStatus.upload.lastContactAt)}` : ''}
                    </div>
                  ) : null}
                  {sharedSyncStatus.upload && sharedSyncStatus.slipUpload !== undefined ? (
                    <div data-testid="shared-sync-slip-upload-status">
                      作業伝票の送信: {sharedSyncStatus.slipUpload ? `最終受信 ${formatSyncTime(sharedSyncStatus.slipUpload.receivedAt)}(${sharedSyncStatus.slipUpload.via === 'manual' ? '手動' : '自動'})` : '受信なし'}
                    </div>
                  ) : null}
                  {(['schedule', 'ledger'] as const).map((scope) => {
                    const hold = sharedSyncStatus.editHold?.[scope];
                    if (!hold?.active || !hold.text) return null;
                    return (
                      <div key={`hold-${scope}`} className={hold.warn ? 'text-amber-700 dark:text-amber-300' : undefined} data-testid={`shared-sync-hold-${scope}`}>
                        {scope === 'schedule' ? '週予定' : '台帳・関係会社'}: {hold.text}
                      </div>
                    );
                  })}
                  {sharedSyncStatus.upload?.health.level === 'warn' ? (
                    <div className="text-amber-700 dark:text-amber-300" data-testid="shared-sync-upload-warning">
                      注意: 会社PCからの原本送信: {sharedSyncStatus.upload.health.reasons.join(' / ')}
                    </div>
                  ) : null}
                  {(['schedule', 'ledger'] as const).map((scope) => {
                    const health = sharedSyncStatus.health[scope];
                    if (!health || health.level !== 'warn') return null;
                    return (
                      <div key={scope} className="text-amber-700 dark:text-amber-300" data-testid={`shared-sync-warning-${scope}`}>
                        注意: {scope === 'schedule' ? '週予定の同期' : '台帳・関係会社の反映'}が止まっている可能性: {health.reasons.join(' / ')}
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {canEditSite ? (
                <Link
                  href="/site-ledger/work-slip-book"
                  className="rounded-2xl border border-sky-500 bg-sky-500 px-5 py-3 text-sm font-semibold text-white shadow-[0_12px_24px_rgba(14,165,233,0.24)] transition hover:bg-sky-600 dark:border-sky-400 dark:bg-sky-400 dark:text-slate-950 dark:hover:bg-sky-300"
                  title="作業伝票ブック（編集権限者のみ。第32期の作業伝票と同じ内容をアプリ内で編集・保存）"
                >
                  作業伝票
                </Link>
              ) : null}
              {canEditSite ? (
                <Link
                  href="/site-ledger/shared-upload"
                  className="rounded-md border border-zinc-300 bg-white/70 px-3 py-2 text-xs hover:bg-white dark:border-zinc-700 dark:bg-black/60 dark:hover:bg-black"
                  title="会社PCの送信が止まったときの緊急用: 作業表☆を手動でアップロード"
                >
                  原本を手動アップロード
                </Link>
              ) : null}
              <button
                type="button"
                disabled={!canEditSite || isSharedSyncing}
                onClick={() => void runSharedSync()}
                className="rounded-md border border-zinc-300 bg-white/70 px-3 py-2 text-xs hover:bg-white disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-700 dark:bg-black/60 dark:hover:bg-black"
                title="共有フォルダ同期（Excel は読み取り専用。MASTERHUB にのみ反映）"
              >
                {isSharedSyncing ? '同期中…' : '共有フォルダ同期'}
              </button>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">現場台帳</div>
            <div className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">現場名で検索して詳細へ移動できます。Excel 取込は請求先=会社名、件名=現場名、人数=人数欄、作業月=ペース、条件1-4/種別=詳細です。</div>
            {importMsg ? <div className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">{importMsg}</div> : null}
          </div>

          <div className="flex w-full max-w-sm flex-col gap-2">
            <div className="flex items-center justify-end gap-2">
              <input
                ref={importInputRef}
                type="file"
                accept=".xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
                className="hidden"
                onChange={(e) => {
                  const f = e.currentTarget.files?.[0] ?? null;
                  void importSchedule(f);
                  e.currentTarget.value = '';
                }}
              />
              {canEditSite ? (
                <button
                  type="button"
                  disabled={isImporting}
                  onClick={() => importInputRef.current?.click()}
                  className="rounded-md border border-zinc-200 bg-white/60 px-3 py-2 text-xs hover:bg-white disabled:cursor-not-allowed disabled:opacity-60 dark:border-zinc-800 dark:bg-black/60 dark:hover:bg-black"
                  title="予定表（Excel）の請求先/件名/人数/作業月/条件/種別を現場詳細へ取り込み"
                >
                  予定取り込み
                </button>
              ) : null}
            </div>
            <div className="text-xs text-zinc-600 dark:text-zinc-400">現場名検索</div>
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="例: ○○マンション"
              className="mt-1 w-full rounded-md border border-zinc-200 bg-white px-2 py-2 text-xs dark:border-zinc-800 dark:bg-black"
            />
          </div>
        </div>
        {!canEditSite ? (
          <div className="rounded-md border border-zinc-200 bg-zinc-50 px-3 py-3 text-xs text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900/40 dark:text-zinc-400">
            詳細の閲覧と打刻は利用できます。追加・予定取り込みは編集権限保持者、削除は付与権限保持者のみ利用できます。
          </div>
        ) : null}
        <div className="mt-4 rounded-2xl border border-zinc-200 bg-white/90 p-4 shadow-sm dark:border-zinc-800 dark:bg-black/40">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">写真フォルダ</div>
              <div className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                エクスプローラ風アイコンをダブルクリックで写真画面へ。現場をクリックするとアップ日一覧が表示されます。
              </div>
              <div className="mt-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                {photoSites.length === 0
                  ? 'まだアップ済みの写真フォルダがありません'
                  : `アップ済み現場 ${photoSites.length}件（最新 ${formatPhotoDateLabel(photoSites[0]?.latestDate)}）`}
              </div>
            </div>
            <div className="flex flex-1 flex-col gap-2 sm:flex-row sm:items-center">
              <input
                value={photoQuery}
                onChange={(e) => setPhotoQuery(e.target.value)}
                placeholder="現場名や日付（2026/03/18・2026年3月18日・3/18）"
                className="min-w-0 flex-1 rounded-md border border-zinc-200 bg-white px-3 py-2 text-xs dark:border-zinc-800 dark:bg-black"
              />
              <button
                type="button"
                disabled={photoLoading}
                onClick={() => void loadPhotoSites()}
                className="rounded-md border border-zinc-200 bg-white px-3 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-zinc-800 dark:bg-black dark:hover:bg-zinc-900"
              >
                {photoLoading ? '更新中…' : '最新を読み込み'}
              </button>
            </div>
          </div>
          {photoStatusMsg ? (
            <div className="mt-2 text-[11px] text-red-600 dark:text-red-400">{photoStatusMsg}</div>
          ) : null}
          <div className="mt-4 space-y-3">
            {photoLoading ? (
              <div className="text-xs text-zinc-500 dark:text-zinc-400">写真フォルダ一覧を読み込み中…</div>
            ) : filteredPhotoSites.length === 0 ? (
              <div className="text-xs text-zinc-500 dark:text-zinc-400">該当する現場がありません</div>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {filteredPhotoSites.map((site) => (
                  <button
                    key={`photo-site-${site.siteId}`}
                    type="button"
                    onClick={() => setSelectedPhotoSiteId(site.siteId)}
                    onDoubleClick={() => openPhotoFolder(site.siteId, site.latestDate)}
                    className={`group flex w-full items-stretch gap-3 rounded-2xl border px-3 py-3 text-left transition ${
                      selectedPhotoSiteId === site.siteId
                        ? 'border-indigo-400 bg-indigo-50/60 dark:border-indigo-500/70 dark:bg-indigo-900/40'
                        : 'border-zinc-200 bg-white hover:border-zinc-300 dark:border-zinc-800 dark:bg-black/40 dark:hover:border-zinc-600'
                    }`}
                  >
                    <div className="relative h-12 w-14 flex-shrink-0">
                      <div className="absolute left-0 top-1 h-5 w-12 rounded-t-xl bg-gradient-to-br from-amber-300 to-amber-400" />
                      <div className="absolute bottom-0 left-0 h-9 w-14 rounded-b-xl rounded-tr-xl bg-gradient-to-br from-amber-400 to-amber-500 shadow-[0_6px_10px_rgba(0,0,0,0.18)]" />
                      <div className="absolute -right-1 top-0 flex h-4 w-4 items-center justify-center rounded-full bg-white text-[10px] font-semibold text-amber-600 shadow-md">
                        {site.photoCount}
                      </div>
                    </div>
                    <div className="flex flex-1 flex-col gap-0.5">
                      <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{site.name}</div>
                      <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                        {(site.companyName ? `${site.companyName} / ` : '') + formatPhotoDateLabel(site.latestDate)}
                      </div>
                      <div className="text-[10px] text-zinc-400 dark:text-zinc-500">
                        {site.latestDate ?? '日付情報なし'}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="mt-4 rounded-2xl border border-zinc-200 bg-zinc-50/60 p-3 text-[11px] dark:border-zinc-800 dark:bg-black/30">
            <div className="flex items-center justify-between">
              <div className="font-medium text-zinc-700 dark:text-zinc-300">
                {selectedPhotoSite ? `${selectedPhotoSite.name} のアップ日一覧` : '現場を選択して日付を表示'}
              </div>
              <div className="text-[10px] text-zinc-500 dark:text-zinc-400">クリックで写真画面へ</div>
            </div>
            {datesError ? <div className="mt-1 text-[11px] text-red-600 dark:text-red-400">{datesError}</div> : null}
            <div className="mt-2 flex flex-wrap gap-2">
              {selectedPhotoSiteId ? (
                datesLoading ? (
                  <div className="text-xs text-zinc-500 dark:text-zinc-400">読み込み中…</div>
                ) : selectedSiteDates.length === 0 ? (
                  <div className="text-xs text-zinc-500 dark:text-zinc-400">アップ済みの写真がありません</div>
                ) : (
                  selectedSiteDates.slice(0, 20).map((date) => (
                    <button
                      key={`photo-date-${date}`}
                      type="button"
                      onClick={() => openPhotoFolder(selectedPhotoSiteId, date)}
                      className="rounded-full border border-zinc-300 px-3 py-1 text-[11px] text-zinc-700 hover:border-zinc-400 dark:border-zinc-700 dark:text-zinc-200"
                    >
                      {formatPhotoDateLabel(date)}{' '}
                      <span className="text-[10px] text-zinc-400 dark:text-zinc-500">({date})</span>
                    </button>
                  ))
                )
              ) : (
                <div className="text-xs text-zinc-500 dark:text-zinc-400">現場を選択してください</div>
              )}
            </div>
          </div>
        </div>
        <h1 className="text-sm font-medium text-zinc-900 dark:text-zinc-100">現場台帳</h1>
        <div className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          {canDeleteSite
            ? '一覧/追加/編集/削除が利用できます。'
            : canEditSite
              ? '一覧/追加/編集が利用できます。削除は付与権限保持者のみ利用できます。'
              : '一覧と詳細参照が利用できます。'}
        </div>

        <div className="mt-4 rounded-lg bg-zinc-50 p-3 dark:bg-zinc-900/40">
          <div className="text-xs font-medium text-zinc-700 dark:text-zinc-300">日常/通常</div>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => replaceLedgerLocation('normal', deprMonthByKind.normal)}
              className={`rounded-md border px-3 py-2 text-xs ${
                scheduleKind === 'normal'
                  ? 'border-zinc-300 bg-white dark:border-zinc-700 dark:bg-black'
                  : 'border-zinc-200 bg-white/60 hover:bg-white dark:border-zinc-800 dark:bg-black/60 dark:hover:bg-black'
              }`}
            >
              通常
            </button>
            <button
              type="button"
              onClick={() => replaceLedgerLocation('daily', deprMonthByKind.daily)}
              className={`rounded-md border px-3 py-2 text-xs ${
                scheduleKind === 'daily'
                  ? 'border-zinc-300 bg-white dark:border-zinc-700 dark:bg-black'
                  : 'border-zinc-200 bg-white/60 hover:bg-white dark:border-zinc-800 dark:bg-black/60 dark:hover:bg-black'
              }`}
            >
              日常
            </button>
          </div>
        </div>

        {statusMsg ? <div className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">{statusMsg}</div> : null}

        <div className="mt-5 rounded-lg bg-zinc-50 p-3 dark:bg-zinc-900/40">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-medium text-zinc-700 dark:text-zinc-300">償却カウント詳細</div>
              <div className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                指定月の件数と閾値を確認できます。
              </div>
            </div>
            <button
              type="button"
              onClick={() => void loadDeprCounts()}
              className="rounded-md border border-zinc-200 bg-white/60 px-2 py-1 text-[11px] hover:bg-white dark:border-zinc-800 dark:bg-black/60 dark:hover:bg-black"
            >
              再取得
            </button>
          </div>

          <div className="mt-2">
            <div className="text-xs text-zinc-600 dark:text-zinc-400">月</div>
            <input
              type="month"
              value={deprMonth}
              onChange={(e) => handleDeprMonthChange(e.target.value)}
              className="mt-1 w-full rounded-md border border-zinc-200 bg-white px-2 py-2 text-xs dark:border-zinc-800 dark:bg-black"
            />
          </div>

          {deprStatus ? <div className="mt-2 text-[11px] text-zinc-500 dark:text-zinc-400">{deprStatus}</div> : null}

          <div className="mt-2 text-[11px] text-zinc-500 dark:text-zinc-400">
            「現場一覧（コンパクト）」で件数バッジ表示します。
          </div>
        </div>

        {canEditSite ? (
          <div className="mt-4 grid grid-cols-1 gap-2">
            <div className="text-xs font-medium text-zinc-700 dark:text-zinc-300">追加</div>
            <input
              value={newCompanyName}
              onChange={(e) => setNewCompanyName(e.target.value)}
              placeholder="会社名（任意）"
              className="w-full rounded-md border border-zinc-200 bg-white px-2 py-2 text-xs dark:border-zinc-800 dark:bg-black"
            />
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="現場名"
              className="w-full rounded-md border border-zinc-200 bg-white px-2 py-2 text-xs dark:border-zinc-800 dark:bg-black"
            />
            <input
              value={newThreshold}
              onChange={(e) => setNewThreshold(e.target.value)}
              placeholder="償却閾値（例: 10）"
              inputMode="numeric"
              className="w-full rounded-md border border-zinc-200 bg-white px-2 py-2 text-xs dark:border-zinc-800 dark:bg-black"
            />
            <button
              type="button"
              disabled={!newName.trim()}
              onClick={() => {
                const name = newName.trim();
                const companyName = newCompanyName.trim() || null;
                const threshold = Number(newThreshold);
                void (async () => {
                  setStatusMsg(null);
                  try {
                    const r = await fetch('/api/sites', {
                      method: 'POST',
                      headers: { 'content-type': 'application/json' },
                      body: JSON.stringify({
                        name,
                        companyName,
                        depreciationThreshold: Number.isFinite(threshold) ? threshold : undefined,
                        kind: apiKind,
                      }),
                    });
                    const j = (await r.json().catch(() => null)) as unknown;
                    const obj = j && typeof j === 'object' ? (j as Record<string, unknown>) : null;
                    if (!r.ok || obj?.ok !== true) {
                      throw new Error((obj?.error as string) || `HTTP ${r.status}`);
                    }
                    setNewName('');
                    setNewCompanyName('');
                    setNewThreshold('10');
                    await loadSites();
                  } catch (e) {
                    setStatusMsg(e instanceof Error ? `追加に失敗: ${e.message}` : '追加に失敗しました');
                  }
                })();
              }}
              className="mt-1 w-full rounded-lg border border-zinc-200 bg-white/60 px-3 py-2 text-xs hover:bg-white disabled:cursor-not-allowed disabled:opacity-60 dark:border-zinc-800 dark:bg-black/60 dark:hover:bg-black"
            >
              追加
            </button>
          </div>
        ) : null}

        <div className="mt-6 flex items-center justify-between gap-2">
          <div className="text-xs font-medium text-zinc-700 dark:text-zinc-300">一覧</div>
          <button
            type="button"
            onClick={() => void loadSites()}
            className="rounded-md border border-zinc-200 bg-white/60 px-2 py-1 text-[11px] hover:bg-white dark:border-zinc-800 dark:bg-black/60 dark:hover:bg-black"
          >
            再読込
          </button>
        </div>

        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="検索（会社名/現場名）"
          className="mt-2 w-full rounded-md border border-zinc-200 bg-white px-2 py-2 text-xs dark:border-zinc-800 dark:bg-black"
        />

        <div
          data-color-edit-slot="border"
          className="mt-3 rounded-lg border border-zinc-200 bg-white/60 p-3 dark:border-zinc-800 dark:bg-black/60"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-medium text-zinc-700 dark:text-zinc-300">現場一覧（コンパクト）</div>
              <div className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">全体を俯瞰して名前を確認できます。</div>
            </div>
            <div className="flex items-center gap-2">
              <input
                value={compactHighlightQuery}
                onInput={handleCompactHighlightInput}
                placeholder="現場検索"
                className="w-32 rounded-md border border-zinc-200 bg-white px-2 py-1 text-[11px] dark:border-zinc-800 dark:bg-black sm:w-40"
              />
              {visibleSites.length > 0 && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={!canDeleteSite || isDeleting || (isDeleteMode && selectedSites.size === 0)}
                    onClick={() => {
                      if (!isDeleteMode) {
                        handleEnterDeleteMode();
                        return;
                      }
                      setShowDeleteDialog(true);
                    }}
                    className={`rounded-md border px-2 py-1 text-[10px] ${
                      isDeleteMode
                        ? 'border-red-300 bg-red-50 text-red-700 hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-red-800 dark:bg-red-950 dark:text-red-300 dark:hover:bg-red-900'
                        : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-zinc-800 dark:bg-black dark:text-zinc-300 dark:hover:bg-zinc-900'
                    }`}
                    title={
                      !canDeleteSite
                        ? '削除は付与権限保持者のみ利用できます'
                        : isDeleteMode
                          ? selectedSites.size > 0
                            ? '選択した現場を削除'
                            : '削除する現場を選択してください'
                          : '削除モードを開始'
                    }
                  >
                    {isDeleteMode ? `削除${selectedSites.size > 0 ? ` (${selectedSites.size})` : ''}` : '削除'}
                  </button>
                  {isDeleteMode ? (
                    <button
                      type="button"
                      onClick={handleExitDeleteMode}
                      disabled={isDeleting}
                      className="rounded-md border border-zinc-200 bg-white px-2 py-1 text-[10px] text-zinc-500 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-zinc-800 dark:bg-black dark:text-zinc-400 dark:hover:bg-zinc-900"
                    >
                      終了
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={handleSelectAll}
                    disabled={!isDeleteMode || isDeleting}
                    className="text-[10px] text-zinc-500 hover:text-zinc-700 disabled:cursor-not-allowed disabled:opacity-40 dark:text-zinc-400 dark:hover:text-zinc-200"
                  >
                    全選択
                  </button>
                  <span className="text-zinc-300 dark:text-zinc-600">|</span>
                  <button
                    type="button"
                    onClick={handleDeselectAll}
                    disabled={!isDeleteMode || isDeleting}
                    className="text-[10px] text-zinc-500 hover:text-zinc-700 disabled:cursor-not-allowed disabled:opacity-40 dark:text-zinc-400 dark:hover:text-zinc-200"
                  >
                    全解除
                  </button>
                </div>
              )}
              <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                {visibleSites.length}件
                {compactHighlightedSiteIds.size > 0 ? ` / ${compactHighlightedSiteIds.size}件一致` : ''}
                {selectedSites.size > 0 ? ` (${selectedSites.size}選択中)` : ''}
              </div>
            </div>
          </div>

          {visibleSites.length === 0 ? (
            <div className="mt-2 text-[11px] text-zinc-500 dark:text-zinc-400">（データがありません）</div>
          ) : (
            <div className="mt-2 max-h-[36rem] overflow-auto lg:max-h-[42rem]">
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-8">
                {visibleSites.map((s) => {
                  const isCompactHighlighted = compactHighlightedSiteIds.has(s.id);
                  return (
                  <div key={`grid-${s.id}`} className="relative">
                    {canDeleteSite && isDeleteMode ? (
                      <input
                        type="checkbox"
                        checked={selectedSites.has(s.id)}
                        onChange={(e) => handleSelectSite(s.id, e.target.checked)}
                        onClick={(e) => e.stopPropagation()}
                        className="absolute -left-1.5 -top-1.5 z-10 h-4 w-4 rounded border border-zinc-300 bg-white dark:border-zinc-600 dark:bg-black"
                      />
                    ) : null}
                    <button
                      type="button"
                      onClick={() => router.push(buildSiteDetailHref(s.id))}
                      className={`relative min-h-[4.5rem] w-full rounded border px-2 py-1.5 pr-12 text-[11px] text-zinc-700 dark:text-zinc-300 ${
                        isCompactHighlighted
                          ? scheduleLabelHighlightClass(s.scheduleLabelColor)
                          : 'border-zinc-200 bg-white/60 dark:border-zinc-800 dark:bg-black/40'
                      }`}
                      style={isCompactHighlighted ? scheduleLabelHighlightStyle(s.scheduleLabelColor) : undefined}
                      title={`${(s.companyName ? `${s.companyName} / ` : '') + s.name}${
                        deprMap[s.id]
                          ? `\n償却カウント(${deprMonth}): ${deprMap[s.id].count}件 / 閾値 ${deprMap[s.id].threshold}`
                          : ''
                      }`}
                    >
                    <div className="absolute left-1 top-1">
                      <span
                        className={`h-3.5 w-3.5 rounded-full ${scheduleLabelDotClass(s.scheduleLabelColor)}`}
                        aria-hidden
                      />
                    </div>
                    <div className="absolute right-1 top-1 flex flex-col items-end gap-0.5">
                      <div className="flex items-center gap-1.5">
                        {s.alertsEnabled && s.invoiceIssuedThisMonth === false ? (
                          <span
                            className="mh-alert-dot mh-alert-dot-invoice mh-alert-dot-active scale-125"
                            title="請求書未発行（当月）"
                          />
                        ) : null}
                        {s.alertsEnabled && s.reportIssuedThisMonth === false ? (
                          <span
                            className="mh-alert-dot mh-alert-dot-report mh-alert-dot-active scale-125"
                            title="報告書未発行（当月）"
                          />
                        ) : null}
                        {s.alertsEnabled && s.unassignedThisMonth ? (
                          <span
                            className="mh-alert-dot mh-alert-dot-unassigned mh-alert-dot-active scale-125"
                            title="当月 現場未配置"
                          />
                        ) : null}
                      </div>
                      {deprMap[s.id] ? (
                        <span
                          className={`text-[12px] font-medium leading-none tabular-nums ${
                            deprMap[s.id].alert
                              ? 'text-red-700 dark:text-red-300'
                              : 'text-zinc-600 dark:text-zinc-300'
                          }`}
                          title={`償却カウント ${deprMap[s.id].count}`}
                        >
                          {deprMap[s.id].count}
                        </span>
                      ) : null}
                    </div>

                    <div className="flex h-full flex-col justify-between gap-1 pt-2.5">
                      <div className="min-w-0 pr-1 text-left text-[11px] leading-[0.98rem] break-words whitespace-normal max-h-[2.95rem] overflow-hidden">
                        {s.name}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {s.caution?.trim() ? (
                          <span className="rounded-md border border-red-200 px-1.5 py-0.5 text-[10px] leading-none text-red-700 dark:border-red-900 dark:text-red-300">
                            注意
                          </span>
                        ) : null}

                        {s.alertsEnabled && s.paceNotConsumedAlert ? (
                          <span className="rounded-md border border-red-200 px-1.5 py-0.5 text-[10px] leading-none text-red-700 dark:border-red-900 dark:text-red-300">
                            ペース未
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </button>
                  </div>
                );})}
              </div>
            </div>
          )}
        </div>

        {isLoading ? <div className="mt-3 text-xs text-zinc-500 dark:text-zinc-400">読み込み中…</div> : null}
        <div className="mt-3 text-[11px] text-zinc-500 dark:text-zinc-400">
          現場の詳細/編集は「現場一覧（コンパクト）」から開いてください。
        </div>
      </div>

      {/* 削除確認ダイアログ */}
      {canDeleteSite && showDeleteDialog && (
        <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-black">
            <div className="text-center">
              <div className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">現場削除の確認</div>
              <div className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
                選択した現場を削除します。この操作は取り消せません。
              </div>
              <div className="mt-4 text-sm text-zinc-700 dark:text-zinc-300">
                削除対象: {selectedSites.size}件
              </div>
            </div>

            <div className="mt-6 flex gap-3">
              <button
                type="button"
                onClick={handleExitDeleteMode}
                disabled={isDeleting}
                className="flex-1 rounded-lg border border-zinc-200 bg-white px-4 py-2 text-sm font-medium text-zinc-700 shadow-sm hover:bg-zinc-50 disabled:opacity-60 dark:border-zinc-800 dark:bg-black dark:text-zinc-300 dark:hover:bg-zinc-900"
              >
                キャンセル
              </button>
              <button
                type="button"
                onClick={handleDeleteSelected}
                disabled={isDeleting}
                className="flex-1 rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm font-medium text-red-700 shadow-sm hover:bg-red-100 disabled:opacity-60 dark:border-red-800 dark:bg-red-950 dark:text-red-300 dark:hover:bg-red-900"
              >
                {isDeleting ? '削除中...' : '選択削除'}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
