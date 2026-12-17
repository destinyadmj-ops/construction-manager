import { expect, test, type Page } from '@playwright/test';

// API は全てモック(実DB・実ファイルには触れない)
const snapshot = {
  id: 'work-slip-book',
  name: '作業伝票',
  appVersion: '3.0.0-alpha',
  locale: 'jaJP',
  styles: {},
  sheetOrder: ['sheet-1', 'sheet-2'],
  sheets: {
    'sheet-1': {
      id: 'sheet-1',
      name: '作業伝票2026年10月',
      rowCount: 100,
      columnCount: 26,
      cellData: { 0: { 0: { v: '会社', t: 1 }, 1: { v: '現場', t: 1 } }, 1: { 0: { v: 'テスト会社', t: 1 }, 1: { v: 'テスト現場', t: 1 } } },
      mergeData: [],
      columnData: {},
      rowData: {},
    },
    'sheet-2': { id: 'sheet-2', name: '作業伝票オリジナル', rowCount: 100, columnCount: 26, cellData: {}, mergeData: [], columnData: {}, rowData: {} },
  },
};
const meta = { version: 3, updatedAt: '2026-11-04T00:00:00.000Z', updatedByName: 'E2E', source: 'import', sourceFileName: 'x.xls' };

async function mock(page: Page, canEdit: boolean) {
  await page.route('**/api/auth/me**', (route) =>
    route.fulfill({ json: { ok: true, user: { id: 'e2e-user', name: 'E2E', email: null, kind: 'NORMAL', canEditSchedule: canEdit, canGrantScheduleEdit: false } } }),
  );
  await page.route('**/api/work-slip-book', (route) => route.fulfill({ json: { ok: true, meta, snapshot } }));
  await page.route('**/api/work-slip-book/versions', (route) => route.fulfill({ json: { ok: true, current: 3, versions: [3, 2, 1] } }));
  await page.route('**/api/work-slip-book/draft**', (route) => route.fulfill({ json: { ok: true, draft: null } }));
  await page.route('**/api/edit-session**', (route) => route.fulfill({ json: { ok: true, alive: true, count: 1, autosaved: null } }));
}

test('作業伝票ブック: 編集権限者はブック(Univer)が開く', async ({ page }) => {
  await mock(page, true);
  await page.goto('/site-ledger/work-slip-book');
  await expect(page.getByTestId('work-slip-book-meta')).toContainText('v3', { timeout: 30_000 });
  const editor = page.getByTestId('work-slip-book-editor');
  await expect(editor).toBeVisible({ timeout: 30_000 });
  await expect(editor.locator('canvas').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: '保存 (Ctrl+S)' })).toBeDisabled();
});

test('作業伝票ブック: 開いた時に当月(日本時間)の作業伝票タブが選ばれている', async ({ page }) => {
  const jst = new Date(Date.now() + 9 * 3600_000);
  const tab = (offset: number) => {
    const d = new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth() + offset, 1));
    return `作業伝票${d.getUTCFullYear()}年${d.getUTCMonth() + 1}月`;
  };
  const sheet = (id: string, name: string) => ({ id, name, rowCount: 100, columnCount: 26, cellData: {}, mergeData: [], columnData: {}, rowData: {} });
  const book = {
    ...snapshot,
    sheetOrder: ['a', 'b', 'c'],
    sheets: { a: sheet('a', tab(-1)), b: sheet('b', tab(0)), c: sheet('c', tab(1)) },
  };
  await mock(page, true);
  await page.route('**/api/work-slip-book', (route) => route.fulfill({ json: { ok: true, meta, snapshot: book } }));
  await page.goto('/site-ledger/work-slip-book');
  await expect(page.getByTestId('work-slip-book-editor').locator('canvas').first()).toBeVisible({ timeout: 30_000 });
  const activeClass = (name: string) =>
    page.evaluate((n) => {
      const el = Array.from(document.querySelectorAll('*')).find((e) => e.children.length === 0 && e.textContent?.trim() === n);
      let cur: Element | null = el ?? null;
      for (let i = 0; cur && i < 4; i += 1, cur = cur.parentElement) if (/active/i.test(cur.className.toString())) return true;
      return false;
    }, name);
  await expect.poll(() => activeClass(tab(0)), { timeout: 15_000 }).toBe(true);
  expect(await activeClass(tab(-1))).toBe(false);
});

test('作業伝票ブック: 編集権限が無い人は入室できない', async ({ page }) => {
  await mock(page, false);
  await page.goto('/site-ledger/work-slip-book');
  await expect(page.getByTestId('work-slip-book-denied')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('work-slip-book-editor')).toHaveCount(0);
});

