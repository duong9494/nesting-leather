import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as THREE from 'three';
import ts from 'typescript';

const moduleUrl = new URL('../src/utils/nesting-render-utils.ts', import.meta.url);
const evictedGeometries = [];
const imports = {
  three: THREE,
  './dxf-entity-geometry': {
    getDxfEntityGeometry: (entity) => ({
      points: entity.points || [],
      closed: entity.closed || false,
    }),
  },
  './three-render-utils': {
    disposeGeometryAfterGpuWork: (geometry, renderer) =>
      evictedGeometries.push([geometry, renderer]),
    retainReusableMaterial: (material) => material,
  },
};
const textContext = {
  font: '',
  fillStyle: '',
  textBaseline: '',
  measureText: (text) => ({ width: text.length * 20 }),
  fillText() {},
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
    document: {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => textContext,
      }),
    },
    require: (specifier) => {
      if (Object.hasOwn(imports, specifier)) return imports[specifier];
      if (specifier.startsWith('./')) return loadModule(new URL(`${specifier}.ts`, url));
      throw new Error(`Unexpected render utility import: ${specifier}`);
    },
  });
  vm.runInContext(outputText, runtime, { filename: url.href });
  return moduleExports;
}
const moduleExports = loadModule(moduleUrl);

test('geometry cache reuses entries per renderer', () => {
  const firstRenderer = {};
  const secondRenderer = {};
  let created = 0;
  const createGeometry = () => {
    created += 1;
    return new THREE.BufferGeometry();
  };

  const first = moduleExports.getCachedGeometry('part', createGeometry, firstRenderer);
  assert.equal(moduleExports.getCachedGeometry('part', createGeometry, firstRenderer), first);
  assert.notEqual(moduleExports.getCachedGeometry('part', createGeometry, secondRenderer), first);
  assert.equal(created, 2);
});

test('geometry cache schedules evicted entries for GPU-safe disposal', () => {
  const renderer = {};
  const geometries = Array.from({ length: 129 }, () => new THREE.BufferGeometry());
  geometries.forEach((geometry, index) => {
    moduleExports.getCachedGeometry(`cache-entry-${index}`, () => geometry, renderer);
  });

  assert.equal(evictedGeometries.length, 1);
  assert.equal(evictedGeometries[0][0], geometries[0]);
  assert.equal(evictedGeometries[0][1], renderer);
});

test('geometry cache evicts by retained attribute memory', () => {
  const renderer = {};
  const geometries = Array.from({ length: 3 }, () => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(
      new Float32Array(2 * 1024 * 1024),
      3
    ));
    return geometry;
  });
  const evictionsBefore = evictedGeometries.length;
  geometries.forEach((geometry, index) => {
    moduleExports.getCachedGeometry(`large-entry-${index}`, () => geometry, renderer);
  });

  assert.equal(evictedGeometries.length, evictionsBefore + 1);
  assert.equal(evictedGeometries.at(-1)[0], geometries[0]);
  assert.equal(evictedGeometries.at(-1)[1], renderer);
});

test('disposed geometry is removed from the cache before it can be reused', () => {
  const renderer = {};
  const firstGeometry = moduleExports.getCachedGeometry(
    'disposed-entry',
    () => new THREE.BufferGeometry(),
    renderer
  );
  firstGeometry.dispose();
  const nextGeometry = moduleExports.getCachedGeometry(
    'disposed-entry',
    () => new THREE.BufferGeometry(),
    renderer
  );

  assert.notEqual(nextGeometry, firstGeometry);
});

test('part rendering reuses compatible meshes and updates their placement', () => {
  const config = { CURRENT_SCALE: 2, paddingPX: 2, widthPX: 100, heightPX: 60 };
  const part = {
    rawVertices: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }],
    x: 20,
    y: 15,
    color: '#123456',
  };
  const renderer = {};
  const firstTarget = new THREE.Group();
  const secondTarget = new THREE.Group();

  moduleExports.drawPart(part, config, firstTarget, null, renderer);
  const renderedGroup = firstTarget.children[0];
  assert.equal(renderedGroup.children.length, 2);
  assert.equal(moduleExports.canReusePartRender(part, config, renderedGroup), true);

  moduleExports.drawPart(part, config, secondTarget, renderedGroup, renderer);
  assert.equal(secondTarget.children[0], renderedGroup);
  assert.equal(firstTarget.children.length, 0);
  assert.equal(renderedGroup.position.x, -30);
  assert.equal(renderedGroup.position.y, 15);
});

test('part rendering removes unused mesh attributes and shares preview outlines', () => {
  const config = { CURRENT_SCALE: 2, paddingPX: 2, widthPX: 100, heightPX: 60 };
  const part = {
    rawVertices: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }],
    previewEntities: [{ type: 'LINE', points: [{ x: 0, y: 0 }, { x: 5, y: 5 }] }],
  };
  const target = new THREE.Group();
  moduleExports.drawPart(part, config, target, null, {});

  const partGroup = target.children[0];
  const mesh = partGroup.children.find((child) => child.isMesh);
  const outlines = partGroup.children.filter((child) => child.isLine);
  assert.equal(mesh.geometry.getAttribute('normal'), undefined);
  assert.equal(mesh.geometry.getAttribute('uv'), undefined);
  assert.equal(outlines.length, 2);
  assert.equal(outlines[0].geometry, outlines[1].geometry);
  assert.equal(outlines[0].position.z, 0.15);
  assert.equal(outlines[1].position.z, 0.18);
});

