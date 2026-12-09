import { mkdirSync, existsSync, rmSync, rmdirSync } from 'node:fs';
import { join, extname, basename, dirname } from 'node:path';
import { Dataset, NO_BRAND } from './dataset.js';
import { FilterCriteria, ScanResult, OutputConfiguration } from './model.js';
import { planSelectionAsync, planSelectionsAsync, trimUnit, Selection, compileFilter, matchesCompiled } from './languages.js';
import { createSink, outLang, plain, Sink } from './exporters.js';
import { AppPaths } from './paths.js';
import { newRunId, dateFolder } from './runId.js';
import { appendLog, LogRecord } from './processingLog.js';
import { APP_VERSION } from './version.js';

export type OutputFormat = 'tmx' | 'xlsx' | 'csv' | 'md';
/** 'separate' only applies when more than one Brand is selected; otherwise a run always produces one file. */
export type OutputMode = 'single' | 'separate';
/** Combined keeps selected languages together; individual creates a bilingual file per source-target market pair. */
export type MarketOutputMode = 'combined' | 'individual';
export interface OutputFileInfo { name: string; path: string; brand?: string; approvalStatus?: string; project?: string; market?: string; format?: OutputFormat; records: number; }
export type Stage = 'Extracting' | 'Scanning' | 'Filtering' | 'Exporting' | 'Logging' | 'Done';
export interface Progress { stage: Stage; currentFile?: string; recordsScanned: number; recordsSelected: number; }

export interface RunResult {
  runId: string; inputFileCount: number;
  /** All translation units found in the inputs, including skipped ones. */
  recordsRead: number;
  /** Units that passed the filters and the language selection. */
  recordsSelected: number;
  /** Rows/units actually written to the output file. */
  recordsExported: number;
  /** Units skipped because of a data problem (missing source-language entry, empty source text). */
  recordsSkipped: number;
  /** Human-readable explanation lines for anything skipped or not exported (first entries only). */
  warnings: string[];
  languages: string[];
  format: OutputFormat; formats: OutputFormat[]; durationMs: number; outputDir: string; outputFiles: string[];
  outputMode: OutputMode;
  outputConfig: OutputConfiguration;
  /** One entry per generated file (same Run ID / folder for all). */
  files: OutputFileInfo[];
}

const MAX_LISTED = 20;
function skippedSummary(ds: Dataset, emptySource: number, noTarget: number): { text: string; warnings: string[] } {
  const parts: string[] = [];
  if (ds.skippedCount) {
    const shown = ds.skipped.slice(0, MAX_LISTED).map((k) => `${k.tuid || '(no tuid)'} [${k.sourceFile}]`).join(', ');
    const reasons = [...new Set(ds.skipped.map((k) => k.reason))].join(' / ');
    parts.push(`${ds.skippedCount} skipped - ${reasons}: TUID ${shown}${ds.skippedCount > ds.skipped.length ? `, and ${ds.skippedCount - ds.skipped.length} more` : ''}`);
  }
  if (emptySource) parts.push(`${emptySource} skipped - source text empty after removing inline tags`);
  if (noTarget) parts.push(`${noTarget} not exported - none of the selected target languages present`);
  return { text: parts.join('; ').slice(0, 3000), warnings: parts };
}