test('作業伝票ブック: 共有フォルダが見えない時はこのPCのExcelを選ぶ導線が出る', async ({ page }) => {
  await mock(page, true);
  await page.route('**/api/work-slip-book', (route) => route.fulfill({ json: { ok: true, meta: null, snapshot: null } }));
  await page.route('**/api/work-slip-book/import', (route) => route.fulfill({ status: 404, json: { ok: false, error: '共有フォルダが見えません' } }));
  await page.goto('/site-ledger/work-slip-book');
  await page.getByRole('button', { name: '共有フォルダの作業伝票から作成' }).click({ timeout: 30_000 });
  await expect(page.getByTestId('work-slip-book-shared-missing')).toBeVisible();
});

test('作業伝票ブック: 列幅/行高コントロールで一括変更すると未保存になり、範囲外はクランプされる', async ({ page }) => {
  await mock(page, true);
  await page.goto('/site-ledger/work-slip-book');
  await page.getByTestId('work-slip-book-edit').click({ timeout: 30_000 });
  const controls = page.getByTestId('work-slip-book-size-controls');
  await expect(controls).toBeVisible({ timeout: 30_000 });
  const col = page.getByLabel('列幅(px)');
  const row = page.getByLabel('行高(px)');
  await expect(col).not.toHaveValue('', { timeout: 30_000 });
  await page.waitForTimeout(2000);
  await col.fill('9999');
  await col.press('Enter');
  await expect(col).toHaveValue('500');
  await expect(page.getByTestId('work-slip-book-meta')).toContainText('未保存の変更あり');
  await row.fill('1');
  await row.press('Enter');
  await expect(row).toHaveValue('10');
});
async function typeInFirstCell(page: Page) {
  const editor = page.getByTestId('work-slip-book-editor');
  await expect(editor.locator('canvas').first()).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(2000);
  const box = (await editor.boundingBox())!;
  await page.mouse.click(box.x + 150, box.y + 140);
  await page.keyboard.type('x');
  await page.keyboard.press('Enter');
}

