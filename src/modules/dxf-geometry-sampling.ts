import type {
    DxfMetadata,
    Point2D,
} from './dxf-parser-types';

/**
 * Trích xuất metadata được nhúng dưới dạng TEXT trong block DXF.
 * @param {string[]} blockLines
 * @returns {{ pieceName: string, materialName: string, quantity: number }}
 */
export function parseDxfTextMetadata(blockLines: string[] = []): DxfMetadata {
    let pieceName = '';
    let materialName = 'Default';
    let quantity = 1;

    for (let i = 0; i < blockLines.length - 1; i += 1) {
        const code = blockLines[i];
        const value = blockLines[i + 1];

        if (code === '0' && value === 'TEXT') {
            let textContext = '';
            for (let j = i + 2; j < blockLines.length - 1; j += 2) {
                if (blockLines[j] === '0') break;
                if (blockLines[j] === '1') {
                    textContext = blockLines[j + 1] || '';
                    break;
                }
            }

            if (textContext.startsWith('Piece Name:')) {
                pieceName = textContext.replace('Piece Name:', '').trim();
            } else if (textContext.startsWith('Material:')) {
                materialName = textContext.replace('Material:', '').trim();
            } else {
                const quantityMatch = textContext.match(/^Quantity\s*:\s*(\d+)$/i);
                if (quantityMatch) {
                    const parsedQuantity = Number(quantityMatch[1]);
                    if (Number.isSafeInteger(parsedQuantity) && parsedQuantity > 0) {
                        quantity = parsedQuantity;
                    }
                }
            }
        }
    }

    return { pieceName, materialName, quantity };
}

/**
 * Đọc các đỉnh từ block DXF dạng LWPOLYLINE hoặc VERTEX.
 * @param {string[]} blockLines
 * @returns {{ x: number, y: number }[]}
 */
export function extractPolylineVertices(blockLines: string[] = []): Point2D[] {
    const vertices: Point2D[] = [];

    for (let i = 0; i < blockLines.length - 1; i += 1) {
        const code = blockLines[i];
        const value = blockLines[i + 1];

        if (code === '0' && value === 'LWPOLYLINE') {
            let currentVertex: { x: number | null; y: number | null } = { x: null, y: null };
            for (let j = i + 2; j < blockLines.length - 1; j += 2) {
                if (blockLines[j] === '0') break;
                if (blockLines[j] === '10') currentVertex.x = Number(blockLines[j + 1]) || 0;
                if (blockLines[j] === '20') {
                    currentVertex.y = Number(blockLines[j + 1]) || 0;
                    if (currentVertex.x !== null && currentVertex.y !== null) {
                        vertices.push({ x: currentVertex.x, y: currentVertex.y });
                        currentVertex = { x: null, y: null };
                    }
                }
            }
        }

        if (code === '0' && value === 'VERTEX') {
            let vx = 0;
            let vy = 0;
            for (let j = i + 2; j < blockLines.length - 1; j += 2) {
                if (blockLines[j] === '0') break;
                if (blockLines[j] === '10') vx = Number(blockLines[j + 1]) || 0;
                if (blockLines[j] === '20') vy = Number(blockLines[j + 1]) || 0;
            }
            vertices.push({ x: vx, y: vy });
        }
    }

    return vertices;
}

/**
 * Tính số mẫu cần thiết dựa trên chiều dài ước lượng của cung đường cong.
 * @param {number} arcLength
 * @param {number} minSegments
 * @param {number} maxSegments
 * @param {number} targetStep
 * @returns {number}
 */
export function getAdaptiveSampleCount(
    arcLength: number,
    minSegments = 16,
    maxSegments = 240,
    targetStep = 1.5
): number {
    if (!Number.isFinite(arcLength) || arcLength <= 0) return minSegments;
    const idealSegments = Math.ceil(Math.max(minSegments, arcLength / targetStep));
    return Math.min(maxSegments, Math.max(minSegments, idealSegments));
}

/**
 * Làm sạch điểm lấy mẫu để tránh đỉnh bị trùng hoặc quá sát nhau.
 * @param {{x:number, y:number}[]} sampled
 * @param {number} tolerance
 * @returns {{x:number, y:number}[]}
 */
