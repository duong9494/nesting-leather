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
  DxfSourcePart,
  NativeDxfExportEntity,
} from './dxf-export-types';

function appendText(
    lines: string[],
    text: string,
    x: number,
    y: number,
    height: number,
    handle: number,
    rotation = 0,
    alignment: 'left' | 'middle-center' = 'middle-center'
): void {
    const value = String(text || '').replace(/\s+/g, ' ').trim();
    if (value.length > 255) {
        throw new RangeError('Cannot export DXF metadata: TEXT values must not exceed 255 characters.');
    }
    lines.push(
        '  0\nTEXT\n',
        `  5\n${handle.toString(16).toUpperCase()}\n`,
        '100\nAcDbEntity\n  8\nINFO\n100\nAcDbText\n',
        ` 10\n${x.toFixed(4)}\n`,
        ` 20\n${y.toFixed(4)}\n`,
        ' 30\n0.0\n',
        ` 40\n${height.toFixed(4)}\n`,
        ` 50\n${rotation.toFixed(4)}\n`,
        `  1\n${value}\n`
    );
    if (alignment === 'left') {
        lines.push(' 72\n0\n 73\n0\n');
        return;
    }
    lines.push(
        ' 72\n4\n',
        ` 11\n${x.toFixed(4)}\n`,
        ` 21\n${y.toFixed(4)}\n`,
        ' 31\n0.0\n'
    );
}