test('作業伝票ブック: 編集を押すまでは閲覧のみ(入力しても未保存にならない)、編集後は入力できる', async ({ page }) => {
  await mock(page, true);
  const starts: Array<Record<string, unknown>> = [];
  await page.route('**/api/edit-session', (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    if (body.action === 'start') starts.push(body);
    return route.fulfill({ json: { ok: true, alive: true, count: 2, autosaved: null } });
  });
  await page.goto('/site-ledger/work-slip-book');
  await expect(page.getByTestId('work-slip-book-edit')).toBeEnabled({ timeout: 30_000 });
  await expect(page.getByTestId('work-slip-book-size-controls')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '保存 (Ctrl+S)' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Excelで置き換え' })).toBeDisabled();
  await typeInFirstCell(page);
  await page.waitForTimeout(500);
  await expect(page.getByTestId('work-slip-book-meta')).not.toContainText('未保存の変更あり');

  await page.getByTestId('work-slip-book-edit').click();
  await expect(page.getByTestId('work-slip-book-stop-edit')).toBeVisible();
  expect(starts[0]).toMatchObject({ scope: 'book', baseVersion: 3 });
  await expect(page.getByTestId('work-slip-book-editor-count')).toContainText('2 人');
  await typeInFirstCell(page);
  await expect(page.getByTestId('work-slip-book-meta')).toContainText('未保存の変更あり');
  await expect(page.getByRole('button', { name: '保存 (Ctrl+S)' })).toBeEnabled();
});

test('作業伝票ブック: 操作が無いと自動保存して編集を終了する(?idleMs で短縮)', async ({ page }) => {
  await mock(page, true);
  await page.goto('/site-ledger/work-slip-book?idleMs=5000');
  await page.getByTestId('work-slip-book-edit').click({ timeout: 30_000 });
  const end = await page.waitForRequest((req) => req.url().includes('/api/edit-session') && (req.postDataJSON() as { action?: string })?.action === 'end', { timeout: 30_000 });
  expect(end.postDataJSON()).toMatchObject({ scope: 'book', autosave: true });
  await expect(page.getByRole('status')).toContainText('30分操作がなかったため、自動保存して、編集を終了しました', { timeout: 15_000 });
  await expect(page.getByTestId('work-slip-book-edit')).toBeVisible();
});

test('作業伝票ブック: タブを閉じる(pagehide)と自動保存付きで編集を終了する', async ({ page }) => {
  await mock(page, true);
  await page.goto('/site-ledger/work-slip-book');
  await page.getByTestId('work-slip-book-edit').click({ timeout: 30_000 });
  await expect(page.getByTestId('work-slip-book-stop-edit')).toBeVisible();
  const endPromise = page.waitForRequest((req) => req.url().includes('/api/edit-session') && (req.postDataJSON() as { action?: string })?.action === 'end');
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  expect((await endPromise).postDataJSON()).toMatchObject({ scope: 'book', autosave: true });
});

test('作業伝票ブック: 下書きがあると復元/破棄のバナーが出る', async ({ page }) => {
  await mock(page, true);
  await page.route('**/api/work-slip-book/draft**', (route) => route.fulfill({ json: { ok: true, draft: { baseVersion: 2, savedAt: '2026-11-04T01:00:00.000Z', stale: true } } }));
  page.on('dialog', (dialog) => void dialog.accept());
  await page.goto('/site-ledger/work-slip-book');
  const banner = page.getByTestId('work-slip-book-draft-banner');
  await expect(banner).toContainText('下書きがあります', { timeout: 30_000 });
  await expect(banner).toContainText('競合');
  await banner.getByRole('button', { name: '破棄' }).click();
  await expect(banner).toHaveCount(0);
});

async function makeDirty(page: Page) {
  await page.getByTestId('work-slip-book-edit').click({ timeout: 30_000 });
  const col = page.getByLabel('列幅(px)');
  await expect(col).not.toHaveValue('', { timeout: 30_000 });
  await page.waitForTimeout(2000);
  await col.fill('120');
  await col.press('Enter');
  await expect(page.getByTestId('work-slip-book-meta')).toContainText('未保存の変更あり');
}

test('作業伝票ブック: 編集セッションが無いと保存は拒否され、編集を押すよう案内する', async ({ page }) => {
  await mock(page, true);
  await page.route('**/api/work-slip-book', (route) =>
    route.request().method() === 'PUT' ? route.fulfill({ status: 403, json: { ok: false, error: 'EDIT_SESSION_REQUIRED' } }) : route.fulfill({ json: { ok: true, meta, snapshot } }),
  );
  await page.goto('/site-ledger/work-slip-book');
  await makeDirty(page);
  await page.getByRole('button', { name: '保存 (Ctrl+S)' }).click();
  await expect(page.getByRole('status')).toContainText('編集を押してください');
});

test('作業伝票ブック: 保存が競合したら、最新を読み込む/下書きを別のブックとして保存を案内する', async ({ page }) => {
  await mock(page, true);
  await page.route('**/api/work-slip-book', (route) =>
    route.request().method() === 'PUT' ? route.fulfill({ status: 409, json: { ok: false, error: 'CONFLICT', currentVersion: 5 } }) : route.fulfill({ json: { ok: true, meta, snapshot } }),
  );
  await page.goto('/site-ledger/work-slip-book');
  await makeDirty(page);
  await page.getByRole('button', { name: '保存 (Ctrl+S)' }).click();
  await expect(page.getByRole('status')).toContainText('現在 v5');
  await expect(page.getByRole('button', { name: '最新を読み込む' })).toBeVisible();
  await expect(page.getByTestId('work-slip-book-download-draft')).toBeVisible();
});

test('作業伝票ブック: 古い下書きの復元確認に、下書きの版と現在の版が出る', async ({ page }) => {
  await mock(page, true);
  await page.route('**/api/work-slip-book/draft**', (route) =>
    route.fulfill({ json: { ok: true, draft: { baseVersion: 2, savedAt: '2026-11-04T01:00:00.000Z', stale: true } } }),
  );
  const messages: string[] = [];
  page.on('dialog', (dialog) => {
    messages.push(dialog.message());
    void dialog.dismiss();
  });
  await page.goto('/site-ledger/work-slip-book');
  const banner = page.getByTestId('work-slip-book-draft-banner');
  await expect(banner).toContainText('v2 から', { timeout: 30_000 });
  await banner.getByRole('button', { name: '復元' }).click();
  await expect.poll(() => messages.length).toBe(1);
  expect(messages[0]).toContain('v2 から始まっています');
  expect(messages[0]).toContain('現在は v3');
});

test('作業伝票ブック: 変更が止まって数秒後に、下書きがサーバーへ送られる', async ({ page }) => {
  await mock(page, true);
  await page.goto('/site-ledger/work-slip-book');
  const draftPut = page.waitForRequest((req) => req.url().includes('/api/work-slip-book/draft') && req.method() === 'PUT', { timeout: 30_000 });
  await makeDirty(page);
  const req = await draftPut;
  expect(req.headers()['x-base-version']).toBe('3');
});
