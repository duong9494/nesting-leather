import { cleanPolygonVertices } from './geometry-cleaner';
import {
    extractDxfDocumentPreviewEntities,
    parseDxfDocument,
} from './dxf-document-preview';
import * as geometry from './dxf-geometry';
import * as contours from './dxf-contours';
import type {
    BlockMetadata,
    Contour,
    DxfResJson,
    InsertInstance,
    NestingPieceData,
    NormalizedDxfGeometry,
    ParsedDxfGeometry,
    Point2D,
} from './dxf-parser-types';

const {
    parseDxfTextMetadata,
    extractInsertTransform,
    applyTransformToVertices,
    normalizeBlockVertices,
    smoothRawVertices,
    getPolygonBounds,
    calculatePolygonArea,
    generateUUIDv4,
    sortVerticesClockwise,
} = geometry;
const {
    getEntityRecords,
    getPairValue,
    getLwPolylineContour,
    getLegacyPolylineContour,
    extractBlockPreviewEntities,
    extractOuterContour,
} = contours;

export {
    parseDxfTextMetadata,
    extractPolylineVertices,
    extractArcAndCircleVertices,
    extractEllipseVertices,
    extractSplineVertices,
    extractHelixVertices,
    extractHatchVertices,
    extractInsertTransform,
    applyTransformToVertices,
    normalizeBlockVertices,
    getPolygonBounds,
    calculatePolygonArea,
    smoothRawVertices,
    generateUUIDv4,
    sortVerticesClockwise,
} from './dxf-geometry';
export {
    extractBlockPreviewEntities,
    extractOuterContour,
} from './dxf-contours';

function addStandaloneEntityContours(
    entityLines: string[],
    geometryData: Pick<
        ParsedDxfGeometry,
        'blocksGeometry' | 'blocksContours' | 'blocksContourOrigins' |
        'blocksPreviewEntities' | 'blocksMetaInfo'
    >,
    patternOnly: boolean
): void {
    const records = getEntityRecords(entityLines);
    const metadata = patternOnly
        ? { pieceName: '', materialName: 'Default', quantity: 1 }
        : parseDxfTextMetadata(entityLines);
    let contourIndex = 0;

    for (let index = 0; index < records.length;) {
        const record = records[index];
        let contour: Contour | null = null;
        let nextIndex = index + 1;

        if (record.type === 'LWPOLYLINE') {
            contour = getLwPolylineContour(record.pairs);
        } else if (record.type === 'POLYLINE') {
            const legacy = getLegacyPolylineContour(records, index);
            contour = legacy.contour;
            nextIndex = legacy.nextIndex;
        }

        index = nextIndex;
        if (patternOnly && contour && !contour.closed && contour.points.length >= 4) {
            const first = contour.points[0];
            const last = contour.points[contour.points.length - 1];
            const coordinateScale = contour.points.reduce(
                (scale, point) => Math.max(scale, Math.abs(point.x), Math.abs(point.y)),
                1
            );
            const tolerance = Math.max(1e-5, coordinateScale * 1e-8);
            if ((first.x - last.x) ** 2 + (first.y - last.y) ** 2 <= tolerance * tolerance) {
                contour = { ...contour, points: contour.points.slice(0, -1), closed: true };
            }
        }
        if (!contour?.closed || contour.points.length < 3) continue;

        const layer = record.pairs.find(([code]) => code === '8')?.[1] || '';
        if (layer.toUpperCase() === 'SHEET_EDGE_LAYER') continue;

        const handle = record.pairs.find(([code]) => code === '5')?.[1];
        const blockCode = `DXF_ENTITY_${handle || contourIndex + 1}`;
        contourIndex += 1;
        const points = contour.points.map(({ x, y }) => ({ x, y }));
        const origin = points.reduce((bounds, point) => ({
            x: Math.min(bounds.x, point.x),
            y: Math.min(bounds.y, point.y),
        }), { x: Infinity, y: Infinity });
        const normalizedPoints = normalizeBlockVertices(points);

        geometryData.blocksGeometry[blockCode] = normalizedPoints;
        geometryData.blocksContours[blockCode] = [normalizedPoints];
        geometryData.blocksContourOrigins[blockCode] = origin;
        geometryData.blocksPreviewEntities[blockCode] = [{
            type: record.type,
            points: normalizedPoints,
            closed: true,
        }];
        geometryData.blocksMetaInfo[blockCode] = {
            name: metadata.pieceName || blockCode,
            material: metadata.materialName,
            quantity: metadata.quantity,
        };
    }
}

/**
 * Lấy danh sách blocks và số lần insert từ document DXF.
 * @param {string} dxfContent
 * @returns {{ blocksGeometry: Record<string, {x:number,y:number}[]>, blocksMetaInfo: Record<string, {name:string, material:string, quantity:number}>, insertCounts: Record<string, number> }}
 */
