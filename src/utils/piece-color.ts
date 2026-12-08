interface PieceColorSource {
  code?: string;
  uid?: string;
  name?: string;
}

export function getPieceColorByIndex(index: number): string {
  const hue = (index * 137.508) % 360;
  const saturation = 0.78;
  const lightness = 0.72;
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const hueSection = hue / 60;
  const secondary = chroma * (1 - Math.abs(hueSection % 2 - 1));
  const rgb = hueSection < 1 ? [chroma, secondary, 0]
    : hueSection < 2 ? [secondary, chroma, 0]
      : hueSection < 3 ? [0, chroma, secondary]
        : hueSection < 4 ? [0, secondary, chroma]
          : hueSection < 5 ? [secondary, 0, chroma]
            : [chroma, 0, secondary];
  const offset = lightness - chroma / 2;
  return `#${rgb.map((channel) => Math.round((channel + offset) * 255)
    .toString(16)
    .padStart(2, '0')).join('')}`;
}

export function getPieceColorsByCode(
  pieces: PieceColorSource[]
): Map<string | undefined, string> {
  const colors = new Map<string | undefined, string>();

  for (const piece of pieces) {
    const code = piece.code || piece.uid || piece.name;
    if (!colors.has(code)) {
      colors.set(code, getPieceColorByIndex(colors.size));
    }
  }

  return colors;
}

export function getPieceColorByCode(code: unknown): string {
  const key = String(code || '');
  let hash = 0;

  for (let index = 0; index < key.length; index += 1) {
    hash = (hash * 31 + key.charCodeAt(index)) | 0;
  }

  return getPieceColorByIndex(Math.abs(hash));
}
