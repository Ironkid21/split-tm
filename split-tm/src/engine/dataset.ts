import { TranslationUnit, ScanResult, FilterCriteria, SkippedUnit, UnitMeta, UnitMetaStore } from './model.js';
import { parseTmx, parseTmxStream } from './tmxParser.js';
import { forEachTmxInZip } from './zipStream.js';
import { NO_BRAND } from '../shared/constants.js';
export { NO_BRAND };

const DAY_MS = 86_400_000;
const NULL_DAY = -2_147_483_648;
const CHUNK_RECORDS = 1 << 16;
const FIELDS = 9;
const TICK = 25_000;

const fnv = (s: string) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return h >>> 0; };

export const metaOf = (u: TranslationUnit): UnitMeta => ({
  customer: u.customer, projects: u.projects, brands: u.brands, approvalStatus: u.approvalStatus, translationStatus: u.translationStatus,
  effectiveDate: (u.modifiedDate ?? u.creationDate) ? Math.floor((u.modifiedDate ?? u.creationDate)!.getTime() / DAY_MS) : null,
  srcLang: u.source.language, tgtLangs: u.targets.map((t) => t.language), fp: fnv(u.tuid),
});

/** Single filtering rule shared by previews, output planning, exporters and tests. */
export function matchesFilter(m: UnitMeta, f: FilterCriteria): boolean {
  const has = (sel: string[] | undefined, vals: string[]) => !sel?.length || vals.some((v) => sel.includes(v));
  if (!has(f.customers, [m.customer])) return false;
  if (!has(f.brands, m.brands.length ? m.brands : [NO_BRAND])) return false;
  if (!has(f.projects, m.projects)) return false;
  if (!has(f.approvalStatuses, [m.approvalStatus])) return false;
  if (f.dateFrom || f.dateTo) {
    const d = m.effectiveDate;
    if (d === null) return false;
    const from = f.dateFrom ? Math.floor(f.dateFrom.getTime() / DAY_MS) : null;
    const to = f.dateTo ? Math.floor(f.dateTo.getTime() / DAY_MS) : null;
    if (from !== null && d < from) return false;
    if (to !== null && d > to) return false;
  }
  return true;
}
export const filterUnits = (units: TranslationUnit[], f: FilterCriteria): TranslationUnit[] => units.filter((u) => matchesFilter(metaOf(u), f));

type Source = { kind: 'tmx' | 'zip'; path: string; label: string };

/**
 * Compact metadata index. It stores integer dictionary IDs in chunked typed arrays rather than
 * millions of JavaScript objects. At 36M records the fixed index is about 1.2 GiB, with no segment
 * text retained. Chunking avoids a single enormous ArrayBuffer allocation.
 */
export class CompactUnitIndex implements UnitMetaStore {
  readonly [index: number]: UnitMeta;
  private chunks: Uint32Array[] = [];
  private count = 0;
  private strings: string[] = [''];
  private stringIds = new Map<string, number>([['', 0]]);
  private arrays: string[][] = [[]];
  private arrayIds = new Map<string, number>([['', 0]]);

  constructor() {
    return new Proxy(this, {
      get: (target, prop, receiver) => {
        if (typeof prop === 'string' && /^(0|[1-9]\d*)$/.test(prop)) return target.get(Number(prop));
        return Reflect.get(target, prop, receiver);
      },
    });
  }

  get length() { return this.count; }
  get byteLength() { return this.chunks.reduce((total, chunk) => total + chunk.byteLength, 0); }

  private internString(value: string): number {
    const existing = this.stringIds.get(value);
    if (existing !== undefined) return existing;
    const id = this.strings.length;
    this.strings.push(value); this.stringIds.set(value, id);
    return id;
  }

  private internArray(values: string[]): number {
    const ids = [...new Set(values)].map((v) => this.internString(v));
    const key = ids.join(',');
    const existing = this.arrayIds.get(key);
    if (existing !== undefined) return existing;
    const id = this.arrays.length;
    this.arrays.push(ids.map((x) => this.strings[x])); this.arrayIds.set(key, id);
    return id;
  }

