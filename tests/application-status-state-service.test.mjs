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

test('status signals start with the expected initial messages', async () => {
  const service = await loadApplicationStatusService();

  assert.equal(service.nestingMessage(), 'Ready. Load a DXF file to get started.');
});

test('nesting message setter updates only the nesting status', async () => {
  const service = await loadApplicationStatusService();

  service.setNestingMessage('Layout complete.');

  assert.equal(service.nestingMessage(), 'Layout complete.');
});
