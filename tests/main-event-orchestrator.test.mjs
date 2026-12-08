import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

async function createHarness() {
  const moduleUrl = new URL('../src/modules/main-event-orchestrator.ts', import.meta.url);
  let cancelCount = 0;
  const uploadCalls = [];
  const importedPieces = [];
  const nestingWorkflowCalls = [];
  const imports = {
    './cad-upload-handler': {
      createCadUploadHandler: () => {
        const handleUpload = async (file, callbacks) => {
          uploadCalls.push(file);
          importedPieces.push(callbacks.onImport([{ code: 'piece-1' }]));
          callbacks.setStatusText('Imported.');
        };
        handleUpload.cancelPending = () => { cancelCount += 1; };
        return handleUpload;
      },
    },
  };
  const { outputText } = ts.transpileModule(readFileSync(moduleUrl, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const module = { exports: {} };
  const context = vm.createContext({
    exports: module.exports,
    module,
    require: (specifier) => {
      assert(Object.hasOwn(imports, specifier), `Unexpected orchestrator import: ${specifier}`);
      return imports[specifier];
    },
  });
  vm.runInContext(outputText, context, { filename: moduleUrl.href });

  const handlers = {};
  const bridge = (name) => ({
    registerHandler: (handler) => {
      handlers[name] = handler;
      return () => { handlers[name] = null; };
    },
  });
  const statuses = [];
  let configureCount = 0;
  const dispose = module.exports.setupApplicationEvents({
    cadUploadCommandsBridge: bridge('cad'),
    partLibraryState: {
      setImportedPieces: (pieces) => ({ uniqueMaterials: ['Leather'], totalQuantity: pieces.length }),
    },
    nestingCommandsBridge: bridge('nesting'),
    components: {
      statusState: { setNestingMessage: (message) => statuses.push(message) },
    },
    helpers: {
      configureCamera: () => { configureCount += 1; },
      startNestingWorkflow: (...args) => nestingWorkflowCalls.push(args),
      stopWorker() {},
      exportNesting() {},
    },
  });

  return {
    cancelCount: () => cancelCount,
    configureCount: () => configureCount,
    dispose,
    handlers,
    importedPieces,
    nestingWorkflowCalls,
    statuses,
    uploadCalls,
  };
}

test('CAD upload imports parts and updates nesting status', async () => {
  const harness = await createHarness();
  const file = { name: 'patterns.dxf' };

  harness.handlers.cad(file);
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(harness.uploadCalls, [file]);
  assert.equal(harness.importedPieces[0].uniqueMaterials[0], 'Leather');
  assert.equal(harness.statuses.at(-1), 'Imported.');
  assert.equal(harness.configureCount(), 1);
});

test('nesting commands dispatch preview, optimize, stop, and export actions', async () => {
  const harness = await createHarness();

  for (const command of ['estimate', 'optimize', 'stop', 'export']) {
    harness.handlers.nesting(command);
  }

  assert.deepEqual(harness.nestingWorkflowCalls, [['estimate'], []]);
  harness.dispose();
  assert.equal(harness.handlers.cad, null);
  assert.equal(harness.handlers.nesting, null);
  assert.equal(harness.cancelCount(), 1);
});
