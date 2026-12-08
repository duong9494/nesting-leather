import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as THREE from 'three';
import ts from 'typescript';

const moduleUrl = new URL('../src/utils/canvas-render-helper.ts', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(moduleUrl, 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
});
const geometryCalls = [];
const disposedObjects = [];
const retainedMaterials = new Set();
const imports = {
  three: THREE,
  './nesting-render-utils': {
    getCachedGeometry: (key, createGeometry, renderer) => {
      geometryCalls.push([key, renderer]);
      return createGeometry();
    },
  },
  './three-render-utils': {
    disposeObjectTreesAfterGpuWork: (objects, renderer) => {
      disposedObjects.push([objects, renderer]);
    },
    retainReusableMaterial: (material) => {
      retainedMaterials.add(material);
      return material;
    },
  },
};
const moduleExports = {};
const runtime = vm.createContext({
  exports: moduleExports,
  module: { exports: moduleExports },
  require: (specifier) => {
    assert(Object.hasOwn(imports, specifier), `Unexpected canvas helper import: ${specifier}`);
    return imports[specifier];
  },
});
vm.runInContext(outputText, runtime, { filename: moduleUrl.href });

test('renderSelection creates a highlighted selected-part group with dimensions', () => {
  const renderer = {};
  const selection = new THREE.Group();
  const existing = new THREE.Group();
  selection.add(existing);
  const vertices = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }];
  const state = {
    config: { CURRENT_SCALE: 2, paddingPX: 2, widthPX: 100, heightPX: 60 },
    selectedPieceCode: 'P1',
    placedParts: [{
      handle: 'P1',
      rawVertices: vertices,
      x: 20,
      y: 15,
    }],
  };
  let dimensionSource;
  const dimensionMaterial = new THREE.SpriteMaterial();

  moduleExports.renderSelection(state, selection, (part, scale) => {
    dimensionSource = part;
    assert.equal(scale, 2);
    return { material: dimensionMaterial, aspect: 2 };
  }, renderer);

  assert.equal(disposedObjects.at(-1)[0][0], existing);
  assert.equal(selection.children.length, 1);
  assert.equal(selection.children[0].children.length, 3);
  assert.equal(dimensionSource.rawVertices, vertices);
  assert(geometryCalls.some(([key, usedRenderer]) =>
    key.startsWith('selection-fill:') && usedRenderer === renderer
  ));
});

test('clearGroup removes children and schedules their GPU resources for disposal', () => {
  const renderer = {};
  const group = new THREE.Group();
  const child = new THREE.Group();
  group.add(child);

  moduleExports.clearGroup(group, renderer);

  assert.equal(group.children.length, 0);
  assert.equal(disposedObjects.at(-1)[0][0], child);
  assert.equal(disposedObjects.at(-1)[1], renderer);
});

test('selection instances share reusable highlight material across render passes', () => {
  const renderer = {};
  const selection = new THREE.Group();
  const vertices = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }];
  const state = {
    config: { CURRENT_SCALE: 2, paddingPX: 2, widthPX: 100, heightPX: 60 },
    selectedPieceCode: 'P1',
    placedParts: [
      { handle: 'P1', rawVertices: vertices, x: 20, y: 15 },
      { handle: 'P1', rawVertices: vertices, x: 40, y: 25 },
    ],
  };
  const createDimensions = () => ({ material: new THREE.SpriteMaterial(), aspect: 1 });

  moduleExports.renderSelection(state, selection, createDimensions, renderer);
  const fillMaterial = selection.children[0].children[0].material;
  const secondFillMaterial = selection.children[1].children[0].material;
  assert.equal(fillMaterial, secondFillMaterial);
  assert(retainedMaterials.has(fillMaterial));

  moduleExports.clearGroup(selection, renderer);
  moduleExports.renderSelection(state, selection, createDimensions, renderer);
  assert.equal(selection.children[0].children[0].material, fillMaterial);
});
