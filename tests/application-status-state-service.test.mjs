import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

async function loadApplicationStatusService() {
  const serviceUrl = new URL('../src/store/application-status.service.ts', import.meta.url);
  const source = readFileSync(serviceUrl, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      experimentalDecorators: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const context = vm.createContext({ exports: {} });
  const angularCore = {
    Injectable: () => (target) => target,
    signal: (initialValue) => {
      let value = initialValue;
      return Object.assign(() => value, {
        set(nextValue) {
          value = nextValue;
        },
      });
    },
  };
  context.require = (specifier) => {
    assert.equal(specifier, '@angular/core');
    return angularCore;
  };
  vm.runInContext(outputText, context, { filename: serviceUrl.href });
  return new context.exports.ApplicationStatusService();
}

function assertCurrentStatus(service, expected) {
  assert.deepEqual(JSON.parse(JSON.stringify(service.currentStatus())), expected);
}

test('status starts in the ready state', async () => {
  const service = await loadApplicationStatusService();

  assertCurrentStatus(service, { type: 'ready' });
});

test('generic status messages are represented as message states', async () => {
  const service = await loadApplicationStatusService();

  service.setNestingMessage('Layout complete.');

  assertCurrentStatus(service, {
    type: 'message',
    message: 'Layout complete.',
  });
});

test('status updates transition through start, progress, stop, completion, and messages', async () => {
  const service = await loadApplicationStatusService();
  const engineStarted = {
    engine: 'leather',
    rotationAngleCount: 72,
    edgeClearanceMM: 3,
    sheetWidthMM: 375,
    sheetHeightMM: 495,
  };
  const progress = {
    generation: 2,
    bestGeneration: 2,
    rotationAngles: [0, 5, 10],
    placedParts: 26,
    totalParts: 41,
  };
  const completion = {
    placedParts: 2,
    totalParts: 2,
    sheetsUsed: 1,
    unplacedParts: 0,
    runtimeSeconds: 4.8,
    singleSheetOnly: false,
  };

  service.setNestingStarting();
  assertCurrentStatus(service, { type: 'starting' });

  service.setNestingEngineStarted(engineStarted);
  assertCurrentStatus(service, {
    type: 'engine-started',
    summary: engineStarted,
  });

  service.setNestingProgress(progress);
  assertCurrentStatus(service, {
    type: 'progress',
    summary: progress,
  });

  service.setNestingStopped();
  assertCurrentStatus(service, { type: 'stopped' });

  service.setNestingCompletion(completion);
  assertCurrentStatus(service, {
    type: 'complete',
    summary: completion,
  });

  service.setNestingMessage('Export complete.');
  assertCurrentStatus(service, {
    type: 'message',
    message: 'Export complete.',
  });
});
