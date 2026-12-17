import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

async function loadController() {
  const moduleUrl = new URL('../src/modules/config-change-controller.ts', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(moduleUrl, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const moduleExports = {};
  const module = { exports: moduleExports };
  const runtime = vm.createContext({ exports: moduleExports, module });
  vm.runInContext(outputText, runtime, { filename: moduleUrl.href });
  return module.exports.setupConfigChangeHandler;
}

async function createHarness() {
  const setupConfigChangeHandler = await loadController();
  const events = [];
  let handler = null;
  const configFormCommandsBridge = {
    registerHandler(nextHandler) {
      if (handler) throw new Error('Handler is already registered.');
      handler = nextHandler;
      return () => {
        if (handler === nextHandler) handler = null;
      };
    },
    dispatch(field) {
      if (!handler) throw new Error('Config form is not initialized.');
      handler(field);
    },
  };
  const dispose = setupConfigChangeHandler({
    configFormCommandsBridge,
    clearNestingResult: () => events.push(['clear']),
    configureCamera: () => events.push(['camera']),
    restartNestingAfterInputChange: (message) => events.push(['restart', message]),
  });
  return { configFormCommandsBridge, dispose, events };
}

test('sheet dimension changes clear results, refit camera, and request a new nesting run', async () => {
  const harness = await createHarness();

  harness.configFormCommandsBridge.dispatch('sheetWidth');

  assert.deepEqual(harness.events, [
    ['clear'],
    ['camera'],
    ['restart', '📐 Sheet dimensions updated. Click Optimize to start nesting.'],
  ]);
});

test('GA settings request a new run without clearing placements', async () => {
  const harness = await createHarness();

  for (const field of ['generations', 'population', 'mutation', 'rotationMode']) {
    harness.events.length = 0;
    harness.configFormCommandsBridge.dispatch(field);
    assert.deepEqual(harness.events, [
      ['restart', '🧬 Optimization settings updated. Click Optimize to start nesting.'],
    ]);
  }
});

test('padding changes clear results and request a new run', async () => {
  const harness = await createHarness();

  harness.configFormCommandsBridge.dispatch('padding');

  assert.deepEqual(harness.events, [
    ['clear'],
    ['restart', '↔️ Part spacing updated. Click Optimize to start nesting.'],
  ]);
});

test('unrecognized fields do nothing and disposed handlers stop receiving changes', async () => {
  const harness = await createHarness();

  harness.configFormCommandsBridge.dispatch('unknown');
  assert.deepEqual(harness.events, []);

  harness.dispose();
  harness.dispose();
  assert.throws(() => harness.configFormCommandsBridge.dispatch('padding'), /not initialized/);
});
