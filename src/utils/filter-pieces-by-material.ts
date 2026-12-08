export function filterPiecesByMaterial<T extends { material?: string | null }>(
  pieces: T[],
  selectedMaterial: string
): T[] {
  return pieces.filter(
    (piece) =>
      piece.material === selectedMaterial ||
      (!piece.material && selectedMaterial === 'Default')
  );
}