  push(m: UnitMeta) {
    const chunkIndex = Math.floor(this.count / CHUNK_RECORDS);
    if (!this.chunks[chunkIndex]) this.chunks[chunkIndex] = new Uint32Array(CHUNK_RECORDS * FIELDS);
    const offset = (this.count % CHUNK_RECORDS) * FIELDS;
    const chunk = this.chunks[chunkIndex];
    chunk[offset] = this.internString(m.customer);
    chunk[offset + 1] = this.internArray(m.projects);
    chunk[offset + 2] = this.internArray(m.brands);
    chunk[offset + 3] = this.internString(m.approvalStatus);
    chunk[offset + 4] = this.internString(m.translationStatus);
    chunk[offset + 5] = m.effectiveDate === null ? NULL_DAY >>> 0 : m.effectiveDate >>> 0;
    chunk[offset + 6] = this.internString(m.srcLang);
    chunk[offset + 7] = this.internArray(m.tgtLangs);
    chunk[offset + 8] = m.fp;
    this.count++;
  }

  getInto(index: number, target: UnitMeta): UnitMeta {
    if (!Number.isInteger(index) || index < 0 || index >= this.count) throw new RangeError(`Metadata index ${index} is out of range.`);
    const chunk = this.chunks[Math.floor(index / CHUNK_RECORDS)];
    const offset = (index % CHUNK_RECORDS) * FIELDS;
    const str = (id: number) => this.strings[id] ?? '';
    const arr = (id: number) => this.arrays[id] ?? [];
    const day = chunk[offset + 5] | 0;
    target.customer = str(chunk[offset]); target.projects = arr(chunk[offset + 1]); target.brands = arr(chunk[offset + 2]);
    target.approvalStatus = str(chunk[offset + 3]); target.translationStatus = str(chunk[offset + 4]);
    target.effectiveDate = day === NULL_DAY ? null : day; target.srcLang = str(chunk[offset + 6]);
    target.tgtLangs = arr(chunk[offset + 7]); target.fp = chunk[offset + 8];
    return target;
  }

  get(index: number): UnitMeta {
    return this.getInto(index, { customer: '', projects: [], brands: [], approvalStatus: '', translationStatus: '', effectiveDate: null, srcLang: '', tgtLangs: [], fp: 0 });
  }
}

export class Dataset {
  readonly index = new CompactUnitIndex();
  skipped: SkippedUnit[] = [];
  skippedCount = 0;
  warnings: string[] = [];
  sources: Source[] = [];
  fileCount = 0;
  headerAttrs: Record<string, string> = {};
  /** Only filled when constructed with keepUnits (tests, validation). */
  units: TranslationUnit[] = [];
  onProgress?: (units: number, file: string) => void;
  private current = '';
  private readonly keepUnits: boolean;
  private facetCounts = new Map<string, Map<string, number>>();
  private noBrand = 0;
  private hasEmptyApproval = false;
  private brandAssignments = 0;
  private minCreation = Infinity;
  private maxCreation = -Infinity;
  private minEffective = Infinity;
  private maxEffective = -Infinity;

  constructor(opts: { keepUnits?: boolean } = {}) { this.keepUnits = !!opts.keepUnits; }

  private addFacetValue(key: string, value: string) {
    if (!value) return;
    let map = this.facetCounts.get(key);
    if (!map) { map = new Map(); this.facetCounts.set(key, map); }
    map.set(value, (map.get(value) ?? 0) + 1);
  }

  private addFacetValues(key: string, values: string[]) {
    if (values.length === 1) { this.addFacetValue(key, values[0]); return; }
    if (!values.length) return;
    let map = this.facetCounts.get(key);
    if (!map) { map = new Map(); this.facetCounts.set(key, map); }
    const seen = new Set<string>();
    for (const value of values) if (value && !seen.has(value)) { seen.add(value); map.set(value, (map.get(value) ?? 0) + 1); }
  }

  private ingest(u: TranslationUnit) {
    const m = metaOf(u);
    this.index.push(m);
    this.addFacetValue('customers', m.customer); this.addFacetValues('projects', m.projects); this.addFacetValues('brands', m.brands);
    this.addFacetValue('approvalStatuses', m.approvalStatus); this.addFacetValue('translationStatuses', m.translationStatus);
    if (!m.approvalStatus) this.hasEmptyApproval = true;
    this.addFacetValue('sourceLanguages', m.srcLang); this.addFacetValues('targetLanguages', m.tgtLangs);
    if (!m.brands.length) this.noBrand++;
    this.brandAssignments += m.brands.length;
    const c = u.creationDate?.getTime(); if (c !== undefined) { this.minCreation = Math.min(this.minCreation, c); this.maxCreation = Math.max(this.maxCreation, c); }
    if (m.effectiveDate !== null) { const d = m.effectiveDate * DAY_MS; this.minEffective = Math.min(this.minEffective, d); this.maxEffective = Math.max(this.maxEffective, d); }
    if (this.keepUnits) this.units.push(u);
    if (this.index.length % TICK === 0) this.onProgress?.(this.index.length, this.current);
  }

