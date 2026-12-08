import DxfParser from 'dxf-parser';
import type { DxfPoint, NativeDxfEntity } from '../utils/dxf-entity-geometry';
import { convertDxfEntity } from './dxf-preview-entity-conversion';
import type { ConvertedDxfEntity } from './dxf-preview-entity-conversion';
import {
  compose,
  getBlock,
  insertMatrix,
  transformPoint,
  visitDxfBlockEntities,
} from './dxf-preview-transforms';
import type {
  DxfPreviewBlock,
  DxfPreviewDocument,
  DxfPreviewVertex,
  DxfRawEntity,
  TransformMatrix,
  DxfInsertTransform,
} from './dxf-preview-transforms';

interface TextLayout {
  textIndices: Map<DxfRawEntity, number>;
  totalTexts: number;
  bounds: { centerX: number; centerY: number } | null;
}

export interface DxfPreviewEntity extends ConvertedDxfEntity {
  nativeEntity?: NativeDxfEntity | null;
}

function transformNativeEntity(
  entity: DxfRawEntity,
  matrix: TransformMatrix
): NativeDxfEntity | null {
  const scaleX = Math.hypot(matrix.a, matrix.b);
  const scaleY = Math.hypot(matrix.c, matrix.d);
  const dot = matrix.a * matrix.c + matrix.b * matrix.d;
  if (Math.abs(scaleX - scaleY) > 1e-8 || Math.abs(dot) > 1e-8) return null;

  const transformVector = (point: DxfPoint): DxfPoint => ({
    x: matrix.a * point.x + matrix.c * point.y,
    y: matrix.b * point.x + matrix.d * point.y,
  });
  const transformVertices = (vertices: DxfPreviewVertex[] = []): DxfPreviewVertex[] => vertices.map((vertex) => ({
    ...vertex,
    ...transformPoint(vertex, matrix),
    bulge: vertex.bulge === undefined
      ? undefined
      : vertex.bulge * Math.sign(matrix.a * matrix.d - matrix.b * matrix.c),
  }));
  const rotation = Math.atan2(matrix.b, matrix.a) * 180 / Math.PI;
  const scale = scaleX;
  const transformPoints = (points: DxfPoint[] = []): DxfPoint[] =>
    points.map((point) => transformPoint(point, matrix));

  if (entity.type === 'LINE') {
    return { type: entity.type, vertices: transformVertices(entity.vertices?.slice(0, 2)) };
  }
  if (entity.type === 'POINT') {
    return { type: entity.type, position: entity.position ? transformPoint(entity.position, matrix) : undefined };
  }
  if (entity.type === 'CIRCLE' || entity.type === 'ARC') {
    if (!entity.center || !Number.isFinite(entity.radius)) return null;
    const reflected = matrix.a * matrix.d - matrix.b * matrix.c < 0;
    const sourceStart = (entity.startAngle || 0) * 180 / Math.PI;
    const sourceEnd = (entity.endAngle || 0) * 180 / Math.PI;
    return {
      type: entity.type,
      center: transformPoint(entity.center, matrix),
      radius: entity.radius! * scale,
      startAngle: reflected ? rotation - sourceEnd : rotation + sourceStart,
      endAngle: reflected ? rotation - sourceStart : rotation + sourceEnd,
    };
  }
  if (entity.type === 'LWPOLYLINE' || entity.type === 'POLYLINE') {
    return {
      type: 'LWPOLYLINE',
      vertices: transformVertices(entity.vertices),
      closed: Boolean(entity.shape || entity.closed),
    };
  }
  if (entity.type === 'ELLIPSE') {
    const axis = entity.majorAxisEndPoint;
    if (!entity.center || !axis) return null;
    const majorAxisEndPoint = transformVector(axis);
    const reflected = matrix.a * matrix.d - matrix.b * matrix.c < 0;
    return {
      type: entity.type,
      center: transformPoint(entity.center, matrix),
      majorAxisEndPoint,
      axisRatio: entity.axisRatio || 1,
      startAngle: reflected ? -(entity.endAngle ?? Math.PI * 2) : entity.startAngle || 0,
      endAngle: reflected ? -(entity.startAngle || 0) : entity.endAngle ?? Math.PI * 2,
    };
  }
  if (entity.type === 'SPLINE') {
    return {
      type: entity.type,
      controlPoints: entity.controlPoints ? transformPoints(entity.controlPoints) : undefined,
      fitPoints: entity.fitPoints ? transformPoints(entity.fitPoints) : undefined,
      knotValues: entity.knotValues,
      degreeOfSplineCurve: entity.degreeOfSplineCurve,
      closed: Boolean(entity.closed),
      periodic: Boolean(entity.periodic),
      rational: Boolean(entity.rational),
    };
  }
  if (entity.type === 'TEXT' || entity.type === 'MTEXT' || entity.type === 'ATTDEF') {
    const point = entity.startPoint || entity.position;
    if (!point || !entity.text) return null;
    return {
      type: entity.type === 'MTEXT' ? 'MTEXT' : 'TEXT',
      text: entity.text,
      position: transformPoint(point, matrix),
      height: (entity.textHeight || entity.height || 2.5) * scale,
      rotation: 0, // CHỈNH SỬA: Khóa góc xoay bằng 0
      width: entity.width === undefined ? undefined : entity.width * scale,
      attachmentPoint: entity.attachmentPoint || 5, // CHỈNH SỬA: Neo chữ từ tâm (Middle Center)
    };
  }
  return null;
}