test('DXF visibility updates only matching preview groups', () => {
  const root = new THREE.Group();
  const preview = new THREE.Group();
  const text = new THREE.Group();
  preview.userData['isDxfPreviewGroup'] = true;
  text.userData['isDxfPreviewTextGroup'] = true;
  root.add(preview, text);

  moduleExports.setDxfPreviewVisibility(root, true);
  moduleExports.setDxfPreviewTextVisibility(root, false);

  assert.equal(preview.visible, true);
  assert.equal(text.visible, false);
});

test('DXF preview renders closed entity fills and line geometry', () => {
  const partGroup = new THREE.Group();
  moduleExports.drawDxfPreview(partGroup, {
    color: '#123456',
    previewEntities: [{
      type: 'LWPOLYLINE',
      closed: true,
      points: [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 5 },
      ],
    }],
  }, { minX: 0, minY: 0, scale: 2, padding: 1 }, {});

  const previewGroup = partGroup.children[0];
  assert.equal(previewGroup.userData['isDxfPreviewGroup'], true);
  assert.equal(previewGroup.visible, false);
  assert(previewGroup.children.some((child) => child instanceof THREE.Mesh));
  assert(previewGroup.children.some((child) => child instanceof THREE.LineSegments));
});

test('DXF preview batches all closed fills into one geometry and one mesh', () => {
  const partGroup = new THREE.Group();
  moduleExports.drawDxfPreview(partGroup, {
    color: '#123456',
    previewEntities: [
      {
        type: 'LWPOLYLINE',
        closed: true,
        points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }],
      },
      {
        type: 'LWPOLYLINE',
        closed: true,
        points: [{ x: 20, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 5 }],
      },
      {
        type: 'LINE',
        points: [{ x: 0, y: 20 }, { x: 10, y: 20 }],
      },
    ],
  }, { minX: 0, minY: 0, scale: 2, padding: 1 }, {});

  const previewGroup = partGroup.children[0];
  const fillMeshes = previewGroup.children.filter((child) => child instanceof THREE.Mesh);
  const lineObjects = previewGroup.children.filter((child) => child instanceof THREE.LineSegments);
  assert.equal(fillMeshes.length, 1);
  assert.equal(lineObjects.length, 1);
  assert.equal(fillMeshes[0].geometry.getAttribute('position').count, 6);
  assert.equal(lineObjects[0].geometry.getAttribute('position').count, 14);
});

test('DXF text shares one mipmap-free atlas and billboards without duplicating textures', () => {
  const partGroup = new THREE.Group();
  moduleExports.drawDxfPreview(partGroup, {
    previewEntities: [
      { text: 'LABEL ONE', position: { x: 5, y: 6 }, height: 3 },
      { text: 'LABEL TWO', position: { x: 15, y: 16 }, height: 2 },
    ],
  }, { minX: 0, minY: 0, scale: 2, padding: 1 });

  const textGroup = partGroup.children[0].children[0];
  assert.equal(textGroup.children.length, 1);
  const textMesh = textGroup.children[0];
  assert.equal(textMesh.isMesh, true);
  assert.equal(textMesh.geometry.getAttribute('uv').count, 12);
  assert.equal(textMesh.geometry.getAttribute('position').count, 12);
  assert.equal(textMesh.geometry.getAttribute('center'), undefined);
  assert.equal(textMesh.material.map.generateMipmaps, false);
  assert.equal(textMesh.material.map.minFilter, THREE.LinearFilter);

  const positions = textMesh.geometry.getAttribute('position');
  const initialX = positions.getX(0);
  const camera = new THREE.PerspectiveCamera();
  camera.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);
  textMesh.onBeforeRender(null, null, camera);
  assert.notEqual(positions.getX(0), initialX);
  const updatedVersion = positions.version;
  textMesh.onBeforeRender(null, null, camera);
  assert.equal(positions.version, updatedVersion);
  assert(textMesh.material.map.image.width < 2048);
});

test('DXF text atlas splits into GPU-safe texture pages', () => {
  const partGroup = new THREE.Group();
  const text = 'x'.repeat(100);
  moduleExports.drawDxfPreview(partGroup, {
    previewEntities: Array.from({ length: 32 }, (_, index) => ({
      text,
      position: { x: index, y: index },
    })),
  }, { minX: 0, minY: 0, scale: 1, padding: 1 });

  const textMeshes = partGroup.children[0].children[0].children;
  assert.equal(textMeshes.length, 2);
  assert(textMeshes.every((mesh) =>
    mesh.material.map.image.width <= 2048 && mesh.material.map.image.height <= 2048
  ), JSON.stringify(textMeshes.map((mesh) => [
    mesh.material.map.image.width,
    mesh.material.map.image.height,
  ])));
});
