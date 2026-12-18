import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const moduleUrl = new URL('../src/modules/dxf-exporter.ts', import.meta.url);
const imports = {
  '../store/config-defaults': { NESTING_SHEET_GAP_MM: 100 },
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
    Blob,
    Date,
    URL,
    document: {
      createElement: () => ({ click() {} }),
    },
    setTimeout,
    exports: moduleExports,
    module: { exports: moduleExports },
    require: (specifier) => {
      if (Object.hasOwn(imports, specifier)) return imports[specifier];
      if (specifier.startsWith('./')) return loadModule(new URL(`${specifier}.ts`, url));
      throw new Error(`Unexpected DXF exporter import: ${specifier}`);
    },
  });
  vm.runInContext(outputText, runtime, { filename: url.href });
  return moduleExports;
}
const moduleExports = loadModule(moduleUrl);

const config = {
  sheetWidthMM: 100,
  sheetHeightMM: 200,
  CURRENT_SCALE: 1,
  paddingMM: 0,
  widthPX: 100,
};

test('returns null when there are no placed parts', () => {
  assert.equal(moduleExports.createDxfBlob([], [], config), null);
});

test('exports placed geometry and sheet outlines as a DXF blob', async () => {
  const vertices = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 5 },
    { x: 0, y: 5 },
  ];
  const result = moduleExports.createDxfBlob(
    [{
      handle: 'PART_A',
      uid: 'PART_A_instance_0',
      sheetIndex: 0,
      x: 10,
      y: 20,
      h: 5,
      rotation: 0,
      paddingPX: 0,
      rawVertices: vertices,
    }],
    [{ code: 'PART_A', rawVertices: vertices }],
    config
  );

  assert.equal(result.filename.startsWith('nesting_output_'), true);
  assert.equal(result.blob.type, 'application/dxf');
  const dxf = await result.blob.text();
  assert.match(dxf, /SECTION\s+2\s+ENTITIES/);
  assert.match(dxf, /LWPOLYLINE/);
  assert.match(dxf, /Sheet_Edge_Layer/);
  assert.match(dxf, /Nested_Layer/);
  assert.doesNotMatch(dxf, /100 x 200 mm · 1 sheet/);
  assert.doesNotMatch(dxf, /\n\s*0\nTEXT\n/);
  assert.match(dxf, /EOF/);
});

test('omits text and point entities while retaining cuttable line geometry', async () => {
  const vertices = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 5 },
    { x: 0, y: 5 },
  ];
  const result = moduleExports.createDxfBlob(
    [{
      handle: 'PART_A',
      sheetIndex: 0,
      x: 0,
      y: 0,
      h: 5,
      rotation: 0,
      rawVertices: vertices,
    }],
    [{
      code: 'PART_A',
      rawVertices: vertices,
      previewEntities: [
        { type: 'TEXT', text: 'PART LABEL', position: { x: 5, y: 2 } },
        { type: 'MTEXT', text: 'NOTES', position: { x: 5, y: 3 } },
        { type: 'ATTDEF', text: 'ATTRIBUTE', position: { x: 5, y: 4 } },
        { type: 'ATTRIB', text: 'VALUE', position: { x: 5, y: 1 } },
        { type: 'POINT', points: [{ x: 5, y: 2 }] },
        {
          type: 'LINE',
          nativeEntity: {
            type: 'LINE',
            vertices: [{ x: 2, y: 2 }, { x: 8, y: 2 }],
          },
        },
      ],
    }],
    config
  );
  const dxf = await result.blob.text();

  assert.doesNotMatch(dxf, /\n\s*0\n(?:TEXT|MTEXT|ATTDEF|ATTRIB|POINT)\n/);
  assert.doesNotMatch(dxf, /PART LABEL|NOTES|ATTRIBUTE|VALUE|INFO/);
  assert.match(dxf, /AcDbLine/);
});

test('preserves native DXF detail entities when exporting a placed part', async () => {
  const vertices = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 5 },
    { x: 0, y: 5 },
  ];
  const result = moduleExports.createDxfBlob(
    [{
      handle: 'PART_A',
      sheetIndex: 0,
      x: 0,
      y: 0,
      h: 5,
      rotation: 0,
      rawVertices: vertices,
    }],
    [{
      code: 'PART_A',
      rawVertices: vertices,
      previewEntities: [
        {
          type: 'LWPOLYLINE',
          points: vertices,
          closed: true,
          nativeEntity: { type: 'LWPOLYLINE', vertices, closed: true },
        },
        {
          type: 'LINE',
          nativeEntity: {
            type: 'LINE',
            vertices: [{ x: 2, y: 2 }, { x: 8, y: 2 }],
          },
        },
      ],
    }],
    config
  );
  const dxf = await result.blob.text();

  assert.match(dxf, /AcDbLine/);
  assert.match(dxf, /LINE/);
});

test('rejects invalid sheet dimensions and missing source geometry', () => {
  assert.throws(() => moduleExports.createDxfBlob(
    [{ x: 0, y: 0, h: 1, rotation: 0 }],
    [],
    { ...config, CURRENT_SCALE: 0 }
  ), {
    message: 'Cannot export nesting: sheet dimensions and scale must be positive.',
  });

  assert.throws(() => moduleExports.createDxfBlob(
    [{
      handle: 'MISSING',
      x: 0,
      y: 0,
      h: 1,
      rotation: 0,
    }],
    [],
    config
  ), {
    message: 'Cannot export placed part "MISSING": source geometry was not found.',
  });
});
