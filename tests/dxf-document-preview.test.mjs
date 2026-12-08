import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { Vector4 } from 'three';
import { NURBSCurve } from 'three/addons/curves/NURBSCurve.js';

const previewUrl = new URL('../src/modules/dxf-document-preview.ts', import.meta.url);

async function loadPreviewModule(parseResult = null) {
  const context = vm.createContext({});
  const moduleCache = new Map();
  function loadModule(url) {
    if (moduleCache.has(url.href)) return moduleCache.get(url.href);
    const { outputText } = ts.transpileModule(readFileSync(url, 'utf8'), {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
      },
    });
    const module = new vm.SourceTextModule(outputText, {
      context,
      identifier: url.href,
    });
    moduleCache.set(url.href, module);
    return module;
  }
  const previewModule = loadModule(previewUrl);

  await previewModule.link((specifier, referencingModule) => {
    if (specifier === 'dxf-parser') {
      return new vm.SyntheticModule(['default'], function initializeDxfParserMock() {
        this.setExport('default', class DxfParser {
          parseSync() {
            return parseResult;
          }
        });
      }, { context });
    }

    if (specifier === '../utils/dxf-entity-geometry') {
      return new vm.SyntheticModule(
        ['getDxfEntityGeometry'],
        function initializeSplineSampler() {
          this.setExport('getDxfEntityGeometry', ({ nativeEntity }) => {
            const degree = nativeEntity.degreeOfSplineCurve;
            const curve = new NURBSCurve(
              degree,
              nativeEntity.knotValues,
              nativeEntity.controlPoints.map((point) =>
                new Vector4(point.x, point.y, point.z || 0, point.w || 1)
              ),
              degree,
              nativeEntity.knotValues.length - degree - 1
            );
            return {
              points: curve.getPoints(64).map(({ x, y }) => ({ x, y })),
              closed: Boolean(nativeEntity.closed),
            };
          });
        },
        { context }
      );
    }

    if (specifier.startsWith('./')) {
      return loadModule(new URL(`${specifier}.ts`, referencingModule.identifier));
    }

    throw new Error(`Unexpected preview module dependency: ${specifier}`);
  });
  await previewModule.evaluate();
  return previewModule.namespace;
}

test('samples spline geometry before applying a non-uniform INSERT scale', async () => {
  const { extractDxfDocumentPreviewEntities } = await loadPreviewModule();
  const document = {
    blocks: {
      PART: {
        name: 'PART',
        position: { x: 0, y: 0 },
        entities: [{
          type: 'SPLINE',
          layer: '0',
          degreeOfSplineCurve: 2,
          knotValues: [0, 0, 0, 1, 1, 1],
          controlPoints: [
            { x: 0, y: 0, z: 0 },
            { x: 1, y: 2, z: 0 },
            { x: 2, y: 0, z: 0 },
          ],
        }],
      },
    },
  };

  const [preview] = extractDxfDocumentPreviewEntities(
    document,
    'PART',
    { x: 5, y: 7, rotation: 0, scaleX: 2, scaleY: 3 }
  );

  assert.equal(preview.type, 'SPLINE');
  assert.equal(preview.nativeEntity, null);
  assert.ok(preview.points.length >= 64);
  assert.ok(preview.points.some(({ x, y }) => Math.abs(x - 7) < 1e-8 && Math.abs(y - 10) < 1e-8));
});

test('parses DXF content and rejects an empty parser result', async () => {
  const parsedDocument = { blocks: {} };
  const { parseDxfDocument } = await loadPreviewModule(parsedDocument);
  assert.equal(parseDxfDocument('DXF content'), parsedDocument);

  const emptyParser = await loadPreviewModule();
  assert.throws(() => emptyParser.parseDxfDocument('DXF content'), {
    message: 'DXF parser returned an empty document.',
  });
});

test('traverses nested INSERT arrays and applies composed transforms', async () => {
  const { extractDxfDocumentPreviewEntities } = await loadPreviewModule();
  const document = {
    blocks: {
      PART: {
        name: 'PART',
        position: { x: 0, y: 0 },
        entities: [{
          type: 'INSERT',
          layer: '0',
          name: 'DETAIL',
          position: { x: 3, y: 4 },
          xScale: 2,
          yScale: 2,
          rowCount: 2,
          columnCount: 2,
          columnSpacing: 10,
          rowSpacing: 20,
        }],
      },
      DETAIL: {
        name: 'DETAIL',
        position: { x: 0, y: 0 },
        entities: [{
          type: 'LINE',
          layer: '0',
          vertices: [{ x: 1, y: 1 }, { x: 2, y: 1 }],
        }],
      },
    },
  };

  const previews = extractDxfDocumentPreviewEntities(
    document,
    'PART',
    { x: 10, y: 20, rotation: 0, scaleX: 1, scaleY: 1 }
  );

  assert.equal(previews.length, 4);
  assert.deepEqual(
    JSON.parse(JSON.stringify(previews.map(({ points }) => points[0]))),
    [
      { x: 15, y: 26 },
      { x: 25, y: 26 },
      { x: 15, y: 46 },
      { x: 25, y: 46 },
    ]
  );
});

test('skips circular block references and hidden entities during traversal', async () => {
  const { extractDxfDocumentPreviewEntities } = await loadPreviewModule();
  const document = {
    blocks: {
      PART: {
        name: 'PART',
        entities: [
          { type: 'INSERT', layer: '0', name: 'PART' },
          { type: 'LINE', layer: 'HIDDEN', vertices: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
        ],
      },
    },
    tables: {
      layer: {
        layers: {
          HIDDEN: { name: 'HIDDEN', visible: false },
        },
      },
    },
  };

  assert.equal(
    extractDxfDocumentPreviewEntities(
      document,
      'PART',
      { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 }
    ).length,
    0
  );
});
