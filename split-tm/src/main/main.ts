import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron';
import { Worker } from 'node:worker_threads';
import { existsSync } from 'node:fs';
import { join, extname } from 'node:path';
import { defaultPaths, APP_VERSION, runStartupMigration, loadConfig, saveConfig } from '../engine/index';
import type { UpgradeReport, RunResult } from '../engine/index';
import type { FilterCriteria, OutputConfiguration } from '../engine/index';
import type { Result, Scanned } from '../shared/api';
import { runSmoke } from './smoke';
import { DEBUG_SWITCHES, devToolsAllowed, isBlockedShortcut, productionMacMenu } from './security';

// Injected at build time by scripts/build-main.mjs ('production' unless built with --channel developer).
declare const __BUILD_CHANNEL__: string;
const CHANNEL = typeof __BUILD_CHANNEL__ === 'string' ? __BUILD_CHANNEL__ : 'production';
const DEVTOOLS = devToolsAllowed(app.isPackaged, CHANNEL);
// Production builds do not expose any remote debugging surface.
if (!DEVTOOLS && DEBUG_SWITCHES.some((sw) => app.commandLine.hasSwitch(sw))) app.exit(2);

// Keep Electron's own profile/cache inside the single Split TM data folder (not scattered elsewhere).
app.setPath('userData', join(defaultPaths().appData, 'Browser'));

let win: BrowserWindow | null = null;
let busy = false;
let scansPending = 0;
let scanGeneration = 0;
let hasSession = false;
let engineWorker: Worker | null = null;
let requestId = 0;
const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();

function getEngineWorker(): Worker {
  if (engineWorker) return engineWorker;
  const workerFile = app.isPackaged
    ? join(process.resourcesPath, 'app.asar.unpacked', 'dist', 'main', 'engineWorker.cjs')
    : join(__dirname, 'engineWorker.cjs');
  const worker = new Worker(workerFile);
  worker.on('message', (message: { id?: number; type?: string; data?: unknown; ok?: boolean; error?: string }) => {
    if (message.type === 'progress') { win?.webContents.send('progress', message.data); return; }
    if (typeof message.id !== 'number') return;
    const waiter = pending.get(message.id); if (!waiter) return; pending.delete(message.id);
    if (message.ok) waiter.resolve(message.data); else waiter.reject(new Error(message.error ?? 'The processing worker failed.'));
  });
  worker.on('error', (error: Error) => { for (const waiter of pending.values()) waiter.reject(error); pending.clear(); engineWorker = null; hasSession = false; });
  worker.on('exit', (code) => { if (engineWorker === worker) engineWorker = null; if (code !== 0) { const error = new Error(`The processing worker stopped unexpectedly (exit ${code}).`); for (const waiter of pending.values()) waiter.reject(error); pending.clear(); hasSession = false; } });
  engineWorker = worker; return worker;
}

function engineRequest<T>(type: string, payload: Record<string, unknown> = {}): Promise<T> {
  const worker = getEngineWorker(); const id = ++requestId;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: (value) => resolve(value as T), reject });
    try { worker.postMessage({ id, type, ...payload }); }
    catch (error) { pending.delete(id); reject(error instanceof Error ? error : new Error(String(error))); }
  });
}

const appData = () => defaultPaths().appData;
let upgrade: UpgradeReport | null = null;
const paths = () => defaultPaths({ outputRoot: loadConfig(appData()).outputRoot });
const info = () => { const p = paths(); return { version: APP_VERSION, outputRoot: p.outputRoot, logFile: p.logFile, channel: CHANNEL }; };

async function wrap<T>(fn: () => Promise<T> | T): Promise<Result<T>> {
  try { return { ok: true, data: await fn() }; } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
}

