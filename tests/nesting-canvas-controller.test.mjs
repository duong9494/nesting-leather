import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

async function createHarness({
  stateOverrides = {},
  existingChildren = [],
  canReuse = true,
} = {}) {
  const context = vm.createContext({});
  const moduleUrl = new URL('../src/modules/nesting-canvas-controller.ts', import.meta.url);
  const calls = [];
  const imports = {
    '../utils/nesting-render-utils': {
      canReusePartRender: (...args) => {
        calls.push(['can-reuse', args[0]]);
        return canReuse;
      },
      createDimensionMaterial: () => ({}),
      drawPart: (part, config, target, reusablePartGroup) => {
        calls.push(['draw-part', part, reusablePartGroup]);
        const group = reusablePartGroup || {
          userData: { part, renderInputs: {} },
          position: { set() {} },
        };
        group.userData.part = part;
        if (!target.children.includes(group)) target.add(group);
      },
      setDxfPreviewVisibility: (_group, visible) => calls.push(['preview-visible', visible]),
      setDxfPreviewTextVisibility: (_group, visible) => calls.push(['preview-text-visible', visible]),
    },
    '../utils/three-render-utils': {
      disposeObjectTreesAfterGpuWork: (objects) => calls.push(['dispose', objects]),
      setRendererInteractionActive: (_renderer, active) => calls.push(['interaction', active]),
    },
    '../utils/canvas-render-helper': {
      clearGroup: (group) => {
        calls.push(['clear-group', group]);
        group.children.length = 0;
      },
      renderSelection: (_state, _group, _createMaterial) => calls.push(['selection']),
    },
    './sheet-mask': {
      resizeSheetMask: (source, width, height) => {
        calls.push(['resize-mask', source, width, height]);
        return new Uint8Array(width * height).fill(source.data[0]);
      },
    },
  };
  const { outputText } = ts.transpileModule(readFileSync(moduleUrl, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const moduleExports = {};
  const module = { exports: moduleExports };
  const runtime = vm.createContext({
    exports: moduleExports,
    module,
    require: (specifier) => {
      const exports = imports[specifier];
      assert(exports, `Unexpected canvas controller import: ${specifier}`);
      return exports;
    },
  });
  vm.runInContext(outputText, runtime, { filename: moduleUrl.href });

  const makeGroup = (part = null) => ({
    userData: { part, renderInputs: {} },
    position: { set() {} },
  });
  const sceneContent = {
    children: [...existingChildren],
    remove(child) {
      const index = this.children.indexOf(child);
      if (index >= 0) this.children.splice(index, 1);
    },
    add(child) { this.children.push(child); },
  };
  const selectionContent = { children: [makeGroup()] };
  const nestingCanvas = {
    renderer: {},
    content: sceneContent,
    camera: {
      position: { set: (...args) => calls.push(['camera-position', ...args]) },
      updateProjectionMatrix: () => calls.push(['camera-projection']),
    },
    controls: {
      target: { set: (...args) => calls.push(['camera-target', ...args]) },
      update: () => calls.push(['controls-update']),
    },
    render: () => calls.push(['render']),
    resize: () => calls.push(['resize']),
    renderInCurrentFrame: () => calls.push(['render-frame']),
    setSheetSize: (size) => calls.push(['sheet-size', size]),
    focusObject: (object) => {
      calls.push(['focus-object', object]);
      return true;
    },
  };
  const state = {
    config: {
      widthPX: 100,
      heightPX: 60,
      sheetWidthMM: 50,
      sheetHeightMM: 30,
      CURRENT_SCALE: 2,
      paddingPX: 2,
    },
    placedParts: [],
    pieces: [],
    includedPieceCodes: [],
    selectedMaterial: 'Cotton',
    selectedPieceCode: null,
    worker: null,
    ...stateOverrides,
  };
  const selectionCodes = [];
  const Controller = module.exports.NestingCanvasController;
  const controller = new Controller({
    state,
    setSelectedPieceCode: (code) => selectionCodes.push(code),
    isNestingComplete: () => true,
    nestingCanvas,
    selectionContent,
  });

  return {
    calls,
    controller,
    nestingCanvas,
    sceneContent,
    selectionCodes,
    selectionContent,
    state,
    makeGroup,
  };
}

test('render reuses compatible part meshes and draws DXF previews', async () => {
  const reusableGroup = {
    userData: { part: { uid: 'part-1' }, renderInputs: {} },
    position: { set() {} },
  };
  const part = {
    uid: 'part-1',
    code: 'P1',
    rawVertices: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }],
    x: 20,
    y: 15,
    sheetIndex: 1,
  };
  const harness = await createHarness({
    existingChildren: [reusableGroup],
    stateOverrides: { placedParts: [part] },
  });

  harness.controller.renderScene();

  assert.equal(harness.sceneContent.children[0], reusableGroup);
  const disposedGroups = harness.calls
    .filter(([name]) => name === 'dispose')
    .flatMap(([, groups]) => groups);
  assert.equal(disposedGroups.includes(reusableGroup), false);
  assert.equal(harness.calls.some(([name, renderedPart, group]) =>
    name === 'draw-part' && renderedPart === part && group === reusableGroup
  ), true);
  assert.deepEqual(JSON.parse(JSON.stringify(harness.calls.find(([name]) => name === 'sheet-size')[1])), {
    widthPX: 100,
    heightPX: 60,
    widthMM: 50,
    heightMM: 30,
    scale: 2,
    sheetCount: 2,
  });
  assert.equal(harness.calls.some(([name, visible]) => name === 'preview-visible' && visible), true);
  assert.equal(harness.calls.some(([name]) => name === 'render'), true);
});

