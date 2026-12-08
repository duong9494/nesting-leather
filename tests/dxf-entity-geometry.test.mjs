import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as THREE from 'three';
import { NURBSCurve } from 'three/addons/curves/NURBSCurve.js';
import ts from 'typescript';

const moduleUrl = new URL('../src/utils/dxf-entity-geometry.ts', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(moduleUrl, 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
});
const imports = {
  three: THREE,
  'three/addons/curves/NURBSCurve.js': { NURBSCurve },
};
const moduleExports = {};
const runtime = vm.createContext({
  exports: moduleExports,
  module: { exports: moduleExports },
  require: (specifier) => {
    assert(Object.hasOwn(imports, specifier), `Unexpected DXF geometry import: ${specifier}`);
    return imports[specifier];
  },
});
vm.runInContext(outputText, runtime, { filename: moduleUrl.href });

test('preserves line vertices and falls back to supplied preview points', () => {
  const vertices = [{ x: 0, y: 1 }, { x: 4, y: 5 }];
  const line = moduleExports.getDxfEntityGeometry({
    nativeEntity: { type: 'LINE', vertices },
  });
  assert.equal(line.points, vertices);
  assert.equal(line.closed, false);

  const fallbackPoints = [{ x: 2, y: 3 }];
  const fallback = moduleExports.getDxfEntityGeometry({
    points: fallbackPoints,
    closed: true,
  });
  assert.equal(fallback.points, fallbackPoints);
  assert.equal(fallback.closed, true);
});

test('samples bulge polylines and caches their generated geometry', () => {
  const nativeEntity = {
    type: 'LWPOLYLINE',
    closed: false,
    vertices: [{ x: 0, y: 0, bulge: 1 }, { x: 10, y: 0 }],
  };
  const geometry = moduleExports.getDxfEntityGeometry({ nativeEntity });

  assert.equal(geometry.closed, false);
  assert(geometry.points.length > 2);
  assert.equal(geometry.points[0].x, 0);
  assert.equal(geometry.points[0].y, 0);
  assert.equal(moduleExports.getDxfEntityGeometry({ nativeEntity }), geometry);
});

test('samples arcs, circles, and ellipses with their expected closed status', () => {
  const arc = moduleExports.getDxfEntityGeometry({
    nativeEntity: {
      type: 'ARC',
      center: { x: 0, y: 0 },
      radius: 5,
      startAngle: 0,
      endAngle: 90,
    },
  });
  assert.equal(arc.closed, false);
  assert.equal(arc.points[0].x, 5);
  assert.equal(arc.points[0].y, 0);

  const circle = moduleExports.getDxfEntityGeometry({
    nativeEntity: { type: 'CIRCLE', center: { x: 2, y: 3 }, radius: 4 },
  });
  assert.equal(circle.closed, true);
  assert.equal(circle.points.length >= 24, true);

  const ellipse = moduleExports.getDxfEntityGeometry({
    nativeEntity: {
      type: 'ELLIPSE',
      center: { x: 0, y: 0 },
      majorAxisEndPoint: { x: 5, y: 0 },
      axisRatio: 0.5,
    },
  });
  assert.equal(ellipse.closed, true);
  assert.equal(ellipse.points.length >= 32, true);
});

test('samples spline geometry, preserves point entities, and skips hatches', () => {
  const spline = moduleExports.getDxfEntityGeometry({
    nativeEntity: {
      type: 'SPLINE',
      degreeOfSplineCurve: 2,
      knotValues: [0, 0, 0, 1, 1, 1],
      controlPoints: [
        { x: 0, y: 0 },
        { x: 1, y: 2 },
        { x: 2, y: 0 },
      ],
      closed: false,
    },
  });
  assert.equal(spline.closed, false);
  assert(spline.points.length >= 65);

  const position = { x: 7, y: 9 };
  const point = moduleExports.getDxfEntityGeometry({
    nativeEntity: { type: 'POINT', position },
  });
  assert.equal(point.points[0], position);
  assert.equal(point.closed, false);

  const hatch = moduleExports.getDxfEntityGeometry({
    nativeEntity: { type: 'HATCH' },
    points: [{ x: 1, y: 1 }],
    closed: true,
  });
  assert.equal(hatch.points.length, 0);
  assert.equal(hatch.closed, false);
});
