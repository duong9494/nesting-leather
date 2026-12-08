import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

async function loadCadUploadHandler(converterResult = {
  succeed: true,
  data: { pieces: [{ code: 'P1', rawVertices: [{ x: 1, y: 2 }] }] },
}) {
  const moduleUrl = new URL('../src/modules/cad-upload-handler.ts', import.meta.url);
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
      assert(
        specifier === './dxf-to-json-parser' || specifier === './xml-to-json-parser',
        `Unexpected CAD upload import: ${specifier}`
      );
      return {
        convertDxfToDxfResJson: () => converterResult,
        convertXmlToDxfResJson: () => converterResult,
      };
    },
  });
  vm.runInContext(outputText, runtime, { filename: moduleUrl.href });
  return {
    handleUpload: module.exports.handleCadDirectUpload,
    createHandler: module.exports.createCadUploadHandler,
  };
}

test('CAD upload forwards parsed pieces and reports the Angular-owned import summary', async () => {
  const { handleUpload } = await loadCadUploadHandler();
  const statuses = [];
  const imports = [];
  const file = {
    name: 'parts.dxf',
    text: async () => 'valid dxf',
  };

  await handleUpload(file, {
    setStatusText: (status) => statuses.push(status),
    onImport: (pieces) => {
      imports.push(pieces);
      return { uniqueMaterials: ['Cotton'], totalQuantity: 4 };
    },
  });

  assert.equal(imports.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(imports[0])), [{
    code: 'P1',
    rawVertices: [{ x: 1, y: 2 }],
    previewVertices: [{ x: 1, y: 2 }],
    previewEntities: [],
  }]);
  assert.match(statuses.at(-1), /4 total parts/);
  assert.match(statuses.at(-1), /Active material group: \[Cotton\]/);
});

test('CAD upload reports invalid content without updating the part library', async () => {
  const { handleUpload } = await loadCadUploadHandler({ succeed: false, data: { pieces: [] } });
  const statuses = [];
  let importCalled = false;

  await handleUpload({
    name: 'empty.xml',
    text: async () => '<xml/>',
  }, {
    setStatusText: (status) => statuses.push(status),
    onImport: () => { importCalled = true; },
  });

  assert.equal(importCalled, false);
  assert.match(statuses.at(-1), /XML file does not contain valid pattern pieces/);
});

test('CAD upload rejects unsupported extensions without reading or importing the file', async () => {
  const { handleUpload } = await loadCadUploadHandler();
  const statuses = [];
  let importCalled = false;
  let readCalled = false;

  await handleUpload({
    name: 'parts.json',
    text: async () => { readCalled = true; return '{}'; },
  }, {
    setStatusText: (status) => statuses.push(status),
    onImport: () => { importCalled = true; },
  });

  assert.equal(readCalled, false);
  assert.equal(importCalled, false);
  assert.match(statuses.at(-1), /Unsupported file type/);
});

test('CAD upload reports file-reading errors without importing', async () => {
  const { handleUpload } = await loadCadUploadHandler();
  const statuses = [];
  let importCalled = false;

  await handleUpload({
    name: 'broken.xml',
    text: async () => { throw new Error('read failed'); },
  }, {
    setStatusText: (status) => statuses.push(status),
    onImport: () => { importCalled = true; },
  });

  assert.equal(importCalled, false);
  assert.match(statuses.at(-1), /XML parsing error: .*read failed/);
});

test('selecting an unsupported file supersedes a pending supported upload', async () => {
  const { createHandler } = await loadCadUploadHandler();
  const handleUpload = createHandler();
  const statuses = [];
  const imports = [];
  let resolveRead;
  const pendingUpload = handleUpload({
    name: 'slow.dxf',
    text: () => new Promise((resolve) => { resolveRead = resolve; }),
  }, {
    setStatusText: (status) => statuses.push(status),
    onImport: (pieces) => {
      imports.push(pieces);
      return { uniqueMaterials: ['Cotton'], totalQuantity: 1 };
    },
  });

  await handleUpload({
    name: 'unsupported.json',
    text: async () => '{}',
  }, {
    setStatusText: (status) => statuses.push(status),
    onImport: () => assert.fail('Unsupported files must not be imported.'),
  });
  resolveRead('valid dxf');
  await pendingUpload;

  assert.deepEqual(imports, []);
  assert.match(statuses.at(-1), /Unsupported file type/);
});

test('disposing the CAD upload handler prevents a pending file from importing', async () => {
  const { createHandler } = await loadCadUploadHandler();
  const handleUpload = createHandler();
  let resolveRead;
  let importCalled = false;
  const pendingUpload = handleUpload({
    name: 'slow.xml',
    text: () => new Promise((resolve) => { resolveRead = resolve; }),
  }, {
    setStatusText() {},
    onImport: () => {
      importCalled = true;
      return { uniqueMaterials: ['Cotton'], totalQuantity: 1 };
    },
  });

  handleUpload.cancelPending();
  resolveRead('<xml/>');
  await pendingUpload;

  assert.equal(importCalled, false);
});