function dedupeSampledVertices(sampled: Point2D[] = [], tolerance = 0.000001): Point2D[] {
    if (!sampled || sampled.length === 0) return [];

    const sqTolerance = tolerance * tolerance;
    const cleaned = [sampled[0]];

    for (let index = 1; index < sampled.length; index += 1) {
        const current = sampled[index];
        const previous = cleaned[cleaned.length - 1];
        const dx = current.x - previous.x;
        const dy = current.y - previous.y;
        if (dx * dx + dy * dy > sqTolerance) {
            cleaned.push(current);
        }
    }

    if (cleaned.length > 2) {
        const first = cleaned[0];
        const last = cleaned[cleaned.length - 1];
        if ((first.x - last.x) ** 2 + (first.y - last.y) ** 2 <= sqTolerance) {
            cleaned.pop();
        }
    }

    return cleaned;
}

/**
 * Tạo điểm mẫu trên cung tròn/arc với số lượng phụ thuộc chiều dài cung.
 * @param {{x:number, y:number}[]} vertices
 * @param {number} cx
 * @param {number} cy
 * @param {number} radius
 * @param {number} startAngle
 * @param {number} endAngle
 * @param {boolean} isFullCircle
 * @returns {{x:number,y:number}[]}
 */
function sampleCircularArc(
    cx: number,
    cy: number,
    radius: number,
    startAngle: number,
    endAngle: number,
    isFullCircle = false
): Point2D[] {
    const thetaStart = isFullCircle ? 0 : (startAngle * Math.PI) / 180;
    let sweep = isFullCircle ? Math.PI * 2 : ((endAngle - startAngle) * Math.PI) / 180;
    if (!isFullCircle && sweep < 0) sweep += Math.PI * 2;
    const delta = Math.abs(sweep);
    const sampleCount = getAdaptiveSampleCount(radius * delta, 24, 240, 1.5);
    const points: Point2D[] = [];

    for (let index = 0; index <= sampleCount; index += 1) {
        const theta = thetaStart + (sweep * index) / sampleCount;
        points.push({
            x: cx + radius * Math.cos(theta),
            y: cy + radius * Math.sin(theta),
        });
    }

    return dedupeSampledVertices(points);
}

/**
 * Tạo điểm mẫu cho ellipse với góc quay chéo và khoảng cách lấy mẫu từng cung.
 * @param {number} cx
 * @param {number} cy
 * @param {number} semiMajor
 * @param {number} semiMinor
 * @param {number} angle
 * @param {number} startAngle
 * @param {number} endAngle
 * @param {boolean} isFullEllipse
 * @returns {{x:number,y:number}[]}
 */
function sampleEllipseArc(
    cx: number,
    cy: number,
    semiMajor: number,
    semiMinor: number,
    angle: number,
    startAngle: number,
    endAngle: number,
    isFullEllipse = false
): Point2D[] {
    const thetaStart = isFullEllipse ? 0 : (startAngle * Math.PI) / 180;
    let sweep = isFullEllipse ? Math.PI * 2 : ((endAngle - startAngle) * Math.PI) / 180;
    if (!isFullEllipse && sweep < 0) sweep += Math.PI * 2;
    const delta = Math.abs(sweep);
    const estimatedLength = Math.max(0.0001, (semiMajor + semiMinor) * delta * 0.5);
    const sampleCount = getAdaptiveSampleCount(estimatedLength, 24, 240, 1.5);
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const points: Point2D[] = [];

    for (let index = 0; index <= sampleCount; index += 1) {
        const theta = thetaStart + (sweep * index) / sampleCount;
        const x = cx + (c * semiMajor * Math.cos(theta)) - (s * semiMinor * Math.sin(theta));
        const y = cy + (s * semiMajor * Math.cos(theta)) + (c * semiMinor * Math.sin(theta));
        points.push({ x, y });
    }

    return dedupeSampledVertices(points);
}

/**
 * Tính điểm trên spline Catmull-Rom.
 * @param {{x:number,y:number}} p0
 * @param {{x:number,y:number}} p1
 * @param {{x:number,y:number}} p2
 * @param {{x:number,y:number}} p3
 * @param {number} t
 * @returns {{x:number,y:number}}
 */
