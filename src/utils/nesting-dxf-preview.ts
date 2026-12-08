import * as THREE from 'three';
import { getDxfEntityGeometry } from './dxf-entity-geometry';
import { getCachedMaterial } from './nesting-render-cache';
import { retainReusableMaterial } from './three-render-utils';
import type {
  DxfPreviewEntity,
  GeometryPoint,
  PreviewBounds,
  RenderPart,
} from './nesting-render-types';

const dxfFillMaterials = new Map<string, THREE.Material>();
const DXF_LINE_MATERIAL = retainReusableMaterial(new THREE.LineBasicMaterial({
  color: '#334155',
  depthTest: false,
  toneMapped: false,
}));
const DXF_TEXT_MATERIAL = new THREE.MeshBasicMaterial({
  transparent: true,
  depthTest: false,
  depthWrite: false,
  toneMapped: false,
  side: THREE.DoubleSide,
});

interface DxfTextAtlasEntry {
  entity: DxfPreviewEntity;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

function toColorRepresentation(color: unknown): THREE.ColorRepresentation | undefined {
  if (typeof color === 'string' || typeof color === 'number' || color instanceof THREE.Color) {
    return color;
  }
  return undefined;
}

function getDxfFillMaterial(color: unknown): THREE.Material {
  const resolvedColor = color || '#99f6e4';
  const key = String(resolvedColor);
  return getCachedMaterial(dxfFillMaterials, key, () => new THREE.MeshBasicMaterial({
    color: toColorRepresentation(resolvedColor) ?? '#99f6e4',
    transparent: true,
    opacity: 0.12,
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
  }));
}

function getRotationCenter(value: unknown): GeometryPoint | null {
  if (!value || typeof value !== 'object') return null;
  const center = value as Record<string, unknown>;
  const x = Number(center['x']);
  const y = Number(center['y']);
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

export function setDxfPreviewTextVisibility(targetGroup: THREE.Object3D, visible: boolean): void {
  targetGroup.traverse((object) => {
    if (object.userData['isDxfPreviewTextGroup']) object.visible = visible;
  });
}

export function setDxfPreviewVisibility(targetGroup: THREE.Object3D, visible: boolean): void {
  targetGroup.traverse((object) => {
    if (object.userData['isDxfPreviewGroup']) object.visible = visible;
  });
}

export function drawDxfPreview(
  partGroup: THREE.Group,
  part: RenderPart,
  bounds: PreviewBounds
): void {
  const linePositions: number[] = [];
  const fillShapes: THREE.Shape[] = [];
  const textEntities: DxfPreviewEntity[] = [];
  const previewGroup = new THREE.Group();
  previewGroup.userData['isDxfPreviewGroup'] = true;
  previewGroup.visible = false;
  partGroup.add(previewGroup);

  const textGroup = new THREE.Group();
  textGroup.userData['isDxfPreviewTextGroup'] = true;
  previewGroup.add(textGroup);
  const radians = (Number(part.rotation) || 0) * Math.PI / 180;
  const center = getRotationCenter(part.rotationCenter);

  const transformPoint = (point: GeometryPoint, nativeEntity: boolean): THREE.Vector3 => {
    let x = point.x;
    let y = point.y;
    if (nativeEntity && center && radians && !part.geometryPreRotated) {
      const dx = x - center.x;
      const dy = y - center.y;
      x = center.x + dx * Math.cos(radians) - dy * Math.sin(radians);
      y = center.y + dx * Math.sin(radians) + dy * Math.cos(radians);
    }
    return new THREE.Vector3(
      (x - bounds.minX) * bounds.scale + bounds.padding,
      -((y - bounds.minY) * bounds.scale) - bounds.padding,
      0.21
    );
  };

  for (const entity of part.previewEntities || []) {
    if (entity.text && entity.position) {
      textEntities.push(entity);
      continue;
    }

    const { points, closed }: { points: GeometryPoint[]; closed: boolean | undefined } =
      getDxfEntityGeometry(entity);
    if (!Array.isArray(points) || points.length === 0) continue;
    const transformed = points.map((point) => transformPoint(point, Boolean(entity.nativeEntity)));

    if ((entity.type === 'POINT' || entity.nativeEntity?.type === 'POINT') && transformed.length === 1) {
      const { x, y, z } = transformed[0];
      const markerSize = Math.max(1, 2 * bounds.scale);
      linePositions.push(
        x - markerSize, y, z, x + markerSize, y, z,
        x, y - markerSize, z, x, y + markerSize, z
      );
      continue;
    }

    if (closed && transformed.length > 2) {
      const entityShape = new THREE.Shape(transformed.map(({ x, y }) => new THREE.Vector2(x, y)));
      entityShape.closePath();
      fillShapes.push(entityShape);
    }

    for (let index = 0; index < transformed.length - 1; index += 1) {
      const start = transformed[index];
      const end = transformed[index + 1];
      linePositions.push(start.x, start.y, start.z, end.x, end.y, end.z);
    }

    if (closed && transformed.length > 2) {
      const start = transformed[transformed.length - 1];
      const end = transformed[0];
      linePositions.push(start.x, start.y, start.z, end.x, end.y, end.z);
    }
  }

  if (fillShapes.length > 0) {
    const fill = new THREE.Mesh(
      new THREE.ShapeGeometry(fillShapes),
      getDxfFillMaterial(part.color)
    );
    fill.position.z = 0.19;
    previewGroup.add(fill);
  }

  if (linePositions.length > 0) {
    const lineGeometry = new THREE.BufferGeometry();
    lineGeometry.setAttribute('position', new THREE.Float32BufferAttribute(linePositions, 3));
    previewGroup.add(new THREE.LineSegments(lineGeometry, DXF_LINE_MATERIAL));
  }

  if (textEntities.length > 0) {
    textGroup.add(...createDxfTextAtlas(textEntities, bounds.scale, transformPoint));
  }
}

function createDxfTextAtlas(
  entities: DxfPreviewEntity[],
  scale: number,
  transformPoint: (point: GeometryPoint, nativeEntity: boolean) => THREE.Vector3
): THREE.Mesh[] {
  const atlasWidthLimit = 2048;
  const atlasHeightLimit = 2048;
  const atlasRowHeight = 66;
  const measureCanvas = document.createElement('canvas');
  const measureContext = measureCanvas.getContext('2d');
  if (!measureContext) throw new Error('Unable to create a canvas context for DXF preview text.');
  measureContext.font = '48px Arial, sans-serif';

  const pages: Array<{ entries: DxfTextAtlasEntry[]; width: number; height: number }> = [];
  let entries: DxfTextAtlasEntry[] = [];
  let x = 1;
  let y = 1;
  let usedWidth = 0;
  const savePage = (): void => {
    if (entries.length === 0) return;
    pages.push({ entries, width: Math.max(32, usedWidth), height: y + 63 });
    entries = [];
  };
  for (const entity of entities) {
    const text = String(entity.text).replace(/\s+/g, ' ').trim();
    const width = Math.max(32, Math.min(
      atlasWidthLimit - 2,
      Math.ceil(measureContext.measureText(text).width) + 12
    ));
    if (x + width + 1 > atlasWidthLimit) {
      const nextRowY = y + atlasRowHeight;
      if (nextRowY + 64 > atlasHeightLimit) {
        savePage();
        x = 1;
        y = 1;
        usedWidth = 0;
      } else {
        x = 1;
        y = nextRowY;
      }
    }
    entries.push({ entity, text, x, y, width, height: 64 });
    usedWidth = Math.max(usedWidth, x + width + 1);
    x += width + 2;
  }
  savePage();

  return pages.map((page) => createDxfTextAtlasPage(page, scale, transformPoint));
}

function createDxfTextAtlasPage(
  page: { entries: DxfTextAtlasEntry[]; width: number; height: number },
  scale: number,
  transformPoint: (point: GeometryPoint, nativeEntity: boolean) => THREE.Vector3
): THREE.Mesh {
  const textCanvas = document.createElement('canvas');
  textCanvas.width = page.width;
  textCanvas.height = Math.max(64, page.height);
  const context = textCanvas.getContext('2d');
  if (!context) throw new Error('Unable to create a canvas context for DXF preview text.');
  context.font = '48px Arial, sans-serif';
  context.fillStyle = '#1e293b';
  context.textBaseline = 'middle';
  for (const entry of page.entries) {
    context.fillText(entry.text, entry.x + 6, entry.y + entry.height / 2);
  }

  const centers: number[] = [];
  const offsets: number[] = [];
  const uvs: number[] = [];
  let maxTextRadius = 0;
  const textureWidth = textCanvas.width;
  const textureHeight = textCanvas.height;
  for (const entry of page.entries) {
    const fontSize = Math.max(1, Number(entry.entity.height) || 2.5);
    const point = transformPoint(entry.entity.position!, false);
    const width = fontSize * entry.width / entry.height * scale;
    const height = fontSize * scale;
    maxTextRadius = Math.max(maxTextRadius, Math.hypot(width / 2, height / 2));
    const rotation = -(Number(entry.entity.rotation) || 0) * Math.PI / 180;
    const cos = Math.cos(rotation);
    const sin = Math.sin(rotation);
    const corners = [
      [-width / 2, -height / 2],
      [width / 2, -height / 2],
      [width / 2, height / 2],
      [-width / 2, height / 2],
    ].map(([cornerX, cornerY]) => [
      cornerX * cos - cornerY * sin,
      cornerX * sin + cornerY * cos,
    ]);
    const u0 = entry.x / textureWidth;
    const u1 = (entry.x + entry.width) / textureWidth;
    const vTop = 1 - entry.y / textureHeight;
    const vBottom = 1 - (entry.y + entry.height) / textureHeight;
    const uvCorners = [
      [u0, vBottom],
      [u1, vBottom],
      [u1, vTop],
      [u0, vTop],
    ];
    for (const index of [0, 1, 2, 0, 2, 3]) {
      centers.push(point.x, point.y, 0.23);
      offsets.push(...corners[index]);
      uvs.push(...uvCorners[index]);
    }
  }

  const texture = new THREE.CanvasTexture(textCanvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  const geometry = new THREE.BufferGeometry();
  const centerData = new Float32Array(centers);
  const offsetData = new Float32Array(offsets);
  const positionAttribute = new THREE.Float32BufferAttribute(
    new Float32Array(centers.length),
    3
  );
  positionAttribute.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position', positionAttribute);
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  for (let index = 0; index < positionAttribute.count; index += 1) {
    positionAttribute.setXYZ(
      index,
      centerData[index * 3] + offsetData[index * 2],
      centerData[index * 3 + 1] + offsetData[index * 2 + 1],
      centerData[index * 3 + 2]
    );
  }
  geometry.computeBoundingSphere();
  if (geometry.boundingSphere) geometry.boundingSphere.radius += maxTextRadius;
  const material = DXF_TEXT_MATERIAL.clone();
  material.map = texture;
  const mesh = new THREE.Mesh(geometry, material);
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  const lastQuaternion = new THREE.Quaternion(0, 0, 0, 0);
  mesh.onBeforeRender = (_renderer, _scene, camera) => {
    if (lastQuaternion.equals(camera.quaternion)) return;
    lastQuaternion.copy(camera.quaternion);
    right.set(1, 0, 0).applyQuaternion(camera.quaternion);
    up.set(0, 1, 0).applyQuaternion(camera.quaternion);
    for (let index = 0; index < positionAttribute.count; index += 1) {
      const centerX = centerData[index * 3];
      const centerY = centerData[index * 3 + 1];
      const centerZ = centerData[index * 3 + 2];
      const offsetX = offsetData[index * 2];
      const offsetY = offsetData[index * 2 + 1];
      positionAttribute.setXYZ(
        index,
        centerX + right.x * offsetX + up.x * offsetY,
        centerY + right.y * offsetX + up.y * offsetY,
        centerZ + right.z * offsetX + up.z * offsetY
      );
    }
    positionAttribute.needsUpdate = true;
  };
  return mesh;
}

export function createDxfTextSprite(entity: DxfPreviewEntity): THREE.Sprite {
  const textCanvas = document.createElement('canvas');
  const context = textCanvas.getContext('2d');
  const text = String(entity.text).replace(/\s+/g, ' ').trim();
  if (!context) throw new Error('Unable to create a canvas context for DXF preview text.');
  context.font = '48px Arial, sans-serif';
  const textWidth = Math.min(2048, Math.ceil(context.measureText(text).width) + 12);
  textCanvas.width = Math.max(32, textWidth);
  textCanvas.height = 64;

  const resizedContext = textCanvas.getContext('2d');
  if (!resizedContext) throw new Error('Unable to create a canvas context for DXF preview text.');
  resizedContext.font = '48px Arial, sans-serif';
  resizedContext.fillStyle = '#1e293b';
  resizedContext.textBaseline = 'middle';
  resizedContext.fillText(text, 6, textCanvas.height / 2);

  const texture = new THREE.CanvasTexture(textCanvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthTest: false,
    toneMapped: false,
  }));
  const fontSize = Math.max(1, Number(entity.height) || 2.5);
  sprite.scale.set(fontSize * textCanvas.width / textCanvas.height, fontSize, 1);
  return sprite;
}