const p2 = (n: number) => String(n).padStart(2, '0');
const hms = (d: Date) => `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
const ISSUES = /[<>:"/\\|?*\u0000-\u001f]/g;

export function safeName(s: string, max = 80) {
  const t = s.replace(ISSUES, '_').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
  return (t || 'Output').slice(0, max);
}

export function outputBaseName(f: FilterCriteria): string {
  const b = (f.brands ?? []).map((x) => x.replace(/_/g, ' '));
  let name = !b.length ? 'All Brands' : b.length <= 2 ? b.join(' + ') : `${b.length} Brands`;
  if (f.approvalStatuses?.length === 1) name += `_${f.approvalStatuses[0]}`;
  return safeName(name);
}

export function dimensionFileName(brand: string, approval: string, language: string, project: string) {
  // Preserve letters from every writing system instead of turning non-Latin names into UNKNOWN.
  const token = (v: string) => safeName(v.normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '').toUpperCase(), 48) || 'UNKNOWN';
  return [token(brand), token(approval), token(language), token(project)].join('_');
}

/** Stable, human-readable directory names for the selected output formats. */
export function formatFolderName(format: OutputFormat): string {
  return ({ xlsx: 'Excel', tmx: 'TMX', csv: 'CSV', md: 'Markdown' } as const)[format];
}

/** Sanitize a single hierarchy segment before using it as an output directory name. */
function safeFolderSegment(value: string): string {
  return safeName(value.normalize('NFKC').replace(/[\\/]+/g, '_').replace(/[<>:\"|?*\u0000-\u001f]/g, '_').replace(/\s+/g, '_'), 80) || 'UNKNOWN';
}

/** Resolve the output hierarchy: Format -> optional Approval -> optional Brand -> Source Language. */
export function outputFolderPath(runDir: string, format: OutputFormat, approvalStatus: string, brand: string, sourceLanguage: string, config: OutputConfiguration): string {
  const segments = [runDir, formatFolderName(format)];
  if (config.approvalMode === 'separate') segments.push(safeFolderSegment(approvalStatus));
  if (config.brandMode === 'separate') segments.push(safeFolderSegment(brand));
  // Every exported file belongs to exactly one source language. Target languages remain file-level.
  segments.push(safeFolderSegment(sourceLanguage));
  return join(...segments);
}

export async function scanInputs(inputs: string[], _paths: AppPaths, onProgress?: (p: Progress) => void) {
  const ds = new Dataset();
  ds.onProgress = (n, file) => onProgress?.({ stage: 'Scanning', currentFile: file, recordsScanned: n, recordsSelected: 0 });
  for (const input of inputs) {
    const ext = extname(input).toLowerCase();
    if (ext !== '.tmx' && ext !== '.zip') throw new Error(`Unsupported file type "${ext || basename(input)}". Add .tmx or .zip files.`);
    if (!existsSync(input)) throw new Error(`File not found: ${input}`);
    onProgress?.({ stage: 'Scanning', currentFile: basename(input), recordsScanned: ds.index.length, recordsSelected: 0 });
    // TMX files are read in place and ZIP entries are streamed from the archive: no copy of the input is ever written to disk.
    if (ext === '.zip') await ds.addZip(input, basename(input)); else await ds.addTmx(input, basename(input));
  }
  return { ds, scan: ds.scan() as ScanResult };
}

export async function processRun(opts: {
  inputs: string[]; filter: FilterCriteria; format?: OutputFormat; formats?: OutputFormat[]; outputConfig?: OutputConfiguration;
  paths: AppPaths; onProgress?: (p: Progress) => void; now?: () => Date; dataset?: Dataset; outputMode?: OutputMode; marketOutputMode?: MarketOutputMode;
}): Promise<RunResult> {
  const { inputs, filter, paths, onProgress } = opts;
  const legacyCall = !opts.outputConfig;
  const config: OutputConfiguration = opts.outputConfig ?? {
    brandMode: opts.outputMode ?? 'single', marketMode: opts.marketOutputMode ?? 'combined',
    approvalMode: 'single', projectMode: 'single', formats: [opts.format ?? 'xlsx'],
  };
  const formats = [...new Set(config.formats.length ? config.formats : [opts.format ?? 'xlsx'])];
  const format = formats[0];
  const now = opts.now ?? (() => new Date());
  const start = now();
  const runId = newRunId(start, paths.outputRoot);
  const rec = (status: string, extra: Partial<LogRecord> = {}): LogRecord => ({
    'Run ID': runId, 'Application Version': APP_VERSION, 'Run Date': dateFolder(start), 'Start Time': hms(start), 'End Time': hms(now()),
    'Duration (s)': Math.round((now().getTime() - start.getTime()) / 100) / 10,
    'Input File Count': inputs.length, 'Input File Names': inputs.map((i) => basename(i)).join('; '),
    'Input File Types': [...new Set(inputs.map((i) => extname(i).slice(1).toLowerCase()))].join('; '),
    'Customer Selection': (filter.customers ?? []).join('; ') || 'All', 'Brand Selection': (filter.brands ?? []).join('; ') || 'All',
    'Project Selection': (filter.projects ?? []).join('; ') || 'All', 'Approval Selection': (filter.approvalStatuses ?? []).join('; ') || 'All',
    'Date Range': filter.dateFrom || filter.dateTo ? `modified date (creation date fallback): ${filter.dateFrom?.toISOString().slice(0, 10) ?? ''}..${filter.dateTo?.toISOString().slice(0, 10) ?? ''}` : 'All',
    'Source Language': '', 'Target Languages': '', 'Output Format': formats.join('; '), 'Bilingual/Multilingual': '',
    'Language Mode': '', 'Records Read': 0, 'Records Selected': 0, 'Records Exported': 0, 'Records Skipped': 0, 'Skipped Details': '',
    'Output Mode': legacyCall ? (opts.outputMode === 'separate' && (filter.brands?.length ?? 0) > 1 ? 'Separate Files per Brand' : 'Single File') : `Brand:${config.brandMode}; Market:${config.marketMode}; Approval:${config.approvalMode}; Project:${config.projectMode}`,
    'Output File Count': 0, 'Output File Records': '', 'Output File Names': '', 'Processing Status': status, ...extra,
  });
  const openSinks: Sink[] = [], createdFiles: string[] = [];
  let outDirCreated: string | null = null, finished = false;
  try {
    const ds = opts.dataset ?? (await scanInputs(inputs, paths, onProgress)).ds;
    const read = ds.index.length + ds.skippedCount;
    onProgress?.({ stage: 'Filtering', recordsScanned: read, recordsSelected: 0 });
    const overall = await planSelectionAsync(ds.index, filter, { createMask: false });
    const languageMode = { all: 'All', selected: 'Selected', 'all-to-all': 'All-to-All' }[overall.mode];
    if (!overall.count) {
      const sk = skippedSummary(ds, 0, overall.excludedNoTarget);
      await appendLog(paths.logFile, rec('No matching records', { 'Records Read': read, 'Records Skipped': ds.skippedCount, 'Skipped Details': sk.text, 'Language Mode': languageMode }));
      throw new Error(overall.filteredCount ? 'No translation units have both a selected source language and a selected target language. Adjust the language selection and try again.' : 'No records match the selected filters. Adjust the selection and try again.');
    }
    if (!formats.length || formats.some((f) => !['tmx', 'xlsx', 'csv', 'md'].includes(f))) throw new Error('Select at least one supported output format.');
    const outDir = join(paths.outputRoot, dateFolder(start), runId);
    // The run directory is created lazily with the first real output file, avoiding empty runs/folders.
    outDirCreated = outDir;
    onProgress?.({ stage: 'Exporting', recordsScanned: read, recordsSelected: overall.count });

    type DimGroup = { value?: string; values: string[]; label: string; filterKey: 'brands' | 'approvalStatuses' | 'projects' };
    const unique = (key: 'brands' | 'approvalStatuses' | 'projects') => {
      const values = ds.dimensionValues(key);
      const selected = key === 'brands' ? filter.brands : key === 'projects' ? filter.projects : filter.approvalStatuses;
      // Preserve the user's explicit selection order; otherwise use stable dataset ordering.
      return [...new Set(selected?.length ? selected : values)];
    };
    const groups = (key: DimGroup['filterKey'], mode: 'single' | 'separate'): DimGroup[] => {
      const values = unique(key);
      if (mode === 'separate' && values.length > 1) return values.map((v) => ({ value: v, values: [v], label: v, filterKey: key }));
      return [{ values, label: values.length > 1 ? `MULTIPLE_${key === 'brands' ? 'BRANDS' : key === 'projects' ? 'PROJECTS' : 'STATUSES'}` : (values[0] || (key === 'approvalStatuses' ? 'UNKNOWN' : 'ALL')), filterKey: key }];
    };
    const brandGroups = groups('brands', config.brandMode);
    const approvalGroups = groups('approvalStatuses', config.approvalMode);
    const projectGroups = groups('projects', config.projectMode);
    const marketGroups: Array<{ source: string; target?: string; label: string }> = [];
    if (config.marketMode === 'individual') {
      for (const source of overall.sources) for (const target of overall.targetsUsed) if (source !== target) marketGroups.push({ source, target, label: `${source}-${target}` });
    } else {
      // Combined means all selected targets for one source stay in one file.
      // A source-specific folder cannot safely contain a file mixing multiple sources.
      for (const source of overall.sources) marketGroups.push({ source, label: `${source}-ALL-TARGETS` });
    }

    interface FileJob { format: OutputFormat; file: string; sink: Sink }
    interface Job { selection: Selection; predicate: ReturnType<typeof compileFilter>; files: FileJob[]; brand?: string; approvalStatus?: string; project?: string; market: string }
    const candidates: Array<{ filter: FilterCriteria; bg: DimGroup; ag: DimGroup; pg: DimGroup; mg: typeof marketGroups[number] }> = [];
    for (const bg of brandGroups) for (const ag of approvalGroups) for (const pg of projectGroups) for (const mg of marketGroups) {
      const jobFilter: FilterCriteria = { ...filter, brands: bg.values.length ? bg.values : filter.brands, approvalStatuses: filter.approvalStatuses?.length || config.approvalMode === 'separate' ? ag.values : filter.approvalStatuses, projects: filter.projects?.length || config.projectMode === 'separate' ? pg.values : filter.projects, sourceLanguages: [mg.source], targetLanguages: mg.target ? [mg.target] : (filter.allToAll ? undefined : filter.targetLanguages), allToAll: false };
      candidates.push({ filter: jobFilter, bg, ag, pg, mg });
    }
    // Read the compact index once for all combinations. Formats share a single selection plan.
    const selections = await planSelectionsAsync(ds.index, candidates.map((c) => c.filter));
    const jobs: Job[] = []; const usedNames = new Set<string>(); const emptyCombos: string[] = [];
    const safeToken = (v: string) => safeName(v.normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '').toUpperCase(), 48) || 'UNKNOWN';
    for (let i = 0; i < candidates.length; i++) {
      const { filter: jobFilter, bg, ag, pg, mg } = candidates[i];
      const selection = selections[i];
      if (!selection.count) { emptyCombos.push(`${bg.label} / ${ag.label} / ${mg.label} / ${pg.label}`); continue; }
      const b = bg.values.length > 1 ? 'MULTIPLE_BRANDS' : safeToken(bg.label);
      const a = ag.values.length > 1 ? 'MULTIPLE_STATUSES' : safeToken(ag.label);
      const languageCodes = [mg.source, ...(mg.target ? [mg.target] : selection.targetsUsed)];
      const l = languageCodes.map(safeToken).join('-');
      const pr = pg.values.length > 1 ? 'MULTIPLE_PROJECTS' : safeToken(pg.label);
      const legacyBrandFilter: FilterCriteria = bg.value ? { ...filter, brands: [bg.value] } : filter;
      const base = legacyCall ? safeName(`${outputBaseName(legacyBrandFilter)}_${languageCodes.join('_')}`) : dimensionFileName(b, a, l, pr);
      const fileJobs: FileJob[] = [];
      for (const fmt of formats) {
        let name = base, n = 1;
        while (usedNames.has(`${name}.${fmt}`.toLowerCase())) name = `${base} (${++n})`;
        usedNames.add(`${name}.${fmt}`.toLowerCase());
        const targetDir = outputFolderPath(outDir, fmt, ag.label, bg.label, selection.sources[0] ?? mg.source, config);
        const file = join(targetDir, `${name}.${fmt}`);
        mkdirSync(dirname(file), { recursive: true });
        const customers = selection.customers;
        const sink = createSink(fmt, file, { columns: selection.columns, tmx: { srclang: selection.sources.length === 1 ? selection.sources[0] : '*all*', headerAttrs: ds.headerAttrs, customer: customers.size === 1 ? [...customers][0] : undefined } });
        openSinks.push(sink); createdFiles.push(file); fileJobs.push({ format: fmt, file, sink });
      }
      jobs.push({ selection, predicate: compileFilter(jobFilter), files: fileJobs, brand: bg.value, approvalStatus: ag.value, project: pg.value, market: mg.label });
    }
    if (!jobs.length) throw new Error('No output files could be created for the selected dimension combinations.');

    let emptySourceCount = 0, handled = 0;
    const needsPlainText = jobs.some((j) => j.files.some((f) => f.format !== 'tmx'));
    await ds.forEachUnit(async (u, _ord, meta) => {
      let hasNonTmxMatch = false;
      for (const j of jobs) {
        if (!matchesCompiled(meta, j.predicate)) continue;
        const t = trimUnit(u, j.selection.sets); if (!t) continue;
        for (const f of j.files) {
          if (f.format !== 'tmx') hasNonTmxMatch = true;
          await f.sink.write(t);
        }
      }
      if (needsPlainText && hasNonTmxMatch && !plain(u.source.text)) emptySourceCount++;
      handled++;
    }, (n) => onProgress?.({ stage: 'Exporting', recordsScanned: read, recordsSelected: Math.min(handled, overall.count), currentFile: `${n}` }));
    const closed = await Promise.all(jobs.flatMap((j) => j.files.map((f) => f.sink.close()))); finished = true;
    const exported = closed.reduce((t, c) => t + c.exported, 0);
    const files: OutputFileInfo[] = [];
    let closeIndex = 0;
    for (const j of jobs) for (const f of j.files) {
      const result = closed[closeIndex++];
      files.push({ name: basename(f.file), path: f.file, brand: j.brand, approvalStatus: j.approvalStatus, project: j.project, market: j.market, format: f.format, records: result.exported });
    }
    const sk = skippedSummary(ds, emptySourceCount, overall.excludedNoTarget);
    if (emptyCombos.length) {
      if (legacyCall && config.brandMode === 'separate') {
        const missing = brandGroups.filter((g) => !jobs.some((j) => j.brand === g.value)).map((g) => g.value).filter(Boolean);
        for (const b of missing) sk.warnings.push(`No file created for Brand "${b}": no records match the other selected filters and languages`);
      } else sk.warnings.push(`${emptyCombos.length} empty output combination(s) were skipped: ${emptyCombos.slice(0, 12).join('; ')}${emptyCombos.length > 12 ? '; …' : ''}`);
    }
    const skipped = ds.skippedCount + emptySourceCount;
    onProgress?.({ stage: 'Logging', recordsScanned: read, recordsSelected: overall.count });
    const end = now();
    await appendLog(paths.logFile, rec('Success', {
      'Source Language': overall.sources.map(outLang).join('; '), 'Target Languages': overall.targetsUsed.map(outLang).join('; '),
      'Bilingual/Multilingual': overall.columns.length > 2 ? 'Multilingual' : 'Bilingual', 'Language Mode': languageMode,
      'Records Read': read, 'Records Selected': overall.count, 'Records Exported': exported, 'Records Skipped': skipped,
      'Skipped Details': [...sk.warnings, ...emptyCombos.slice(0, 30)].join('; ').slice(0, 3000),
      'Output File Count': files.length, 'Output File Records': files.map((f) => `${f.name}: ${f.records}`).join('; '),
      'Output File Names': files.map((f) => f.name).join('; '), 'End Time': hms(end), 'Duration (s)': Math.round((end.getTime() - start.getTime()) / 100) / 10,
    }));
    onProgress?.({ stage: 'Done', recordsScanned: read, recordsSelected: overall.count });
    return { runId, inputFileCount: inputs.length, recordsRead: read, recordsSelected: overall.count, recordsExported: exported, recordsSkipped: skipped, warnings: [...sk.warnings, ...ds.warnings], languages: overall.columns.map(outLang), format, formats, durationMs: end.getTime() - start.getTime(), outputDir: outDir, outputFiles: files.map((f) => f.path), outputMode: legacyCall && (filter.brands?.length ?? 0) <= 1 ? 'single' : config.brandMode, outputConfig: { ...config, formats }, files };
  } catch (e) {
    if (!finished && outDirCreated) {
      await Promise.all(openSinks.map((k) => k.close().catch(() => undefined)));
      for (const f of createdFiles) rmSync(f, { force: true });
      rmSync(outDirCreated, { recursive: true, force: true });
      try { rmdirSync(dirname(outDirCreated)); } catch { /* retain the date folder when another run exists */ }
    }
    const msg = (e as Error).message;
    if (!msg.startsWith('No records match') && !msg.startsWith('No translation units have')) {
      try { await appendLog(paths.logFile, rec(`Failed: ${msg}`.slice(0, 250))); } catch { /* preserve original error */ }
    }
    throw e;
  }
}

export { NO_BRAND };
