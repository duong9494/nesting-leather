import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const parserUrl = new URL('../src/modules/xml-to-json-parser.ts', import.meta.url);

class XmlElement {
  constructor(name, attributes = {}, children = [], textContent = '') {
    this.nodeType = 1;
    this.localName = name;
    this.nodeName = name;
    this.attributes = Object.entries(attributes).map(([attributeName, value]) => ({
      name: attributeName,
      value: String(value),
    }));
    this.children = children;
    this.textContent = textContent;
    this.parentElement = null;
    for (const child of children) child.parentElement = this;
  }

  getAttribute(name) {
    return this.attributes.find((attribute) => attribute.name === name)?.value || '';
  }
}

function createXmlDocument(root) {
  return {
    documentElement: root,
    getElementsByTagName: () => [],
  };
}

async function loadParser(document) {
  const context = vm.createContext({
    DOMParser: class {
      parseFromString() {
        return document;
      }
    },
  });
  const { outputText } = ts.transpileModule(readFileSync(parserUrl, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const parserModule = new vm.SourceTextModule(outputText, {
    context,
    identifier: parserUrl.href,
  });
  const moduleCache = new Map([[parserUrl.href, parserModule]]);
  const loadLocalModule = (url) => {
    if (moduleCache.has(url.href)) return moduleCache.get(url.href);
    const { outputText: localOutput } = ts.transpileModule(readFileSync(url, 'utf8'), {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
      },
    });
    const localModule = new vm.SourceTextModule(localOutput, {
      context,
      identifier: url.href,
    });
    moduleCache.set(url.href, localModule);
    return localModule;
  };

  await parserModule.link((specifier, referencingModule) => {
    if (specifier === './geometry-cleaner') {
      return new vm.SyntheticModule(
        ['cleanPolygonVertices'],
        function initializeGeometryCleaner() {
          this.setExport('cleanPolygonVertices', (vertices, tolerance = 0.05) => {
            const cleaned = [];
            for (const point of vertices) {
              const previous = cleaned.at(-1);
              if (!previous || Math.hypot(point.x - previous.x, point.y - previous.y) > tolerance) {
                cleaned.push(point);
              }
            }
            if (cleaned.length > 2 &&
                Math.hypot(cleaned[0].x - cleaned.at(-1).x, cleaned[0].y - cleaned.at(-1).y) <= tolerance) {
              cleaned.pop();
            }
            return cleaned;
          });
        },
        { context }
      );
    }
    if (specifier.startsWith('./')) {
      return loadLocalModule(new URL(`${specifier}.ts`, referencingModule.identifier));
    }
    throw new Error(`Unexpected XML parser dependency: ${specifier}`);
  });
  await parserModule.evaluate();
  return parserModule.namespace;
}

function makeDocument({
  path = 'M0 0 L20 0 L20 10 L0 10 Z',
  quantity = '2',
  outerTransform = 'matrix(1,0,0,-1,-10,20)',
  innerTransform,
} = {}) {
  const pathElement = new XmlElement('path', { d: path });
  const content = innerTransform
    ? new XmlElement('g', { transform: innerTransform }, [pathElement])
    : pathElement;
  const group = new XmlElement('g', { transform: outerTransform }, [content]);
  const svg = new XmlElement('svg', {}, [group]);
  const shape = new XmlElement('SHAPE', {}, [svg]);
  const nesting = new XmlElement('NESTING_ENABLES', {
    ROTATION: 'None',
    OPPOSITE: 'False',
  });
  const piece = new XmlElement('PIECE', {}, [
    new XmlElement('NAME', {}, [], 'Sample part'),
    new XmlElement('CODE', {}, [], ''),
    new XmlElement('UNIQUE', {}, [], 'U12345'),
    new XmlElement('MATERIAL', {}, [], 'Fabric A'),
    new XmlElement('QUANTITY', {}, [], quantity),
    nesting,
    shape,
  ]);
  return createXmlDocument(new XmlElement('STYLE', {}, [
    new XmlElement('PIECES', {}, [], '1'),
    piece,
  ]));
}

test('parses closed SVG contours and relative path commands', async () => {
  const { parsePathData } = await loadParser(createXmlDocument(new XmlElement('STYLE')));

  assert.deepEqual(
    JSON.parse(JSON.stringify(parsePathData('M1 1 h8 v4 h-8 z'))),
    [
      { x: 1, y: 1 },
      { x: 9, y: 1 },
      { x: 9, y: 5 },
      { x: 1, y: 5 },
    ]
  );
  assert.equal(parsePathData(
    'M0 0 L20 0 L20 10 L0 10 Z M5 2 L7 2 L7 4 L5 4 Z'
  ).length, 4);
  assert.throws(() => parsePathData('M0 0 L10 0 L10 10'), /contour is open/);
  assert.throws(() => parsePathData('M0 0 C1 1 2 2 3 3 Z'), /Unsupported SVG path command/);
});

test('preserves SVG transform parsing and transform composition', async () => {
  const { parseTransform } = await loadParser(createXmlDocument(new XmlElement('STYLE')));

  assert.deepEqual(
    JSON.parse(JSON.stringify(parseTransform('translate(10 20) scale(2)'))),
    { a: 2, b: 0, c: 0, d: 2, e: 10, f: 20 }
  );
  const rotation = parseTransform('rotate(90 2 3)');
  assert(Math.abs(rotation.a) < 1e-10);
  assert(Math.abs(rotation.b - 1) < 1e-10);
  assert(Math.abs(rotation.c + 1) < 1e-10);
  assert(Math.abs(rotation.d) < 1e-10);
  assert(Math.abs(rotation.e - 5) < 1e-10);
  assert(Math.abs(rotation.f - 1) < 1e-10);
  assert.throws(() => parseTransform('skewX(20)'), /Unsupported SVG transform/);
});

test('converts an XML piece to the nesting shape and preserves its metadata', async () => {
  const { convertXmlToDxfResJson } = await loadParser(makeDocument());
  const result = convertXmlToDxfResJson('<STYLE/>', 'sample.xml');
  const [piece] = result.data.pieces;

  assert.equal(result.succeed, true);
  assert.equal(result.data.units, 'mm');
  assert.equal(result.data.filename, 'sample.xml');
  assert.equal(piece.code, 'U12345');
  assert.equal(piece.name, 'SAMPLE PART');
  assert.equal(piece.pieceinfo.material, 'Fabric A');
  assert.equal(piece.pieceinfo.quantity, 2);
  assert.equal(piece.length, 20);
  assert.equal(piece.width, 10);
  assert.equal(piece.area, 200);
  assert.equal(piece.rawVertices.length, 4);
  assert.deepEqual(piece.rawVertices, piece.previewVertices);
  assert.equal(piece.previewEntities.length, 0);
  assert.equal(piece.nestingEnables.rotation, 'None');
  assert.equal(piece.nestingEnables.opposite, 'False');
});

test('composes nested SVG transforms from parent to child', async () => {
  const { convertXmlToDxfResJson } = await loadParser(makeDocument({
    path: 'M0 0 L2 0 L2 1 L0 1 Z',
    outerTransform: 'scale(2 1)',
    innerTransform: 'rotate(90)',
  }));
  const [piece] = convertXmlToDxfResJson('<STYLE/>').data.pieces;

  assert(Math.abs(piece.length - 2) < 1e-9);
  assert(Math.abs(piece.width - 2) < 1e-9);
});

test('rejects unsupported XML declarations and duplicate piece identifiers', async () => {
  const parser = await loadParser(makeDocument());
  assert.throws(
    () => parser.convertXmlToDxfResJson('<!DOCTYPE STYLE><STYLE/>'),
    /document type or entity declarations/
  );

  const document = makeDocument();
  document.documentElement.children[0].textContent = '2';
  document.documentElement.children.push(document.documentElement.children[1]);
  const { convertXmlToDxfResJson } = await loadParser(document);
  assert.throws(() => convertXmlToDxfResJson('<STYLE/>'), /duplicate piece identifier/);
});
