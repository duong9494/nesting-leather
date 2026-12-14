import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const moduleUrl = new URL('../src/modules/dxf-export-workflow.ts', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(moduleUrl, 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
});

function createHarness(options = {}) {
  const events = [];
  const anchors = [];
  const timers = [];
  const module = { exports: {} };
  const worker = {
    terminated: false,
    terminate() {
      this.terminated = true;
      events.push(['terminate']);
    },
    postMessage(message) {
      events.push(['post', message]);
    },
  };
  const context = vm.createContext({
    document: {
      createElement: (tagName) => {
        const anchor = {
          tagName,
          click: () => events.push(['download', anchor.download]),
        };
        anchors.push(anchor);
        return anchor;
      },
    },
    exports: module.exports,
    module,
    URL: {
      createObjectURL: () => 'blob:export',
      revokeObjectURL: (url) => events.push(['revoke', url]),
    },
    setTimeout: (callback) => {
      timers.push(callback);
      return timers.length;
    },
  });
  vm.runInContext(outputText, context, { filename: moduleUrl.href });

  const state = {
    placedParts: [{ x: 1, y: 2, rotation: 0 }],
    pieces: [{ code: 'P1' }],
    config: { sheetWidthMM: 1000 },
  };
  const workflow = new module.exports.DxfExportWorkflow(state, {
    createWorker: options.createWorker || (() => worker),
    isDisabled: options.isDisabled || (() => false),
    updateStatus: (message) => events.push(['status', message]),
  });

  return { anchors, events, state, timers, worker, workflow };
}

test('exports nesting through a dedicated worker and completes once', () => {
  const harness = createHarness();
  let started = 0;
  let completed = 0;

  harness.workflow.exportNesting(
    () => { started += 1; },
    () => { completed += 1; }
  );
  harness.worker.onmessage({
    data: {
      type: 'complete',
      result: { blob: {}, filename: 'layout.dxf' },
    },
  });
  harness.worker.onmessage({ data: { type: 'error', message: 'late error' } });

  assert.equal(started, 1);
  assert.equal(completed, 1);
  assert.equal(harness.worker.terminated, true);
  assert.equal(harness.anchors[0].download, 'layout.dxf');
  assert.equal(harness.timers.length, 1);
  harness.timers[0]();
  assert.deepEqual(harness.events.at(-1), ['revoke', 'blob:export']);
  assert.deepEqual(
    JSON.parse(JSON.stringify(harness.events.find(([type]) => type === 'post')[1])),
    {
      placedParts: [{ x: 1, y: 2, rotation: 0 }],
      sourceParts: [{ code: 'P1' }],
      config: { sheetWidthMM: 1000 },
    }
  );
  assert.equal(
    harness.events.some(([type, message]) => type === 'status' && message === '✅ Exported: layout.dxf'),
    true
  );
});

test('reports worker failures and always completes the export state', () => {
  const harness = createHarness();
  let completed = 0;

  harness.workflow.exportNesting(() => {}, () => { completed += 1; });
  harness.worker.onerror({ message: 'worker crashed', preventDefault() {} });

  assert.equal(completed, 1);
  assert.equal(harness.worker.terminated, true);
  assert.equal(
    harness.events.some(([type, message]) =>
      type === 'status' && message === '❌ Export failed: worker crashed'
    ),
    true
  );
});

test('does not start export when there are no parts or export is disabled', () => {
  const disabledHarness = createHarness({ isDisabled: () => true });
  const emptyHarness = createHarness();
  emptyHarness.state.placedParts = [];

  for (const harness of [disabledHarness, emptyHarness]) {
    let started = 0;
    let completed = 0;

    harness.workflow.exportNesting(
      () => { started += 1; },
      () => { completed += 1; }
    );

    assert.equal(started, 0);
    assert.equal(completed, 0);
    assert.equal(harness.events.length, 0);
  }
});
