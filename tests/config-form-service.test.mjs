import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

async function createConfigFormService() {
  const serviceUrl = new URL('../src/store/config-form.service.ts', import.meta.url);
  const configUrl = new URL('../src/store/config-defaults.ts', import.meta.url);
  const maskUrl = new URL('../src/modules/sheet-mask.ts', import.meta.url);
  const maskGeometryUrl = new URL('../src/modules/sheet-mask-geometry.ts', import.meta.url);
  const serviceSource = readFileSync(serviceUrl, 'utf8');
  const configSource = readFileSync(configUrl, 'utf8');
  const maskSource = readFileSync(maskUrl, 'utf8');
  const maskGeometrySource = readFileSync(maskGeometryUrl, 'utf8');
  const { outputText: configOutput } = ts.transpileModule(configSource, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const { outputText } = ts.transpileModule(serviceSource, {
    compilerOptions: {
      experimentalDecorators: true,
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const { outputText: maskOutput } = ts.transpileModule(maskSource, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const { outputText: maskGeometryOutput } = ts.transpileModule(maskGeometrySource, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const injected = new Map();
  const context = vm.createContext({});
  const core = new vm.SyntheticModule(
    ['Injectable', 'inject'],
    function initializeAngularCore() {
      this.setExport('Injectable', () => (target) => target);
      this.setExport('inject', (token) => injected.get(token));
    },
    { context, identifier: 'mock:@angular/core' }
  );
  const config = new vm.SourceTextModule(configOutput, {
    context,
    identifier: configUrl.href,
  });
  const maskModule = new vm.SourceTextModule(maskOutput, {
    context,
    identifier: maskUrl.href,
  });
  const maskGeometryModule = new vm.SourceTextModule(maskGeometryOutput, {
    context,
    identifier: maskGeometryUrl.href,
  });
  const configStateToken = class ConfigStateService {};
  const bridgeToken = class ConfigFormCommandsBridgeService {};
  const configStateModule = new vm.SyntheticModule(
    ['ConfigStateService'],
    function initializeConfigState() {
      this.setExport('ConfigStateService', configStateToken);
    },
    { context, identifier: 'mock:config-state' }
  );
  const bridgeModule = new vm.SyntheticModule(
    ['ConfigFormCommandsBridgeService'],
    function initializeConfigBridge() {
      this.setExport('ConfigFormCommandsBridgeService', bridgeToken);
    },
    { context, identifier: 'mock:config-form-bridge' }
  );
  const serviceModule = new vm.SourceTextModule(outputText, {
    context,
    identifier: serviceUrl.href,
  });
  const configState = {
    value: null,
    config() {
      return this.value;
    },
    setConfig(value) {
      this.value = value;
    },
  };
  const dispatches = [];
  const bridge = {
    ready: () => true,
    dispatch: (...args) => dispatches.push(args),
  };
  injected.set(configStateToken, configState);
  injected.set(bridgeToken, bridge);

  await serviceModule.link((specifier) => ({
    '@angular/core': core,
    './config-defaults': config,
    './config-state.service': configStateModule,
    '../modules/sheet-mask': maskModule,
    './sheet-mask-geometry': maskGeometryModule,
    './config-form-commands-bridge.service': bridgeModule,
  })[specifier]);
  await serviceModule.evaluate();
  return {
    Service: serviceModule.namespace.ConfigFormService,
    buildInitialConfig: config.namespace.buildInitialConfig,
    configState,
    dispatches,
    bridge,
  };
}

test('ConfigFormService resizes a mobile-provided hide mask when sheet dimensions change', async () => {
  const harness = await createConfigFormService();
  const config = harness.buildInitialConfig();
  const source = { data: new Uint8Array([1, 0, 1, 1]), width: 2, height: 2 };
  harness.configState.setConfig({ ...config, sheetMaskSource: source });
  const service = new harness.Service();

  service.update('sheetWidth', {
    width: 2,
    height: 1,
    generations: config.GA.GENERATIONS,
    population: config.GA.POPULATION_SIZE,
    mutation: config.GA.MUTATION_RATE,
    padding: config.paddingMM,
  });

  const nextConfig = harness.configState.config();
  assert.equal(nextConfig.sheetMaskSource, source);
  assert.equal(nextConfig.sheetMask.length, nextConfig.widthPX * nextConfig.heightPX);
  assert(nextConfig.sheetMask.some((pixel) => pixel === 1));
});

for (const [name, field, values, verify] of [
  [
    'sheet dimensions rebuild the canvas config and preserve existing settings',
    'sheetWidth',
    { width: 2, height: 6, generations: 20, population: 48, mutation: 0.4, padding: 5 },
    (config) => {
      assert.equal(config.sheetWidthMM, 1500);
      assert.equal(config.sheetHeightMM, 3000);
      assert.equal(config.GA.GENERATIONS, 20);
      assert.equal(config.GA.POPULATION_SIZE, 48);
      assert.equal(config.GA.MUTATION_RATE, 0.4);
      assert.equal(config.GA.ELITISM_COUNT, 2);
      assert.equal(config.paddingMM, 5);
    },
  ],
  [
    'genetic settings update only GA fields and clamp invalid values',
    'generations',
    { width: 1.47, height: 6, generations: 0, population: 300, mutation: -0.5, padding: 3 },
    (config) => {
      assert.equal(config.GA.GENERATIONS, 1);
      assert.equal(config.GA.POPULATION_SIZE, 300);
      assert.equal(config.GA.MUTATION_RATE, 0);
      assert.equal(config.sheetWidthMM, 1500);
      assert.equal(config.sheetHeightMM, 3000);
    },
  ],
  [
    'part spacing recalculates the pixel padding',
    'padding',
    { width: 1.47, height: 6, generations: 16, population: 64, mutation: 0.35, padding: 4.1 },
    (config) => {
      assert.equal(config.paddingMM, 4.1);
      assert.equal(config.paddingPX, Math.ceil(4.1 * config.CURRENT_SCALE));
      assert.equal(config.sheetWidthMM, 1500);
    },
  ],
  [
    'rotation mode updates the config used by the next engine run',
    'rotationMode',
    {
      width: 1.5,
      height: 3,
      generations: 10,
      population: 16,
      mutation: 0.35,
      padding: 3,
      rotationMode: 'quarter-turn',
    },
    (config) => {
      assert.equal(config.GA.ROTATION_MODE, 'quarter-turn');
      assert.equal(config.GA.ROTATION_STEP_DEGREES, 5);
    },
  ],
]) {
  test(`ConfigFormService ${name}`, async () => {
    const harness = await createConfigFormService();
    harness.configState.setConfig(harness.buildInitialConfig());
    const service = new harness.Service();

    service.update(field, values);

    verify(harness.configState.config());
    assert.deepEqual(harness.dispatches, [[field, values]]);
  });
}
