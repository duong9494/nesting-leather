import {
    calculatePolygonArea,
    extractArcAndCircleVertices,
    extractEllipseVertices,
    extractHatchVertices,
    extractHelixVertices,
    extractSplineVertices,
    getAdaptiveSampleCount,
} from './dxf-geometry';
import type {
    BulgeVertex,
    Contour,
    DxfEntityRecord,
    DxfPair,
    DxfPreviewEntity,
    Point2D,
} from './dxf-parser-types';

export function getEntityRecords(blockLines: string[]): DxfEntityRecord[] {
    const records: DxfEntityRecord[] = [];

    for (let index = 0; index < blockLines.length - 1;) {
        if (blockLines[index] !== '0') {
            index += 2;
            continue;
        }

        const type = blockLines[index + 1];
        const pairs: DxfPair[] = [];
        index += 2;
        while (index < blockLines.length - 1 && blockLines[index] !== '0') {
            pairs.push([blockLines[index], blockLines[index + 1]]);
            index += 2;
        }
        records.push({ type, pairs });
    }

    return records;
}

export function getPairValue(pairs: DxfPair[], code: number | string, fallback = 0): number {
    const pair = pairs.find(([groupCode]) => groupCode === String(code));
    if (!pair) return fallback;
    const value = Number(pair[1]);
    return Number.isFinite(value) ? value : fallback;
}

function sampleBulgeSegment(start: BulgeVertex, end: BulgeVertex, bulge: number): Point2D[] {
    if (!Number.isFinite(bulge) || Math.abs(bulge) < 1e-10) return [start, end];

    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const chord = Math.hypot(dx, dy);
    if (chord < 1e-10) return [start];

    const sweep = 4 * Math.atan(bulge);
    const radius = chord * (1 + bulge * bulge) / (4 * Math.abs(bulge));
    const offset = chord * (1 - bulge * bulge) / (4 * bulge);
    const centerX = (start.x + end.x) / 2 - (dy / chord) * offset;
    const centerY = (start.y + end.y) / 2 + (dx / chord) * offset;
    const startAngle = Math.atan2(start.y - centerY, start.x - centerX);
    const count = getAdaptiveSampleCount(Math.abs(sweep) * radius, 8, 240, 1.0);
    const sampled: Point2D[] = [];

    for (let index = 0; index <= count; index += 1) {
        const angle = startAngle + (sweep * index) / count;
        sampled.push({
            x: centerX + radius * Math.cos(angle),
            y: centerY + radius * Math.sin(angle),
        });
    }
    sampled[0] = start;
    sampled[sampled.length - 1] = end;
    return sampled;
}

function getPolylineContour(vertices: BulgeVertex[], closed: boolean): Contour | null {
    if (vertices.length < 2) return null;
    const points: Point2D[] = [];
    const edgeCount = closed ? vertices.length : vertices.length - 1;

    for (let index = 0; index < edgeCount; index += 1) {
        const current = vertices[index];
        const next = vertices[(index + 1) % vertices.length];
        const segment = sampleBulgeSegment(current, next, current.bulge ?? 0);
        points.push(...(index === 0 ? segment : segment.slice(1)));
    }
    if (!closed) points.push(vertices[vertices.length - 1]);

    return { points, closed };
}

export function getLwPolylineContour(pairs: DxfPair[]): Contour | null {
    const vertices: BulgeVertex[] = [];
    let current: { x: number; y: number | null; bulge: number } | null = null;

    for (const [code, value] of pairs) {
        if (code === '10') {
            if (current && current.y !== null) {
                vertices.push({ x: current.x, y: current.y, bulge: current.bulge });
            }
            current = { x: Number(value), y: null, bulge: 0 };
        } else if (code === '20' && current) {
            current.y = Number(value);
        } else if (code === '42' && current) {
            current.bulge = Number(value) || 0;
        }
    }
    if (current && current.y !== null && Number.isFinite(current.x) && Number.isFinite(current.y)) {
        vertices.push({ x: current.x, y: current.y, bulge: current.bulge });
    }

    return getPolylineContour(vertices, (getPairValue(pairs, 70) & 1) !== 0);
}

export function getLegacyPolylineContour(
    records: DxfEntityRecord[],
    startIndex: number
): { contour: Contour | null; nextIndex: number } {
    const header = records[startIndex];
    const vertices: BulgeVertex[] = [];
    let index = startIndex + 1;

    while (index < records.length && records[index].type === 'VERTEX') {
        const pairs = records[index].pairs;
        vertices.push({
            x: getPairValue(pairs, 10),
            y: getPairValue(pairs, 20),
            bulge: getPairValue(pairs, 42),
        });
        index += 1;
    }

    if (records[index]?.type === 'SEQEND') index += 1;
    return {
        contour: getPolylineContour(vertices, (getPairValue(header.pairs, 70) & 1) !== 0),
        nextIndex: index,
    };
}

