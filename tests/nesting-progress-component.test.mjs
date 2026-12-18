import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

async function loadNestingProgressComponent() {
  const componentUrl = new URL('../src/app/nesting-progress.component.ts', import.meta.url);
  const source = readFileSync(componentUrl, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      experimentalDecorators: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const context = vm.createContext({ exports: {} });
  context.require = (specifier) => {
    assert.equal(specifier, '@angular/core');
    return {
      Component: () => (target) => target,
      Input: () => () => {},
    };
  };
  vm.runInContext(outputText, context, { filename: componentUrl.href });
  return context.exports.NestingProgressComponent;
}

test('progress component summarizes single, evenly spaced, and irregular angles', async () => {
  const NestingProgressComponent = await loadNestingProgressComponent();
  const component = new NestingProgressComponent();
  component.progress = { rotationAngles: [45] };
  assert.deepEqual(JSON.parse(JSON.stringify(component.rotationSummary)), {
    type: 'single',
    angle: 45,
  });

  component.progress = { rotationAngles: [0, 5, 10, 15] };
  assert.deepEqual(JSON.parse(JSON.stringify(component.rotationSummary)), {
    type: 'range',
    first: 0,
    last: 15,
    step: 5,
  });

  component.progress = { rotationAngles: [0, 5, 17] };
  assert.deepEqual(JSON.parse(JSON.stringify(component.rotationSummary)), {
    type: 'count',
    count: 3,
  });

  component.progress = { rotationAngles: [] };
  assert.equal(component.rotationSummary, null);
});
