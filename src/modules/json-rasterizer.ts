
import { getPieceColorByCode } from '../utils/piece-color';
import type {
    NestingPart,
    RasterizedPart,
} from '../workers/nesting-contracts';

interface Point {
    x: number;
    y: number;
    [key: string]: unknown;
}

interface RasterizerNativeEntity {
    type?: string;
    vertices?: Point[];
    position?: Point;
    startPoint?: Point;
    center?: Point;
    majorAxisEndPoint?: Point;
    controlPoints?: Point[];
    fitPoints?: Point[];
    startAngle?: number;
    endAngle?: number;
    rotation?: number;
    [key: string]: unknown;
}

interface RasterizerPreviewEntity {
    type?: string;
    points?: Point[];
    position?: Point;
    rotation?: number;
    height?: number;
    nativeEntity?: RasterizerNativeEntity | null;
    [key: string]: unknown;
}

interface RasterizeOptions {
    paddingPX?: number;
}

const TEXT_PREVIEW_TYPES = new Set(['TEXT', 'MTEXT', 'ATTDEF', 'ATTRIB']);

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
}

function isTextPreviewEntity(entity: RasterizerPreviewEntity): boolean {
    return TEXT_PREVIEW_TYPES.has(entity.type?.toUpperCase() || '') ||
        TEXT_PREVIEW_TYPES.has(entity.nativeEntity?.type?.toUpperCase() || '');
}

function toPoint(value: unknown): Point | null {
    if (Array.isArray(value) && value.length >= 2) {
        const [x, y] = value;
        return typeof x === 'number' && typeof y === 'number' ? { x, y } : null;
    }
    if (!isRecord(value)) return null;
    const { x, y } = value;
    return typeof x === 'number' && typeof y === 'number' ? { x, y } : null;
}

function toNativeVertex(value: unknown): Point | null {
    const point = toPoint(value);
    if (!point) return null;
    return isRecord(value) ? { ...value, ...point } : point;
}

function toPreviewEntity(value: unknown): RasterizerPreviewEntity | null {
    if (!isRecord(value)) return null;
    const nativeEntityValue = value['nativeEntity'];
    const nativeEntity = toNativeEntity(nativeEntityValue);
    const pointValues = value['points'];
    const points = Array.isArray(pointValues)
        ? pointValues.map(toPoint).filter((point): point is Point => point !== null)
        : undefined;
    const position = toPoint(value['position']);
    const type = value['type'];
    const rotation = value['rotation'];
    const height = value['height'];
    return {
        ...value,
        type: typeof type === 'string' ? type : undefined,
        points,
        position: position ?? undefined,
        rotation: typeof rotation === 'number' ? rotation : undefined,
        height: typeof height === 'number' ? height : undefined,
        nativeEntity,
    };
}

function toNativeEntity(value: unknown): RasterizerNativeEntity | null {
    if (!isRecord(value)) return null;
    const entity: RasterizerNativeEntity = { ...value };
    const type = value['type'];
    if (typeof type === 'string') entity.type = type;
    else delete entity.type;
    for (const key of ['vertices', 'controlPoints', 'fitPoints'] as const) {
        const points = value[key];
        if (Array.isArray(points)) {
            entity[key] = points
                .map(toNativeVertex)
                .filter((point): point is Point => point !== null);
        } else {
            delete entity[key];
        }
    }
    for (const key of ['position', 'startPoint', 'center', 'majorAxisEndPoint'] as const) {
        const point = toPoint(value[key]);
        if (point) entity[key] = point;
        else delete entity[key];
    }
    for (const key of ['startAngle', 'endAngle', 'rotation'] as const) {
        const angle = value[key];
        if (typeof angle === 'number') entity[key] = angle;
        else delete entity[key];
    }
    return entity;
}