function connectOpenContours(contours: Contour[]): Contour[] {
    const points = contours.flatMap((contour) => contour.points);
    const coordinateScale = points.reduce((scale, point) => Math.max(scale, Math.abs(point.x), Math.abs(point.y)), 1);
    const tolerance = Math.max(1e-5, coordinateScale * 1e-8);
    const pending = contours.filter((contour) => !contour.closed && contour.points.length > 1)
        .map((contour) => contour.points);
    const connected = contours.filter((contour) => contour.closed);

    while (pending.length > 0) {
        const chain = pending.shift()!;
        let extended = true;

        while (extended && pending.length > 0) {
            extended = false;
            const tail = chain[chain.length - 1];
            let nearestIndex = -1;
            let nearestDistanceSq = tolerance * tolerance;
            let reverse = false;

            for (let index = 0; index < pending.length; index += 1) {
                const candidate = pending[index];
                const first = candidate[0];
                const last = candidate[candidate.length - 1];
                const firstDistanceSq = (tail.x - first.x) ** 2 + (tail.y - first.y) ** 2;
                const lastDistanceSq = (tail.x - last.x) ** 2 + (tail.y - last.y) ** 2;

                if (firstDistanceSq < nearestDistanceSq) {
                    nearestIndex = index;
                    nearestDistanceSq = firstDistanceSq;
                    reverse = false;
                }
                if (lastDistanceSq < nearestDistanceSq) {
                    nearestIndex = index;
                    nearestDistanceSq = lastDistanceSq;
                    reverse = true;
                }
            }

            if (nearestIndex >= 0) {
                const [next] = pending.splice(nearestIndex, 1);
                if (reverse) next.reverse();
                chain.push(...next.slice(1));
                extended = true;
            } else {
                const head = chain[0];
                for (let index = 0; index < pending.length; index += 1) {
                    const candidate = pending[index];
                    const first = candidate[0];
                    const last = candidate[candidate.length - 1];
                    const firstDistanceSq = (head.x - first.x) ** 2 + (head.y - first.y) ** 2;
                    const lastDistanceSq = (head.x - last.x) ** 2 + (head.y - last.y) ** 2;

                    if (firstDistanceSq <= tolerance * tolerance) {
                        const [previous] = pending.splice(index, 1);
                        chain.unshift(...previous.slice(0, -1));
                        extended = true;
                        break;
                    }
                    if (lastDistanceSq <= tolerance * tolerance) {
                        const [previous] = pending.splice(index, 1);
                        previous.reverse();
                        chain.unshift(...previous.slice(0, -1));
                        extended = true;
                        break;
                    }
                }
            }
        }

        const first = chain[0];
        const last = chain[chain.length - 1];
        const isClosed = (first.x - last.x) ** 2 + (first.y - last.y) ** 2 <= tolerance * tolerance;
        if (isClosed) {
            chain.pop();
            connected.push({ points: chain, closed: true });
        } else {
            connected.push({ points: chain, closed: false });
        }
    }

    return connected;
}

function extractBlockContours(blockLines: string[]): Contour[] {
    const records = getEntityRecords(blockLines);
    const contours: Contour[] = [];

    for (let index = 0; index < records.length;) {
        const record = records[index];
        if (record.type === 'LWPOLYLINE') {
            const contour = getLwPolylineContour(record.pairs);
            if (contour) contours.push(contour);
            index += 1;
            continue;
        }

        if (record.type === 'POLYLINE') {
            const legacy = getLegacyPolylineContour(records, index);
            if (legacy.contour) contours.push(legacy.contour);
            index = Math.max(index + 1, legacy.nextIndex);
            continue;
        }

        if (record.type === 'LINE') {
            const start = { x: getPairValue(record.pairs, 10), y: getPairValue(record.pairs, 20) };
            const end = { x: getPairValue(record.pairs, 11), y: getPairValue(record.pairs, 21) };
            contours.push({ points: [start, end], closed: false });
        } else {
            const entityLines = ['0', record.type, ...record.pairs.flat()];
            let sampled: Point2D[] = [];
            if (record.type === 'ARC' || record.type === 'CIRCLE') {
                sampled = extractArcAndCircleVertices(entityLines);
            } else if (record.type === 'ELLIPSE') {
                sampled = extractEllipseVertices(entityLines);
            } else if (record.type === 'SPLINE') {
                sampled = extractSplineVertices(entityLines);
            } else if (record.type === 'HATCH') {
                sampled = extractHatchVertices(entityLines);
            } else if (record.type === 'HELIX') {
                sampled = extractHelixVertices(entityLines);
            }
            if (sampled.length > 1) {
                contours.push({ points: sampled, closed: record.type === 'CIRCLE' });
            }
        }
        index += 1;
    }

    return connectOpenContours(contours);
}

