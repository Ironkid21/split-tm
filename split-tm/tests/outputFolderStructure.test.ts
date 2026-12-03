import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Dataset } from '../src/engine/dataset';
import { processRun } from '../src/engine/processor';
import { defaultPaths } from '../src/engine/paths';
import type { OutputConfiguration } from '../src/engine/model';

const tuv = (lang: string, text: string) => `<tuv xml:lang="${lang}"><seg>${text}</seg></tuv>`;
const unit = (id: number, brand: string, approval: string, project: string) =>
  `<tu tuid="${id}"><prop type="JLR">${brand}</prop><prop type="x-xtm-status">${approval}</prop><prop type="x-Project">${project}</prop>${tuv('en-GB', `source ${id}`)}${tuv('fr-FR', `target ${id}`)}</tu>`;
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
      expect(dirs(join(formatDir, 'Non_Approved'))).toEqual(['DOVE', 'REX']);
      expect(readdirSync(join(formatDir, 'Approved', 'DOVE'))).toHaveLength(1);
    }
    expect(r.files.every((f) => f.path.includes(`${join('Approved', 'DOVE')}`) || f.path.includes(`${join('Approved', 'REX')}`) || f.path.includes(`${join('Non_Approved', 'DOVE')}`) || f.path.includes(`${join('Non_Approved', 'REX')}`))).toBe(true);
    // Project splitting remains a file-level combination only; no project/language/market directory is introduced.
    expect(r.files.some((f) => f.path.includes('Project A'))).toBe(false);
  });

  it('omits Approval when Approval is Single and keeps Brand when Brand is Separate', async () => {
    const r = await run(config('single', 'separate'));
    for (const format of ['CSV', 'Excel']) {
      expect(dirs(join(r.outputDir, format))).toEqual(['DOVE', 'REX']);
    }
  });

  it('keeps Approval when Approval is Separate and omits Brand when Brand is Single', async () => {
    const r = await run(config('separate', 'single'));
    for (const format of ['CSV', 'Excel']) {
      expect(dirs(join(r.outputDir, format))).toEqual(['Approved', 'Non_Approved']);
      expect(readdirSync(join(r.outputDir, format, 'Approved')).some((name) => statSync(join(r.outputDir, format, 'Approved', name)).isFile())).toBe(true);
    }
  });

  it('omits both optional levels when both dimensions are Single', async () => {
    const r = await run(config('single', 'single'));
    expect(dirs(r.outputDir)).toEqual(['CSV', 'Excel']);
    expect(readdirSync(join(r.outputDir, 'CSV')).some((name) => statSync(join(r.outputDir, 'CSV', name)).isFile())).toBe(true);
    expect(dirs(join(r.outputDir, 'CSV'))).toEqual([]);
  });
});