function register() {
  ipcMain.handle('info', () => wrap(info));
  ipcMain.handle('upgradeNotice', () => wrap(() => upgrade));
  ipcMain.handle('pickFiles', () => wrap(async () => {
    if (!app.isPackaged && process.env.SPLITTM_TEST_FILES) return process.env.SPLITTM_TEST_FILES.split('|');
    const r = await dialog.showOpenDialog(win!, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'TMX or ZIP', extensions: ['tmx', 'zip'] }] });
    return r.canceled ? [] : r.filePaths;
  }));
  ipcMain.handle('scan', (_e, inputs: string[]) => wrap<Scanned>(async () => {
    if (busy) throw new Error('A run is already in progress.');
    if (!Array.isArray(inputs) || inputs.some((i) => typeof i !== 'string' || !['.tmx', '.zip'].includes(extname(i).toLowerCase())))
      throw new Error('Only .tmx or .zip files can be added.');
    const generation = ++scanGeneration; scansPending++; hasSession = false;
    try {
      const result = await engineRequest<Scanned>('scan', { inputs, paths: paths() });
      if (generation === scanGeneration) hasSession = true;
      return result;
    } catch (error) {
      if (generation === scanGeneration) hasSession = false;
      throw error;
    } finally { scansPending--; }
  }));
  ipcMain.handle('count', (_e, f: FilterCriteria) => wrap(async () => hasSession ? engineRequest<number>('count', { filter: f }) : 0));
  ipcMain.handle('preview', (_e, f: FilterCriteria) => wrap(async () => hasSession ? engineRequest<{ count: number; perBrand: Record<string, number> }>('preview', { filter: f }) : { count: 0, perBrand: {} }));
  ipcMain.handle('closeApp', () => wrap(() => { void engineWorker?.terminate(); engineWorker = null; app.quit(); return true as const; }));
  ipcMain.handle('process', (_e, filter: FilterCriteria, config: OutputConfiguration) => wrap(async () => {
    if (!hasSession) throw new Error('Add files and scan them first.');
    if (scansPending) throw new Error('File scanning is still in progress. Please wait for the scan to finish.');
    if (busy) throw new Error('A run is already in progress.');
    if (!config || !Array.isArray(config.formats) || !config.formats.length || config.formats.some((f) => !['tmx', 'xlsx', 'csv', 'md'].includes(f))) throw new Error('Select at least one supported output format.');
    if (!['single', 'separate'].includes(config.brandMode) || !['combined', 'individual'].includes(config.marketMode) || !['single', 'separate'].includes(config.approvalMode) || !['single', 'separate'].includes(config.projectMode)) throw new Error('Invalid output configuration.');
    busy = true;
    try {
      return await engineRequest<RunResult>('process', { filter, config, paths: paths() });
    } finally { busy = false; }
  }));
  ipcMain.handle('chooseOutputRoot', () => wrap(async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    saveConfig(appData(), { ...loadConfig(appData()), outputRoot: r.filePaths[0] });
    return info();
  }));
  ipcMain.handle('openPath', (_e, p: string) => wrap(async () => {
    if (typeof p !== 'string' || !existsSync(p)) throw new Error('That folder no longer exists.');
    const err = await shell.openPath(p);
    if (err) throw new Error(err);
    return true as const;
  }));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 1024, minHeight: 700, backgroundColor: '#000000', title: 'Split TM', show: false,
    webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, devTools: DEVTOOLS },
  });
  win.once('ready-to-show', () => win?.show());
  if (!DEVTOOLS) {
    win.webContents.on('before-input-event', (e, input) => { if (isBlockedShortcut(input)) e.preventDefault(); });
    win.webContents.on('devtools-opened', () => win?.webContents.closeDevTools());
    Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate(productionMacMenu(app.name)) : null);
  }
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(process.env.SPLITTM_DEV_URL ?? 'file://')) e.preventDefault(); });
  if (process.env.SPLITTM_DEV_URL) void win.loadURL(process.env.SPLITTM_DEV_URL);
  else void win.loadFile(join(__dirname, '..', 'renderer', 'index.html'));
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  void app.whenReady().then(async () => {
    upgrade = await runStartupMigration(defaultPaths());
    register(); createWindow();
    if (!app.isPackaged && process.env.SPLITTM_SMOKE) win!.webContents.once('did-finish-load', () => void runSmoke(win!, process.env.SPLITTM_SMOKE!).then(() => app.quit()));
  });
  app.on('before-quit', () => { void engineWorker?.terminate(); engineWorker = null; });
  app.on('window-all-closed', () => app.quit());
}
