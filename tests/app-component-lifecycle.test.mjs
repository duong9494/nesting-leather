import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

async function createHarness() {
  const componentUrl = new URL('../src/app/app.component.ts', import.meta.url);
  const source = readFileSync(componentUrl, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      experimentalDecorators: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const runtimeService = {
    starts: [],
    disposals: 0,
    start(canvasReady) {
      this.starts.push(canvasReady);
    },
    dispose() {
      this.disposals += 1;
    },
  };
  class ApplicationRuntimeService {}
  const imports = {
    '@angular/core': {
      Component: () => (target) => target,
      ViewChild: () => () => {},
      inject: (token) => {
        assert.equal(token, ApplicationRuntimeService);
        return runtimeService;
      },
    },
    './application-runtime.service': { ApplicationRuntimeService },
    './canvas-fit-control.component': { CanvasFitControlComponent: class {} },
    './canvas-fullscreen-control.component': { CanvasFullscreenControlComponent: class {} },
    './nesting-canvas.component': { NestingCanvasComponent: class {} },
    './nesting-sidebar/nesting-sidebar.component': { NestingSidebarComponent: class {} },
    './system-status.component': { SystemStatusComponent: class {} },
  };
  const context = vm.createContext({
    exports: {},
    require: (specifier) => {
      assert(Object.hasOwn(imports, specifier), `Unexpected import: ${specifier}`);
      return imports[specifier];
    },
  });
  vm.runInContext(outputText, context, { filename: componentUrl.href });

  const canvas = {
    ready: Promise.resolve({ id: 'canvas' }),
    hostElement: { id: 'canvas-host' },
  };
  const targets = [];
  const component = new context.exports.AppComponent();
  component.nestingCanvasComponent = canvas;
  component.canvasFullscreenControl = { setTargets: (...args) => targets.push(args) };

  return { canvas, component, runtimeService, targets };
}

test('delegates startup and disposes with the Angular component lifecycle', async () => {
  const harness = await createHarness();

  harness.component.ngAfterViewInit();
  assert.deepEqual(harness.runtimeService.starts, [harness.canvas.ready]);
  assert.deepEqual(harness.targets, [[harness.canvas.hostElement]]);

  harness.component.disposeApplication();
  harness.component.ngOnDestroy();
  assert.equal(harness.runtimeService.disposals, 2);
});