function getPointToSegmentDistance(point: Point, start: Point, end: Point): number {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const lengthSquared = dx * dx + dy * dy;
    if (lengthSquared === 0) return Math.hypot(point.x - start.x, point.y - start.y);

    const projection = Math.max(0, Math.min(1, (
        (point.x - start.x) * dx + (point.y - start.y) * dy
    ) / lengthSquared));
    return Math.hypot(
        point.x - (start.x + projection * dx),
        point.y - (start.y + projection * dy)
    );
}

function simplifyOpenPolyline(points: Point[], tolerance: number): Point[] {
    if (points.length <= 2) return [...points];

    const keep = new Uint8Array(points.length);
    const segments: Array<[number, number]> = [[0, points.length - 1]];
    keep[0] = 1;
    keep[points.length - 1] = 1;

    while (segments.length > 0) {
        const segment = segments.pop();
        if (!segment) continue;
        const [startIndex, endIndex] = segment;
        let farthestIndex = -1;
        let maxDistance = tolerance;

        for (let index = startIndex + 1; index < endIndex; index += 1) {
            const distance = getPointToSegmentDistance(
                points[index],
                points[startIndex],
                points[endIndex]
            );
            if (distance > maxDistance) {
                maxDistance = distance;
                farthestIndex = index;
            }
        }

        if (farthestIndex >= 0) {
            keep[farthestIndex] = 1;
            segments.push([startIndex, farthestIndex], [farthestIndex, endIndex]);
        }
    }

    return points.filter((_, index) => keep[index]);
}

function simplifyPolygonVertices(vertices: Point[] = [], tolerance = 0.25): Point[] {
    if (!vertices || vertices.length <= 3) return [...vertices];

    const extrema = [
        vertices.reduce((best, point, index) => point.x < vertices[best].x ? index : best, 0),
        vertices.reduce((best, point, index) => point.x > vertices[best].x ? index : best, 0),
        vertices.reduce((best, point, index) => point.y < vertices[best].y ? index : best, 0),
        vertices.reduce((best, point, index) => point.y > vertices[best].y ? index : best, 0),
    ].filter((index, position, indices) => indices.indexOf(index) === position).sort((a, b) => a - b);
    const simplified: Point[] = [];

    for (let index = 0; index < extrema.length; index += 1) {
        const start = extrema[index];
        const end = extrema[(index + 1) % extrema.length];
        const arc: Point[] = [];
        for (let pointIndex = start;; pointIndex = (pointIndex + 1) % vertices.length) {
            arc.push(vertices[pointIndex]);
            if (pointIndex === end) break;
        }
        simplified.push(...simplifyOpenPolyline(arc, tolerance).slice(0, -1));
    }

    return simplified.length >= 3 ? simplified : [...vertices];
}

