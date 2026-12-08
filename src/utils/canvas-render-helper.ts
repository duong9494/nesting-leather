import * as THREE from 'three';
import { getCachedGeometry } from './nesting-render-utils';
import {
  disposeObjectTreesAfterGpuWork,
  retainReusableMaterial,
} from './three-render-utils';

interface RenderConfig {
  CURRENT_SCALE: number;
  paddingPX: number;
  widthPX: number;
  heightPX: number;
}

interface SelectionPart {
  handle?: unknown;
  groupKey?: unknown;
  rawVertices?: unknown;
  paddingPX?: unknown;
  x?: unknown;
  y?: unknown;
}

interface CanvasRenderState {
  config: RenderConfig;
  placedParts: SelectionPart[];
  selectedPieceCode: string | null;
}

interface DimensionData {
  material: THREE.SpriteMaterial;
  aspect: number;
}

type DimensionMaterialFactory = (
  part: { rawVertices: GeometryPoint[] },
  scale: number
) => DimensionData;

interface GeometryPoint {
  x: number;
  y: number;
}

function isGeometryPointArray(value: unknown): value is GeometryPoint[] {
  return Array.isArray(value) && value.every((point: unknown) =>
    point !== null &&
    typeof point === 'object' &&
    typeof (point as Record<string, unknown>)['x'] === 'number' &&
    typeof (point as Record<string, unknown>)['y'] === 'number'
  );
}

const SELECTION_FILL_MATERIAL = retainReusableMaterial(new THREE.MeshBasicMaterial({
  color: '#facc15',
  transparent: true,
  opacity: 0.24,
  side: THREE.DoubleSide,
  depthTest: false,
  depthWrite: false,
}));
const SELECTION_OUTLINE_MATERIAL = retainReusableMaterial(new THREE.LineBasicMaterial({
  color: '#eab308',
  depthTest: false,
  toneMapped: false,
}));

export function clearGroup(group: THREE.Group, renderer: object): void {
  const removedChildren = [];
  while (group.children.length > 0) {
    const child = group.children[0];
    group.remove(child);
    removedChildren.push(child);
  }
  disposeObjectTreesAfterGpuWork(removedChildren, renderer);
}

export function renderSelection(
  state: CanvasRenderState,
  selectionContent: THREE.Group,
  createDimensionMaterial: DimensionMaterialFactory,
  renderer: object
): void {
  clearGroup(selectionContent, renderer);
  if (state.selectedPieceCode == null) return;

  const selectedParts = state.placedParts.filter((part) =>
    String(part.handle || part.groupKey || '') === String(state.selectedPieceCode)
  );
  if (selectedParts.length === 0) return;

  const scale = state.config.CURRENT_SCALE;
  const dimensionSource = selectedParts.find(
    (part): part is SelectionPart & { rawVertices: GeometryPoint[] } =>
      isGeometryPointArray(part.rawVertices) && part.rawVertices.length >= 3
  );
  let dimensionMaterial = null;
  let dimensionAspect = 1;

  if (dimensionSource) {
    const dimData = createDimensionMaterial(dimensionSource, scale);
    dimensionMaterial = dimData.material;
    dimensionAspect = dimData.aspect;
  }

  for (const part of selectedParts) {
    const vertices = isGeometryPointArray(part.rawVertices) ? part.rawVertices : [];
    if (vertices.length < 3) continue;
    const padding = typeof part.paddingPX === 'number'
      ? part.paddingPX
      : state.config.paddingPX;

    const minX = Math.min(...vertices.map((v) => v.x));
    const maxX = Math.max(...vertices.map((v) => v.x));
    const minY = Math.min(...vertices.map((v) => v.y));
    const maxY = Math.max(...vertices.map((v) => v.y));

    const points = vertices.map((v) => new THREE.Vector2(
      (v.x - minX) * scale + padding,
      -((v.y - minY) * scale) - padding
    ));
    const pointsKey = points.map((point) => `${point.x},${point.y}`).join(';');
    const partGroup = new THREE.Group();
    partGroup.position.set(Number(part.x) - state.config.widthPX / 2, state.config.heightPX / 2 - Number(part.y), 0.3);

    const highlight = new THREE.Mesh(
      getCachedGeometry(`selection-fill:${pointsKey}`, () => {
        const shape = new THREE.Shape(points);
        return new THREE.ShapeGeometry(shape);
      }, renderer),
      SELECTION_FILL_MATERIAL
    );
    highlight.position.z = 0.24;
    partGroup.add(highlight);

    const outlineGeometry = getCachedGeometry(`selection-outline:${pointsKey}`, () =>
      new THREE.BufferGeometry().setFromPoints([
        ...points.map((point) => new THREE.Vector3(point.x, point.y, 0.28)),
        new THREE.Vector3(points[0].x, points[0].y, 0.28),
      ]),
      renderer
    );
    partGroup.add(new THREE.Line(
      outlineGeometry,
      SELECTION_OUTLINE_MATERIAL
    ));

    const boundsWidth = (maxX - minX) * scale;
    const boundsHeight = (maxY - minY) * scale;
    if (boundsWidth > 0 && boundsHeight > 0 && dimensionMaterial) {
      const labelSprite = new THREE.Sprite(dimensionMaterial);
      const labelHeight = Math.max(4, Math.min(14, boundsWidth * 0.12, boundsHeight * 0.45));
      const labelWidth = Math.min(boundsWidth * 0.9, labelHeight * dimensionAspect);
      labelSprite.scale.set(labelWidth, labelWidth / dimensionAspect, 1);
      labelSprite.position.set(boundsWidth / 2 + padding, -boundsHeight / 2 - padding, 0.5);
      partGroup.add(labelSprite);
    }
    selectionContent.add(partGroup);
  }
}
