import * as THREE from 'three';
import { TextGeometry } from 'three/addons/geometries/TextGeometry.js';
import { getDroidSansFont } from '../utils/droid-sans-font';
import {
  disposeObjectTreesAfterGpuWork,
  disposeReusableGeometryAfterGpuWork,
  retainReusableGeometry,
  retainReusableMaterial,
} from '../utils/three-render-utils';
import type { Font } from 'three/addons/loaders/FontLoader.js';

interface RulerDimensions {
  sheetWidthPX: number;
  sheetHeightPX: number;
  sheetWidthMM: number;
  sheetHeightMM: number;
  scale: number;
}

interface RulerXTick {
  label: string;
  length: number;
  x: number;
}

interface RulerYTick {
  label: string;
  length: number;
  y: number;
}

type MaterialObject = THREE.Object3D & {
  material?: THREE.Material | THREE.Material[] | null;
};

const AXIS_MATERIAL = retainReusableMaterial(new THREE.LineBasicMaterial({
  color: '#64748b',
  depthTest: false,
  toneMapped: false,
}));
const MINOR_TICK_MATERIAL = retainReusableMaterial(new THREE.LineBasicMaterial({
  color: '#cbd5e1',
  depthTest: false,
  toneMapped: false,
}));
const RULER_LABEL_MATERIAL = retainReusableMaterial(new THREE.MeshBasicMaterial({
  color: '#475569',
  transparent: true,
  depthTest: false,
  depthWrite: false,
  toneMapped: false,
}));
const DIMENSION_LABEL_MATERIAL = retainReusableMaterial(new THREE.MeshBasicMaterial({
  color: '#334155',
  transparent: true,
  depthTest: false,
  depthWrite: false,
  toneMapped: false,
}));

function getRulerStepMM(dimensionMM: number): number {
  const targetStep = dimensionMM / 8;
  const magnitude = 10 ** Math.floor(Math.log10(Math.max(targetStep, 1)));
  const normalizedStep = targetStep / magnitude;
  const niceStep = normalizedStep <= 1 ? 1 : normalizedStep <= 2 ? 2 : normalizedStep <= 5 ? 5 : 10;
  return niceStep * magnitude;
}

function formatMeters(millimeters: number): string {
  return (millimeters / 1000).toLocaleString(undefined, { maximumFractionDigits: 3 });
}

function getTextGeometry(
  font: Font,
  text: string,
  fontSize: number,
  cache: Map<string, THREE.BufferGeometry>
): THREE.BufferGeometry {
  const key = `${fontSize}:${text}`;
  const cachedGeometry = cache.get(key);
  if (cachedGeometry) return cachedGeometry;

  const geometry = new TextGeometry(text, {
    font,
    size: fontSize,
    depth: 0,
    curveSegments: 4,
    bevelEnabled: false,
  });
  geometry.computeBoundingBox();
  const bounds = geometry.boundingBox;
  if (!bounds) throw new Error('Text geometry did not produce a bounding box.');
  geometry.translate(
    -(bounds.min.x + bounds.max.x) / 2,
    -(bounds.min.y + bounds.max.y) / 2,
    0
  );
  cache.set(key, retainReusableGeometry(geometry));
  return geometry;
}

function createTextMesh(
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  rotation = 0
): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.userData['cameraFacingRotation'] = rotation;
  mesh.renderOrder = 18;
  return mesh;
}

function disposeGroup(group: THREE.Group, renderer: object): void {
  const removedChildren = [];
  for (const child of [...group.children]) {
    group.remove(child);
    child.traverse((object) => {
      const renderable = object as MaterialObject;
      if (renderable.material) renderable.material = null;
    });
    removedChildren.push(child);
  }
  disposeObjectTreesAfterGpuWork(removedChildren, renderer);
}

export class MMRulerLayer {
  readonly group: THREE.Group;
  private readonly scene: THREE.Scene;
  private readonly renderer: object;
  private readonly onFontError?: (error: unknown) => void;
  private readonly textGeometryCache = new Map<string, THREE.BufferGeometry>();
  private font: Font | null;
  private signature: string;

  constructor(
    scene: THREE.Scene,
    renderer: object,
    onFontError?: (error: unknown) => void
  ) {
    this.group = new THREE.Group();
    this.scene = scene;
    this.renderer = renderer;
    this.onFontError = onFontError;
    this.font = null;
    this.scene.add(this.group);
    this.signature = '';
  }

  updateBillboard(camera: THREE.Camera): void {
    for (const label of this.group.children) {
      const rotation = label.userData['cameraFacingRotation'];
      if (typeof rotation !== 'number') continue;
      label.quaternion.copy(camera.quaternion);
      label.rotateZ(rotation);
    }
  }

