import { parentPort } from 'node:worker_threads';
import { Dataset, planSelectionAsync, previewSelectionAsync, processRun, scanInputs } from '../engine/index.js';
import type { AppPaths, FilterCriteria, OutputConfiguration } from '../engine/index.js';

if (!parentPort) throw new Error('Split TM engine worker must run inside a worker thread.');

let session: { inputs: string[]; ds: Dataset } | null = null;
let queue = Promise.resolve();

type Request =
  | { id: number; type: 'scan'; inputs: string[]; paths: AppPaths }
  | { id: number; type: 'count'; filter: FilterCriteria }
  | { id: number; type: 'preview'; filter: FilterCriteria }
  | { id: number; type: 'process'; filter: FilterCriteria; config: OutputConfiguration; paths: AppPaths };

const sendProgress = (progress: unknown) => parentPort!.postMessage({ type: 'progress', data: progress });

async function handle(message: Request) {
  try {
    let data: unknown;
    switch (message.type) {
      case 'scan': {
        session = null;
        const { ds, scan } = await scanInputs(message.inputs, message.paths, sendProgress);
        session = { inputs: message.inputs, ds };
        data = { scan, facets: ds.facets(), skipped: ds.skipped.slice(0, 50) };
        break;
      }
      case 'count':
        data = session ? (await planSelectionAsync(session.ds.index, message.filter, { createMask: false })).count : 0;
        break;
      case 'preview':
        data = session ? await previewSelectionAsync(session.ds.index, message.filter) : { count: 0, perBrand: {} };
        break;
      case 'process':
        if (!session) throw new Error('Add files and scan them first.');
        data = await processRun({ inputs: session.inputs, filter: message.filter, outputConfig: message.config, paths: message.paths, dataset: session.ds, onProgress: sendProgress });
        break;
    }
    parentPort!.postMessage({ id: message.id, ok: true, data });
  } catch (error) {
    parentPort!.postMessage({ id: message.id, ok: false, error: error instanceof Error ? error.message : String(error) });
  }
}

parentPort.on('message', (message: Request) => {
  queue = queue.then(() => handle(message), () => handle(message));
});
