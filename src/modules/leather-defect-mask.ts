export interface LeatherDefectPoint {
  x: number;
  y: number;
}

export function excludeDefectRegionsFromMask(
  mask: Uint8Array,
  width: number,
  height: number,
  regions: LeatherDefectPoint[][]
): Uint8Array {
  if (!Number.isSafeInteger(width) || width < 1 ||
      !Number.isSafeInteger(height) || height < 1 ||
      mask.length !== width * height) {
    throw new RangeError('Leather mask dimensions are invalid.');
  }

  const result = mask.slice();
  for (const polygon of regions) {
    if (polygon.length < 3) continue;
    let polygonMinY = Number.POSITIVE_INFINITY;
    let polygonMaxY = Number.NEGATIVE_INFINITY;
    for (const point of polygon) {
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
        throw new RangeError('Defect polygon coordinates must be finite.');
      }
      polygonMinY = Math.min(polygonMinY, point.y);
      polygonMaxY = Math.max(polygonMaxY, point.y);
    }

    const minY = Math.max(0, Math.floor(polygonMinY));
    const maxY = Math.min(height, Math.ceil(polygonMaxY));
    for (let y = minY; y < maxY; y += 1) {
      const scanY = y + 0.5;
      const intersections: number[] = [];
      for (let index = 0, previous = polygon.length - 1;
        index < polygon.length;
        previous = index++) {
        const currentPoint = polygon[index];
        const previousPoint = polygon[previous];
        if ((currentPoint.y > scanY) === (previousPoint.y > scanY)) continue;
        intersections.push(
          (previousPoint.x - currentPoint.x) *
          (scanY - currentPoint.y) /
          (previousPoint.y - currentPoint.y) +
          currentPoint.x
        );
      }
      intersections.sort((first, second) => first - second);

      for (let index = 0; index + 1 < intersections.length; index += 2) {
        const firstPixelX = Math.max(0, Math.ceil(intersections[index] - 0.5));
        const afterLastPixelX = Math.min(width, Math.ceil(intersections[index + 1] - 0.5));
        const rowOffset = y * width;
        for (let x = firstPixelX; x < afterLastPixelX; x += 1) {
          result[rowOffset + x] = 0;
        }
      }
    }
  }
  return result;
}