export function parseDxfGeometry(
    dxfContent = '',
    { patternOnly = false }: { patternOnly?: boolean } = {}
): NormalizedDxfGeometry {
    const lines = dxfContent.split(/\r?\n/).map((line) => line.trim());
    const blocksGeometry: ParsedDxfGeometry['blocksGeometry'] = {};
    const blocksContours: ParsedDxfGeometry['blocksContours'] = {};
    const blocksContourOrigins: ParsedDxfGeometry['blocksContourOrigins'] = {};
    const blocksPreviewEntities: ParsedDxfGeometry['blocksPreviewEntities'] = {};
    const blocksMetaInfo: ParsedDxfGeometry['blocksMetaInfo'] = {};
    const insertCounts: ParsedDxfGeometry['insertCounts'] = {};
    const insertInstances: ParsedDxfGeometry['insertInstances'] = {};
    const standaloneEntityLines: string[] = [];

    let currentSection = '';
    let index = 0;

    while (index < lines.length) {
        const groupCode = lines[index];
        const dataValue = lines[index + 1];

        if (groupCode === '0' && dataValue === 'SECTION') {
            if (lines[index + 2] === '2') currentSection = lines[index + 3];
            index += 4;
            continue;
        }

        if (currentSection === 'BLOCKS' && groupCode === '0' && dataValue === 'BLOCK') {
            let blockName = '';
            let rawVertices: Point2D[] = [];
            const blockLines: string[] = [];
            index += 2;

            while (index < lines.length && !(lines[index] === '0' && lines[index + 1] === 'ENDBLK')) {
                blockLines.push(lines[index]);
                blockLines.push(lines[index + 1]);
                index += 2;
            }

            const metadata = patternOnly
                ? { pieceName: '', materialName: 'Default', quantity: 1 }
                : parseDxfTextMetadata(blockLines);
            const outerContour = extractOuterContour(blockLines);
            const previewEntities = extractBlockPreviewEntities(blockLines);
            const blockOuterContours = outerContour.length > 0 ? [outerContour] : [];
            if (blockOuterContours.length > 0) rawVertices = blockOuterContours[0];

            for (let i = 0; i < blockLines.length - 1 && blockLines[i] !== '0'; i += 2) {
                if (blockLines[i] === '2') {
                    blockName = blockLines[i + 1];
                    break;
                }
            }

            if (blockName && rawVertices.length > 0) {
                const contourOrigin = rawVertices.reduce((origin, vertex) => ({
                    x: Math.min(origin.x, vertex.x),
                    y: Math.min(origin.y, vertex.y),
                }), { x: Infinity, y: Infinity });
                blocksGeometry[blockName] = normalizeBlockVertices(rawVertices);
                blocksContours[blockName] = blockOuterContours.map(normalizeBlockVertices);
                blocksContourOrigins[blockName] = contourOrigin;
                blocksPreviewEntities[blockName] = previewEntities;
                blocksMetaInfo[blockName] = {
                    name: metadata.pieceName || blockName.replace(/_/g, ' '),
                    material: metadata.materialName,
                    quantity: metadata.quantity,
                };
            }

            index += 2;
            continue;
        }

        if (currentSection === 'ENTITIES' && groupCode === '0' && dataValue === 'INSERT') {
            const entityLines: string[] = [];
            let targetBlockRef = '';
            index += 2;

            while (index < lines.length && lines[index] !== '0') {
                entityLines.push(lines[index]);
                entityLines.push(lines[index + 1]);
                if (lines[index] === '2') targetBlockRef = lines[index + 1];
                index += 2;
            }

            if (targetBlockRef) {
                const transform = extractInsertTransform(entityLines);
                if (!insertInstances[targetBlockRef]) insertInstances[targetBlockRef] = [];
                const arrayCount = transform.rowCount * transform.columnCount;
                if (arrayCount > 4096) {
                    throw new Error(`DXF INSERT "${targetBlockRef}" exceeds 4096 array instances.`);
                }
                for (let row = 0; row < transform.rowCount; row += 1) {
                    for (let column = 0; column < transform.columnCount; column += 1) {
                        insertInstances[targetBlockRef].push({
                            x: transform.x + column * transform.columnSpacing,
                            y: transform.y + row * transform.rowSpacing,
                            rotation: transform.rotation,
                            scaleX: transform.scaleX,
                            scaleY: transform.scaleY,
                        });
                    }
                }
                insertCounts[targetBlockRef] = (insertCounts[targetBlockRef] || 0) + arrayCount;
            }
            continue;
        }

        if (
            currentSection === 'ENTITIES' &&
            groupCode === '0' &&
            dataValue !== 'ENDSEC' &&
            dataValue !== 'SECTION'
        ) {
            standaloneEntityLines.push('0', dataValue);
            index += 2;
            while (index < lines.length && lines[index] !== '0') {
                standaloneEntityLines.push(lines[index], lines[index + 1]);
                index += 2;
            }
            continue;
        }

        index += 2;
    }

    if (Object.keys(blocksGeometry).length === 0 && standaloneEntityLines.length > 0) {
        addStandaloneEntityContours(standaloneEntityLines, {
            blocksGeometry,
            blocksContours,
            blocksContourOrigins,
            blocksPreviewEntities,
            blocksMetaInfo,
        }, patternOnly);
    }

    return {
        blocksGeometry,
        blocksContours,
        blocksContourOrigins,
        blocksPreviewEntities,
        blocksMetaInfo,
        insertCounts,
        insertInstances
    };
}

