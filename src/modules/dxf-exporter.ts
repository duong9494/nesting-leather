import { NESTING_SHEET_GAP_MM } from '../store/config-defaults';
import {
  findNativeOutlineEntity,
  getBounds,
  getFullBounds,
  getSourceEntities,
  getSourceVertices,
  isContourEntity,
  rotateNativeEntity,
  rotateVerticesAroundCenter,
} from './dxf-export-geometry';
import type {
  DxfExportConfig,
  DxfExportResult,
  DxfPlacedPart,
  DxfPoint,
  DxfPreviewEntity,
  DxfSourcePart,
  NativeDxfExportEntity,
} from './dxf-export-types';

const NON_CUTTING_ENTITY_TYPES = new Set([
    'TEXT',
    'MTEXT',
    'ATTDEF',
    'ATTRIB',
    'POINT',
]);

function isNonCuttingEntity(entity: DxfPreviewEntity): boolean {
    return NON_CUTTING_ENTITY_TYPES.has(entity.type.toUpperCase()) ||
        NON_CUTTING_ENTITY_TYPES.has(entity.nativeEntity?.type.toUpperCase() || '');
}

function appendPolyline(lines: string[], points: DxfPoint[], closed: boolean, handle: number): void {
    if (!Array.isArray(points) || points.length < 2) return;

    lines.push(
        '  0\nLWPOLYLINE\n',
        `  5\n${handle.toString(16).toUpperCase()}\n`,
        '100\nAcDbEntity\n  8\nNested_Layer\n100\nAcDbPolyline\n',
        ` 90\n${points.length}\n`,
        ` 70\n${closed ? 1 : 0}\n`
    );
    for (const point of points) {
        lines.push(` 10\n${point.x.toFixed(4)}\n`, ` 20\n${point.y.toFixed(4)}\n`);
    }
}

function appendNativeEntity(
    lines: string[],
    entity: NativeDxfExportEntity,
    toDxfPoint: (point: DxfPoint) => DxfPoint,
    handle: number
): boolean {
    const type = entity.type;
    const header = (subclass: string): void => { lines.push(
        `  0\n${type}\n`,
        `  5\n${handle.toString(16).toUpperCase()}\n`,
        `100\nAcDbEntity\n  8\nNested_Layer\n100\n${subclass}\n`
    ); };
    const appendPoint = (code: number, point: DxfPoint): void => {
        const transformed = toDxfPoint(point);
        lines.push(` ${code}\n${transformed.x.toFixed(4)}\n`, ` ${code + 10}\n${transformed.y.toFixed(4)}\n`);
        if (point.z !== undefined) lines.push(` ${code + 20}\n${Number(point.z).toFixed(4)}\n`);
    };

    if (type === 'LINE' && entity.vertices && entity.vertices.length >= 2) {
        header('AcDbLine');
        appendPoint(10, entity.vertices[0]);
        appendPoint(11, entity.vertices[1]);
        return true;
    }
    if (
        (type === 'CIRCLE' || type === 'ARC') &&
        entity.center &&
        Number.isFinite(entity.radius) &&
        entity.radius !== undefined
    ) {
        header(type === 'ARC' ? 'AcDbCircle\n100\nAcDbArc' : 'AcDbCircle');
        appendPoint(10, entity.center);
        lines.push(` 40\n${entity.radius.toFixed(4)}\n`);
        if (type === 'ARC') {
            lines.push(
                ` 50\n${(-Number(entity.endAngle)).toFixed(4)}\n`,
                ` 51\n${(-Number(entity.startAngle)).toFixed(4)}\n`
            );
        }
        return true;
    }
    if (type === 'LWPOLYLINE' && entity.vertices && entity.vertices.length >= 2) {
        header('AcDbPolyline');
        lines.push(` 90\n${entity.vertices.length}\n`, ` 70\n${entity.closed ? 1 : 0}\n`);
        for (const vertex of entity.vertices) {
            const point = toDxfPoint(vertex);
            lines.push(` 10\n${point.x.toFixed(4)}\n`, ` 20\n${point.y.toFixed(4)}\n`);
            if (vertex.bulge !== undefined) lines.push(` 42\n${(-vertex.bulge).toFixed(8)}\n`);
        }
        return true;
    }
    if (type === 'ELLIPSE' && entity.center && entity.majorAxisEndPoint) {
        header('AcDbEllipse');
        appendPoint(10, entity.center);
        const axis = entity.majorAxisEndPoint;
        lines.push(
            ` 11\n${axis.x.toFixed(4)}\n`,
            ` 21\n${(-axis.y).toFixed(4)}\n`,
            ` 31\n${Number(axis.z || 0).toFixed(4)}\n`,
            ` 40\n${Number(entity.axisRatio || 1).toFixed(8)}\n`,
            ` 41\n${(-Number(entity.endAngle ?? Math.PI * 2)).toFixed(8)}\n`,
            ` 42\n${(-Number(entity.startAngle || 0)).toFixed(8)}\n`
        );
        return true;
    }
    if (
        type === 'SPLINE' &&
        ((entity.controlPoints?.length ?? 0) > 1 || (entity.fitPoints?.length ?? 0) > 1)
    ) {
        const controlPoints = entity.controlPoints || [];
        const fitPoints = entity.fitPoints || [];
        const knots = entity.knotValues || [];
        const flags = (entity.closed ? 1 : 0) | (entity.periodic ? 2 : 0) | (entity.rational ? 4 : 0);
        header('AcDbSpline');
        lines.push(
            ` 70\n${flags}\n`,
            ` 71\n${Number(entity.degreeOfSplineCurve) || 3}\n`,
            ` 72\n${knots.length}\n`,
            ` 73\n${controlPoints.length}\n`,
            ` 74\n${fitPoints.length}\n`
        );
        for (const knot of knots) lines.push(` 40\n${Number(knot).toFixed(8)}\n`);
        for (const point of controlPoints) appendPoint(10, point);
        for (const point of fitPoints) appendPoint(11, point);
        return true;
    }
    return false;
}

