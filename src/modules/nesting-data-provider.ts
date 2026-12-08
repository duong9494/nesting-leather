import { filterPiecesByMaterial } from '../utils/filter-pieces-by-material';
import { getPieceColorsByCode } from '../utils/piece-color';
import type {
  ActiveNestingEntity,
  ApplicationRuntimeState,
} from '../store/application-runtime-state';

interface PolygonPoint {
  x: number;
  y: number;
}

function isPolygonPoint(value: unknown): value is PolygonPoint {
  return typeof value === 'object' && value !== null &&
    'x' in value && 'y' in value &&
    Number.isFinite(value.x) && Number.isFinite(value.y);
}

function getPolygonArea(vertices: unknown): number {
  if (!Array.isArray(vertices) || vertices.length < 3) return 0;
  let twiceArea = 0;
  for (let index = 0; index < vertices.length; index += 1) {
    const current = vertices[index];
    const next = vertices[(index + 1) % vertices.length];
    if (!isPolygonPoint(current) || !isPolygonPoint(next)) return 0;
    twiceArea += current.x * next.y - next.x * current.y;
  }
  return Math.abs(twiceArea) / 2;
}

export function getActiveEntities(
  state: Pick<ApplicationRuntimeState, 'pieces' | 'selectedMaterial' | 'quantities'> &
    Partial<Pick<ApplicationRuntimeState, 'includedPieceCodes'>>
): ActiveNestingEntity[] {
  if (!state.selectedMaterial) return [];
  const materialPieces = filterPiecesByMaterial(state.pieces, state.selectedMaterial);
  const colors = getPieceColorsByCode(materialPieces);
  const includedPieceCodes = state.includedPieceCodes
    ? new Set(state.includedPieceCodes)
    : null;
  const activeEntities: ActiveNestingEntity[] = [];

  for (const piece of materialPieces) {
    if (includedPieceCodes && !includedPieceCodes.has(piece.code)) continue;
    const vertices = piece.previewVertices || piece.rawVertices || [];
    const rawQuantity: unknown = state.quantities[piece.code];
    const quantity = rawQuantity === 0 || rawQuantity === '0'
      ? 0
      : Math.max(1, Math.trunc(Number(rawQuantity) || 1));
    const area = getPolygonArea(vertices);

    for (let index = 0; index < quantity; index += 1) {
      activeEntities.push({
        uid: `${piece.code}_instance_${index}`,
        handle: piece.code,
        code: piece.code,
        groupKey: piece.code || piece.name,
        name: piece.name || piece.code,
        type: 'LWPOLYLINE',
        patternOnly: piece['patternOnly'] === true,
        vertices,
        previewEntities: piece.previewEntities || [],
        color: colors.get(piece.code),
        area,
      });
    }
  }
  return activeEntities;
}
