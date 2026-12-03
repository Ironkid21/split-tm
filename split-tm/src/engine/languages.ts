import { TranslationUnit, FilterCriteria, UnitMeta, UnitMetaStore } from './model.js';
import { metaOf, NO_BRAND } from './dataset.js';

type MetaIndex = UnitMeta[] | UnitMetaStore;
type LangSel = Pick<FilterCriteria, 'sourceLanguages' | 'targetLanguages' | 'allToAll'>;
export type LangSets = { S: Set<string> | null; T: Set<string> | null; mode: 'all' | 'selected' | 'all-to-all' };

export function langSets(f: LangSel): LangSets {
  const S = !f.allToAll && f.sourceLanguages?.length ? new Set(f.sourceLanguages) : null;
  const T = !f.allToAll && f.targetLanguages?.length ? new Set(f.targetLanguages) : null;
  return { S, T, mode: f.allToAll ? 'all-to-all' : S || T ? 'selected' : 'all' };
}

export function keptTargets(src: string, tgts: string[], { S, T }: LangSets): string[] | null | 'no-target' {
  if (S && !S.has(src)) return null;
  const kept = tgts.filter((l) => l !== src && (!T || T.has(l)));
  return kept.length ? kept : 'no-target';
}

export interface Selection {
  /** Optional mask for small/in-memory callers. Large production jobs use predicates to avoid N-sized masks. */
  mask: Uint8Array | null;
  count: number;
  filteredCount: number;
  columns: string[]; sources: string[]; targets: string[];
  targetsUsed: string[];
  mode: LangSets['mode'];
  excludedNoTarget: number;
  sets: LangSets;
  customers: Set<string>;
}

const blankMeta = (): UnitMeta => ({ customer: '', projects: [], brands: [], approvalStatus: '', translationStatus: '', effectiveDate: null, srcLang: '', tgtLangs: [], fp: 0 });
const metaAt = (index: MetaIndex, i: number, scratch?: UnitMeta): UnitMeta => Array.isArray(index) ? index[i] : scratch && index.getInto ? index.getInto(i, scratch) : index.get(i);
const selectionResult = (sets: LangSets, mask: Uint8Array | null, count: number, filteredCount: number, excludedNoTarget: number, usedS: Set<string>, usedT: Set<string>, customers: Set<string>): Selection => {
  const sources = [...usedS].sort();
  const targets = [...(sets.T ?? usedT)].filter((l) => !usedS.has(l)).sort();
  return { mask, count, filteredCount, columns: [...sources, ...targets], sources, targets, targetsUsed: [...usedT].sort(), mode: sets.mode, excludedNoTarget, sets, customers };
};

export interface CompiledFilter {
  customers: Set<string> | null;
  brands: Set<string> | null;
  projects: Set<string> | null;
  approvals: Set<string> | null;
  dateFrom: number | null;
  dateTo: number | null;
}

export function compileFilter(f: FilterCriteria): CompiledFilter {
  return {
    customers: f.customers?.length ? new Set(f.customers) : null,
    brands: f.brands?.length ? new Set(f.brands) : null,
    projects: f.projects?.length ? new Set(f.projects) : null,
    approvals: f.approvalStatuses?.length ? new Set(f.approvalStatuses) : null,
    dateFrom: f.dateFrom ? Math.floor(f.dateFrom.getTime() / 86_400_000) : null,
    dateTo: f.dateTo ? Math.floor(f.dateTo.getTime() / 86_400_000) : null,
  };
}

export function matchesCompiled(m: UnitMeta, f: CompiledFilter): boolean {
  if (f.customers && !f.customers.has(m.customer)) return false;
  if (f.brands) {
    let found = m.brands.length === 0 && f.brands.has(NO_BRAND);
    for (let i = 0; !found && i < m.brands.length; i++) if (f.brands.has(m.brands[i])) found = true;
    if (!found) return false;
  }
  if (f.projects) {
    let found = false;
    for (let i = 0; !found && i < m.projects.length; i++) if (f.projects.has(m.projects[i])) found = true;
    if (!found) return false;
  }
  if (f.approvals && !f.approvals.has(m.approvalStatus)) return false;
  if (f.dateFrom !== null || f.dateTo !== null) {
    const d = m.effectiveDate;
    if (d === null) return false;
    if (f.dateFrom !== null && d < f.dateFrom) return false;
    if (f.dateTo !== null && d > f.dateTo) return false;
  }
  return true;
}

function selectionStep(m: UnitMeta, filter: CompiledFilter, sets: LangSets, state: { count: number; filteredCount: number; excludedNoTarget: number; usedS: Set<string>; usedT: Set<string>; customers: Set<string> }): boolean {
  if (!matchesCompiled(m, filter)) return false;
  state.filteredCount++;
  if (sets.S && !sets.S.has(m.srcLang)) return false;
  let hasTarget = false;
  for (const language of m.tgtLangs) {
    if (language !== m.srcLang && (!sets.T || sets.T.has(language))) { hasTarget = true; state.usedT.add(language); }
  }
  if (!hasTarget) { state.excludedNoTarget++; return false; }
  state.count++; state.usedS.add(m.srcLang); state.customers.add(m.customer);
  return true;
}

