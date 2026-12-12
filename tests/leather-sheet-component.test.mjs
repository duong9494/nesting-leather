import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { beforeEach } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const configStateToken = class ConfigStateService {};
const configFormToken = class ConfigFormService {};
const sourceMask = { data: new Uint8Array(8).fill(1), width: 4, height: 2 };
const config = {
  sheetWidthMM: 3000,
  sheetHeightMM: 1500,
  widthPX: 12,
  heightPX: 6,
  sheetMask: new Uint8Array(72).fill(1),
  sheetMaskSource: sourceMask,
  GA: { GENERATIONS: 10, POPULATION_SIZE: 20, MUTATION_RATE: 0.1 },
  paddingMM: 1,
};
const configUpdates = [];
const state = {
  config: () => config,
  setConfig(nextConfig) {
    Object.assign(config, nextConfig);
    configUpdates.push(nextConfig);
  },
};
let controlsReady = true;
function resetState() {
  Object.assign(config, {
    sheetWidthMM: 3000,
    sheetHeightMM: 1500,
    widthPX: 12,
    heightPX: 6,
    sheetMask: new Uint8Array(72).fill(1),
    sheetMaskSource: sourceMask,
  });
  configUpdates.length = 0;
  controlsReady = true;
}
beforeEach(resetState);

const services = new Map([
  [configStateToken, state],
  [configFormToken, { ready: () => controlsReady }],
]);
const angularCore = {
  Component: () => (target) => target,
  inject: (token) => {
    assert(services.has(token), `Unexpected injection token: ${token.name}`);
    return services.get(token);
  },
};
const dependencies = {
  '@angular/core': angularCore,
  '../../../store/config-state.service': { ConfigStateService: configStateToken },
  '../../../store/config-form.service': { ConfigFormService: configFormToken },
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
  require: (specifier) => {
    assert(Object.hasOwn(dependencies, specifier), `Unexpected import: ${specifier}`);
    return dependencies[specifier];
  },
});
vm.runInContext(outputText, context, { filename: componentUrl.href });

test('leather panel consumes a mobile-provided boundary and can clear it', () => {
  const component = new context.exports.LeatherSheetComponent();

  assert.equal(component.hasBoundary, true);
  component.clearLeather();

  assert.equal(config.sheetMask, undefined);
  assert.equal(config.sheetMaskSource, undefined);
  assert.equal(config.sheetWidthMM, 3000);
  assert.equal(config.sheetHeightMM, 1500);
  assert.match(component.status, /Mobile leather boundary cleared/);
  assert.equal(configUpdates.length, 1);
});

test('leather panel does not change boundary state before controls are ready', () => {
  const component = new context.exports.LeatherSheetComponent();
  controlsReady = false;

  component.clearLeather();

  assert.equal(config.sheetMask instanceof Uint8Array, true);
  assert.equal(config.sheetMaskSource, sourceMask);
  assert.match(component.status, /finish initializing/);
  assert.equal(configUpdates.length, 0);
});

test('leather panel reports when no mobile boundary is present', () => {
  config.sheetMask = undefined;
  config.sheetMaskSource = undefined;
  const component = new context.exports.LeatherSheetComponent();

  assert.equal(component.hasBoundary, false);
  component.clearLeather();
  assert.match(component.status, /No mobile leather boundary/);
  assert.equal(configUpdates.length, 0);
});