test('render derives a display mask from a high-resolution source', async () => {
  const sheetMaskSource = {
    data: new Uint8Array([1, 0, 1, 0]),
    width: 2,
    height: 2,
  };
  const harness = await createHarness({
    stateOverrides: {
      config: {
        widthPX: 100,
        heightPX: 60,
        sheetWidthMM: 50,
        sheetHeightMM: 30,
        CURRENT_SCALE: 2,
        paddingPX: 2,
        sheetMaskSource,
      },
    },
  });

  harness.controller.renderScene();

  const resized = harness.calls.find(([name]) => name === 'resize-mask');
  assert.equal(resized[1], sheetMaskSource);
  assert.equal(resized[2], 100);
  assert.equal(resized[3], 60);
  const sheetSize = harness.calls.find(([name]) => name === 'sheet-size')[1];
  assert.equal(sheetSize.sheetMask.length, 100 * 60);
});

test('render disposes incompatible and obsolete mesh groups and recreates the current part', async () => {
  const currentPartGroup = {
    userData: { part: { uid: 'part-1' }, renderInputs: {} },
    position: { set() {} },
  };
  const obsoletePartGroup = {
    userData: { part: { uid: 'obsolete' }, renderInputs: {} },
    position: { set() {} },
  };
  const nonPartGroup = { userData: {}, position: { set() {} } };
  const part = {
    uid: 'part-1',
    rawVertices: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }],
  };
  const harness = await createHarness({
    canReuse: false,
    existingChildren: [currentPartGroup, obsoletePartGroup, nonPartGroup],
    stateOverrides: { placedParts: [part] },
  });

  harness.controller.renderScene();

  const disposedGroups = harness.calls
    .filter(([name]) => name === 'dispose')
    .flatMap(([, groups]) => groups);
  assert.equal(disposedGroups.includes(currentPartGroup), true);
  assert.equal(disposedGroups.includes(obsoletePartGroup), true);
  assert.equal(disposedGroups.includes(nonPartGroup), true);
  assert.equal(
    harness.calls.some(([name, renderedPart, reusable]) =>
      name === 'draw-part' && renderedPart === part && reusable === null
    ),
    true
  );
  assert.equal(harness.sceneContent.children.includes(currentPartGroup), false);
});

test('invalid sheet dimensions clear transient groups and skip geometry rendering', async () => {
  const reusableGroup = {
    userData: { part: { uid: 'part-1' }, renderInputs: {} },
    position: { set() {} },
  };
  const harness = await createHarness({
    existingChildren: [reusableGroup],
    stateOverrides: {
      config: {
        widthPX: 0,
        heightPX: 60,
        sheetWidthMM: 50,
        sheetHeightMM: 30,
        CURRENT_SCALE: 2,
        paddingPX: 2,
      },
    },
  });

  harness.controller.renderScene();

  assert.equal(harness.calls.some(([name]) => name === 'sheet-size'), false);
  assert.equal(harness.calls.some(([name]) => name === 'draw-part'), false);
  assert.equal(harness.calls.some(([name, groups]) =>
    name === 'dispose' && groups.includes(reusableGroup)
  ), true);
  assert.equal(harness.calls.some(([name]) => name === 'render'), true);
  assert.equal(harness.selectionContent.children.length, 0);
});

test('hiding DXF previews and focusing pieces update only their intended UI targets', async () => {
  const part = {
    code: 'P2',
    rawVertices: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }],
  };
  const partGroup = { userData: { part }, position: { set() {} } };
  const harness = await createHarness({
    existingChildren: [partGroup],
    stateOverrides: { placedParts: [part] },
  });

  harness.controller.updateDxfPreviewVisibility();
  harness.controller.focusPiece('P2');
  assert.equal(harness.calls.some(([name, visible]) =>
    name === 'preview-visible' && visible === true
  ), true);
  assert.deepEqual(harness.selectionCodes, ['P2']);
  assert.equal(harness.calls.some(([name, focused]) =>
    name === 'focus-object' && focused === partGroup
  ), true);
  assert.equal(harness.calls.some(([name]) => name === 'resize'), false);
});
