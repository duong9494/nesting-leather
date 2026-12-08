import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

async function loadController() {
  const moduleUrl = new URL(
    '../src/modules/part-library-command-controller.ts',
    import.meta.url
  );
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
  return module.exports.setupPartLibraryCommandHandler;
}

async function createHarness() {
  const setupPartLibraryCommandHandler = await loadController();
  const events = [];
  let handler = null;
  const partLibraryCommandsBridge = {
    registerHandler(nextHandler) {
      if (handler) throw new Error('Handler is already registered.');
      handler = nextHandler;
      return () => {
        if (handler === nextHandler) handler = null;
      };
    },
    dispatch(command) {
      if (!handler) throw new Error('Part library commands are not initialized.');
      handler(command);
    },
  };
  const dispose = setupPartLibraryCommandHandler({
    partLibraryCommandsBridge,
    clearNestingResult: () => events.push(['clear']),
    refreshQueueStatus: () => events.push(['refresh']),
    restartNestingAfterInputChange: (message) => events.push(['restart', message]),
    focusNestingPiece: (code) => events.push(['focus', code]),
  });
  return { dispose, events, partLibraryCommandsBridge };
}

for (const [command, message] of [
  [
    { type: 'material-change', material: 'Cotton' },
    '🧵 Material changed. Click Optimize to start nesting.',
  ],
  [
    { type: 'quantity-change', code: 'P1', quantity: 3 },
    '🔢 Part quantities updated. Click Optimize to start nesting.',
  ],
  [
    { type: 'quantities-change', quantities: { P1: 6 } },
    '🔢 Selected part quantities multiplied. Click Optimize to start nesting.',
  ],
  [
    { type: 'piece-inclusion-change' },
    '📦 Part selection updated. Click Optimize to start nesting.',
  ],
]) {
  test(`${command.type} clears the result, refreshes the queue, and requests nesting`, async () => {
    const harness = await createHarness();

    harness.partLibraryCommandsBridge.dispatch(command);

    assert.deepEqual(harness.events, [
      ['clear'],
      ['refresh'],
      ['restart', message],
    ]);
    harness.dispose();
  });
}

test('piece focus only focuses the requested piece', async () => {
  const harness = await createHarness();

  harness.partLibraryCommandsBridge.dispatch({ type: 'piece-focus', code: 'P2' });

  assert.deepEqual(harness.events, [['focus', 'P2']]);
  harness.dispose();
});

test('disposing the handler stops it from receiving further commands', async () => {
  const harness = await createHarness();

  harness.dispose();
  harness.dispose();

  assert.throws(
    () => harness.partLibraryCommandsBridge.dispatch({ type: 'piece-focus', code: 'P2' }),
    /not initialized/
  );
  assert.deepEqual(harness.events, []);
});