/**
 * Xây dựng object piece chuẩn theo cấu trúc dxfres.json.
 * @param {string} blockCode
 * @param {{x:number,y:number}[]} rawPoints
 * @param {{name:string, material:string}} meta
 * @param {number} index
 * @param {number} quantity
 * @returns {Object}
 */
export function buildPieceFromBlock(
    blockCode: string,
    rawPoints: Point2D[],
    meta: Partial<BlockMetadata>,
    index: number,
    quantity = 1
): NestingPieceData {
    const orderedPoints = sortVerticesClockwise(smoothRawVertices(rawPoints));
    const polygonPoints = cleanPolygonVertices(orderedPoints, 0.000001);
    const bounds = getPolygonBounds(polygonPoints);
    const partArea = calculatePolygonArea(polygonPoints);
    const formattedCode = `U${String(index + 1).padStart(4, '0')}`;
    const cleanMaterial = String(meta.material || 'Default').trim();
    const pieceName = String(meta.name || blockCode).trim();

    return {
        uid: generateUUIDv4(),
        code: formattedCode,
        index,
        name: pieceName.toUpperCase(),
        polygon: polygonPoints,
        rawVertices: polygonPoints,
        vertices: polygonPoints,
        length: bounds.length,
        width: bounds.width,
        area: partArea,
        material: cleanMaterial,
        pieceinfo: {
            piecename: pieceName.toUpperCase(),
            quantity: quantity || 1,
            material: cleanMaterial,
            mirror: false,
        },
        orientation: 'free',
    };
}

/**
 * Hàm convert tệp DXF sơ đồ về cấu trúc dữ liệu JSON rập phẳng thô.
 * @param {string} dxfContent
 * @param {string} originalFilename
 * @returns {Object}
 */
export function convertDxfToDxfResJson(
    dxfContent: string,
    originalFilename = 'CDC19_san xuat.dxf'
): DxfResJson {
    const sourceLines = dxfContent.split(/\r?\n/).map((line) => line.trim());
    const fileMetadata = parseDxfTextMetadata(sourceLines);
    const patternOnly = !fileMetadata.pieceName && fileMetadata.materialName === 'Default';
    const dxfDocument = patternOnly ? null : parseDxfDocument(dxfContent);
    const {
        blocksGeometry,
        blocksContours,
        blocksContourOrigins,
        blocksPreviewEntities,
        blocksMetaInfo,
        insertCounts,
        insertInstances
    } = parseDxfGeometry(dxfContent, { patternOnly });
    const fallbackPreviewByBlock = new Map(
        Object.entries(blocksPreviewEntities).map(([name, entities]) => [
            name.toLowerCase(),
            entities.filter((entity) => entity.type === 'HELIX'),
        ])
    );
    const piecesArray: NestingPieceData[] = [];

    Object.keys(blocksGeometry).forEach((blockCode) => {
        const blockPolygons = blocksContours[blockCode] || [blocksGeometry[blockCode] || []];
        const meta = blocksMetaInfo[blockCode] || { name: blockCode, material: 'Default' };
        const transforms = insertInstances[blockCode] || [{ x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 }];

        transforms.forEach((transform, transformIndex) => {
            blockPolygons.forEach((rawPoints) => {
                const transformedPoints = applyTransformToVertices(rawPoints, transform);
                const piece = buildPieceFromBlock(
                    blockCode,
                    transformedPoints,
                    meta,
                    piecesArray.length,
                    meta.quantity || 1
                );
                piece['dxfRawVertices'] = transformedPoints.map(({ x, y }) => ({ x, y }));
                const previewEntities = dxfDocument
                    ? extractDxfDocumentPreviewEntities(
                        dxfDocument,
                        blockCode,
                        transform,
                        fallbackPreviewByBlock,
                        blocksContourOrigins[blockCode]
                    )
                    : [];
                piece['dxfPreviewEntities'] = (
                    previewEntities.length > 0
                        ? previewEntities
                        : blocksPreviewEntities[blockCode] || []
                ).filter((entity) => !patternOnly || !['TEXT', 'MTEXT', 'ATTDEF', 'ATTRIB'].includes(
                    entity.type.toUpperCase()
                ));
                piece['patternOnly'] = patternOnly;
                piece['_insertIndex'] = transformIndex;
                piecesArray.push(piece);
            });
        });

        if (insertCounts[blockCode] > 0 && transforms.length !== insertCounts[blockCode]) {
            console.warn(
                `DXF block "${blockCode}" reports ${insertCounts[blockCode]} INSERT entities, but ${transforms.length} transforms were parsed.`
            );
        }
    });

    return {
        succeed: true,
        message: 'Message.Success',
        traceid: 'dxf_parsed_' + generateUUIDv4().substring(0, 8),
        data: {
            pieces: piecesArray,
            units: 'Unitless',
            filename: originalFilename,
            status: 'Completed',
            createdat: new Date().toISOString(),
        },
    };
}
