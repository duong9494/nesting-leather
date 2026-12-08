import type { InsertTransform, PieceTransform, Point2D } from './dxf-parser-types';

/**
 * Đọc transform của entity INSERT: điểm chèn, rotation, scale.
 * @param {string[]} blockLines
 * @returns {{ blockName: string, x: number, y: number, rotation: number, scaleX: number, scaleY: number }}
 */
export function extractInsertTransform(blockLines: string[] = []): InsertTransform {
    let blockName = '';
    let x = 0;
    let y = 0;
    let rotation = 0;
    let scaleX = 1;
    let scaleY = 1;
    let rowCount = 1;
    let columnCount = 1;
    let rowSpacing = 0;
    let columnSpacing = 0;

    for (let i = 0; i < blockLines.length - 1; i += 1) {
        const code = blockLines[i];
        const value = blockLines[i + 1];

        if (code === '2') blockName = value || '';
        if (code === '10') x = Number(value) || 0;
        if (code === '20') y = Number(value) || 0;
        if (code === '41') scaleX = Number(value) || 1;
        if (code === '42') scaleY = Number(value) || 1;
        if (code === '50') rotation = Number(value) || 0;
        if (code === '70') columnCount = Math.max(1, Number(value) || 1);
        if (code === '71') rowCount = Math.max(1, Number(value) || 1);
        if (code === '44') columnSpacing = Number(value) || 0;
        if (code === '45') rowSpacing = Number(value) || 0;
    }

    return { blockName, x, y, rotation, scaleX, scaleY, rowCount, columnCount, rowSpacing, columnSpacing };
}

/**
 * Áp dụng phép xoay + scale + dịch chuyển lên tập đỉnh polygon.
 * @param {{x:number,y:number}[]} vertices
 * @param {{x?: number, y?: number, rotation?: number, scaleX?: number, scaleY?: number}} transform
 * @returns {{x:number,y:number}[]}
 */
export function applyTransformToVertices(
    vertices: Point2D[] = [],
    transform: PieceTransform = {}
): Point2D[] {
    if (!vertices || vertices.length === 0) return [];

    const tx = transform.x || 0;
    const ty = transform.y || 0;
    const rotation = transform.rotation || 0;
    const scaleX = transform.scaleX || 1;
    const scaleY = transform.scaleY || 1;
    const angle = (rotation * Math.PI) / 180;
    const c = Math.cos(angle);
    const s = Math.sin(angle);

    return vertices.map((point) => {
        const localX = point.x * scaleX;
        const localY = point.y * scaleY;
        const rotatedX = localX * c - localY * s;
        const rotatedY = localX * s + localY * c;

        return {
            x: rotatedX + tx,
            y: rotatedY + ty,
        };
    });
}

/**
 * Dịch chuyển polygon về góc tọa độ tối thiểu để giữ hình học gần gốc.
 * @param {{x:number,y:number}[]} vertices
 * @returns {{x:number,y:number}[]}
 */
export function normalizeBlockVertices(vertices: Point2D[] = []): Point2D[] {
    if (!vertices || vertices.length === 0) return [];

    let minX = Infinity;
    let minY = Infinity;

    vertices.forEach((vertex) => {
        if (vertex.x < minX) minX = vertex.x;
        if (vertex.y < minY) minY = vertex.y;
    });

    return vertices.map((vertex) => ({
        x: vertex.x - minX,
        y: vertex.y - minY,
    }));
}

/**
 * Tính toán độ dài và bề rộng theo bounding box của polygon.
 * @param {{x:number,y:number}[]} points
 * @returns {{ minX: number, maxX: number, minY: number, maxY: number, length: number, width: number }}
 */