export function extractBlockPreviewEntities(blockLines: string[] = []): DxfPreviewEntity[] {
      const records = getEntityRecords(blockLines);
      const entities: DxfPreviewEntity[] = [];

      for (let index = 0; index < records.length;) {
          const record = records[index];
          let points: Point2D[] = [];
          let closed = false;

          if (record.type === 'LWPOLYLINE') {
              const contour = getLwPolylineContour(record.pairs);
              points = contour?.points || [];
              closed = contour?.closed || false;
          } else if (record.type === 'POLYLINE') {
              const legacy = getLegacyPolylineContour(records, index);
              points = legacy.contour?.points || [];
              closed = legacy.contour?.closed || false;
              index = Math.max(index, legacy.nextIndex - 1);
          } else if (record.type === 'LINE') {
              points = [
                  { x: getPairValue(record.pairs, 10), y: getPairValue(record.pairs, 20) },
                  { x: getPairValue(record.pairs, 11), y: getPairValue(record.pairs, 21) },
              ];
          } else if (record.type === 'POINT') {
              points = [{ x: getPairValue(record.pairs, 10), y: getPairValue(record.pairs, 20) }];
          } else if (['SOLID', 'TRACE', '3DFACE'].includes(record.type)) {
              points = [10, 11, 12, 13]
                  .map((code) => ({
                      x: getPairValue(record.pairs, code, NaN),
                      y: getPairValue(record.pairs, code + 10, NaN),
                  }))
                  .filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y));
              if (points.length > 2 && points[2].x === points[3]?.x && points[2].y === points[3]?.y) {
                  points.pop();
              }
              closed = points.length > 2;
          } else if (record.type === 'TEXT' || record.type === 'MTEXT') {
              const text = record.pairs
                  .filter(([code]) => code === '1' || (record.type === 'MTEXT' && code === '3'))
                  .map(([, value]) => value)
                  .join('')
                  .replace(/\\[A-Za-z][^;]*;?/g, '')
                  .replace(/\\P/g, ' ')
                  .trim();
              const position = {
                  x: getPairValue(record.pairs, 10),
                  y: getPairValue(record.pairs, 20),
              };
              if (text) {
                  entities.push({
                      type: record.type,
                      text,
                      position,
                      rotation: getPairValue(record.pairs, 50),
                      height: getPairValue(record.pairs, record.type === 'MTEXT' ? 40 : 40, 2.5),
                  });
              }
          } else {
              const entityLines = ['0', record.type, ...record.pairs.flat()];
              if (record.type === 'ARC' || record.type === 'CIRCLE') {
                  points = extractArcAndCircleVertices(entityLines);
                  closed = record.type === 'CIRCLE';
              } else if (record.type === 'ELLIPSE') {
                  points = extractEllipseVertices(entityLines);
                  closed = Math.abs(getPairValue(record.pairs, 42, 360) - getPairValue(record.pairs, 41, 0)) >= 359.999;
              } else if (record.type === 'SPLINE') {
                  points = extractSplineVertices(entityLines);
                  closed = (getPairValue(record.pairs, 70) & 1) !== 0;
              } else if (record.type === 'HATCH') {
                  points = extractHatchVertices(entityLines);
                  closed = points.length >= 3;
              } else if (record.type === 'HELIX') {
                  points = extractHelixVertices(entityLines);
              }
          }

          if (points.length > 0) {
              entities.push({ type: record.type, points, closed });
          }
          index += 1;
      }

      return entities;
}

/**
 * Lấy duy nhất đường bao ngoài lớn nhất của một block để tạo hình nesting,
 * bỏ qua các contour chi tiết bên trong và các đường biên trùng lặp.
 * @param {string[]} blockLines
 * @returns {{x:number,y:number}[]}
 */
export function extractOuterContour(blockLines: string[] = []): Point2D[] {
    const contours = extractBlockContours(blockLines);
    const closedContours = contours.filter((contour) => contour.closed && contour.points.length >= 3);
    const candidates = closedContours.length > 0
        ? closedContours
        : contours.filter((contour) => contour.points.length >= 3);

    const outerContour = candidates.reduce<Contour | null>((largest, contour) => (
        !largest || calculatePolygonArea(contour.points) > calculatePolygonArea(largest.points)
            ? contour
            : largest
    ), null);

    return outerContour ? outerContour.points : [];
}
