export interface ApplicationWorkerFactories {
  createNestingWorker(): Worker;
  createDxfExportWorker(): Worker;
}

export function createNestingWorker(): Worker {
  return new Worker(new URL('./nesting.worker.ts', import.meta.url), { type: 'module' });
}

export function createDxfExportWorker(): Worker {
  return new Worker(new URL('./dxf-export.worker.ts', import.meta.url), { type: 'module' });
}

export function createLeatherMaskWorker(): Worker {
  return new Worker(new URL('./sheet-mask.worker.ts', import.meta.url), { type: 'module' });
}
