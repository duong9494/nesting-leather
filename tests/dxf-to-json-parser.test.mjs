import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const moduleUrl = new URL('../src/modules/dxf-to-json-parser.ts', import.meta.url);
const imports = {
  './geometry-cleaner': {
    cleanPolygonVertices: (vertices, tolerance) => {
      assert.equal(tolerance, 0.000001);
      return vertices;
    },
  },
  './dxf-document-preview': {
    parseDxfDocument: () => ({}),
    extractDxfDocumentPreviewEntities: () => [],
  },
};
const moduleCache = new Map();
function loadModule(url) {
  if (moduleCache.has(url.href)) return moduleCache.get(url.href);

  const { outputText } = ts.transpileModule(readFileSync(url, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const moduleExports = {};
  moduleCache.set(url.href, moduleExports);
  const runtime = vm.createContext({
    exports: moduleExports,
    module: { exports: moduleExports },
    require: (specifier) => {
      if (Object.hasOwn(imports, specifier)) return imports[specifier];
      if (specifier.startsWith('./')) return loadModule(new URL(`${specifier}.ts`, url));
      throw new Error(`Unexpected DXF parser import: ${specifier}`);
    },
  });
  vm.runInContext(outputText, runtime, { filename: url.href });
  return moduleExports;
}
const moduleExports = loadModule(moduleUrl);

const dxfContent = [
  '0', 'SECTION', '2', 'BLOCKS',
  '0', 'BLOCK', '2', 'PART_A',
  '0', 'LWPOLYLINE', '70', '1',
  '10', '0', '20', '0',
  '10', '10', '20', '0',
  '10', '10', '20', '5',
  '10', '0', '20', '5',
  '0', 'ENDBLK',
  '0', 'ENDSEC',
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'INSERT', '2', 'PART_A',
  '10', '100', '20', '200',
  '50', '90', '41', '1', '42', '1',
  '0', 'ENDSEC', '0', 'EOF',
].join('\n');

test('parses closed block contours and INSERT transforms', () => {
  const parsed = moduleExports.parseDxfGeometry(dxfContent);

  assert.deepEqual(JSON.parse(JSON.stringify(parsed.blocksGeometry.PART_A)), [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 5 },
    { x: 0, y: 5 },
    { x: 0, y: 0 },
  ]);
  assert.equal(parsed.insertCounts.PART_A, 1);
  assert.equal(parsed.insertInstances.PART_A.length, 1);
  assert.deepEqual(
    JSON.parse(JSON.stringify(parsed.insertInstances.PART_A[0])),
    { x: 100, y: 200, rotation: 90, scaleX: 1, scaleY: 1 }
  );
});

test('converts parsed block data into the established DXF result shape', () => {
  const converted = moduleExports.convertDxfToDxfResJson(dxfContent, 'part.dxf');

  assert.equal(converted.succeed, true);
  assert.equal(converted.data.filename, 'part.dxf');
  assert.equal(converted.data.units, 'Unitless');
  assert.equal(converted.data.status, 'Completed');
  assert.equal(converted.data.pieces.length, 1);
  const [piece] = converted.data.pieces;
  assert.equal(piece.code, 'U0001');
  assert.equal(piece.material, 'Default');
  assert.equal(piece.pieceinfo.quantity, 1);
  assert.equal(piece.area, 50);
  assert.deepEqual(
    JSON.parse(JSON.stringify(piece['dxfRawVertices'])),
    [
      { x: 100, y: 200 },
      { x: 100, y: 210 },
      { x: 95, y: 210 },
      { x: 95, y: 200 },
      { x: 100, y: 200 },
    ]
  );
  assert.match(converted.traceid, /^dxf_parsed_[0-9a-f]{8}$/);
});

test('pattern-only DXFs use closed legacy polylines and ignore labels', () => {
  const patternOnlyDxf = [
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'POLYLINE', '66', '1',
    '0', 'VERTEX', '10', '100', '20', '200',
    '0', 'VERTEX', '10', '110', '20', '200',
    '0', 'VERTEX', '10', '110', '20', '205',
    '0', 'VERTEX', '10', '100', '20', '205',
    '0', 'VERTEX', '10', '100', '20', '200',
    '0', 'SEQEND',
    '0', 'POLYLINE', '66', '1',
    '0', 'VERTEX', '10', '20', '20', '0',
    '0', 'VERTEX', '10', '25', '20', '5',
    '0', 'SEQEND',
    '0', 'TEXT', '1', 'WindowBox title label',
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n');

  const converted = moduleExports.convertDxfToDxfResJson(patternOnlyDxf, 'pattern-only.dxf');

  assert.equal(converted.data.pieces.length, 1);
  const [piece] = converted.data.pieces;
  assert.equal(piece['patternOnly'], true);
  assert.equal(piece.material, 'Default');
  assert.equal(piece.name, 'DXF_ENTITY_1');
  assert.equal(piece.pieceinfo.quantity, 1);
  assert.deepEqual(
    JSON.parse(JSON.stringify(piece['dxfPreviewEntities'].map((entity) => entity.type))),
    ['POLYLINE']
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(piece.vertices)),
    [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }, { x: 0, y: 5 }]
  );
  const previewPoints = piece['dxfPreviewEntities'][0].points;
  assert.deepEqual(
    [
      Math.min(...previewPoints.map(({ x }) => x)),
      Math.min(...previewPoints.map(({ y }) => y)),
      Math.max(...previewPoints.map(({ x }) => x)),
      Math.max(...previewPoints.map(({ y }) => y)),
    ],
    [0, 0, 10, 5]
  );
});