function sampleCatmullRomPoint(
    p0: Point2D,
    p1: Point2D,
    p2: Point2D,
    p3: Point2D,
    t: number
): Point2D {
    const t2 = t * t;
    const t3 = t2 * t;

    const x = 0.5 * (
        (2 * p1.x) +
        (-p0.x + p2.x) * t +
        (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
        (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3
    );

    const y = 0.5 * (
        (2 * p1.y) +
        (-p0.y + p2.y) * t +
        (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 +
        (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3
    );

    return { x, y };
}

/**
 * Chuyển ARC/CIRCLE DXF sang một chuỗi điểm polygon xấp xỉ để có thể render và tính toán như polyline.
 * @param {string[]} blockLines
 * @returns {{ x: number, y: number }[]}
 */
export function extractArcAndCircleVertices(blockLines: string[] = []): Point2D[] {
    const vertices: Point2D[] = [];

    for (let i = 0; i < blockLines.length - 1; i += 1) {
        const code = blockLines[i];
        const value = blockLines[i + 1];

        if (code !== '0' || (value !== 'ARC' && value !== 'CIRCLE')) continue;

        let cx = 0;
        let cy = 0;
        let radius = 0;
        let startAngle = 0;
        let endAngle = 360;

        for (let j = i + 2; j < blockLines.length - 1; j += 2) {
            if (blockLines[j] === '0') break;
            if (blockLines[j] === '10') cx = Number(blockLines[j + 1]) || 0;
            if (blockLines[j] === '20') cy = Number(blockLines[j + 1]) || 0;
            if (blockLines[j] === '40') radius = Number(blockLines[j + 1]) || 0;
            if (blockLines[j] === '50') startAngle = Number(blockLines[j + 1]) || 0;
            if (blockLines[j] === '51') endAngle = Number(blockLines[j + 1]) || 360;
        }

        if (radius <= 0) continue;

        const isFullCircle = value === 'CIRCLE' || Math.abs(endAngle - startAngle) >= 359.999;
        const sampled = sampleCircularArc(cx, cy, radius, startAngle, endAngle, isFullCircle);
        sampled.forEach((point) => vertices.push(point));
    }

    return vertices;
}

/**
 * Chuyển DXF ELLIPSE sang chuỗi điểm polygon xấp xỉ.
 * @param {string[]} blockLines
 * @returns {{ x: number, y: number }[]}
 */
export function extractEllipseVertices(blockLines: string[] = []): Point2D[] {
    const vertices: Point2D[] = [];

    for (let i = 0; i < blockLines.length - 1; i += 1) {
        const code = blockLines[i];
        const value = blockLines[i + 1];

        if (code !== '0' || value !== 'ELLIPSE') continue;

        let cx = 0;
        let cy = 0;
        let majorAxisX = 0;
        let majorAxisY = 0;
        let ratio = 1;
        let startAngle = 0;
        let endAngle = 360;

        for (let j = i + 2; j < blockLines.length - 1; j += 2) {
            if (blockLines[j] === '0') break;
            if (blockLines[j] === '10') cx = Number(blockLines[j + 1]) || 0;
            if (blockLines[j] === '20') cy = Number(blockLines[j + 1]) || 0;
            if (blockLines[j] === '11') majorAxisX = Number(blockLines[j + 1]) || 0;
            if (blockLines[j] === '21') majorAxisY = Number(blockLines[j + 1]) || 0;
            if (blockLines[j] === '40') ratio = Number(blockLines[j + 1]) || 1;
            if (blockLines[j] === '41') startAngle = Number(blockLines[j + 1]) || 0;
            if (blockLines[j] === '42') endAngle = Number(blockLines[j + 1]) || 360;
        }

        const axisDx = majorAxisX - cx;
        const axisDy = majorAxisY - cy;
        const semiMajor = Math.hypot(axisDx, axisDy) || 1;
        const semiMinor = Math.max(0.0001, semiMajor * Math.min(Math.max(ratio, 0), 1));
        const angle = Math.atan2(axisDy, axisDx);
        const isFullEllipse = Math.abs(endAngle - startAngle) >= 359.999;
        const sampled = sampleEllipseArc(cx, cy, semiMajor, semiMinor, angle, startAngle, endAngle, isFullEllipse);
        sampled.forEach((point) => vertices.push(point));
    }

    return vertices;
}

/**
 * Chuyển DXF SPLINE sang chuỗi điểm polygon xấp xỉ bằng cách lấy các control points và nội suy mềm.
 * @param {string[]} blockLines
 * @returns {{ x: number, y: number }[]}
 */
export function extractSplineVertices(blockLines: string[] = []): Point2D[] {
    const vertices: Point2D[] = [];

    for (let i = 0; i < blockLines.length - 1; i += 1) {
        const code = blockLines[i];
        const value = blockLines[i + 1];

        if (code !== '0' || value !== 'SPLINE') continue;

        const rawPoints: Point2D[] = [];
        let currentPoint: Point2D | null = null;

        for (let j = i + 2; j < blockLines.length - 1; j += 2) {
            if (blockLines[j] === '0') break;
            const groupCode = blockLines[j];
            const numericValue = Number(blockLines[j + 1]);

            if (['10', '11', '12', '13', '14'].includes(groupCode)) {
                currentPoint = { x: numericValue || 0, y: 0 };
            } else if (['20', '21', '22', '23', '24'].includes(groupCode)) {
                if (currentPoint) {
                    currentPoint.y = numericValue || 0;
                    rawPoints.push(currentPoint);
                    currentPoint = null;
                }
            }
        }

        if (rawPoints.length === 0) continue;

        if (rawPoints.length <= 2) {
            vertices.push(...rawPoints);
            continue;
        }

        for (let p = 0; p < rawPoints.length - 1; p += 1) {
            const p0 = rawPoints[Math.max(0, p - 1)];
            const p1 = rawPoints[p];
            const p2 = rawPoints[Math.min(rawPoints.length - 1, p + 1)];
            const p3 = rawPoints[Math.min(rawPoints.length - 1, p + 2)];
            const segmentSamples = getAdaptiveSampleCount(Math.hypot(p2.x - p1.x, p2.y - p1.y) * 4, 12, 100, 1.25);

            for (let sampleIndex = 0; sampleIndex <= segmentSamples; sampleIndex += 1) {
                const t = sampleIndex / segmentSamples;
                vertices.push(sampleCatmullRomPoint(p0, p1, p2, p3, t));
            }
        }
    }

    return dedupeSampledVertices(vertices);
}

/**
 * Chuyển DXF HELIX sang chuỗi điểm polygon xấp xỉ bằng cách quét dọc đường xoắn ốc.
 * @param {string[]} blockLines
 * @returns {{ x: number, y: number }[]}
 */
export function extractHelixVertices(blockLines: string[] = []): Point2D[] {
    const vertices: Point2D[] = [];

    for (let i = 0; i < blockLines.length - 1; i += 1) {
        const code = blockLines[i];
        const value = blockLines[i + 1];

        if (code !== '0' || value !== 'HELIX') continue;

        let cx = 0;
        let cy = 0;
        let radius = 0;
        let turns = 1;
        let turnHeight = 0;

        for (let j = i + 2; j < blockLines.length - 1; j += 2) {
            if (blockLines[j] === '0') break;
            if (blockLines[j] === '10') cx = Number(blockLines[j + 1]) || 0;
            if (blockLines[j] === '20') cy = Number(blockLines[j + 1]) || 0;
            if (blockLines[j] === '40') radius = Number(blockLines[j + 1]) || 0;
            if (blockLines[j] === '41') turnHeight = Number(blockLines[j + 1]) || 0;
            if (blockLines[j] === '42') turns = Number(blockLines[j + 1]) || 1;
        }

        if (radius <= 0) continue;

        const totalTurns = Math.max(1, turns || 1);
        const pathLength = Math.max(24, Math.ceil((Math.PI * 2 * radius * totalTurns) + Math.abs(turnHeight * totalTurns)));
        const sampleCount = getAdaptiveSampleCount(pathLength, 48, 240, 1.25);

        for (let step = 0; step <= sampleCount; step += 1) {
            const t = step / sampleCount;
            const angle = (Math.PI * 2 * totalTurns * t);
            const verticalOffset = totalTurns > 0 ? turnHeight * t : 0;
            vertices.push({
                x: cx + radius * Math.cos(angle),
                y: cy + radius * Math.sin(angle) + verticalOffset,
            });
        }
    }

    return dedupeSampledVertices(vertices);
}

/**
 * Gom các điểm từ HATCH boundary loops để tạo polygon xấp xỉ bao bọc.
 * @param {string[]} blockLines
 * @returns {{ x: number, y: number }[]}
 */
export function extractHatchVertices(blockLines: string[] = []): Point2D[] {
    const vertices: Point2D[] = [];

    for (let i = 0; i < blockLines.length - 1; i += 1) {
        const code = blockLines[i];
        const value = blockLines[i + 1];

        if (code !== '0' || value !== 'HATCH') continue;

        for (let j = i + 2; j < blockLines.length - 1; j += 2) {
            if (blockLines[j] === '0') break;
            const groupCode = blockLines[j];
            const nextValue = blockLines[j + 1];

            if (['10', '11', '12', '13', '14'].includes(groupCode)) {
                const x = Number(nextValue) || 0;
                const y = Number(blockLines[j + 2]) || 0;
                vertices.push({ x, y });
                j += 1;
            }
        }
    }

    return dedupeSampledVertices(vertices);
}