/**
 * Export placed outlines and source DXF detail geometry in one shared coordinate frame.
 */
export function createDxfBlob(
    placedParts: DxfPlacedPart[],
    sourceParts: DxfSourcePart[],
    config: DxfExportConfig
): DxfExportResult | null {
    if (!placedParts || placedParts.length === 0) return null;

    const { sheetWidthMM, sheetHeightMM, CURRENT_SCALE } = config;
    if (!(CURRENT_SCALE > 0) || !(sheetWidthMM > 0) || !(sheetHeightMM > 0)) {
        throw new RangeError('Cannot export nesting: sheet dimensions and scale must be positive.');
    }

    const sourceByCode = new Map(
        (sourceParts || []).map((part) => [String(part.code), part])
    );
    const sheetCount = placedParts.reduce(
        (count, part) => Math.max(count, (Number(part.sheetIndex) || 0) + 1),
        1
    );
    const sheetGapPX = Math.ceil(NESTING_SHEET_GAP_MM * CURRENT_SCALE);
    const sheetStrideMM = ((Number(config.widthPX) || Math.ceil(sheetWidthMM * CURRENT_SCALE)) +
        sheetGapPX) / CURRENT_SCALE;
    const dxfLines = [
        '  0\nSECTION\n  2\nHEADER\n  0\nENDSEC\n',
        '  0\nSECTION\n  2\nTABLES\n',
        '  0\nTABLE\n  2\nLAYER\n 70\n2\n',
        '  0\nLAYER\n  2\nSheet_Edge_Layer\n 70\n0\n 62\n8\n  6\nCONTINUOUS\n',
        '  0\nLAYER\n  2\nNested_Layer\n 70\n0\n 62\n7\n  6\nCONTINUOUS\n',
        '  0\nENDTAB\n  0\nENDSEC\n',
        '  0\nSECTION\n  2\nENTITIES\n',
    ];
    let entityHandle = 1;

    for (let index = 0; index < sheetCount; index += 1) {
        const offsetX = index * sheetStrideMM;
        dxfLines.push(
            '  0\nLWPOLYLINE\n',
            `  5\n${(entityHandle++).toString(16).toUpperCase()}\n`,
            '100\nAcDbEntity\n  8\nSheet_Edge_Layer\n100\nAcDbPolyline\n 90\n4\n 70\n1\n',
            ` 10\n${offsetX.toFixed(4)}\n20\n0.0\n`,
            ` 10\n${(offsetX + sheetWidthMM).toFixed(4)}\n20\n0.0\n`,
            ` 10\n${(offsetX + sheetWidthMM).toFixed(4)}\n20\n${sheetHeightMM.toFixed(4)}\n`,
            ` 10\n${offsetX.toFixed(4)}\n20\n${sheetHeightMM.toFixed(4)}\n`
        );
    }

    const placedCounts = new Map();
    for (const part of placedParts) {
        const sourceCode = String(part.handle || part.uid?.split('_instance_')[0] || '');
        placedCounts.set(sourceCode, (placedCounts.get(sourceCode) || 0) + 1);
    }

    const configuredPaddingMM = Number(config.paddingMM) || 1.0;
    for (const part of placedParts) {
        const sourceCode = String(part.handle || part.uid?.split('_instance_')[0] || '');
        const sourcePart = sourceByCode.get(sourceCode);
        const sourceVertices = sourcePart?.previewVertices || getSourceVertices(sourcePart);
        if (!Array.isArray(sourceVertices) || sourceVertices.length < 3) {
            throw new Error(`Cannot export placed part "${sourceCode}": source geometry was not found.`);
        }

        const angle = Number(part.rotation);
        if (!Number.isFinite(Number(part.x)) || !Number.isFinite(Number(part.y)) || !Number.isFinite(angle)) {
            throw new TypeError(`Cannot export placed part "${sourceCode}": nesting position or rotation is invalid.`);
        }
        const placementPixelY = Number(part.y);
        const placementHeight = Number(part.h);
        if (!Number.isFinite(placementHeight) || placementHeight < 0) {
            throw new TypeError(`Cannot export placed part "${sourceCode}": nesting height is invalid.`);
        }
        const rotatedVertices = Array.isArray(part.rawVertices) && part.rawVertices.length >= 3
            ? part.rawVertices
            : rotateVerticesAroundCenter(sourceVertices, angle, part.rotationCenter || {
                x: sourceVertices.reduce((sum, vertex) => sum + vertex.x, 0) / sourceVertices.length,
                y: sourceVertices.reduce((sum, vertex) => sum + vertex.y, 0) / sourceVertices.length,
            });
        const { minX, minY } = getBounds(rotatedVertices);
        const placementX = Number(part.x) / CURRENT_SCALE;
        const placementY = Number(part.y) / CURRENT_SCALE;
        const partPaddingMM = part.paddingPX !== undefined && Number.isFinite(Number(part.paddingPX))
            ? Number(part.paddingPX) / CURRENT_SCALE
            : configuredPaddingMM;
        const sourceCenter = part.rotationCenter || {
            x: sourceVertices.reduce((sum, vertex) => sum + vertex.x, 0) / sourceVertices.length,
            y: sourceVertices.reduce((sum, vertex) => sum + vertex.y, 0) / sourceVertices.length,
        };

        // Kiểm tra chặn lỗi dữ liệu rỗng (Infinity) khi dừng đột ngột
        const safeMinX = Number.isFinite(minX) ? minX : 0;
        const safeMinY = Number.isFinite(minY) ? minY : 0;

        const toDxfPoint = (point: DxfPoint): DxfPoint => ({
            x: placementX + point.x - safeMinX + partPaddingMM,
            y: sheetHeightMM - (placementY + point.y - safeMinY + partPaddingMM),
        });

        const sourceEntities = getSourceEntities(part, sourcePart, angle, sourceVertices);
        const nativeOutline = findNativeOutlineEntity(sourceEntities, sourceVertices);
        const rotatedSourceVertices = rotateVerticesAroundCenter(sourceVertices, angle, sourceCenter);
        const sourceBounds = getFullBounds(sourceVertices);
        const contourTolerance = Math.max(
            0.1,
            Math.hypot(sourceBounds.maxX - sourceBounds.minX, sourceBounds.maxY - sourceBounds.minY) * 0.001
        );
        if (nativeOutline) {
            const nativeEntity = rotateNativeEntity(nativeOutline.nativeEntity, sourceCenter, angle);
            if (!appendNativeEntity(dxfLines, nativeEntity, toDxfPoint, entityHandle)) {
                appendPolyline(dxfLines, rotatedVertices.map(toDxfPoint), true, entityHandle);
            }
            entityHandle += 1;
        } else {
            appendPolyline(dxfLines, rotatedVertices.map(toDxfPoint), true, entityHandle++);
        }

        for (const entity of sourceEntities) {
            if (isNonCuttingEntity(entity)) continue;
            if (entity === nativeOutline || isContourEntity(entity, rotatedSourceVertices, contourTolerance)) {
                continue;
            }
            if (entity.nativeEntity) {
                const nativeEntity = rotateNativeEntity(entity.nativeEntity, sourceCenter, angle);
                if (appendNativeEntity(dxfLines, nativeEntity, toDxfPoint, entityHandle)) {
                    entityHandle += 1;
                    continue;
                }
            }
            const points = (entity.points || []).map(toDxfPoint);
            appendPolyline(dxfLines, points, Boolean(entity.closed), entityHandle++);
        }
    }

    dxfLines.push('  0\nENDSEC\n  0\nEOF\n');

    return {
        blob: new Blob([dxfLines.join('')], { type: 'application/dxf' }),
        filename: `nesting_output_${Date.now()}.dxf`,
    };
}

export function exportToDXF(
    placedParts: DxfPlacedPart[],
    sourceParts: DxfSourcePart[],
    config: DxfExportConfig
): string | null {
    const result = createDxfBlob(placedParts, sourceParts, config);
    if (!result) return null;

    const link = document.createElement('a');
    const objectUrl = URL.createObjectURL(result.blob);
    link.href = objectUrl;
    link.download = result.filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    return result.filename;
}