  private noteSkip(k: SkippedUnit) { this.skippedCount++; if (this.skipped.length < 50) this.skipped.push(k); }
  private noteHeader(attrs: Record<string, string>) { if (!this.fileCount) this.headerAttrs = attrs; this.fileCount++; }

  async addTmx(path: string, label: string) {
    this.current = label;
    const h = await parseTmx(path, { sourceFile: label, onUnit: (u) => this.ingest(u), onSkip: (k) => this.noteSkip(k) });
    this.noteHeader(h.attrs); this.sources.push({ kind: 'tmx', path, label });
  }
  addFile(path: string, label: string) { return this.addTmx(path, label); }

  async addZip(path: string, label: string) {
    const r = await forEachTmxInZip(path, async (name, stream) => {
      this.current = `${label}:${name}`;
      const h = await parseTmxStream(stream, { sourceFile: this.current, onUnit: (u) => this.ingest(u), onSkip: (k) => this.noteSkip(k) });
      this.noteHeader(h.attrs);
    });
    for (const n of r.unsafe) this.warnings.push(`Ignored unsafe entry "${n}" in ${label}.`);
    this.sources.push({ kind: 'zip', path, label });
  }

  /** Re-reads inputs in scan order and validates each unit against its compact metadata fingerprint. */
  async forEachUnit(cb: (u: TranslationUnit, ordinal: number, meta: UnitMeta) => void | Promise<void>, onTick?: (n: number) => void) {
    let ord = 0;
    const scratch: UnitMeta = { customer: '', projects: [], brands: [], approvalStatus: '', translationStatus: '', effectiveDate: null, srcLang: '', tgtLangs: [], fp: 0 };
    const visit = async (u: TranslationUnit) => {
      const m = this.index.getInto(ord, scratch);
      if (m.fp !== fnv(u.tuid) || m.srcLang !== u.source.language) throw new Error('The input files changed after they were scanned. Please add them again.');
      await cb(u, ord++, m);
      if (onTick && ord % TICK === 0) onTick(ord);
    };
    for (const src of this.sources) {
      if (src.kind === 'tmx') await parseTmx(src.path, { sourceFile: src.label, onUnit: visit });
      else await forEachTmxInZip(src.path, (name, stream) => parseTmxStream(stream, { sourceFile: `${src.label}:${name}`, onUnit: visit }).then(() => undefined));
    }
    if (ord !== this.index.length) throw new Error('The input files changed after they were scanned. Please add them again.');
  }

  private facetObject(key: string) { return Object.fromEntries([...(this.facetCounts.get(key) ?? new Map())].sort((a, b) => a[0].localeCompare(b[0]))); }
  dimensionValues(key: 'brands' | 'projects' | 'approvalStatuses'): string[] {
    const values = [...(this.facetCounts.get(key)?.keys() ?? [])];
    if (key === 'brands' && this.noBrand) values.push(NO_BRAND);
    if (key === 'approvalStatuses' && this.hasEmptyApproval) values.push('');
    return [...new Set(values)].sort();
  }
  facets() {
    return {
      brands: this.facetObject('brands'), projects: this.facetObject('projects'), customers: this.facetObject('customers'),
      approvalStatuses: this.facetObject('approvalStatuses'), translationStatuses: this.facetObject('translationStatuses'),
      sourceLanguages: this.facetObject('sourceLanguages'), targetLanguages: this.facetObject('targetLanguages'), noBrand: this.noBrand,
    };
  }

  scan(): ScanResult {
    const vals = (key: string) => [...(this.facetCounts.get(key)?.keys() ?? [])].sort();
    return {
      fileCount: this.fileCount, unitCount: this.index.length, skippedCount: this.skippedCount,
      customers: vals('customers'), projects: vals('projects'), brands: vals('brands'), brandAssignments: this.brandAssignments,
      approvalStatuses: vals('approvalStatuses'), translationStatuses: vals('translationStatuses'),
      sourceLanguages: vals('sourceLanguages'), targetLanguages: vals('targetLanguages'),
      minCreation: this.minCreation === Infinity ? null : new Date(this.minCreation), maxCreation: this.maxCreation === -Infinity ? null : new Date(this.maxCreation),
      minModified: this.minEffective === Infinity ? null : new Date(this.minEffective), maxModified: this.maxEffective === -Infinity ? null : new Date(this.maxEffective),
    };
  }
}
