import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Dataset } from '../src/engine/dataset';
import { processRun } from '../src/engine/processor';
import { defaultPaths } from '../src/engine/paths';
import type { OutputConfiguration } from '../src/engine/model';

const tuv = (lang: string, text: string) => `<tuv xml:lang="${lang}"><seg>${text}</seg></tuv>`;
const unit = (id: number, brand: string, approval: string, project: string, sourceLanguage = 'en-GB') =>
  `<tu tuid="${id}"><prop type="JLR">${brand}</prop><prop type="x-xtm-status">${approval}</prop><prop type="x-Project">${project}</prop>${tuv(sourceLanguage, `source ${id}`)}${tuv('fr-FR', `target ${id}`)}</tu>`;
const inputText = `<?xml version="1.0"?><tmx version="1.4"><header srclang="en-GB"/><body>${
  unit(1, 'DOVE', 'Approved', 'Project A') +
  unit(2, 'REX', 'Approved', 'Project B') +
  unit(3, 'DOVE', 'Non_Approved', 'Project C') +
  unit(4, 'REX', 'Non_Approved', 'Project D')
}</body></tmx>`;

async function run(config: OutputConfiguration) {
  const root = mkdtempSync(join(tmpdir(), 'split-tm-folder-'));
  const input = join(root, 'input.tmx'); writeFileSync(input, inputText);
  const dataset = new Dataset(); await dataset.addTmx(input, 'input.tmx');
  const paths = defaultPaths({ appData: join(root, 'app'), outputRoot: join(root, 'out') });
  const result = await processRun({ inputs: [input], filter: {}, paths, dataset, outputConfig: config });
  return result;
}

const config = (approvalMode: 'single' | 'separate', brandMode: 'single' | 'separate'): OutputConfiguration => ({
  approvalMode, brandMode, marketMode: 'combined', projectMode: 'separate', formats: ['xlsx', 'csv'],
});
const dirs = (path: string) => readdirSync(path).filter((name) => statSync(join(path, name)).isDirectory()).sort();

describe('output folder hierarchy', () => {
  it('creates Format -> Approval -> Brand when both dimensions are Separate', async () => {
    const r = await run(config('separate', 'separate'));
    expect(dirs(r.outputDir)).toEqual(['CSV', 'Excel']);
    for (const format of ['CSV', 'Excel']) {
      const formatDir = join(r.outputDir, format);
      expect(dirs(formatDir)).toEqual(['Approved', 'Non_Approved']);
      expect(dirs(join(formatDir, 'Approved'))).toEqual(['DOVE', 'REX']);
      expect(dirs(join(formatDir, 'Approved', 'DOVE'))).toEqual(['en-GB']);
      expect(dirs(join(formatDir, 'Approved', 'REX'))).toEqual(['en-GB']);
      expect(dirs(join(formatDir, 'Non_Approved', 'DOVE'))).toEqual(['en-GB']);
      expect(dirs(join(formatDir, 'Non_Approved', 'REX'))).toEqual(['en-GB']);
      expect(readdirSync(join(formatDir, 'Approved', 'DOVE', 'en-GB'))).toHaveLength(1);
    }
    expect(r.files.every((f) => f.path.includes(`${join('Approved', 'DOVE', 'en-GB')}`) || f.path.includes(`${join('Approved', 'REX', 'en-GB')}`) || f.path.includes(`${join('Non_Approved', 'DOVE', 'en-GB')}`) || f.path.includes(`${join('Non_Approved', 'REX', 'en-GB')}`))).toBe(true);
    // Project and target-market folders are not introduced; only the source-language level is added.
    expect(r.files.some((f) => f.path.includes('Project A'))).toBe(false);
  });

  it('omits Approval when Approval is Single and keeps Brand when Brand is Separate', async () => {
    const r = await run(config('single', 'separate'));
    for (const format of ['CSV', 'Excel']) {
      expect(dirs(join(r.outputDir, format))).toEqual(['DOVE', 'REX']);
      expect(dirs(join(r.outputDir, format, 'DOVE'))).toEqual(['en-GB']);
    }
  });

  it('keeps Approval when Approval is Separate and omits Brand when Brand is Single', async () => {
    const r = await run(config('separate', 'single'));
    for (const format of ['CSV', 'Excel']) {
      expect(dirs(join(r.outputDir, format))).toEqual(['Approved', 'Non_Approved']);
      expect(dirs(join(r.outputDir, format, 'Approved'))).toEqual(['en-GB']);
      expect(readdirSync(join(r.outputDir, format, 'Approved', 'en-GB')).some((name) => statSync(join(r.outputDir, format, 'Approved', 'en-GB', name)).isFile())).toBe(true);
    }
  });

  it('omits both optional levels when both dimensions are Single', async () => {
    const r = await run(config('single', 'single'));
    expect(dirs(r.outputDir)).toEqual(['CSV', 'Excel']);
    expect(dirs(join(r.outputDir, 'CSV'))).toEqual(['en-GB']);
    expect(readdirSync(join(r.outputDir, 'CSV', 'en-GB')).some((name) => statSync(join(r.outputDir, 'CSV', 'en-GB', name)).isFile())).toBe(true);
  });

  it("creates one source-language folder per source and keeps that source's target files inside it", async () => {
    const root = mkdtempSync(join(tmpdir(), 'split-tm-multi-source-'));
    // A TMX document has one header-level source language. Use one file per
    // source language so each translation unit agrees with its TMX header.
    const englishInput = join(root, 'english.tmx');
    const germanInput = join(root, 'german.tmx');
    writeFileSync(englishInput, `<?xml version="1.0"?><tmx version="1.4"><header srclang="en-GB"/><body>${unit(10, 'DOVE', 'Approved', 'P1', 'en-GB')}</body></tmx>`);
    writeFileSync(germanInput, `<?xml version="1.0"?><tmx version="1.4"><header srclang="de-DE"/><body>${unit(11, 'DOVE', 'Approved', 'P1', 'de-DE')}</body></tmx>`);
    const dataset = new Dataset();
    await dataset.addTmx(englishInput, 'english.tmx');
    await dataset.addTmx(germanInput, 'german.tmx');
    const paths = defaultPaths({ appData: join(root, 'app'), outputRoot: join(root, 'out') });
    const r = await processRun({ inputs: [englishInput, germanInput], filter: {}, paths, dataset, outputConfig: { brandMode: 'single', marketMode: 'combined', approvalMode: 'single', projectMode: 'single', formats: ['csv'] } });
    expect(dirs(join(r.outputDir, 'CSV'))).toEqual(['de-DE', 'en-GB']);
    expect(readdirSync(join(r.outputDir, 'CSV', 'en-GB'))).toHaveLength(1);
    expect(readdirSync(join(r.outputDir, 'CSV', 'de-DE'))).toHaveLength(1);
    expect(r.files.map((f) => f.path.split(/[\\/]/).at(-2)).sort()).toEqual(['de-DE', 'en-GB']);
  });
});