function isPartIdentifier(text: string): boolean {
    return /^#\s*\d+$/.test(String(text || '').replace(/\s+/g, ' ').trim());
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
    if (type === 'POINT' && entity.position) {
        header('AcDbPoint');
        appendPoint(10, entity.position);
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
    if (type === 'TEXT' && entity.position && entity.text) {
        const position = toDxfPoint(entity.position);
        lines.push(
            `  0\nTEXT\n`,
            `  5\n${handle.toString(16).toUpperCase()}\n`,
            `100\nAcDbEntity\n  8\nNested_Layer\n100\nAcDbText\n`,
            ` 10\n${position.x.toFixed(4)}\n`, // Điểm chèn gốc X
            ` 20\n${position.y.toFixed(4)}\n`, // Điểm chèn gốc Y
            ` 30\n0.0\n`,
            ` 40\n${(Number(entity.height) || 2.5).toFixed(4)}\n`,
            ` 50\n0.0\n`, // Khóa góc xoay bằng 0.0 cố định nằm ngang
            `  1\n${String(entity.text).replace(/\r?\n/g, ' ')}\n`,
            `100\nAcDbText\n`, // THÊM KHÔI PHỤC: Khai báo nhãn subclass cho căn lề dữ liệu
            ` 72\n4\n`,        // Số 4 ứng với căn lề Middle (Giữa tâm chữ)
            ` 11\n${position.x.toFixed(4)}\n`, // Tọa độ đích điểm căn chỉnh X phải trùng điểm gốc
            ` 21\n${position.y.toFixed(4)}\n`, // Tọa độ đích điểm căn chỉnh Y phải trùng điểm gốc
            ` 31\n0.0\n`
        );
        return true;
    }

    if (type === 'MTEXT' && entity.position && entity.text) {
        const position = toDxfPoint(entity.position);
        const text = String(entity.text);
        const chunks = text.match(/[\s\S]{1,250}/g) || [''];
        lines.push(
            '  0\nMTEXT\n',
            `  5\n${handle.toString(16).toUpperCase()}\n`,
            '100\nAcDbEntity\n  8\nNested_Layer\n100\nAcDbMText\n',
            ` 10\n${position.x.toFixed(4)}\n`,
            ` 20\n${position.y.toFixed(4)}\n`,
            ' 30\n0.0\n',
            ` 40\n${(Number(entity.height) || 2.5).toFixed(4)}\n`,
            ` 41\n${(Number(entity.width) || 0).toFixed(4)}\n`,
            ` 71\n5\n`, // CHỈNH SỬA: Ép cứng attachmentPoint = 5 (Middle Center)
            ` 50\n0.0\n`
        );
        chunks.slice(0, -1).forEach((chunk) => lines.push(`  3\n${chunk}\n`));
        lines.push(`  1\n${chunks[chunks.length - 1]}\n`);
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
        '  0\nTABLE\n  2\nLAYER\n 70\n3\n',
        '  0\nLAYER\n  2\nSheet_Edge_Layer\n 70\n0\n 62\n8\n  6\nCONTINUOUS\n',
        '  0\nLAYER\n  2\nNested_Layer\n 70\n0\n 62\n7\n  6\nCONTINUOUS\n',
        '  0\nLAYER\n  2\nINFO\n 70\n0\n 62\n7\n  6\nCONTINUOUS\n',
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
            if (entity === nativeOutline || isContourEntity(entity, rotatedSourceVertices, contourTolerance)) {
                continue;
            }
            if (entity.nativeEntity && entity.type !== 'TEXT' && entity.type !== 'MTEXT') {
                const nativeEntity = rotateNativeEntity(entity.nativeEntity, sourceCenter, angle);
                if (appendNativeEntity(dxfLines, nativeEntity, toDxfPoint, entityHandle)) {
                    entityHandle += 1;
                    continue;
                }
            }
            if (entity.text && entity.position) {
                let finalDxfPoint = toDxfPoint(entity.position);

                if (!isPartIdentifier(entity.text) && Array.isArray(rotatedVertices) && rotatedVertices.length >= 3) {
                    let minPieceX = Infinity, minPieceY = Infinity;
                    let maxPieceX = -Infinity, maxPieceY = -Infinity;

                    // 1. Tính toán khung bao của chi tiết rập thực tế trên sơ đồ
                    rotatedVertices.forEach(pt => {
                        const dxfPt = toDxfPoint(pt);
                        if (dxfPt.x < minPieceX) minPieceX = dxfPt.x;
                        if (dxfPt.x > maxPieceX) maxPieceX = dxfPt.x;
                        if (dxfPt.y < minPieceY) minPieceY = dxfPt.y;
                        if (dxfPt.y > maxPieceY) maxPieceY = dxfPt.y;
                    });

                    const centerX = (minPieceX + maxPieceX) / 2;
                    const centerY = (minPieceY + maxPieceY) / 2;

                    // 2. Lọc toàn bộ chữ của phôi hiện tại để thực hiện giãn dòng
                    const siblingTexts = sourceEntities.filter(
                        (e) => e.text && e.position && !isPartIdentifier(e.text)
                    );
                    const textIndex = siblingTexts.indexOf(entity);
                    const totalTexts = siblingTexts.length;

                    const textHeight = Math.max(0.1, Number(entity.height) || 2.5);
                    const lineSpacing = textHeight * 1.5; // Khoảng cách dòng cách nhau
                    
                    const totalHeight = (totalTexts - 1) * lineSpacing;
                    const offsetY = (totalHeight / 2) - (textIndex * lineSpacing);

                    finalDxfPoint = {
                        x: centerX,
                        y: centerY - offsetY // CHỈNH SỬA: Đổi thành dấu trừ (-) để chữ xếp lớp từ trên xuống dưới theo đúng hệ tọa độ CAD
                    };
                }

                // 3. Gọi hàm xuất TEXT chuẩn đã bổ sung mã căn giữa Middle Center (mã 72 và điểm chèn 11,21)
                appendText(
                    dxfLines,
                    entity.text,
                    finalDxfPoint.x,
                    finalDxfPoint.y,
                    Math.max(0.1, Number(entity.height) || 2.5),
                    entityHandle++,
                    0 // Khóa góc xoay bằng 0.0 nằm ngang phẳng
                );
                continue;
            }

            const points = (entity.points || []).map(toDxfPoint);
            if (entity.type === 'POINT' && points.length === 1) {
                dxfLines.push(
                    '  0\nPOINT\n',
                    `  5\n${(entityHandle++).toString(16).toUpperCase()}\n`,
                    '100\nAcDbEntity\n  8\nNested_Layer\n100\nAcDbPoint\n',
                    ` 10\n${points[0].x.toFixed(4)}\n`,
                    ` 20\n${points[0].y.toFixed(4)}\n`,
                    ' 30\n0.0\n'
                );
                continue;
            }
            appendPolyline(dxfLines, points, Boolean(entity.closed), entityHandle++);
        }
    }

    const formatDimension = (value: number): string => Number.isInteger(value)
        ? String(value)
        : String(Number(value.toFixed(2)));
    appendText(
        dxfLines,
        `${formatDimension(sheetWidthMM)} x ${formatDimension(sheetHeightMM)} mm · ${sheetCount} sheet${sheetCount === 1 ? '' : 's'}`,
        0,
        -12,
        8,
        entityHandle++,
        0,
        'left'
    );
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