export function parseDxfDocument(dxfContent: string): DxfPreviewDocument {
  const document = new DxfParser().parseSync(dxfContent);
  if (!document) throw new Error('DXF parser returned an empty document.');
  return document as unknown as DxfPreviewDocument;
}

export function extractDxfDocumentPreviewEntities(
  document: DxfPreviewDocument,
  blockName: string,
  insert: DxfInsertTransform,
  fallbackEntitiesByBlock: Map<string, DxfPreviewEntity[]> = new Map(),
  blockOrigin?: DxfPoint
): DxfPreviewEntity[] {
  const rootBlock = getBlock(document.blocks || {}, blockName);
  if (!rootBlock) return [];

  const layers = document.tables?.layer?.layers || {};
  const previewEntities: DxfPreviewEntity[] = [];
  const rootMatrix = insertMatrix(insert, blockOrigin || rootBlock.position);

  visitDxfBlockEntities(document, rootBlock, rootMatrix, {
    shouldVisitEntity: (entity) => {
      const layer = layers[entity.layer];
      return entity.visible !== false && layer?.visible !== false &&
        !layer?.frozen && entity.type !== 'POINT';
    },
    onBlockStart: () => new Map<string, TextLayout>(),
    visitEntity: (entity, block, matrix, textLayoutsByLayer) => {
      if (entity.type === 'DIMENSION') {
        if (entity.text && entity.middleOfText) {
          previewEntities.push({
            type: 'TEXT',
            text: entity.text,
            position: transformPoint(entity.middleOfText, matrix),
            rotation: entity.angle || 0,
            height: 2.5,
          });
        }
        return;
      }

      const getTextLayout = (layerName: string): TextLayout => {
        const cachedLayout = textLayoutsByLayer.get(layerName);
        if (cachedLayout) return cachedLayout;

        const siblingBoundaries = block.entities.filter((sibling) =>
          sibling.layer === layerName &&
          (sibling.type === 'LWPOLYLINE' || sibling.type === 'POLYLINE' || sibling.type === 'LINE')
        );
        const siblingTexts = block.entities.filter((sibling) =>
          sibling.layer === layerName &&
          (sibling.type === 'TEXT' || sibling.type === 'MTEXT' || sibling.type === 'ATTDEF')
        );
        const layout: TextLayout = {
          textIndices: new Map(
            siblingTexts.map((sibling, index) => [sibling, index] as const)
          ),
          totalTexts: siblingTexts.length,
          bounds: null as TextLayout['bounds'],
        };

        if (siblingBoundaries.length > 0) {
          let minX = Infinity;
          let minY = Infinity;
          let maxX = -Infinity;
          let maxY = -Infinity;
          let hasPoints = false;

          for (const boundary of siblingBoundaries) {
            const convertedBoundary = convertDxfEntity(boundary);
            for (const point of convertedBoundary?.points || []) {
              const transformedPoint = transformPoint(point, matrix);
              minX = Math.min(minX, transformedPoint.x);
              maxX = Math.max(maxX, transformedPoint.x);
              minY = Math.min(minY, transformedPoint.y);
              maxY = Math.max(maxY, transformedPoint.y);
              hasPoints = true;
            }
          }

          if (hasPoints) {
            layout.bounds = {
              centerX: (minX + maxX) / 2,
              centerY: (minY + maxY) / 2,
            };
          }
        }

        textLayoutsByLayer.set(layerName, layout);
        return layout;
      };

      const converted = convertDxfEntity(entity);
      if (!converted) return;
      const convertedPoints = converted.points?.map((point) => transformPoint(point, matrix));
      const position = converted.position ? transformPoint(converted.position, matrix) : undefined;
      let finalRotation = converted.rotation;
      if (entity.type === 'TEXT' || entity.type === 'MTEXT' || entity.type === 'ATTDEF') {
        finalRotation = 0;
      } else if (converted.rotation !== undefined) {
        finalRotation = converted.rotation + Math.atan2(matrix.b, matrix.a) * 180 / Math.PI;
      }

      let finalPosition = position;
      const isPartIdentifier = /^#\s*\d+$/.test(converted.text || '');

      if (!isPartIdentifier && (
        entity.type === 'TEXT' || entity.type === 'MTEXT' || entity.type === 'ATTDEF'
      )) {
        const layout = getTextLayout(entity.layer);
        const textIndex = layout.textIndices.get(entity);
        if (layout.bounds && textIndex !== undefined) {
          const textHeight = (entity.textHeight || entity.height || 2.5) * Math.hypot(matrix.a, matrix.b);
          const lineSpacing = textHeight * 1.4;
          const totalHeight = (layout.totalTexts - 1) * lineSpacing;
          const offsetY = (totalHeight / 2) - (textIndex * lineSpacing);

          finalPosition = {
            x: layout.bounds.centerX,
            y: layout.bounds.centerY + offsetY,
          };
        }
      }

      previewEntities.push({
        ...converted,
        points: convertedPoints,
        position: finalPosition,
        nativeEntity: transformNativeEntity(entity, matrix),
        rotation: finalRotation,
        height: converted.height === undefined
          ? undefined
          : converted.height * Math.hypot(matrix.a, matrix.b),
      });
    },
    onBlockComplete: (blockKey, matrix) => {
      const fallbackEntities = fallbackEntitiesByBlock.get(blockKey) || [];
      for (const fallbackEntity of fallbackEntities) {
        previewEntities.push({
          ...fallbackEntity,
          points: fallbackEntity.points?.map((point) => transformPoint(point, matrix)),
        });
      }
    },
  });
  return previewEntities;
}
