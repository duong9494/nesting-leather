import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

async function loadBridge(relativePath, exportName) {
  const sourceUrl = new URL(relativePath, import.meta.url);
  const source = readFileSync(sourceUrl, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      experimentalDecorators: true,
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const context = vm.createContext({});
  const bridgeModule = new vm.SourceTextModule(outputText, {
    context,
    identifier: sourceUrl.href,
  });

  await bridgeModule.link((specifier) => {
    assert.equal(specifier, '@angular/core');
    return new vm.SyntheticModule(
      ['Injectable', 'signal'],
      function initializeAngularCore() {
        this.setExport('Injectable', () => (target) => target);
        this.setExport('signal', (initialValue) => {
          let value = initialValue;
          const signal = () => value;
          signal.set = (nextValue) => { value = nextValue; };
          return signal;
        });
      },
      { context, identifier: 'mock:@angular/core' }
    );
  });

  await bridgeModule.evaluate();
  return bridgeModule.namespace[exportName];
}

for (const [fileName, exportName, register, dispatch, handlerArguments] of [
  [
    'nesting-commands-bridge.service.ts',
    'NestingCommandsBridgeService',
    'registerHandler',
    (bridge) => bridge.dispatch('optimize'),
    ['optimize'],
  ],
  [
    'config-form-commands-bridge.service.ts',
    'ConfigFormCommandsBridgeService',
    'registerHandler',
    (bridge) => bridge.dispatch('generations', {
      width: 1.2,
      height: 2.4,
      generations: 20,
      population: 64,
      mutation: 0.3,
      padding: 3,
    }),
    ['generations', {
      width: 1.2,
      height: 2.4,
      generations: 20,
      population: 64,
      mutation: 0.3,
      padding: 3,
    }],
  ],
  [
    'cad-upload-commands-bridge.service.ts',
    'CadUploadCommandsBridgeService',
    'registerHandler',
    (bridge) => bridge.dispatch({ name: 'parts.xml' }),
    [{ name: 'parts.xml' }],
  ],
  [
    'part-library-commands-bridge.service.ts',
    'PartLibraryCommandsBridgeService',
    'registerHandler',
    (bridge) => bridge.dispatch({ type: 'piece-focus', code: 'P1' }),
    [{ type: 'piece-focus', code: 'P1' }],
  ],
]) {
  test(`${exportName} reports readiness and cleans up registered handlers`, async () => {
    const Bridge = await loadBridge(`../src/store/${fileName}`, exportName);
    const bridge = new Bridge();
    const received = [];
    const handler = (...args) => received.push(args);

    assert.equal(bridge.ready(), false);
    assert.throws(() => dispatch(bridge), /not initialized/);

    const dispose = bridge[register](handler);
    assert.equal(bridge.ready(), true);
    assert.throws(() => bridge[register](() => {}), /already registered/);

    dispatch(bridge);
    assert.deepEqual(received, [handlerArguments]);

    dispose();
    dispose();
    assert.equal(bridge.ready(), false);
    assert.throws(() => dispatch(bridge), /not initialized/);

    const nextReceived = [];
    const nextHandler = (...args) => nextReceived.push(args);
    const disposeNext = bridge[register](nextHandler);
    dispose();
    assert.equal(bridge.ready(), true);
    dispatch(bridge);
    assert.deepEqual(nextReceived, [handlerArguments]);
    disposeNext();
    assert.equal(bridge.ready(), false);
  });
}

test('CanvasCommandsBridgeService queues commands until a handler is registered', async () => {
  const Bridge = await loadBridge(
    '../src/store/canvas-commands-bridge.service.ts',
    'CanvasCommandsBridgeService'
  );
  const bridge = new Bridge();
  const received = [];

  assert.equal(bridge.ready(), false);
  bridge.dispatch({ type: 'fit-sheet' });
  bridge.dispatch({ type: 'select-piece', code: 'P2' });
  assert.equal(bridge.ready(), false);

  const dispose = bridge.registerHandler((command) => received.push(command));
  assert.equal(bridge.ready(), true);
  assert.deepEqual(received, [
    { type: 'fit-sheet' },
    { type: 'select-piece', code: 'P2' },
  ]);

  bridge.dispatch({ type: 'resize' });
  assert.deepEqual(received[2], { type: 'resize' });
  dispose();
  assert.equal(bridge.ready(), false);
  bridge.dispatch({ type: 'fit-sheet' });
  assert.equal(bridge.ready(), false);
  const nextReceived = [];
  const disposeNext = bridge.registerHandler((command) => nextReceived.push(command));
  assert.deepEqual(nextReceived, [{ type: 'fit-sheet' }]);
  disposeNext();
});
