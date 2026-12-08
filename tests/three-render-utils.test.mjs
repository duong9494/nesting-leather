import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as THREE from 'three';
import ts from 'typescript';

const moduleUrl = new URL('../src/utils/three-render-utils.ts', import.meta.url);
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
    assert.equal(specifier, 'three', `Unexpected renderer utility import: ${specifier}`);
    return THREE;
  },
});
vm.runInContext(outputText, runtime, { filename: moduleUrl.href });

test('GPU resources are disposed after submitted work and live scene resources remain intact', async () => {
  let resolveSubmittedWork;
  const renderer = {
    backend: {
      device: {
        queue: {
          onSubmittedWorkDone: () => new Promise((resolve) => {
            resolveSubmittedWork = resolve;
          }),
        },
      },
    },
  };
  const scene = new THREE.Group();
  const liveObject = new THREE.Mesh(
    new THREE.BufferGeometry(),
    new THREE.MeshBasicMaterial()
  );
  const removedTexture = new THREE.Texture();
  const removedGeometry = new THREE.BufferGeometry();
  const removedMaterial = new THREE.MeshBasicMaterial({ map: removedTexture });
  const removedObject = new THREE.Mesh(removedGeometry, removedMaterial);
  scene.add(liveObject, removedObject);
  moduleExports.setRendererScene(renderer, scene);

  let liveObjectDisposed = false;
  let removedObjectDisposed = false;
  let removedMaterialDisposed = false;
  let removedTextureDisposed = false;
  let removedGeometryDisposed = false;
  let liveGeometryDisposed = false;
  liveObject.addEventListener('dispose', () => { liveObjectDisposed = true; });
  liveObject.geometry.addEventListener('dispose', () => { liveGeometryDisposed = true; });
  removedObject.addEventListener('dispose', () => { removedObjectDisposed = true; });
  removedGeometry.addEventListener('dispose', () => { removedGeometryDisposed = true; });
  removedMaterial.addEventListener('dispose', () => { removedMaterialDisposed = true; });
  removedTexture.addEventListener('dispose', () => { removedTextureDisposed = true; });

  scene.remove(removedObject);
  moduleExports.disposeObjectTreesAfterGpuWork([removedObject], renderer);

  assert.equal(removedObjectDisposed, false);
  assert.equal(removedGeometryDisposed, false);
  resolveSubmittedWork();
  await moduleExports.waitForGpuDisposals(renderer);

  assert.equal(liveObjectDisposed, false);
  assert.equal(removedObjectDisposed, true);
  assert.equal(removedGeometryDisposed, true);
  assert.equal(liveGeometryDisposed, false);
  assert.equal(removedMaterialDisposed, true);
  assert.equal(removedTextureDisposed, true);
});

test('reusable materials survive disposal of objects that reference them', async () => {
  const renderer = {};
  const scene = new THREE.Group();
  const sharedMaterial = moduleExports.retainReusableMaterial(new THREE.MeshBasicMaterial());
  const removedObject = new THREE.Mesh(new THREE.BufferGeometry(), sharedMaterial);
  scene.add(removedObject);
  moduleExports.setRendererScene(renderer, scene);

  let materialDisposed = false;
  let objectDisposed = false;
  sharedMaterial.addEventListener('dispose', () => { materialDisposed = true; });
  removedObject.addEventListener('dispose', () => { objectDisposed = true; });
  scene.remove(removedObject);
  moduleExports.disposeObjectTreesAfterGpuWork([removedObject], renderer);
  await moduleExports.waitForGpuDisposals(renderer);

  assert.equal(objectDisposed, true);
  assert.equal(materialDisposed, false);
});

test('reusable geometries survive updates and dispose after release', async () => {
  const renderer = {};
  const scene = new THREE.Group();
  const geometry = moduleExports.retainReusableGeometry(new THREE.BufferGeometry());
  const removedObject = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  scene.add(removedObject);
  moduleExports.setRendererScene(renderer, scene);

  let geometryDisposed = false;
  geometry.addEventListener('dispose', () => { geometryDisposed = true; });
  scene.remove(removedObject);
  moduleExports.disposeObjectTreesAfterGpuWork([removedObject], renderer);
  await moduleExports.waitForGpuDisposals(renderer);

  assert.equal(geometryDisposed, false);

  moduleExports.disposeReusableGeometryAfterGpuWork(geometry, renderer);
  await moduleExports.waitForGpuDisposals(renderer);

  assert.equal(geometryDisposed, true);
});

test('createClosedLine appends the first point to close the geometry', () => {
  const points = [
    new THREE.Vector3(0, 0, 1),
    new THREE.Vector3(10, 0, 1),
    new THREE.Vector3(10, 5, 1),
  ];
  const material = new THREE.LineBasicMaterial();

  const line = moduleExports.createClosedLine(points, material);
  const positions = line.geometry.getAttribute('position');

  assert.equal(line.material, material);
  assert.equal(positions.count, 4);
  assert.deepEqual(
    Array.from(positions.array.slice(0, 3)),
    Array.from(positions.array.slice(9, 12))
  );
});
