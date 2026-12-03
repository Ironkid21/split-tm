export interface Segment { language: string; text: string; }

export interface SkippedUnit { tuid: string; sourceFile: string; reason: string; }

export interface TranslationUnit {
  tuid: string;
  sourceFile: string;
  customer: string;
  projects: string[];
  brands: string[];
  approvalStatus: string;
  translationStatus: string;
  creationDate: Date | null;
  modifiedDate: Date | null;
  source: Segment;
  targets: Segment[];
  originalXml: string;
  attrs: Record<string, string>;
  metadata: Record<string, string[]>;
}

/** Decoded view of one compact metadata record. Production storage uses typed arrays and dictionary IDs. */
export interface UnitMeta {
  customer: string; projects: string[]; brands: string[]; approvalStatus: string; translationStatus: string;
  /** Effective date for filtering: changedate when valid, otherwise creationdate; stored as UTC epoch day. */
  effectiveDate: number | null; srcLang: string; tgtLangs: string[];
  /** 32-bit fingerprint of the TUID, used to detect that the input changed between the scan and the export. */
  fp: number;
}

/** Read-only metadata index. Numeric access is retained for compatibility with small test fixtures. */
export interface UnitMetaStore {
  readonly length: number;
  readonly [index: number]: UnitMeta;
  get(index: number): UnitMeta;
  getInto?(index: number, target: UnitMeta): UnitMeta;
}

export interface ScanResult {
  fileCount: number;
  unitCount: number;
  skippedCount: number;
  customers: string[];
  projects: string[];
  brands: string[];
  brandAssignments: number;
  approvalStatuses: string[];
  translationStatuses: string[];
  sourceLanguages: string[];
  targetLanguages: string[];
  minCreation: Date | null; maxCreation: Date | null;
  minModified: Date | null; maxModified: Date | null;
}

export interface FilterCriteria {
  customers?: string[];
  brands?: string[];
  projects?: string[];
  approvalStatuses?: string[];
  dateFrom?: Date;
  dateTo?: Date;
  /** Languages to use as source. Empty/absent = all sources. */
  sourceLanguages?: string[];
  /** Languages to include as targets. Empty/absent = all targets. */
  targetLanguages?: string[];
  /** Explicit All-to-All: every source and target language in the input (same selection as leaving both lists empty). */
  allToAll?: boolean;
}


/** Independent output dimensions selected on the Select > Output page. */
export interface OutputConfiguration {
  brandMode: 'single' | 'separate';
  marketMode: 'combined' | 'individual';
  approvalMode: 'single' | 'separate';
  projectMode: 'single' | 'separate';
  formats: Array<'tmx' | 'xlsx' | 'csv' | 'md'>;
}
