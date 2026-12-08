import * as THREE from 'three';
import { disposeGeometryAfterGpuWork } from './three-render-utils';

const GEOMETRY_CACHE_LIMIT = 128;
const GEOMETRY_CACHE_BYTE_LIMIT = 16 * 1024 * 1024;

interface CachedGeometry {
  geometry: THREE.BufferGeometry;
  byteLength: number;
}

const geometryCaches = new WeakMap<object, Map<string, CachedGeometry>>();

function getGeometryByteLength(geometry: THREE.BufferGeometry): number {
  let byteLength = geometry.index?.array.byteLength ?? 0;
  for (const attribute of Object.values(geometry.attributes)) {
    byteLength += attribute instanceof THREE.InterleavedBufferAttribute
      ? attribute.data.array.byteLength
      : attribute.array.byteLength;
  }
  for (const attributes of Object.values(geometry.morphAttributes)) {
    for (const attribute of attributes) {
      byteLength += attribute instanceof THREE.InterleavedBufferAttribute
        ? attribute.data.array.byteLength
        : attribute.array.byteLength;
    }
  }
  return byteLength;
}

export function getCachedMaterial(
  cache: Map<string, THREE.Material>,
  key: string,
  createMaterial: () => THREE.Material
): THREE.Material {
  let material = cache.get(key);
  if (material) return material;

  material = createMaterial();
  material.addEventListener('dispose', () => {
  if (cache.get(key) === material) cache.delete(key);
  });
  cache.set(key, material);
  return material;
}

export function getCachedGeometry(
  key: string,
  createGeometry: () => THREE.BufferGeometry,
  renderer: object
): THREE.BufferGeometry {
  let geometryCache = geometryCaches.get(renderer);
  if (!geometryCache) {
    geometryCache = new Map();
    geometryCaches.set(renderer, geometryCache);
  }
  const cachedEntry = geometryCache.get(key);
  if (cachedEntry) {
    geometryCache.delete(key);
    geometryCache.set(key, cachedEntry);
    return cachedEntry.geometry;
  }

  const geometry = createGeometry();
  const byteLength = getGeometryByteLength(geometry);
  if (byteLength > GEOMETRY_CACHE_BYTE_LIMIT) return geometry;

  geometry.addEventListener('dispose', () => {
    if (geometryCache.get(key)?.geometry === geometry) geometryCache.delete(key);
  });
  geometryCache.set(key, { geometry, byteLength });

  let cachedByteLength = 0;
  for (const entry of geometryCache.values()) cachedByteLength += entry.byteLength;
  while (geometryCache.size > GEOMETRY_CACHE_LIMIT ||
    cachedByteLength > GEOMETRY_CACHE_BYTE_LIMIT) {
    const oldestKey = geometryCache.keys().next().value;
    if (oldestKey === undefined) break;
    const evictedEntry = geometryCache.get(oldestKey);
    geometryCache.delete(oldestKey);
    if (!evictedEntry) continue;
    cachedByteLength -= evictedEntry.byteLength;
    disposeGeometryAfterGpuWork(evictedEntry.geometry, renderer);
  }
  return geometry;
}
