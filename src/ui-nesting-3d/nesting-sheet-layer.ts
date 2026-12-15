import * as THREE from 'three';
import {
  disposeObjectTreesAfterGpuWork,
  retainReusableMaterial,
} from '../utils/three-render-utils';
import { insetSheetMask } from '../modules/sheet-mask';

export interface NestingSheetLayout {
  widthPX: number;
  heightPX: number;
  sheetCount: number;
  gapPX: number;
}

export interface NestingSheetAlignment {
  centerX: number;
  centerOffset: number;
}

interface MaterialObject extends THREE.Object3D {
  material?: THREE.Material | THREE.Material[] | null;
}

const SHEET_MATERIAL = retainReusableMaterial(new THREE.MeshBasicMaterial({
  color: '#ffffff',
  side: THREE.DoubleSide,
}));
const SHEET_OUTLINE_MATERIAL = retainReusableMaterial(
  new THREE.LineBasicMaterial({ color: '#64748b' })
);
const SHEET_MASK_OUTLINE_MATERIAL = retainReusableMaterial(
  new THREE.LineBasicMaterial({ color: '#16a34a' })
);

function createSheetMaterial(
  widthPX: number,
  heightPX: number,
  mask?: Uint8Array,
  insetMask?: Uint8Array
): THREE.Material {
  if (!mask) return SHEET_MATERIAL;
  const data = new Uint8Array(widthPX * heightPX * 4);
  for (let y = 0; y < heightPX; y += 1) {
    for (let x = 0; x < widthPX; x += 1) {
      const index = y * widthPX + x;
      if (!mask[index]) continue;
      const edge = x === 0 || y === 0 || x === widthPX - 1 || y === heightPX - 1 ||
        !mask[index - 1] || !mask[index + 1] ||
        !mask[index - widthPX] || !mask[index + widthPX];
      const dataIndex = ((heightPX - 1 - y) * widthPX + x) * 4;
      const keepout = insetMask ? !insetMask[index] : false;
      data[dataIndex] = edge ? 222 : keepout ? 240 : 255;
      data[dataIndex + 1] = edge ? 188 : keepout ? 215 : 255;
      data[dataIndex + 2] = edge ? 135 : keepout ? 175 : 255;
      data[dataIndex + 3] = 255;
    }
  }

  const texture = new THREE.DataTexture(
    data,
    widthPX,
    heightPX,
    THREE.RGBAFormat,
    THREE.UnsignedByteType
  );
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return new THREE.MeshBasicMaterial({
    map: texture,
    transparent: true,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
}

function createMaskOutlineGeometry(
  widthPX: number,
  heightPX: number,
  mask: Uint8Array
): THREE.BufferGeometry {
  const vertices: number[] = [];
  const leftEdge = -widthPX / 2;
  const topEdge = heightPX / 2;
  const addSegment = (x1: number, y1: number, x2: number, y2: number): void => {
    vertices.push(x1, y1, 0.2, x2, y2, 0.2);
  };

  for (let y = 0; y < heightPX; y += 1) {
    for (let x = 0; x < widthPX; x += 1) {
      const index = y * widthPX + x;
      if (!mask[index]) continue;
      const left = leftEdge + x;
      const right = left + 1;
      const top = topEdge - y;
      const bottom = top - 1;

      if (y === 0 || !mask[index - widthPX]) {
        addSegment(left, top, right, top);
      }
      if (x === widthPX - 1 || !mask[index + 1]) {
        addSegment(right, top, right, bottom);
      }
      if (y === heightPX - 1 || !mask[index + widthPX]) {
        addSegment(right, bottom, left, bottom);
      }
      if (x === 0 || !mask[index - 1]) {
        addSegment(left, bottom, left, top);
      }
    }
  }

  return new THREE.BufferGeometry().setAttribute(
    'position',
    new THREE.Float32BufferAttribute(vertices, 3)
  );
}

function createSheetGroup(
  offsetX: number,
  sheetGeometry: THREE.BufferGeometry,
  outlineGeometry: THREE.BufferGeometry,
  material: THREE.Material,
  hasMask: boolean
): THREE.Group {
  const sheet = new THREE.Group();
  sheet.position.x = offsetX;
  sheet.add(new THREE.Mesh(
    sheetGeometry,
    material
  ));
  const outline = hasMask
    ? new THREE.LineSegments(outlineGeometry, SHEET_MASK_OUTLINE_MATERIAL)
    : new THREE.Line(outlineGeometry, SHEET_OUTLINE_MATERIAL);
  outline.renderOrder = 2;
  sheet.add(outline);
  return sheet;
}

export class NestingSheetLayer {
  readonly group = new THREE.Group();
  private signature = '';
  private currentLayout: NestingSheetLayout | null = null;
  private currentMask: Uint8Array | undefined;
  private centerX = 0;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly renderer: object
  ) {
    this.scene.add(this.group);
  }

  get layout(): NestingSheetLayout | null {
    return this.currentLayout;
  }

  update(
    widthPX: number,
    heightPX: number,
    sheetCount: number,
    gapPX: number,
    mask?: Uint8Array,
    edgeClearancePX = 0
  ): NestingSheetAlignment | null {
    const signature = [widthPX, heightPX, sheetCount, gapPX, edgeClearancePX].join(':');
    if (signature === this.signature && mask === this.currentMask) return null;

    this.signature = signature;
    this.currentMask = mask;
    this.clear();
    if (widthPX <= 0 || heightPX <= 0) return null;
    if (mask && mask.length !== widthPX * heightPX) {
      throw new RangeError('The leather mask does not match the displayed sheet dimensions.');
    }
    const insetMask = mask && edgeClearancePX > 0
      ? insetSheetMask(mask, widthPX, heightPX, edgeClearancePX)
      : mask;

    this.currentLayout = { widthPX, heightPX, sheetCount, gapPX };
    if (sheetCount > 0) {
      const sheetMaterial = createSheetMaterial(widthPX, heightPX, mask, insetMask);
      const sheetGeometry = new THREE.PlaneGeometry(widthPX, heightPX);
      const halfWidth = widthPX / 2;
      const halfHeight = heightPX / 2;
      const outlineGeometry = mask
        ? createMaskOutlineGeometry(widthPX, heightPX, mask)
        : new THREE.BufferGeometry().setFromPoints([
            new THREE.Vector3(-halfWidth, -halfHeight, 0.1),
            new THREE.Vector3(halfWidth, -halfHeight, 0.1),
            new THREE.Vector3(halfWidth, halfHeight, 0.1),
            new THREE.Vector3(-halfWidth, halfHeight, 0.1),
            new THREE.Vector3(-halfWidth, -halfHeight, 0.1),
          ]);
      for (let index = 0; index < sheetCount; index += 1) {
        this.group.add(createSheetGroup(
          index * (widthPX + gapPX),
          sheetGeometry,
          outlineGeometry,
          sheetMaterial,
          Boolean(mask)
        ));
      }
    }

    const centerX = ((sheetCount - 1) * (widthPX + gapPX)) / 2;
    const centerOffset = centerX - this.centerX;
    this.centerX = centerX;
    return { centerX, centerOffset };
  }

  dispose(): void {
    this.clear();
    this.scene.remove(this.group);
  }

  private clear(): void {
    for (const child of [...this.group.children]) {
      this.group.remove(child);
      child.traverse((object) => {
        const renderable = object as MaterialObject;
        if (renderable.material) {
          const materials = Array.isArray(renderable.material)
            ? renderable.material
            : [renderable.material];
          if (materials.every((material) =>
            material === SHEET_MATERIAL ||
            material === SHEET_OUTLINE_MATERIAL ||
            material === SHEET_MASK_OUTLINE_MATERIAL
          )) {
            renderable.material = null;
          }
        }
      });
      disposeObjectTreesAfterGpuWork([child], this.renderer);
    }
  }
}