/** Synchronous convenience for small datasets and tests. */
export function planSelection(index: MetaIndex, f: FilterCriteria): Selection {
  const sets = langSets(f), compiled = compileFilter(f), mask = new Uint8Array(index.length);
  const state = { count: 0, filteredCount: 0, excludedNoTarget: 0, usedS: new Set<string>(), usedT: new Set<string>(), customers: new Set<string>() };
  const scratch = Array.isArray(index) ? undefined : blankMeta();
  for (let i = 0; i < index.length; i++) if (selectionStep(metaAt(index, i, scratch), compiled, sets, state)) mask[i] = 1;
  return selectionResult(sets, mask, state.count, state.filteredCount, state.excludedNoTarget, state.usedS, state.usedT, state.customers);
}

/** Yield regularly so large metadata scans never monopolise Electron's main event loop. */
export async function planSelectionsAsync(index: MetaIndex, filters: FilterCriteria[], options: { yieldEvery?: number } = {}): Promise<Selection[]> {
  const states = filters.map((f) => ({
    filter: compileFilter(f), sets: langSets(f), count: 0, filteredCount: 0, excludedNoTarget: 0,
    usedS: new Set<string>(), usedT: new Set<string>(), customers: new Set<string>(),
  }));
  const yieldEvery = Math.max(5_000, options.yieldEvery ?? 25_000);
  const scratch = Array.isArray(index) ? undefined : blankMeta();
  for (let i = 0; i < index.length; i++) {
    const m = metaAt(index, i, scratch);
    for (const state of states) selectionStep(m, state.filter, state.sets, state);
    if (i > 0 && i % yieldEvery === 0) await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return states.map((state) => selectionResult(state.sets, null, state.count, state.filteredCount, state.excludedNoTarget, state.usedS, state.usedT, state.customers));
}

export async function planSelectionAsync(index: MetaIndex, f: FilterCriteria, options: { createMask?: boolean; yieldEvery?: number } = {}): Promise<Selection> {
  if (options.createMask) {
    const sets = langSets(f), compiled = compileFilter(f), mask = new Uint8Array(index.length);
    const state = { count: 0, filteredCount: 0, excludedNoTarget: 0, usedS: new Set<string>(), usedT: new Set<string>(), customers: new Set<string>() };
    const yieldEvery = Math.max(5_000, options.yieldEvery ?? 25_000);
    const scratch = Array.isArray(index) ? undefined : blankMeta();
    for (let i = 0; i < index.length; i++) {
      if (selectionStep(metaAt(index, i, scratch), compiled, sets, state)) mask[i] = 1;
      if (i > 0 && i % yieldEvery === 0) await new Promise<void>((resolve) => setImmediate(resolve));
    }
    return selectionResult(sets, mask, state.count, state.filteredCount, state.excludedNoTarget, state.usedS, state.usedT, state.customers);
  }
  return (await planSelectionsAsync(index, [f], options))[0];
}

/** One-pass live preview, including per-brand counts, rather than rescanning the full index for every brand. */
export async function previewSelectionAsync(index: MetaIndex, f: FilterCriteria): Promise<{ count: number; perBrand: Record<string, number> }> {
  const sets = langSets(f), compiled = compileFilter(f), perBrand: Record<string, number> = {};
  const selectedBrands = (f.brands?.length ?? 0) > 1 ? f.brands! : [];
  for (const brand of selectedBrands) perBrand[brand] = 0;
  let count = 0;
  const scratch = Array.isArray(index) ? undefined : blankMeta();
  for (let i = 0; i < index.length; i++) {
    const m = metaAt(index, i, scratch);
    if (matchesCompiled(m, compiled) && (!sets.S || sets.S.has(m.srcLang))) {
      let hasTarget = false;
      for (let t = 0; t < m.tgtLangs.length; t++) { const language = m.tgtLangs[t]; if (language !== m.srcLang && (!sets.T || sets.T.has(language))) { hasTarget = true; break; } }
      if (hasTarget) {
        count++;
        for (const brand of selectedBrands) {
          let hasBrand = m.brands.length === 0 && brand === NO_BRAND;
          for (let b = 0; !hasBrand && b < m.brands.length; b++) if (m.brands[b] === brand) hasBrand = true;
          if (hasBrand) perBrand[brand]++;
        }
      }
    }
    if (i > 0 && i % 50_000 === 0) await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return { count, perBrand };
}

export function trimUnit(u: TranslationUnit, sets: LangSets): TranslationUnit | null {
  const k = keptTargets(u.source.language, u.targets.map((t) => t.language), sets);
  if (!Array.isArray(k)) return null;
  return { ...u, targets: u.targets.filter((t) => k.includes(t.language)) };
}

export interface LanguagePlan { units: TranslationUnit[]; columns: string[]; sources: string[]; targets: string[]; mode: LangSets['mode']; excludedNoTarget: number; }
export function applyLanguages(units: TranslationUnit[], f: LangSel): LanguagePlan {
  const sel = planSelection(units.map(metaOf), f);
  const out: TranslationUnit[] = [];
  units.forEach((u, i) => { if (sel.mask?.[i]) out.push(trimUnit(u, sel.sets)!); });
  return { units: out, columns: sel.columns, sources: sel.sources, targets: sel.targets, mode: sel.mode, excludedNoTarget: sel.excludedNoTarget };
}
