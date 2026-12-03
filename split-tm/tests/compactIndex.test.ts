import { describe, it, expect } from 'vitest';
import { CompactUnitIndex } from '../src/engine/dataset';
import type { UnitMeta } from '../src/engine/model';

describe('compact metadata index', () => {
  it('crosses typed-array chunk boundaries without losing order or shared metadata', () => {
    const index = new CompactUnitIndex();
    const meta: UnitMeta = {
      customer: 'Customer A', projects: ['Project 1'], brands: ['DOVE', 'REX'], approvalStatus: 'Approved',
      translationStatus: 'Translated', effectiveDate: 20_000, srcLang: 'en-GB', tgtLangs: ['fr-FR', 'de-DE'], fp: 123,
    };
    const total = 65_537;
    for (let i = 0; i < total; i++) index.push({ ...meta, fp: i });
    expect(index.length).toBe(total);
    expect(index.get(0).fp).toBe(0);
    expect(index.get(65_535).fp).toBe(65_535);
    expect(index.get(65_536).fp).toBe(65_536);
    expect(index.get(65_536).brands).toBe(index.get(0).brands);
    expect(index.byteLength).toBeGreaterThan(0);
    expect(index.byteLength).toBeLessThan(5 * 1024 * 1024);
  });
});
