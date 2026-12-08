interface UiPlacedPart {
  uid?: string;
  handle?: string;
  name?: string;
  x?: number;
  y?: number;
  rotation?: number;
  w?: number;
  h?: number;
  color?: string;
  [key: string]: unknown;
}

export type PlacedPartForUi<T extends UiPlacedPart = UiPlacedPart> =
  Omit<T, 'x' | 'y' | 'rotation'> & {
    x: number;
    y: number;
    rotation: number;
  };

export function clonePlacedPartForUi<T extends UiPlacedPart>(
  part: T
): PlacedPartForUi<T> {
  return {
    ...part,
    x: Number(part.x) || 0,
    y: Number(part.y) || 0,
    rotation: Number(part.rotation) || 0,
  };
}

export function buildPlacedPartsSnapshot<T extends UiPlacedPart>(
  parts: T[] | null | undefined
): Array<PlacedPartForUi<T>> {
  return (parts || []).map(clonePlacedPartForUi);
}

export function getPlacedPartsRenderSignature(
  parts: UiPlacedPart[] | null | undefined
): string {
  return (parts || [])
    .map((part) => `${part.uid || part.handle || part.name || ''}:${part.x}:${part.y}:${part.rotation || 0}:${part.w}:${part.h}:${part.color || ''}`)
    .join('|');
}