export function rasterizeJsonPiece(
    jsonPiece: NestingPart,
    rotationAngle = 0,
    injectedScale = 0.5,
    paddingMMFromRedux = 1.0,
    { paddingPX: paddingPXOverride }: RasterizeOptions = {}
): RasterizedPart | null {
    if (!Number.isFinite(rotationAngle)) {
        throw new RangeError('Rotation angle must be a finite number.');
    }
    // 💡 ĐÃ SỬA CHỐT: Bổ sung đọc thêm trường jsonPiece.vertices đồng bộ với thực thể Hook gửi sang
    const rawVertices =
        jsonPiece.vertices || jsonPiece.rawVertices || jsonPiece.polygon || [];
    const sourceVertices = rawVertices
        .map(toPoint)
        .filter((point): point is Point => point !== null);
    if (sourceVertices.length < 3) {
        console.error('⚠️ Pattern piece has no valid polygon vertices.', jsonPiece);
        return null;
    }

    const vertices = simplifyPolygonVertices(sourceVertices);

    // 💡 ĐÃ SỬA: Lấy scale an toàn từ Redux truyền vào, tránh giá trị 1.0 tĩnh gây treo luồng
    const scale = (injectedScale && injectedScale > 0) ? injectedScale : 0.5;
    const paddingMM = (paddingMMFromRedux !== undefined && paddingMMFromRedux >= 0) ? paddingMMFromRedux : 1.0;
    
    const rad = (rotationAngle * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);

    // 1. Tính toán trọng tâm hình học thực tế để xoay cục bộ tại tâm
    let sumX = 0, sumY = 0;
    vertices.forEach(v => { sumX += v.x; sumY += v.y; });
    const cx = sumX / vertices.length;
    const cy = sumY / vertices.length;

    // 2. Thực hiện phép xoay ma trận lượng giác phẳng cho các đỉnh trên CPU
    const rotatedVertices = vertices.map(v => {
        const dx = v.x - cx;
        const dy = v.y - cy;
        return {
            x: cx + (dx * cos - dy * sin),
            y: cy + (dx * sin + dy * cos)
        };
    });

    // ==========================================================================
    // 3. ĐỒNG BỘ: Chuyển đổi toàn bộ đỉnh đã xoay sang hệ Pixel (Scale thực tế)
    // ==========================================================================
    const pixelVertices = rotatedVertices.map(v => ({
        x: v.x * scale,
        y: v.y * scale
    }));

    // Tính toán hộp bao (Bounding Box) trực tiếp trên hệ Pixel để tránh lệch pha
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const pv of pixelVertices) {
        if (pv.x < minX) minX = pv.x; if (pv.x > maxX) maxX = pv.x; 
        if (pv.y < minY) minY = pv.y; if (pv.y > maxY) maxY = pv.y;
    }

    const rotatedPreviewEntities = jsonPiece.previewEntities
        ?.map(toPreviewEntity)
        .filter((entity): entity is RasterizerPreviewEntity => entity !== null)
        .filter((entity) => jsonPiece.patternOnly !== true || !isTextPreviewEntity(entity))
        .map((entity) => {
        const rotatePoint = (point: Point): Point => {
            const dx = point.x - cx;
            const dy = point.y - cy;
            return {
                x: cx + (dx * cos - dy * sin),
                y: cy + (dx * sin + dy * cos)
            };
        };
        const rotateVector = (vector: Point): Point => ({
            x: vector.x * cos - vector.y * sin,
            y: vector.x * sin + vector.y * cos
        });
        const nativeEntity = entity.nativeEntity ? { ...entity.nativeEntity } : undefined;

        if (nativeEntity) {
            if (nativeEntity.vertices) {
                nativeEntity.vertices = nativeEntity.vertices.map((vertex) => ({
                    ...vertex,
                    ...rotatePoint(vertex)
                }));
            }
            if (nativeEntity.position) nativeEntity.position = rotatePoint(nativeEntity.position);
            if (nativeEntity.startPoint) nativeEntity.startPoint = rotatePoint(nativeEntity.startPoint);
            if (nativeEntity.center) nativeEntity.center = rotatePoint(nativeEntity.center);
            if (nativeEntity.majorAxisEndPoint) {
                nativeEntity.majorAxisEndPoint = rotateVector(nativeEntity.majorAxisEndPoint);
            }
            if (nativeEntity.controlPoints) {
                nativeEntity.controlPoints = nativeEntity.controlPoints.map((point) => ({
                    ...point,
                    ...rotatePoint(point)
                }));
            }
            if (nativeEntity.fitPoints) {
                nativeEntity.fitPoints = nativeEntity.fitPoints.map((point) => ({
                    ...point,
                    ...rotatePoint(point)
                }));
            }
            if (nativeEntity.type === 'ARC') {
                nativeEntity.startAngle = (nativeEntity.startAngle || 0) + rotationAngle;
                nativeEntity.endAngle = (nativeEntity.endAngle || 0) + rotationAngle;
            }
            if (nativeEntity.type === 'TEXT' || nativeEntity.type === 'MTEXT') {
                nativeEntity.rotation = (nativeEntity.rotation || 0) + rotationAngle;
            }
        }

        return {
            ...entity,
            points: entity.points?.map(rotatePoint),
            position: entity.position ? rotatePoint(entity.position) : undefined,
            rotation: entity.rotation === undefined ? undefined : entity.rotation + rotationAngle,
            height: entity.height === undefined ? undefined : entity.height,
            nativeEntity
        };
    });

    const padding = paddingPXOverride ?? Math.max(1, Math.ceil(paddingMM * scale));
    
    // Khống chế kích thước Canvas bao vừa vặn mảnh rập cộng kèm vùng đệm an toàn
    const partW = Math.ceil(maxX - minX - 1e-6) + (padding * 2);
    const partH = Math.ceil(maxY - minY - 1e-6) + (padding * 2);
    if (partW <= 0 || partH <= 0) return null;

    // ==========================================================================
    // 4. Khởi tạo Canvas phẳng để đổ màu nhị phân tạo lưới va chạm sạch
    // ==========================================================================
    const canvas = new OffscreenCanvas(partW, partH); 
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error('Unable to create a 2D context for rasterizing the part.');
    
    ctx.fillStyle = "#000000"; ctx.fillRect(0, 0, partW, partH); // Nền trống màu đen
    ctx.fillStyle = "#ffffff"; ctx.strokeStyle = "#ffffff";    // Mảnh vải màu trắng
    if (padding > 0) {
        ctx.lineWidth = padding * 2;
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
    }

    ctx.beginPath(); 
    const offsetX = -minX + padding; 
    const offsetY = -minY + padding;
    
    ctx.moveTo(pixelVertices[0].x + offsetX, pixelVertices[0].y + offsetY);
    for (let i = 1; i < pixelVertices.length; i++) {
        ctx.lineTo(pixelVertices[i].x + offsetX, pixelVertices[i].y + offsetY);
    }
    ctx.closePath(); 
    ctx.fill();
    if (padding > 0) ctx.stroke();

    // 5. Trích xuất Buffer pixel nhị phân và tạo lưới va chạm
    const u32Pixels = new Uint32Array(ctx.getImageData(0, 0, partW, partH).data.buffer);
    const gridData = new Uint32Array(partW * partH);
    const partWordStride = Math.ceil(partW / 32);
    const partBitRows = new Uint32Array(partWordStride * partH);

    let truePixelCount = 0;

    for (let py = 0; py < partH; py++) {
        for (let px = 0; px < partW; px++) {
            const canvasIdx = px + py * partW;
            const gpuIdx = px + py * partW;

            const isFilled = (u32Pixels[canvasIdx] & 0xFF) > 128;
            if (isFilled) {
                gridData[gpuIdx] = 1;
                partBitRows[py * partWordStride + (px >>> 5)] |= 1 << (px & 31);
                truePixelCount++;
            } else {
                gridData[gpuIdx] = 0;
            }
        }
    }

    const activePartWordCoordinates: number[] = [];
    for (let py = 0; py < partH; py += 1) {
        for (let wordX = 0; wordX < partWordStride; wordX += 1) {
            if (partBitRows[py * partWordStride + wordX] !== 0) {
                activePartWordCoordinates.push(((py << 16) | wordX) >>> 0);
            }
        }
    }

    return {
        uid: jsonPiece.uid,
        handle: jsonPiece.code,
        groupKey: jsonPiece.groupKey || jsonPiece.handle || jsonPiece.code || jsonPiece.name || jsonPiece.uid,
        name: jsonPiece.name,
        w: partW,
        h: partH,
        paddingPX: padding,
        grid: gridData,  
        partBitRows,
        partWordStride,
        activePartWordCoordinates: Uint32Array.from(activePartWordCoordinates),
        area: truePixelCount, 
        x: 0,
        y: 0,
        rotation: rotationAngle,
        rotationCenter: { x: cx, y: cy },
        rawVertices: rotatedVertices, 
        previewEntities: rotatedPreviewEntities,
        color: jsonPiece.color || getPieceColorByCode(jsonPiece.code || jsonPiece.name || jsonPiece.uid)
    };
}
