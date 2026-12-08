import * as THREE from 'three';
import { getCachedGeometry, getCachedMaterial } from './nesting-render-cache';
import { drawDxfPreview } from './nesting-dxf-preview';
import { retainReusableMaterial } from './three-render-utils';
import type {
  DxfPreviewEntity,
  GeometryPoint,
  RenderConfig,
  RenderPart,
} from './nesting-render-types';

export { getCachedGeometry } from './nesting-render-cache';
export {
  createDxfTextSprite,
  drawDxfPreview,
  setDxfPreviewTextVisibility,
  setDxfPreviewVisibility,
} from './nesting-dxf-preview';

interface PartRenderInputs {
  vertices?: GeometryPoint[] | null;
  previewEntities?: DxfPreviewEntity[] | null;
  scale?: number;
  padding?: number;
  color?: unknown;
  rotation?: unknown;
  rotationCenter?: GeometryPoint | null;
  geometryPreRotated?: unknown;
}

interface DimensionData {
  material: THREE.SpriteMaterial;
  aspect: number;
  bounds: { minX: number; maxX: number; minY: number; maxY: number };
}

function getRotationCenter(value: unknown): GeometryPoint | null {
  if (!value || typeof value !== 'object') return null;
  const center = value as Record<string, unknown>;
  const x = Number(center['x']);
  const y = Number(center['y']);
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

const partMaterials = new Map<string, THREE.Material>();
const PART_OUTLINE_MATERIAL = retainReusableMaterial(new THREE.LineBasicMaterial({
  color: '#0f172a',
  depthTest: false,
  toneMapped: false,
}));
const PREVIEW_OUTLINE_MATERIAL = retainReusableMaterial(new THREE.LineBasicMaterial({
  color: '#14b8a6',
  depthTest: false,
  toneMapped: false,
}));

function getPartMaterial(color: unknown, hasDxfPreview: boolean): THREE.Material {
  const resolvedColor = color || '#99f6e4';
  const key = `${String(resolvedColor)}:${hasDxfPreview}`;
  return getCachedMaterial(partMaterials, key, () => new THREE.MeshBasicMaterial({
    color: typeof resolvedColor === 'string' || typeof resolvedColor === 'number' || resolvedColor instanceof THREE.Color
      ? resolvedColor
      : '#99f6e4',
    transparent: hasDxfPreview,
    opacity: hasDxfPreview ? 0.5 : 1,
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
  }));
}

/**
 * Tạo nhãn kích thước mm dạng Sprite từ Canvas 2D
 */
export function createDimensionMaterial(
  dimensionSource: { rawVertices: GeometryPoint[] },
  scale: number
): DimensionData {
  const vertices = dimensionSource.rawVertices;
  const minX = Math.min(...vertices.map((v) => v.x));
  const maxX = Math.max(...vertices.map((v) => v.x));
  const minY = Math.min(...vertices.map((v) => v.y));
  const maxY = Math.max(...vertices.map((v) => v.y));
  
  const formatDimension = (value: number): string => Number(value.toFixed(1)).toString();
  const label = `${formatDimension(maxX - minX)} × ${formatDimension(maxY - minY)} mm`;
  
  const labelCanvas = document.createElement('canvas');
  labelCanvas.height = 64;
  const context = labelCanvas.getContext('2d');
  if (!context) throw new Error('Unable to create a canvas context for selected-part dimensions.');
  
  context.font = '600 36px Arial, sans-serif';
  labelCanvas.width = Math.ceil(context.measureText(label).width + 24);
  
  context.font = '600 36px Arial, sans-serif';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.lineWidth = 8;
  context.strokeStyle = '#ffffff';
  context.fillStyle = '#713f12';
  context.strokeText(label, labelCanvas.width / 2, labelCanvas.height / 2);
  context.fillText(label, labelCanvas.width / 2, labelCanvas.height / 2);
  
  const texture = new THREE.CanvasTexture(labelCanvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  
  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  
  return {
    material,
    aspect: labelCanvas.width / labelCanvas.height,
    bounds: { minX, maxX, minY, maxY }
  };
}

/**
 * Vẽ một chi tiết máy lên màn hình (Mesh phẳng + Viền biên dạng)
 */
export function drawPart(
  part: RenderPart,
  config: RenderConfig,
  targetGroup: THREE.Group,
  reusablePartGroup: THREE.Object3D | null = null,
  renderer?: object
): void {
  const vertices = part.rawVertices || [];
  if (vertices.length < 3) return;
  
  const scale = config.CURRENT_SCALE;
  const padding = part.paddingPX ?? config.paddingPX;
  const geometryRenderer = renderer ?? targetGroup;
  if (reusablePartGroup && canReusePartRender(part, config, reusablePartGroup)) {
    reusablePartGroup.position.set(
      Number(part.x) - config.widthPX / 2,
      config.heightPX / 2 - Number(part.y),
      0.3
    );
    reusablePartGroup.userData['part'] = part;
    const renderInputs = reusablePartGroup.userData['renderInputs'] as PartRenderInputs;
    renderInputs.vertices = vertices;
    renderInputs.previewEntities = part.previewEntities;
    renderInputs.rotationCenter = getRotationCenter(part.rotationCenter);
    targetGroup.add(reusablePartGroup);
    return;
  }

  const minX = Math.min(...vertices.map((v) => v.x));
  const minY = Math.min(...vertices.map((v) => v.y));
  
  const points = vertices.map((v) => new THREE.Vector2(
    (v.x - minX) * scale + padding,
    -((v.y - minY) * scale) - padding
  ));
  const shape = new THREE.Shape(points);
  const hasDxfPreview = (part.previewEntities?.length ?? 0) > 0;
  
  const partGroup = new THREE.Group();
  partGroup.position.set(
    Number(part.x) - config.widthPX / 2,
    config.heightPX / 2 - Number(part.y),
    0.3
  );
  partGroup.userData['part'] = part;
  partGroup.userData['renderInputs'] = {
    vertices,
    previewEntities: part.previewEntities,
    scale,
    padding,
    color: part.color,
    rotation: part.rotation,
    rotationCenter: getRotationCenter(part.rotationCenter),
    geometryPreRotated: part.geometryPreRotated,
  };

  const geometryPointsKey = points.map((point) => `${point.x},${point.y}`).join(';');
  const depth = 2 * scale;
  const geometry = getCachedGeometry(
    `part-extrude:${geometryPointsKey}:${depth}`,
    () => {
      const extrudedGeometry = new THREE.ExtrudeGeometry(shape, {
        depth,
        bevelEnabled: false,
      });
      extrudedGeometry.deleteAttribute('normal');
      extrudedGeometry.deleteAttribute('uv');
      return extrudedGeometry;
    },
    geometryRenderer
  );

  const mesh = new THREE.Mesh(
    geometry,
    getPartMaterial(part.color, hasDxfPreview)
  );
  mesh.position.z = 0.05;
  partGroup.add(mesh);

  const outlineGeometry = getCachedGeometry(
    `part-outline:${geometryPointsKey}`,
    () => new THREE.BufferGeometry().setFromPoints([
      ...points.map((point) => new THREE.Vector3(point.x, point.y, 0)),
      new THREE.Vector3(points[0].x, points[0].y, 0),
    ]),
    geometryRenderer
  );
  const partOutline = new THREE.Line(outlineGeometry, PART_OUTLINE_MATERIAL);
  partOutline.position.z = 0.15;
  partGroup.add(partOutline);
  
  if (hasDxfPreview) {
    const previewOutline = new THREE.Line(outlineGeometry, PREVIEW_OUTLINE_MATERIAL);
    previewOutline.position.z = 0.18;
    partGroup.add(previewOutline);
    drawDxfPreview(partGroup, part, { minX, minY, scale, padding });
  }

  targetGroup.add(partGroup);
}

export function canReusePartRender(
  part: RenderPart,
  config: RenderConfig,
  partGroup: THREE.Object3D | null | undefined
): boolean {
  const inputs = partGroup?.userData['renderInputs'] as PartRenderInputs | undefined;
  if (!inputs ||
    inputs.scale !== config.CURRENT_SCALE ||
    inputs.padding !== (part.paddingPX ?? config.paddingPX) ||
    inputs.color !== part.color ||
    inputs.rotation !== part.rotation ||
    inputs.geometryPreRotated !== part.geometryPreRotated) {
    return false;
  }

  const center = getRotationCenter(part.rotationCenter);
  if ((inputs.rotationCenter?.x ?? null) !== (center?.x ?? null) ||
    (inputs.rotationCenter?.y ?? null) !== (center?.y ?? null)) {
    return false;
  }

  return (inputs.vertices === part.rawVertices &&
      inputs.previewEntities === part.previewEntities) ||
    JSON.stringify([inputs.vertices, inputs.previewEntities || []]) ===
      JSON.stringify([part.rawVertices, part.previewEntities || []]);
}
