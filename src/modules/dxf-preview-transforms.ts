import type { ILayer, IEntity } from 'dxf-parser';
import type { DxfPoint } from '../utils/dxf-entity-geometry';

const MAX_BLOCK_DEPTH = 24;
const MAX_INSERT_ARRAY_INSTANCES = 4096;

export interface DxfPreviewVertex extends DxfPoint {
  bulge?: number;
  [key: string]: unknown;
}

export interface DxfRawEntity extends Partial<IEntity> {
  type: string;
  layer: string;
  visible?: boolean;
  vertices?: DxfPreviewVertex[];
  points?: DxfPoint[];
  position?: DxfPoint;
  startPoint?: DxfPoint;
  center?: DxfPoint;
  radius?: number;
  startAngle?: number;
  endAngle?: number;
  majorAxisEndPoint?: DxfPoint;
  axisRatio?: number;
  fitPoints?: DxfPoint[];
  controlPoints?: DxfPoint[];
  knotValues?: number[];
  degreeOfSplineCurve?: number;
  closed?: boolean;
  shape?: boolean;
  periodic?: boolean;
  rational?: boolean;
  text?: string;
  textHeight?: number;
  height?: number;
  width?: number;
  attachmentPoint?: number;
  name?: string;
  rowCount?: number;
  columnCount?: number;
  rowSpacing?: number;
  columnSpacing?: number;
  rotation?: number;
  xScale?: number;
  yScale?: number;
  middleOfText?: DxfPoint;
  angle?: number;
}

export interface DxfPreviewBlock {
  name: string;
  position?: DxfPoint;
  entities: DxfRawEntity[];
}

export interface DxfPreviewDocument {
  blocks?: Record<string, DxfPreviewBlock>;
  tables?: {
    layer?: {
      layers?: Record<string, ILayer>;
    };
  };
}

export interface DxfInsertTransform {
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
}

export interface TransformMatrix {
  a: number;
  b: number;
  c: number;
  d: number;
  x: number;
  y: number;
}

export interface DxfBlockVisitHandlers<TBlockContext> {
  shouldVisitEntity: (entity: DxfRawEntity) => boolean;
  onBlockStart: (block: DxfPreviewBlock, matrix: TransformMatrix) => TBlockContext;
  visitEntity: (
    entity: DxfRawEntity,
    block: DxfPreviewBlock,
    matrix: TransformMatrix,
    context: TBlockContext
  ) => void;
  onBlockComplete: (
    blockKey: string,
    matrix: TransformMatrix,
    context: TBlockContext
  ) => void;
}

export function getBlock(
  blocks: Record<string, DxfPreviewBlock>,
  name: string | undefined
): DxfPreviewBlock | null {
  if (!name) return null;
  if (blocks[name]) return blocks[name];
  const key = Object.keys(blocks).find((blockName) => blockName.toLowerCase() === name.toLowerCase());
  return key ? blocks[key] : null;
}

export function insertMatrix(
  insert: DxfInsertTransform,
  basePoint: DxfPoint = { x: 0, y: 0 }
): TransformMatrix {
  const angle = (Number(insert.rotation) || 0) * Math.PI / 180;
  const scaleX = Number.isFinite(insert.scaleX) ? insert.scaleX : 1;
  const scaleY = Number.isFinite(insert.scaleY) ? insert.scaleY : 1;
  const a = Math.cos(angle) * scaleX;
  const b = Math.sin(angle) * scaleX;
  const c = -Math.sin(angle) * scaleY;
  const d = Math.cos(angle) * scaleY;
  const x = Number(insert.x) || 0;
  const y = Number(insert.y) || 0;

  return {
    a, b, c, d,
    x: x - a * (basePoint.x || 0) - c * (basePoint.y || 0),
    y: y - b * (basePoint.x || 0) - d * (basePoint.y || 0),
  };
}

export function compose(parent: TransformMatrix, local: TransformMatrix): TransformMatrix {
  return {
    a: parent.a * local.a + parent.c * local.b,
    b: parent.b * local.a + parent.d * local.b,
    c: parent.a * local.c + parent.c * local.d,
    d: parent.b * local.c + parent.d * local.d,
    x: parent.a * local.x + parent.c * local.y + parent.x,
    y: parent.b * local.x + parent.d * local.y + parent.y,
  };
}

export function transformPoint(point: DxfPoint, matrix: TransformMatrix): DxfPoint {
  return {
    x: matrix.a * point.x + matrix.c * point.y + matrix.x,
    y: matrix.b * point.x + matrix.d * point.y + matrix.y,
  };
}

export function visitDxfBlockEntities<TBlockContext>(
  document: DxfPreviewDocument,
  rootBlock: DxfPreviewBlock,
  rootMatrix: TransformMatrix,
  handlers: DxfBlockVisitHandlers<TBlockContext>
): void {
  const blocks = document.blocks || {};
  const ancestors = new Set<string>();

  const visitBlock = (block: DxfPreviewBlock, matrix: TransformMatrix, depth: number): void => {
    if (depth > MAX_BLOCK_DEPTH) {
      throw new Error(`DXF nested block depth exceeds ${MAX_BLOCK_DEPTH}.`);
    }

    const blockKey = String(block.name || '').toLowerCase();
    if (ancestors.has(blockKey)) return;
    ancestors.add(blockKey);
    const context = handlers.onBlockStart(block, matrix);

    for (const entity of block.entities || []) {
      if (!handlers.shouldVisitEntity(entity)) continue;

      if (entity.type !== 'INSERT') {
        handlers.visitEntity(entity, block, matrix, context);
        continue;
      }

      const referencedName = entity.name;
      const referencedBlock = getBlock(blocks, referencedName);
      if (!referencedBlock) continue;

      const position = entity.position || { x: 0, y: 0 };
      const rows = Math.max(1, entity.rowCount || 1);
      const columns = Math.max(1, entity.columnCount || 1);
      if (rows * columns > MAX_INSERT_ARRAY_INSTANCES) {
        throw new Error(`DXF INSERT "${referencedName}" exceeds ${MAX_INSERT_ARRAY_INSTANCES} array instances.`);
      }

      for (let row = 0; row < rows; row += 1) {
        for (let column = 0; column < columns; column += 1) {
          const childMatrix = insertMatrix({
            x: position.x + column * (entity.columnSpacing || 0),
            y: position.y + row * (entity.rowSpacing || 0),
            rotation: entity.rotation || 0,
            scaleX: entity.xScale ?? 1,
            scaleY: entity.yScale ?? 1,
          }, referencedBlock.position);
          visitBlock(referencedBlock, compose(matrix, childMatrix), depth + 1);
        }
      }
    }

    handlers.onBlockComplete(blockKey, matrix, context);
    ancestors.delete(blockKey);
  };

  visitBlock(rootBlock, rootMatrix, 0);
}
