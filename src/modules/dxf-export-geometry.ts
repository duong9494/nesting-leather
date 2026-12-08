import type {
  DxfPlacedPart,
  DxfPoint,
  DxfPreviewEntity,
  DxfSourcePart,
  NativeDxfExportEntity,
} from './dxf-export-types';

export function getSourceVertices(sourcePart?: DxfSourcePart): DxfPoint[] {
    return sourcePart?.rawVertices || sourcePart?.vertices || sourcePart?.polygon || [];
}

export function getBounds(vertices: DxfPoint[]): { minX: number; minY: number } {
    return vertices.reduce((bounds, vertex) => ({
        minX: Math.min(bounds.minX, vertex.x),
        minY: Math.min(bounds.minY, vertex.y),
    }), { minX: Infinity, minY: Infinity });
}

export function getFullBounds(vertices: DxfPoint[]): {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
} {
    return vertices.reduce((bounds, vertex) => ({
        minX: Math.min(bounds.minX, vertex.x),
        minY: Math.min(bounds.minY, vertex.y),
        maxX: Math.max(bounds.maxX, vertex.x),
        maxY: Math.max(bounds.maxY, vertex.y),
    }), { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });
}

function getPolygonArea(vertices: DxfPoint[]): number {
    return Math.abs(vertices.reduce((area, vertex, index) => {
        const next = vertices[(index + 1) % vertices.length];
        return area + vertex.x * next.y - next.x * vertex.y;
    }, 0) / 2);
}

function distanceToSegment(point: DxfPoint, start: DxfPoint, end: DxfPoint): number {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const lengthSquared = dx * dx + dy * dy;
    if (lengthSquared === 0) return Math.hypot(point.x - start.x, point.y - start.y);
    const projection = Math.max(0, Math.min(1,
        ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared
    ));
    return Math.hypot(point.x - (start.x + projection * dx), point.y - (start.y + projection * dy));
}

function isPointOnContour(point: DxfPoint, contour: DxfPoint[], tolerance: number): boolean {
    return contour.some((start, index) => (
        distanceToSegment(point, start, contour[(index + 1) % contour.length]) <= tolerance
    ));
}

function isSameContour(candidate: DxfPoint[], source: DxfPoint[]): boolean {
    if (candidate.length < 3 || source.length < 3) return false;
    const candidateBounds = getFullBounds(candidate);
    const sourceBounds = getFullBounds(source);
    const diagonal = Math.hypot(
        sourceBounds.maxX - sourceBounds.minX,
        sourceBounds.maxY - sourceBounds.minY
    );
    const tolerance = Math.max(0.1, diagonal * 0.001);
    if ((['minX', 'minY', 'maxX', 'maxY'] as const).some((key) => (
        Math.abs(candidateBounds[key] - sourceBounds[key]) > tolerance
    ))) return false;

    const candidateArea = getPolygonArea(candidate);
    const sourceArea = getPolygonArea(source);
    if (!candidateArea || !sourceArea || Math.abs(candidateArea - sourceArea) / sourceArea > 0.01) {
        return false;
    }

    return candidate.every((point) => isPointOnContour(point, source, tolerance)) &&
        source.every((point) => isPointOnContour(point, candidate, tolerance));
}

export function rotateVerticesAroundCenter(
    vertices: DxfPoint[],
    angleDegrees: number,
    center: DxfPoint
): DxfPoint[] {
    const angle = angleDegrees * Math.PI / 180;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    return vertices.map((vertex) => {
        const dx = vertex.x - center.x;
        const dy = vertex.y - center.y;
        return {
            ...vertex,
            x: center.x + dx * cos - dy * sin,
            y: center.y + dx * sin + dy * cos,
        };
    });
}

export function findNativeOutlineEntity(
    entities: DxfPreviewEntity[],
    sourceVertices: DxfPoint[]
): (DxfPreviewEntity & { nativeEntity: NativeDxfExportEntity }) | null {
    return entities.find((entity): entity is DxfPreviewEntity & {
        nativeEntity: NativeDxfExportEntity;
    } => {
        const native = entity.nativeEntity;
        if (
            native?.type !== 'LWPOLYLINE' ||
            !native.closed ||
            !Array.isArray(native.vertices) ||
            native.vertices.length < 3
        ) return false;
        return isSameContour(native.vertices, sourceVertices);
    }) || null;
}

