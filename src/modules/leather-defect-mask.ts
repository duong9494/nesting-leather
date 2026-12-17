export interface LeatherDefectPoint {
  x: number;
  y: number;
}

function isPointInsidePolygon(
  x: number,
  y: number,
  polygon: LeatherDefectPoint[]
): boolean {
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index++) {
    const currentPoint = polygon[index];
    const previousPoint = polygon[previous];
    const crossesY = (currentPoint.y > y) !== (previousPoint.y > y);
    if (!crossesY) continue;
    const crossingX = (previousPoint.x - currentPoint.x) *
      (y - currentPoint.y) / (previousPoint.y - currentPoint.y) + currentPoint.x;
    if (x < crossingX) inside = !inside;
  }
  return inside;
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
    const minX = Math.max(0, Math.floor(Math.min(...polygon.map(({ x }) => x))));
    const maxX = Math.min(width, Math.ceil(Math.max(...polygon.map(({ x }) => x))));
    const minY = Math.max(0, Math.floor(Math.min(...polygon.map(({ y }) => y))));
    const maxY = Math.min(height, Math.ceil(Math.max(...polygon.map(({ y }) => y))));

    for (let y = minY; y < maxY; y += 1) {
      for (let x = minX; x < maxX; x += 1) {
        const index = y * width + x;
        if (result[index] && isPointInsidePolygon(x + 0.5, y + 0.5, polygon)) {
          result[index] = 0;
        }
      }
    }
  }
  return result;
}
