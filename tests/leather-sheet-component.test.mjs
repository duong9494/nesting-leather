import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const configStateToken = class ConfigStateService {};
const configFormToken = class ConfigFormService {};
const sourceMask = { data: new Uint8Array(8).fill(1), width: 4, height: 2 };
const config = {
  sheetWidthMM: 3000,
  sheetHeightMM: 1500,
  GA: { GENERATIONS: 10, POPULATION_SIZE: 20, MUTATION_RATE: 0.1 },
  paddingMM: 1,
};
const configUpdates = [];
const state = {
  config: () => config,
  setConfig(nextConfig) {
    Object.assign(config, nextConfig);
  },
};
const services = new Map([
  [configStateToken, state],
  [configFormToken, {
    ready: () => true,
    update: (...args) => configUpdates.push(args),
  }],
]);
const angularCore = {
  Component: () => (target) => target,
  effect: (callback) => callback(),
  inject: (token) => {
    assert(services.has(token), `Unexpected injection token: ${token.name}`);
    return services.get(token);
  },
};

class InputElement {
  constructor(file) {
    this.type = 'file';
    this.files = [file];
    this.value = 'photo.png';
  }
}

class MaskWorker {
  static instances = [];

  onmessage = null;
  onerror = null;
  request = null;
  transfer = null;
  terminated = false;

  constructor() {
    MaskWorker.instances.push(this);
  }

  postMessage(request, transfer) {
    this.request = request;
    this.transfer = transfer;
  }

  terminate() {
    this.terminated = true;
  }

  respond(data) {
    this.onmessage?.({ data });
  }
}

const dependencies = {
  '@angular/core': angularCore,
  '../../../store/config-state.service': { ConfigStateService: configStateToken },
  '../../../store/config-form.service': { ConfigFormService: configFormToken },
  '../../../workers/factories.worker': {
    createLeatherMaskWorker: () => new MaskWorker(),
  },
  '../../shared/components/sidebar-section-title/sidebar-section-title.component': {
    SidebarSectionTitleComponent: class {},
  },
};
const componentUrl = new URL(
  '../src/app/nesting-sidebar/leather-sheet/leather-sheet.component.ts',
  import.meta.url
);
const { outputText } = ts.transpileModule(readFileSync(componentUrl, 'utf8'), {
  compilerOptions: {
    experimentalDecorators: true,
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
});
const context = vm.createContext({
  exports: {},
  HTMLInputElement: InputElement,
  URL: {
    createObjectURL: () => 'blob:leather-photo',
    revokeObjectURL: () => {},
  },
  createImageBitmap: async () => ({ width: 2, height: 2, close() {} }),
  document: {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({
        fillRect() {},
        drawImage() {},
        getImageData: () => ({
          width: 2,
          height: 2,
          data: new Uint8ClampedArray(16),
        }),
        createImageData: (width, height) => ({
          data: new Uint8ClampedArray(width * height * 4),
        }),
        putImageData() {},
      }),
      toDataURL: () => 'data:image/png;base64,mask',
    }),
  },
  require: (specifier) => {
    assert(Object.hasOwn(dependencies, specifier), `Unexpected import: ${specifier}`);
    return dependencies[specifier];
  },
});
vm.runInContext(outputText, context, { filename: componentUrl.href });

test('upload detects the hide shape in a worker and applies its mask result', async () => {
  const component = new context.exports.LeatherSheetComponent();
  const input = new InputElement({
    type: 'image/png',
    size: 10,
  });

  await component.onFileSelected({ currentTarget: input });

  assert.equal(MaskWorker.instances.length, 1);
  const worker = MaskWorker.instances[0];
  assert.equal(worker.request.maxBackgroundDeltaE, 18);
  assert.equal(worker.request.pixels.length, 16);
  assert.equal(worker.transfer[0], worker.request.pixels.buffer);
  assert.equal(component.status, 'Analyzing leather boundary...');
  worker.respond({ requestId: worker.request.requestId, source: sourceMask });

  assert.equal(worker.terminated, true);
  assert.equal(config.sheetMaskSource, sourceMask);
  assert.equal(component.boundingBoxRatio, 2);
  assert.equal(component.suggestedLengthM, 1.5);
  assert.deepEqual(JSON.parse(JSON.stringify(configUpdates[0])), ['sheetWidth', {
    width: 3,
    height: 1.5,
    generations: 10,
    population: 20,
    mutation: 0.1,
    padding: 1,
  }]);
  assert.equal(component.maskApplied, true);
  assert.match(component.status, /Leather shape calculated/);
  component.lengthM = 1;
  component.applyRatioSuggestion();
  assert.equal(component.lengthM, 1.5);
  assert.deepEqual(JSON.parse(JSON.stringify(configUpdates[1])), ['sheetWidth', {
    width: 3,
    height: 1.5,
    generations: 10,
    population: 20,
    mutation: 0.1,
    padding: 1,
  }]);
  component.ngOnDestroy();
});

test('destroying the leather component ignores late mask worker results', async () => {
  const component = new context.exports.LeatherSheetComponent();
  const input = new InputElement({
    type: 'image/png',
    size: 10,
  });
  const updateCount = configUpdates.length;

  await component.onFileSelected({ currentTarget: input });
  const worker = MaskWorker.instances.at(-1);
  component.ngOnDestroy();
  worker.respond({ requestId: worker.request.requestId, source: sourceMask });

  assert.equal(worker.terminated, true);
  assert.equal(configUpdates.length, updateCount);
  assert.equal(component.maskPreview, '');
});