export function isContourEntity(
    entity: DxfPreviewEntity,
    rotatedSourceVertices: DxfPoint[],
    tolerance: number
): boolean {
    const points = entity.points || [];
    if (points.length < 2) return false;
    const segmentCount = entity.closed ? points.length : points.length - 1;
    for (let index = 0; index < segmentCount; index += 1) {
        const start = points[index];
        const end = points[(index + 1) % points.length];
        for (const fraction of [0, 0.25, 0.5, 0.75, 1]) {
            const sample = {
                x: start.x + (end.x - start.x) * fraction,
                y: start.y + (end.y - start.y) * fraction,
            };
            if (!isPointOnContour(sample, rotatedSourceVertices, tolerance)) return false;
        }
    }
    return true;
}

function rotatePoint(point: DxfPoint, center: DxfPoint, angle: number): DxfPoint {
    const radians = angle * Math.PI / 180;
    const dx = point.x - center.x;
    const dy = point.y - center.y;
    return {
        x: center.x + dx * Math.cos(radians) - dy * Math.sin(radians),
        y: center.y + dx * Math.sin(radians) + dy * Math.cos(radians),
    };
}

export function getSourceEntities(
    part: DxfPlacedPart,
    sourcePart: DxfSourcePart | undefined,
    angle: number,
    sourceVertices: DxfPoint[]
): DxfPreviewEntity[] {
    const sourceEntities = part.sourcePreviewEntities?.length
        ? part.sourcePreviewEntities
        : part.previewEntities?.length
            ? part.previewEntities
            : sourcePart?.previewEntities;
    if (!Array.isArray(sourceEntities)) return [];
    if (!part.sourcePreviewEntities?.length && part.previewEntities?.length) return part.previewEntities;
    if (angle === 0) return sourceEntities;

    const center = {
        x: sourceVertices.reduce((sum, vertex) => sum + vertex.x, 0) / sourceVertices.length,
        y: sourceVertices.reduce((sum, vertex) => sum + vertex.y, 0) / sourceVertices.length,
    };
    return sourceEntities.map((entity) => ({
        ...entity,
        points: entity.points?.map((point) => rotatePoint(point, center, angle)),
        position: entity.position ? rotatePoint(entity.position, center, angle) : undefined,
        rotation: entity.rotation === undefined ? undefined : entity.rotation + angle,
    }));
}

export function rotateNativeEntity(
    entity: NativeDxfExportEntity,
    center: DxfPoint,
    angle: number
): NativeDxfExportEntity {
    const rotatePoint = (point: DxfPoint): DxfPoint => {
        const radians = angle * Math.PI / 180;
        const dx = point.x - center.x;
        const dy = point.y - center.y;
        return {
            ...point,
            x: center.x + dx * Math.cos(radians) - dy * Math.sin(radians),
            y: center.y + dx * Math.sin(radians) + dy * Math.cos(radians),
        };
    };
    const rotateVector = (point: DxfPoint): DxfPoint => {
        const radians = angle * Math.PI / 180;
        return {
            ...point,
            x: point.x * Math.cos(radians) - point.y * Math.sin(radians),
            y: point.x * Math.sin(radians) + point.y * Math.cos(radians),
        };
    };

    return {
        ...entity,
        center: entity.center ? rotatePoint(entity.center) : undefined,
        position: entity.position ? rotatePoint(entity.position) : undefined,
        vertices: entity.vertices?.map(rotatePoint),
        controlPoints: entity.controlPoints?.map(rotatePoint),
        fitPoints: entity.fitPoints?.map(rotatePoint),
        majorAxisEndPoint: entity.majorAxisEndPoint
            ? rotateVector(entity.majorAxisEndPoint)
            : undefined,
        startAngle: entity.startAngle === undefined || entity.type !== 'ARC'
            ? entity.startAngle
            : entity.startAngle + angle,
        endAngle: entity.endAngle === undefined || entity.type !== 'ARC'
            ? entity.endAngle
            : entity.endAngle + angle,
        rotation: entity.rotation === undefined ? undefined : entity.rotation + angle,
    };
}
