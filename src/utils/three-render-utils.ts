import * as THREE from 'three';

interface RendererResources {
  objects: Set<THREE.Object3D>;
  geometries: Set<THREE.BufferGeometry>;
  materials: Set<THREE.Material>;
  textures: Set<THREE.Texture>;
  scene: THREE.Object3D | null;
  interacting: boolean;
  framePending: boolean;
  drain: Promise<void> | null;
  lost: boolean;
}

interface GpuRenderer {
  backend?: {
    device?: {
      queue?: {
        onSubmittedWorkDone(): Promise<void>;
      };
    };
  };
}

interface RenderObject extends THREE.Object3D {
  geometry?: THREE.BufferGeometry;
  material?: THREE.Material | THREE.Material[];
}

interface MappedMaterial extends THREE.Material {
  map?: THREE.Texture | null;
}

function getMaterialMap(material: THREE.Material): THREE.Texture | null {
  return (material as MappedMaterial).map ?? null;
}

const rendererResources = new WeakMap<object, RendererResources>();
const reusableMaterials = new WeakSet<THREE.Material>();
const reusableGeometries = new WeakSet<THREE.BufferGeometry>();

function getRendererResources(renderer: object): RendererResources {
  let resources = rendererResources.get(renderer);
  if (!resources) {
    resources = {
      objects: new Set<THREE.Object3D>(),
      geometries: new Set<THREE.BufferGeometry>(),
      materials: new Set<THREE.Material>(),
      textures: new Set<THREE.Texture>(),
      scene: null,
      interacting: false,
      framePending: false,
      drain: null,
      lost: false,
    };
    rendererResources.set(renderer, resources);
  }
  return resources;
}

function drainRendererResources(renderer: object, resources: RendererResources): Promise<void> | null {
  if (resources.lost) return Promise.resolve();
  if (resources.interacting || resources.framePending || resources.drain) return resources.drain;

  const queue = (renderer as GpuRenderer).backend?.device?.queue;
  const dispose = () => disposeUnreferencedResources(resources);
  if (!queue) {
    dispose();
    return Promise.resolve();
  }

  resources.drain = queue.onSubmittedWorkDone().then(
    () => {
      if (!resources.interacting && !resources.framePending) dispose();
    },
    (error) => {
      resources.lost = true;
      resources.objects.clear();
      resources.geometries.clear();
      resources.materials.clear();
      resources.textures.clear();
      console.error('WebGPU queue became unavailable before scene resources could be disposed.', error);
    }
  ).finally(() => {
    resources.drain = null;
    if (!resources.interacting && !resources.framePending && (
      resources.objects.size || resources.geometries.size ||
      resources.materials.size || resources.textures.size
    )) {
      drainRendererResources(renderer, resources);
    }
  });
  return resources.drain;
}

function disposeUnreferencedResources(resources: RendererResources): void {
  const liveObjects = new Set<THREE.Object3D>();
  const liveGeometries = new Set<THREE.BufferGeometry>();
  const liveMaterials = new Set<THREE.Material>();
  const liveTextures = new Set<THREE.Texture>();
  resources.scene?.traverse((object) => {
    liveObjects.add(object);
    const renderObject = object as RenderObject;
    if (renderObject.geometry) liveGeometries.add(renderObject.geometry);
    const objectMaterials = Array.isArray(renderObject.material)
      ? renderObject.material
      : [renderObject.material];
    for (const material of objectMaterials) {
      if (!material) continue;
      liveMaterials.add(material);
      const texture = getMaterialMap(material);
      if (texture) liveTextures.add(texture);
    }
  });

  for (const object of resources.objects) {
    if (!liveObjects.has(object)) object.dispose();
  }
  for (const geometry of resources.geometries) {
    if (!liveGeometries.has(geometry) && !reusableGeometries.has(geometry)) geometry.dispose();
  }
  for (const material of resources.materials) {
    if (!liveMaterials.has(material) && !reusableMaterials.has(material)) material.dispose();
  }
  for (const texture of resources.textures) {
    if (!liveTextures.has(texture)) texture.dispose();
  }
  resources.objects.clear();
  resources.geometries.clear();
  resources.materials.clear();
  resources.textures.clear();
}

export function createClosedLine(
  points: THREE.Vector3[],
  material: THREE.Material
): THREE.Line {
  const geometry = new THREE.BufferGeometry().setFromPoints([...points, points[0]]);
  return new THREE.Line(geometry, material);
}

export function retainReusableMaterial<T extends THREE.Material>(material: T): T {
  reusableMaterials.add(material);
  return material;
}

export function retainReusableGeometry<T extends THREE.BufferGeometry>(geometry: T): T {
  reusableGeometries.add(geometry);
  return geometry;
}

export function disposeObjectTreesAfterGpuWork(
  objects: THREE.Object3D[],
  renderer: object
): void {
  const resources = getRendererResources(renderer);
  if (resources.lost) return;

  for (const object of objects) {
    object.traverse((child) => {
      resources.objects.add(child);
      const renderObject = child as RenderObject;
      if (renderObject.geometry) resources.geometries.add(renderObject.geometry);
      const objectMaterials = Array.isArray(renderObject.material)
        ? renderObject.material
        : [renderObject.material];
      for (const material of objectMaterials) {
        if (!material) continue;
        resources.materials.add(material);
        const texture = getMaterialMap(material);
        if (texture) resources.textures.add(texture);
      }
    });
  }

  drainRendererResources(renderer, resources);
}

export function disposeGeometryAfterGpuWork(
  geometry: THREE.BufferGeometry,
  renderer: object
): void {
  const resources = getRendererResources(renderer);
  if (resources.lost) return;
  resources.geometries.add(geometry);
  drainRendererResources(renderer, resources);
}

export function disposeReusableGeometryAfterGpuWork(
  geometry: THREE.BufferGeometry,
  renderer: object
): void {
  reusableGeometries.delete(geometry);
  disposeGeometryAfterGpuWork(geometry, renderer);
}

export function setRendererScene(renderer: object, scene: THREE.Object3D): void {
  getRendererResources(renderer).scene = scene;
}

export function setRendererInteractionActive(renderer: object, active: boolean): void {
  const resources = getRendererResources(renderer);
  resources.interacting = active;
  if (!active) drainRendererResources(renderer, resources);
}

export function setRendererFramePending(renderer: object, pending: boolean): void {
  const resources = getRendererResources(renderer);
  resources.framePending = pending;
  if (!pending) drainRendererResources(renderer, resources);
}

export async function waitForGpuDisposals(renderer: object): Promise<void> {
  const resources = getRendererResources(renderer);
  resources.interacting = false;
  resources.framePending = false;
  while (!resources.lost && (resources.drain || resources.objects.size
    || resources.geometries.size || resources.materials.size || resources.textures.size)) {
    await drainRendererResources(renderer, resources);
  }
}
