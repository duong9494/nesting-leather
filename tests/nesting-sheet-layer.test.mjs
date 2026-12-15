import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as THREE from 'three';
import ts from 'typescript';

const moduleUrl = new URL('../src/ui-nesting-3d/nesting-sheet-layer.ts', import.meta.url);
const sheetMaskUrl = new URL('../src/modules/sheet-mask.ts', import.meta.url);
const sheetMaskGeometryUrl = new URL('../src/modules/sheet-mask-geometry.ts', import.meta.url);
function compileCommonJs(url) {
  const { outputText } = ts.transpileModule(readFileSync(url, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const exports = {};
  const module = { exports };
  vm.runInContext(outputText, vm.createContext({ exports, module }), { filename: url.href });
  return module.exports;
}
const { outputText: sheetMaskOutput } = ts.transpileModule(readFileSync(sheetMaskUrl, 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
});
const sheetMaskExports = {};
vm.runInContext(sheetMaskOutput, vm.createContext({
  exports: sheetMaskExports,
  module: { exports: sheetMaskExports },
  require: (specifier) => ({
    './sheet-mask-geometry': compileCommonJs(sheetMaskGeometryUrl),
  })[specifier],
}), { filename: sheetMaskUrl.href });
const disposedGroups = [];
const { outputText } = ts.transpileModule(readFileSync(moduleUrl, 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
});
const moduleExports = {};
const runtime = vm.createContext({
  exports: moduleExports,
  module: { exports: moduleExports },
  require: (specifier) => {
    if (specifier === 'three') return THREE;
    if (specifier === '../utils/three-render-utils') {
      return {
        disposeObjectTreesAfterGpuWork: (objects, renderer) => disposedGroups.push([objects, renderer]),
        retainReusableMaterial: (material) => material,
      };
    }
    if (specifier === '../modules/sheet-mask') return sheetMaskExports;
    throw new Error(`Unexpected nesting sheet layer import: ${specifier}`);
  },
});
vm.runInContext(outputText, runtime, { filename: moduleUrl.href });

test('sheet layer rebuilds sheet geometry and returns camera alignment', () => {
  const scene = new THREE.Scene();
  const renderer = {};
  const layer = new moduleExports.NestingSheetLayer(scene, renderer);

  const alignment = layer.update(100, 50, 3, 20);
  assert.deepEqual(JSON.parse(JSON.stringify(alignment)), {
    centerX: 120,
    centerOffset: 120,
  });
  assert.equal(layer.group.children.length, 3);
  assert.deepEqual(layer.group.children.map((sheet) => sheet.position.x), [0, 120, 240]);
  assert.equal(layer.group.children[0].children.length, 2);
  for (const sheet of layer.group.children.slice(1)) {
    assert.equal(sheet.children[0].geometry, layer.group.children[0].children[0].geometry);
    assert.equal(sheet.children[1].geometry, layer.group.children[0].children[1].geometry);
  }

  const sheets = [...layer.group.children];
  assert.equal(layer.update(100, 50, 3, 20), null);
  assert.deepEqual(layer.group.children, sheets);

  const nextAlignment = layer.update(200, 80, 1, 10);
  assert.deepEqual(JSON.parse(JSON.stringify(nextAlignment)), {
    centerX: 0,
    centerOffset: -120,
  });
  assert.equal(layer.group.children.length, 1);
  assert.equal(disposedGroups.length, 3);
  assert(disposedGroups.every(([objects, disposedRenderer]) =>
    objects.length === 1 && disposedRenderer === renderer
  ));

  layer.dispose();
  assert.equal(scene.children.includes(layer.group), false);
  assert.equal(disposedGroups.length, 4);
});

test('sheet layer renders the supplied mask and its true outer contour', () => {
  const scene = new THREE.Scene();
  const renderer = {};
  const layer = new moduleExports.NestingSheetLayer(scene, renderer);
  const mask = new Uint8Array([
    0, 1, 1,
    1, 1, 0,
  ]);

  layer.update(3, 2, 3, 0, mask);

  const sheet = layer.group.children[0];
  assert.equal(sheet.children.length, 2);
  const material = sheet.children[0].material;
  assert(material.map instanceof THREE.DataTexture);
  assert.equal(material.transparent, true);
  assert(layer.group.children.every((group) => group.children[0].material === material));
  const outline = sheet.children[1];
  assert(outline instanceof THREE.LineSegments);
  assert.equal(outline.material.color.getHexString(), '16a34a');
  const positions = outline.geometry.attributes.position;
  assert(positions.count > 0);
  assert.equal(positions.count % 2, 0);
  for (let index = 0; index < positions.count; index += 1) {
    assert(positions.getX(index) >= -1.5 && positions.getX(index) <= 1.5);
    assert(positions.getY(index) >= -1 && positions.getY(index) <= 1);
    assert(Math.abs(positions.getZ(index) - 0.2) < 1e-6);
  }
  const pixels = material.map.image.data;
  assert.equal(pixels[3], 255);
  assert.equal(pixels[11], 0);
  assert.equal(pixels[15], 0);
  assert.equal(pixels[19], 255);
  assert.equal(layer.update(3, 2, 3, 0, mask), null);
});

test('sheet layer visibly shades the same edge-clearance band used for leather nesting', () => {
  const scene = new THREE.Scene();
  const layer = new moduleExports.NestingSheetLayer(scene, {});
  const width = 10;
  const height = 10;
  const mask = new Uint8Array(width * height).fill(1);

  layer.update(width, height, 1, 0, mask, 2);

  const pixels = layer.group.children[0].children[0].material.map.image.data;
  const pixelAt = (x, y) => Array.from(
    pixels.slice(((height - 1 - y) * width + x) * 4, ((height - 1 - y) * width + x) * 4 + 3)
  );
  assert.deepEqual(pixelAt(1, 5), [240, 215, 175]);
  assert.deepEqual(pixelAt(5, 5), [255, 255, 255]);
});
