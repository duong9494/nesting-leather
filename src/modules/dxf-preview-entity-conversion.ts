import { getDxfEntityGeometry } from '../utils/dxf-entity-geometry';
import type { DxfPoint, NativeDxfEntity } from '../utils/dxf-entity-geometry';
import type { DxfPreviewVertex, DxfRawEntity } from './dxf-preview-transforms';

export interface ConvertedDxfEntity {
  type: string;
  points?: DxfPoint[];
  closed?: boolean;
  text?: string;
  position?: DxfPoint;
  rotation?: number;
  height?: number;
}

function sampleArc(
  center: DxfPoint,
  radius: number,
  startAngle: number,
  endAngle: number,
  fullCircle = false
): DxfPoint[] {
  let sweep = fullCircle ? Math.PI * 2 : endAngle - startAngle;
  if (!fullCircle && sweep < 0) sweep += Math.PI * 2;
  const steps = Math.max(24, Math.min(240, Math.ceil(radius * Math.abs(sweep) / 1.5)));
  return Array.from({ length: steps + 1 }, (_, index) => {
    const angle = (fullCircle ? 0 : startAngle) + sweep * index / steps;
    return {
      x: center.x + radius * Math.cos(angle),
      y: center.y + radius * Math.sin(angle),
    };
  });
}

function samplePolyline(vertices: DxfPreviewVertex[], closed: boolean): DxfPoint[] {
  if (vertices.length < 2) return [];
  const result: DxfPoint[] = [];
  const edgeCount = closed ? vertices.length : vertices.length - 1;
  for (let index = 0; index < edgeCount; index += 1) {
    const start = vertices[index];
    const end = vertices[(index + 1) % vertices.length];
    if (index === 0) result.push({ x: start.x, y: start.y });
    const bulge = Number(start.bulge) || 0;
    if (Math.abs(bulge) < 1e-10) {
      if (!closed || index < edgeCount - 1) result.push({ x: end.x, y: end.y });
      continue;
    }
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const chord = Math.hypot(dx, dy);
    if (!chord) continue;
    const sweep = 4 * Math.atan(bulge);
    const radius = chord * (1 + bulge * bulge) / (4 * Math.abs(bulge));
    const offset = chord * (1 - bulge * bulge) / (4 * bulge);
    const cx = (start.x + end.x) / 2 - dy / chord * offset;
    const cy = (start.y + end.y) / 2 + dx / chord * offset;
    const startAngle = Math.atan2(start.y - cy, start.x - cx);
    const steps = Math.max(8, Math.min(240, Math.ceil(radius * Math.abs(sweep))));
    for (let step = 1; step <= steps; step += 1) {
      if (closed && index === edgeCount - 1 && step === steps) continue;
      const angle = startAngle + sweep * step / steps;
      result.push({ x: cx + radius * Math.cos(angle), y: cy + radius * Math.sin(angle) });
    }
  }
  return result;
}

function sampleSpline(points: DxfPoint[]): DxfPoint[] {
  if (points.length < 3) return points;
  const sampled: DxfPoint[] = [];
  for (let index = 0; index < points.length - 1; index += 1) {
    const p0 = points[Math.max(0, index - 1)];
    const p1 = points[index];
    const p2 = points[index + 1];
    const p3 = points[Math.min(points.length - 1, index + 2)];
    const steps = Math.max(12, Math.min(100, Math.ceil(Math.hypot(p2.x - p1.x, p2.y - p1.y) * 4)));
    for (let step = index === 0 ? 0 : 1; step <= steps; step += 1) {
      const t = step / steps;
      const t2 = t * t;
      const t3 = t2 * t;
      sampled.push({
        x: 0.5 * (
          2 * p1.x + (-p0.x + p2.x) * t +
          (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
          (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3
        ),
        y: 0.5 * (
          2 * p1.y + (-p0.y + p2.y) * t +
          (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 +
          (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3
        ),
      });
    }
  }
  return sampled;
}

function sampleSplineEntity(
  entity: DxfRawEntity
): { points: DxfPoint[]; closed: boolean | undefined } {
  const nativeGeometry = getDxfEntityGeometry({ nativeEntity: entity as NativeDxfEntity });
  if (nativeGeometry.points.length > 1) return nativeGeometry;

  const fitPoints = entity.fitPoints || [];
  const controlPoints = entity.controlPoints || [];
  return {
    points: fitPoints.length > 1 ? fitPoints : sampleSpline(controlPoints),
    closed: Boolean(entity.closed),
  };
}

function normalizeDxfText(value: string): string {
  return String(value)
    .replace(/\\P/g, '\n')
    .replace(/\\[A-Za-z][^;]*;/g, '')
    .replace(/[{}]/g, '')
    .trim();
}

export function convertDxfEntity(entity: DxfRawEntity): ConvertedDxfEntity | null {
  const type = entity.type;
  if (type === 'INSERT' || type === 'DIMENSION') return null;

  if (type === 'LINE') return { type, points: entity.vertices?.slice(0, 2) || [] };
  if (type === 'POINT') return { type, points: entity.position ? [entity.position] : [] };
  if (type === 'LWPOLYLINE' || type === 'POLYLINE') {
    return {
      type,
      points: samplePolyline(entity.vertices || [], Boolean(entity.shape)),
      closed: Boolean(entity.shape),
    };
  }
  if (type === 'ARC' || type === 'CIRCLE') {
    return {
      type,
      points: sampleArc(
        entity.center!,
        entity.radius!,
        entity.startAngle || 0,
        entity.endAngle || 0,
        type === 'CIRCLE'
      ),
      closed: type === 'CIRCLE',
    };
  }
  if (type === 'ELLIPSE') {
    const center = entity.center;
    const axis = entity.majorAxisEndPoint;
    if (!center || !axis) return null;
    const major = Math.hypot(axis.x, axis.y);
    if (!major) return null;
    const start = entity.startAngle || 0;
    const end = entity.endAngle ?? Math.PI * 2;
    let sweep = end - start;
    if (sweep < 0) sweep += Math.PI * 2;
    const count = Math.max(24, Math.min(240, Math.ceil(major * Math.abs(sweep) / 1.5)));
    const rotation = Math.atan2(axis.y, axis.x);
    const minor = major * (entity.axisRatio || 1);
    const points = Array.from({ length: count + 1 }, (_, index) => {
      const angle = start + sweep * index / count;
      const x = major * Math.cos(angle);
      const y = minor * Math.sin(angle);
      return {
        x: center.x + x * Math.cos(rotation) - y * Math.sin(rotation),
        y: center.y + x * Math.sin(rotation) + y * Math.cos(rotation),
      };
    });
    return { type, points, closed: entity.startAngle === undefined && entity.endAngle === undefined };
  }
  if (type === 'SPLINE') {
    const geometry = sampleSplineEntity(entity);
    return geometry.points.length > 1
      ? { type, ...geometry, closed: Boolean(entity.closed) }
      : null;
  }
  if (type === '3DFACE' || type === 'SOLID') {
    const points = (entity.vertices || entity.points || []).filter(
      (point) => Number.isFinite(point.x) && Number.isFinite(point.y)
    );
    return points.length > 1 ? { type, points, closed: points.length > 2 } : null;
  }
  if (type === 'TEXT' || type === 'MTEXT' || type === 'ATTDEF') {
    const position = entity.startPoint || entity.position;
    const text = normalizeDxfText(entity.text || '');
    return position && text ? {
      type: 'TEXT',
      text,
      position,
      rotation: 0,
      height: entity.textHeight || entity.height || 2.5,
    } : null;
  }
  return null;
}