export function getPolygonBounds(points: Point2D[] = []): {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    length: number;
    width: number;
} {
    if (!points || points.length === 0) {
        return { minX: 0, maxX: 0, minY: 0, maxY: 0, length: 0, width: 0 };
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    points.forEach((point) => {
        if (point.x < minX) minX = point.x;
        if (point.x > maxX) maxX = point.x;
        if (point.y < minY) minY = point.y;
        if (point.y > maxY) maxY = point.y;
    });

    return {
        minX,
        maxX,
        minY,
        maxY,
        length: maxX - minX,
        width: maxY - minY,
    };
}

/**
 * Tính diện tích đa giác khép kín bằng công thức shoelace.
 * @param {{x:number,y:number}[]} points
 * @returns {number}
 */
export function calculatePolygonArea(points: Point2D[] = []): number {
    if (!points || points.length < 3) return 0;

    let areaSum = 0;
    for (let index = 0; index < points.length; index += 1) {
        const current = points[index];
        const next = points[(index + 1) % points.length];
        areaSum += (current.x * next.y) - (next.x * current.y);
    }
    return Math.abs(areaSum / 2);
}

/**
 * Xử lý nhiễu DXF thô: bỏ duplicate, điểm quá sát nhau và góc gần thẳng gây jitter.
 * @param {{x:number,y:number}[]} points
 * @param {number} tolerance
 * @returns {{x:number,y:number}[]}
 */
export function smoothRawVertices(points: Point2D[] = [], tolerance = 0.000001): Point2D[] {
    if (!points || points.length === 0) return [];

    const finitePoints = points.filter((point) => point && Number.isFinite(point.x) && Number.isFinite(point.y));
    if (finitePoints.length === 0) return [];

    const deduped = [finitePoints[0]];
    const sqTolerance = tolerance * tolerance;
    for (let index = 1; index < finitePoints.length; index += 1) {
        const current = finitePoints[index];
        const previous = deduped[deduped.length - 1];
        const dx = current.x - previous.x;
        const dy = current.y - previous.y;
        if (dx * dx + dy * dy > sqTolerance) {
            deduped.push({ x: current.x, y: current.y });
        }
    }

    if (deduped.length > 2) {
        const first = deduped[0];
        const last = deduped[deduped.length - 1];
        const dx = first.x - last.x;
        const dy = first.y - last.y;
        if (dx * dx + dy * dy <= sqTolerance) deduped.pop();
    }

    return deduped;
}

export function generateUUIDv4(): string {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
        const r = (Math.random() * 16) | 0;
        const v = c === 'x' ? r : (r & 0x3) | 0x8;
        return v.toString(16);
    });
}

/**
 * Giữ nguyên thứ tự vertex DXF (đặc biệt cần cho polygon lõm), chỉ chuẩn hóa chiều vòng.
 * @param {{x:number,y:number}[]} points
 * @returns {{x:number,y:number}[]}
 */
export function sortVerticesClockwise(points: Point2D[]): Point2D[] {
    if (!points || points.length === 0) return [];

    const uniquePoints: Point2D[] = [];
    const tolerance = 0.000001;
    const sqTolerance = tolerance * tolerance;

    for (const point of points) {
        if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
        const last = uniquePoints[uniquePoints.length - 1];
        if (!last || (point.x - last.x) ** 2 + (point.y - last.y) ** 2 > sqTolerance) {
            uniquePoints.push({ x: Number(point.x), y: Number(point.y) });
        }
    }

    if (uniquePoints.length > 2) {
        const first = uniquePoints[0];
        const last = uniquePoints[uniquePoints.length - 1];
        if ((first.x - last.x) ** 2 + (first.y - last.y) ** 2 <= sqTolerance) {
            uniquePoints.pop();
        }
    }

    if (uniquePoints.length <= 2) return uniquePoints;

    const signedArea = uniquePoints.reduce((sum, point, index) => {
        const next = uniquePoints[(index + 1) % uniquePoints.length];
        return sum + (point.x * next.y) - (next.x * point.y);
    }, 0);

    if (signedArea < 0) {
        uniquePoints.reverse();
    }

    return uniquePoints;
}
