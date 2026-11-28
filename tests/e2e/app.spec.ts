/**
 * End-to-end tests: launch the built app with an isolated profile and drive the real windows.
 * Run with `npm run test:e2e` (builds first). Screenshots land in test-results/screens/.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, mkdirSync, rmSync, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';

const ROOT = resolve(__dirname, '..', '..');
const SHOTS = join(ROOT, 'test-results', 'screens');

let app: ElectronApplication;
let main: Page;
let profile: string;
let work: string;

async function windowByPage(name: string, timeout = 15_000): Promise<Page> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const w = app.windows().find((p) => p.url().includes(`/${name}.html`));
    if (w) return w;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`window ${name} not found`);
}

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  profile = mkdtempSync(join(tmpdir(), 'orbit-e2e-profile-'));
  work = mkdtempSync(join(tmpdir(), 'orbit-e2e-files-'));
  // ORBIT_E2E_EXE=path/to/Orbit(.exe) runs the suite against a packaged build instead of the dev bundle.
  const exe = process.env.ORBIT_E2E_EXE;
  app = await electron.launch({
    ...(exe ? { executablePath: exe, args: [] } : { args: [ROOT] }),
    env: { ...process.env, ORBIT_E2E: '1', ORBIT_USER_DATA: profile, ELECTRON_RENDERER_URL: '' }
  });
  main = await windowByPage('index');
  await main.waitForSelector('nav[aria-label="Main"]');
});

test.afterAll(async () => {
  await app?.evaluate(({ app: a }) => a.exit(0)).catch(() => undefined);
  await new Promise((r) => setTimeout(r, 1000));
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

test('main window renders every page', async () => {
  for (const label of ['Home', 'Convert', 'History', 'Watch folders', 'Settings', 'About']) {
    await main.getByRole('button', { name: label, exact: true }).click();
    await expect(main.getByRole('heading', { level: 1 })).toHaveText(label === 'Watch folders' ? 'Watch folders' : label);
    await main.screenshot({ path: join(SHOTS, `page-${label.toLowerCase().replace(' ', '-')}.png`) });
  }
});

test('security: renderer has no Node access and a CSP', async () => {
  const result = await main.evaluate(() => ({
    require: typeof (window as unknown as { require?: unknown }).require,
    process: typeof (window as unknown as { process?: unknown }).process,
    orbitKeys: Object.keys(window.orbit).length,
    csp: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? ''
  }));
  expect(result.require).toBe('undefined');
  expect(result.process).toBe('undefined');
  expect(result.orbitKeys).toBeGreaterThan(10);
  expect(result.csp).toContain("default-src 'self'");
  const blocked = await main.evaluate(async () => {
    try {
      await fetch('https://example.com/');
      return 'reached';
    } catch {
      return 'blocked';
    }
  });
  expect(blocked).toBe('blocked');
});

test('settings: theme switch and validation of IPC input', async () => {
  await main.getByRole('button', { name: 'Settings', exact: true }).click();
  await main.getByRole('radio', { name: 'Dark' }).first().click();
  await expect(main.locator('html')).toHaveClass(/dark/);
  await main.waitForTimeout(500);
  await main.screenshot({ path: join(SHOTS, 'settings-dark.png'), fullPage: true });
  await main.getByRole('radio', { name: 'Light' }).first().click();
  await expect(main.locator('html')).not.toHaveClass(/dark/);
  const rejected = await main.evaluate(async () => {
    try {
      await window.orbit.updateSettings({ maxConcurrentJobs: 999 } as never);
      return false;
    } catch {
      return true;
    }
  });
  expect(rejected).toBe(true);
});

test('radial menu: opens for files, keyboard + click selection converts', async () => {
  const png = join(work, 'e2e photo.png');
  await sharp({ create: { width: 120, height: 80, channels: 3, background: '#4f46e5' } }).png().toFile(png);
  await app.evaluate(async (_e, p) => {
    await (globalThis as unknown as { __orbit: { showRing(x: string[]): Promise<void> } }).__orbit.showRing([p]);
  }, png);
  const overlay = await windowByPage('overlay');
  await overlay.waitForSelector('[role="menu"] [role="menuitem"]');
  const items = await overlay.locator('[role="menu"] > div svg > g[role="menuitem"]').count();
  expect(items).toBeGreaterThanOrEqual(8);
  await overlay.waitForTimeout(400);
  await overlay.screenshot({ path: join(SHOTS, 'ring-image.png') });

  // Keyboard: first slice is JPG for a PNG input (PNG itself is omitted). → focuses, Enter selects.
  await overlay.locator('[role="menu"]').focus();
  await overlay.keyboard.press('ArrowRight');
  await overlay.keyboard.press('Enter');
  await expect.poll(() => readdirSync(work).filter((f) => f.endsWith('.jpg')).length, { timeout: 15_000 }).toBe(1);

  // Submenu via hover: open "Shrink" group and click "Medium".
  await app.evaluate(async (_e, p) => {
    await (globalThis as unknown as { __orbit: { showRing(x: string[]): Promise<void> } }).__orbit.showRing([p]);
  }, png);
  await overlay.waitForSelector('[aria-label="Shrink submenu"]');
  await overlay.locator('[aria-label="Shrink submenu"] path').first().hover();
  await overlay.waitForSelector('[aria-label="Medium"]');
  await overlay.waitForTimeout(250);
  await overlay.screenshot({ path: join(SHOTS, 'ring-submenu.png') });
  await overlay.keyboard.press('Escape');
  await overlay.keyboard.press('Escape');
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.webContents.getURL().includes('overlay.html') && w.isVisible()))).toBe(false);
});

test('convert screen: queue files and convert with progress card', async () => {
  const csv = join(work, 'table.csv');
  writeFileSync(csv, 'id,zip\n1,00123\n');
  await main.getByRole('button', { name: 'Convert', exact: true }).first().click();
  const ids = await main.evaluate(async (p) => window.orbit.convert({ inputs: [p], actionId: 'data.convert', options: { format: 'xlsx' }, source: 'app' }), csv);
  expect(ids.length).toBe(1);
  await expect.poll(() => existsSync(join(work, 'table.xlsx')), { timeout: 20_000 }).toBe(true);
  await main.waitForTimeout(300);
  await main.screenshot({ path: join(SHOTS, 'convert-queue.png') });
  const history = await main.evaluate(() => window.orbit.getHistory());
  expect(history.some((h) => h.toFormat === 'XLSX' && h.status === 'done')).toBe(true);
});

test('toast window shows progress cards', async () => {
  const toast = await windowByPage('toast');
  await toast.waitForSelector('text=table.csv', { timeout: 10_000 });
  await toast.screenshot({ path: join(SHOTS, 'toast.png') });
});

test('IPC rejects open/reveal of files Orbit did not produce', async () => {
  const target = process.platform === 'win32' ? 'C:\\Windows\\System32\\calc.exe' : '/bin/sh';
  const opened = await main.evaluate((p) => window.orbit.openPath(p).catch(() => false), target);
  const revealed = await main.evaluate((p) => window.orbit.revealPath(p).catch(() => false), target);
  expect(revealed).toBe(false);
  expect(opened).toBe(false);
});