  update({
    sheetWidthPX,
    sheetHeightPX,
    sheetWidthMM,
    sheetHeightMM,
    scale,
  }: RulerDimensions): void {
    if (!(sheetWidthPX > 0 && sheetHeightPX > 0 && scale > 0)) {
      this.signature = '';
      disposeGroup(this.group, this.renderer);
      return;
    }

    if (!this.font) {
      try {
        this.font = getDroidSansFont();
      } catch (error) {
        this.onFontError?.(error);
        return;
      }
    }

    const signature = [sheetWidthPX, sheetHeightPX, sheetWidthMM, sheetHeightMM, scale].join(':');
    if (signature === this.signature) return;
    this.signature = signature;
    disposeGroup(this.group, this.renderer);

    const baseDimension = Math.max(sheetWidthPX, sheetHeightPX);
    const dynamicFactor = Math.max(0.3, Math.min(baseDimension / 1000, 1.5));
    const textSize = Math.max(3, Math.round(10 * dynamicFactor));
    const rulerLabelSize = Math.max(2, textSize * 0.4);
    const tickSize = Math.max(4, Math.round(8 * dynamicFactor));
    const minorTickSize = tickSize * 0.5;
    const margin = Math.max(6, Math.round(12 * dynamicFactor));
    const totalWidthMM = sheetWidthPX / scale;
    const totalHeightMM = sheetHeightPX / scale;
    const majorStepXMM = getRulerStepMM(totalWidthMM);
    const majorStepYMM = getRulerStepMM(totalHeightMM);
    const minorStepXMM = majorStepXMM / 2;
    const minorStepYMM = majorStepYMM / 2;
    const halfWidth = sheetWidthPX / 2;
    const halfHeight = sheetHeightPX / 2;
    const xAxisY = halfHeight + margin;
    const yAxisX = -halfWidth - margin;
    const axisSegments = [
      -halfWidth, xAxisY, 0.5, halfWidth, xAxisY, 0.5,
      yAxisX, halfHeight, 0.5, yAxisX, -halfHeight, 0.5,
    ];
    const majorSegments: number[] = [];
    const minorSegments: number[] = [];
    const majorXLabels: RulerXTick[] = [];
    const majorYLabels: RulerYTick[] = [];
    const maxTicks = 1000;

    for (let index = 0; index <= maxTicks; index += 1) {
      const mm = index * minorStepXMM;
      const x = mm * scale;
      if (x > sheetWidthPX + 1e-6) break;
      const isMajor = index % 2 === 0;
      const length = isMajor ? tickSize : minorTickSize;
      (isMajor ? majorSegments : minorSegments).push(
        -halfWidth + x, xAxisY, 0.5, -halfWidth + x, xAxisY + length, 0.5
      );
      if (isMajor) majorXLabels.push({ x: -halfWidth + x, label: formatMeters(mm), length });
    }

    for (let index = 0; index <= maxTicks; index += 1) {
      const mm = index * minorStepYMM;
      const y = mm * scale;
      if (y > sheetHeightPX + 1e-6) break;
      const isMajor = index % 2 === 0;
      const length = isMajor ? tickSize : minorTickSize;
      (isMajor ? majorSegments : minorSegments).push(
        yAxisX, halfHeight - y, 0.5, yAxisX - length, halfHeight - y, 0.5
      );
      if (isMajor) majorYLabels.push({ y: halfHeight - y, label: formatMeters(mm), length });
    }

    const lineSets: Array<[number[], THREE.LineBasicMaterial, number]> = [
      [axisSegments, AXIS_MATERIAL, 16],
      [majorSegments, AXIS_MATERIAL, 16],
      [minorSegments, MINOR_TICK_MATERIAL, 15],
    ];
    for (const [segments, material, renderOrder] of lineSets) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(segments, 3));
      const lines = new THREE.LineSegments(geometry, material);
      lines.renderOrder = renderOrder;
      this.group.add(lines);
    }

    for (const tick of majorXLabels) {
      const label = createTextMesh(
        getTextGeometry(this.font, tick.label, rulerLabelSize, this.textGeometryCache),
        RULER_LABEL_MATERIAL
      );
      label.position.set(tick.x, xAxisY + tick.length + rulerLabelSize * 0.75, 0.6);
      this.group.add(label);
    }
    for (const tick of majorYLabels) {
      const label = createTextMesh(
        getTextGeometry(this.font, tick.label, rulerLabelSize, this.textGeometryCache),
        RULER_LABEL_MATERIAL
      );
      label.position.set(yAxisX - tick.length - rulerLabelSize * 1.5, tick.y, 0.6);
      this.group.add(label);
    }

    const widthLabel = createTextMesh(
      getTextGeometry(
        this.font,
        `Width: ${(sheetWidthMM / 1000).toLocaleString(undefined, { maximumFractionDigits: 3 })}m`,
        textSize,
        this.textGeometryCache
      ),
      DIMENSION_LABEL_MATERIAL
    );
    widthLabel.position.set(0, xAxisY + textSize * 3, 0.6);
    this.group.add(widthLabel);

    const lengthLabel = createTextMesh(
      getTextGeometry(
        this.font,
        `Length: ${(sheetHeightMM / 1000).toLocaleString(undefined, { maximumFractionDigits: 3 })}m`,
        textSize,
        this.textGeometryCache
      ),
      DIMENSION_LABEL_MATERIAL
    );
    lengthLabel.position.set(yAxisX - textSize * 7, 0, 0.6);
    this.group.add(lengthLabel);
  }

  dispose(): void {
    disposeGroup(this.group, this.renderer);
    this.scene.remove(this.group);
    for (const geometry of this.textGeometryCache.values()) {
      disposeReusableGeometryAfterGpuWork(geometry, this.renderer);
    }
    this.textGeometryCache.clear();
  }
}
