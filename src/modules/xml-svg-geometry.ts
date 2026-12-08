export interface Point {
  x: number;
  y: number;
}

interface TransformMatrix {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

const PATH_TOKEN_PATTERN = /[a-zA-Z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;
const TRANSFORM_PATTERN = /([a-zA-Z]+)\s*\(([^)]*)\)/g;

function multiplyMatrices(left: TransformMatrix, right: TransformMatrix): TransformMatrix {
  return {
    a: left.a * right.a + left.c * right.b,
    b: left.b * right.a + left.d * right.b,
    c: left.a * right.c + left.c * right.d,
    d: left.b * right.c + left.d * right.d,
    e: left.a * right.e + left.c * right.f + left.e,
    f: left.b * right.e + left.d * right.f + left.f,
  };
}

export function parseTransform(transform = ''): TransformMatrix {
  const identity = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  let matrix = identity;
  let cursor = 0;
  TRANSFORM_PATTERN.lastIndex = 0;

  for (const match of transform.matchAll(TRANSFORM_PATTERN)) {
    const gap = transform.slice(cursor, match.index);
    if (gap.replace(/[\s,]/g, '')) {
      throw new Error(`Unsupported SVG transform syntax: "${transform}".`);
    }

    const values = match[2].trim()
      ? match[2].trim().split(/[\s,]+/).map(Number)
      : [];
    if (values.some((value) => !Number.isFinite(value))) {
      throw new Error(`Invalid SVG transform values: "${transform}".`);
    }

    let local: TransformMatrix;
    switch (match[1].toLowerCase()) {
      case 'matrix':
        if (values.length !== 6) throw new Error(`Invalid SVG matrix transform: "${transform}".`);
        local = {
          a: values[0], b: values[1], c: values[2],
          d: values[3], e: values[4], f: values[5],
        };
        break;
      case 'translate':
        if (values.length < 1 || values.length > 2) {
          throw new Error(`Invalid SVG translate transform: "${transform}".`);
        }
        local = { ...identity, e: values[0], f: values[1] || 0 };
        break;
      case 'scale':
        if (values.length < 1 || values.length > 2) {
          throw new Error(`Invalid SVG scale transform: "${transform}".`);
        }
        local = {
          a: values[0], b: 0, c: 0,
          d: values[1] ?? values[0], e: 0, f: 0,
        };
        break;
      case 'rotate': {
        if (values.length !== 1 && values.length !== 3) {
          throw new Error(`Invalid SVG rotate transform: "${transform}".`);
        }
        const angle = values[0] * Math.PI / 180;
        const rotation = {
          a: Math.cos(angle), b: Math.sin(angle),
          c: -Math.sin(angle), d: Math.cos(angle), e: 0, f: 0,
        };
        if (values.length === 1) {
          local = rotation;
        } else {
          const toOrigin = { ...identity, e: values[1], f: values[2] };
          const fromOrigin = { ...identity, e: -values[1], f: -values[2] };
          local = multiplyMatrices(multiplyMatrices(toOrigin, rotation), fromOrigin);
        }
        break;
      }
      default:
        throw new Error(`Unsupported SVG transform "${match[1]}".`);
    }

    matrix = multiplyMatrices(matrix, local);
    cursor = match.index + match[0].length;
  }

  if (transform.slice(cursor).replace(/[\s,]/g, '')) {
    throw new Error(`Unsupported SVG transform syntax: "${transform}".`);
  }
  return matrix;
}

export function getElementTransform(element: Element): TransformMatrix {
  let matrix: TransformMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const ancestors: Element[] = [];
  for (let current: Element | null = element; current; current = current.parentElement) {
    const transform = current.getAttribute?.('transform');
    if (transform) {
      matrix = multiplyMatrices(matrix, parseTransform(transform));
    }
  }
  return matrix;
}

export function parsePathData(pathData: string): Point[] {
  const tokens = pathData.match(PATH_TOKEN_PATTERN) || [];
  const remainder = pathData.replace(PATH_TOKEN_PATTERN, '').replace(/[\s,]/g, '');
  if (remainder) throw new Error('The SVG contour contains invalid path data.');

  const contours: Point[][] = [];
  let vertices: Point[] = [];
  let currentX = 0;
  let currentY = 0;
  let startX: number | null = null;
  let startY: number | null = null;
  let command = '';
  let index = 0;
  let hasMove = false;

  const readNumber = (): number => {
    const value = Number(tokens[index]);
    if (!Number.isFinite(value)) throw new Error('The SVG contour has incomplete coordinates.');
    index += 1;
    return value;
  };
  const finishContour = (closedByCommand = false): void => {
    if (vertices.length < 3) throw new Error('The SVG contour is not a valid closed polygon.');
    const first = vertices[0];
    const last = vertices[vertices.length - 1];
    if (!closedByCommand && Math.hypot(last.x - first.x, last.y - first.y) > 0.000001) {
      throw new Error('The SVG contour is open; only closed piece outlines can be nested.');
    }
    contours.push(vertices);
    vertices = [];
    hasMove = false;
  };
  const addPoint = (x: number, y: number, isRelative: boolean): void => {
    currentX = isRelative ? currentX + x : x;
    currentY = isRelative ? currentY + y : y;
    vertices.push({ x: currentX, y: currentY });
  };

  while (index < tokens.length) {
    if (/^[a-zA-Z]$/.test(tokens[index])) {
      command = tokens[index];
      index += 1;
    }
    if (!command) throw new Error('The SVG contour must start with a move command.');

    const normalizedCommand = command.toUpperCase();
    const isRelative = command !== normalizedCommand;
    if (normalizedCommand === 'Z') {
      if (!hasMove) {
        throw new Error('The SVG contour is not a valid closed polygon.');
      }
      currentX = startX!;
      currentY = startY!;
      finishContour(true);
      command = '';
      continue;
    }

    if (normalizedCommand === 'M' || normalizedCommand === 'L') {
      const x = readNumber();
      const y = readNumber();
      if (normalizedCommand === 'M') {
        if (hasMove) finishContour();
        hasMove = true;
        currentX = isRelative ? currentX + x : x;
        currentY = isRelative ? currentY + y : y;
        startX = currentX;
        startY = currentY;
        vertices.push({ x: currentX, y: currentY });
        command = isRelative ? 'l' : 'L';
      } else {
        if (!hasMove) throw new Error('The SVG contour must start with a move command.');
        addPoint(x, y, isRelative);
      }
      continue;
    }

    if (normalizedCommand === 'H' || normalizedCommand === 'V') {
      const value = readNumber();
      if (!hasMove) throw new Error('The SVG contour must start with a move command.');
      if (normalizedCommand === 'H') {
        currentX = isRelative ? currentX + value : value;
      } else {
        currentY = isRelative ? currentY + value : value;
      }
      vertices.push({ x: currentX, y: currentY });
      continue;
    }

    throw new Error(`Unsupported SVG path command "${command}".`);
  }

  if (hasMove) {
    finishContour();
  }
  if (contours.length === 0) {
    throw new Error('The SVG contour does not contain enough points.');
  }

  return contours.reduce<Point[] | null>((largest, contour) => (
    !largest || Math.abs(getSignedArea(contour)) > Math.abs(getSignedArea(largest))
      ? contour
      : largest
  ), null)!;
}

export function getBounds(vertices: Point[]): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  return vertices.reduce((bounds, point) => ({
    minX: Math.min(bounds.minX, point.x),
    minY: Math.min(bounds.minY, point.y),
    maxX: Math.max(bounds.maxX, point.x),
    maxY: Math.max(bounds.maxY, point.y),
  }), {
    minX: Infinity,
    minY: Infinity,
    maxX: -Infinity,
    maxY: -Infinity,
  });
}

export function getSignedArea(vertices: Point[]): number {
  return vertices.reduce((area, point, index) => {
    const next = vertices[(index + 1) % vertices.length];
    return area + point.x * next.y - next.x * point.y;
  }, 0) / 2;
}