test('preserves metadata parsing and vertex transforms', () => {
  const metadata = moduleExports.parseDxfTextMetadata([
    '0', 'TEXT', '1', 'Piece Name: Panel A',
    '0', 'TEXT', '1', 'Material: Cotton',
    '0', 'TEXT', '1', 'Quantity: 4',
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(metadata)), {
    pieceName: 'Panel A',
    materialName: 'Cotton',
    quantity: 4,
  });

  const transformed = moduleExports.applyTransformToVertices(
    [{ x: 2, y: 3 }],
    { x: 10, y: 20, rotation: 90, scaleX: 2, scaleY: 1 }
  );
  assert(Math.abs(transformed[0].x - 7) < 1e-10);
  assert(Math.abs(transformed[0].y - 24) < 1e-10);
});

test('preserves curved DXF geometry sampling after parser extraction', () => {
  const circle = moduleExports.extractArcAndCircleVertices([
    '0', 'CIRCLE', '10', '5', '20', '-3', '40', '8',
  ]);
  assert(circle.length >= 24);
  assert(Math.abs(circle[0].x - 13) < 1e-10);
  assert(Math.abs(circle[0].y + 3) < 1e-10);

  const ellipse = moduleExports.extractEllipseVertices([
    '0', 'ELLIPSE', '10', '0', '20', '0',
    '11', '5', '21', '0', '40', '0.5',
  ]);
  assert(ellipse.length >= 24);
  assert(ellipse.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y)));

  const spline = moduleExports.extractSplineVertices([
    '0', 'SPLINE', '10', '0', '20', '0',
    '10', '5', '20', '10', '10', '10', '20', '0',
  ]);
  assert(spline.length > 3);
  assert(spline.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y)));
});

test('preserves closed contours with bulged polyline segments', () => {
  const contour = moduleExports.extractOuterContour([
    '0', 'LWPOLYLINE', '70', '1',
    '10', '0', '20', '0', '42', '1',
    '10', '10', '20', '0',
    '10', '10', '20', '10',
    '10', '0', '20', '10',
  ]);

  assert(contour.length > 4);
  assert(contour.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y)));
});
