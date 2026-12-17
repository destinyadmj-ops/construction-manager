import { test } from '@playwright/test';
import { writeFileSync } from 'node:fs';

test.skip('dump2', async ({ page }) => {
  const logs: string[] = [];
  page.on('console', (m) => logs.push(`${m.type()}: ${m.text()}`));
  page.on('pageerror', (e) => logs.push(`pageerror: ${e.message}`));
  const jst = new Date(Date.now() + 9 * 3600_000);
  const nm = (o: number) => {
    const d = new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth() + o, 1));
    return `作業伝票${d.getUTCFullYear()}年${d.getUTCMonth() + 1}月`;
  };
  const sh = (id: string, name: string) => ({ id, name, rowCount: 100, columnCount: 26, cellData: {}, mergeData: [], columnData: {}, rowData: {} });
  const book = { id: 'work-slip-book', name: 'x', appVersion: '3.0.0-alpha', locale: 'jaJP', styles: {}, sheetOrder: ['a', 'b', 'c'], sheets: { a: sh('a', nm(-1)), b: sh('b', nm(0)), c: sh('c', nm(1)) } };
  const meta = { version: 3, updatedAt: '2026-11-04T00:00:00.000Z', updatedByName: 'E2E', source: 'import', sourceFileName: 'x.xls' };
  await page.route('**/api/auth/me**', (r) => r.fulfill({ json: { ok: true, user: { id: 'u', name: 'E2E', email: null, kind: 'NORMAL', canEditSchedule: true, canGrantScheduleEdit: false } } }));
  await page.route('**/api/work-slip-book', (r) => r.fulfill({ json: { ok: true, meta, snapshot: book } }));
  await page.route('**/api/work-slip-book/versions', (r) => r.fulfill({ json: { ok: true, current: 3, versions: [3] } }));
  await page.route('**/api/work-slip-book/draft**', (r) => r.fulfill({ json: { ok: true, draft: null } }));
  await page.route('**/api/edit-session**', (r) => r.fulfill({ json: { ok: true, alive: true, count: 1, autosaved: null } }));
  await page.goto('/site-ledger/work-slip-book');
  await page.getByTestId('work-slip-book-editor').locator('canvas').first().waitFor({ timeout: 150000 });
  await page.waitForTimeout(3000);
  const sel = await page.evaluate(() => Array.from(document.querySelectorAll('[role=tab][data-id]')).map((e) => `${e.textContent}:${e.getAttribute('aria-selected')}`));
  writeFileSync('C:\\tmp\\dump27-b.json', JSON.stringify({ sel, logs: logs.filter((l) => /slip-book|error/i.test(l)).slice(0, 20) }));
});
