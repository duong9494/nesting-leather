const LAB_DELTA = 6 / 29;
const SRGB_TO_LINEAR = Float64Array.from({ length: 256 }, (_, value) => {
  const normalized = value / 255;
  return normalized <= 0.04045
    ? normalized / 12.92
    : ((normalized + 0.055) / 1.055) ** 2.4;
});

function labTransfer(value: number): number {
  return value > LAB_DELTA ** 3
    ? Math.cbrt(value)
    : value / (3 * LAB_DELTA ** 2) + 4 / 29;
}

export function rgbToLab(red: number, green: number, blue: number, output: Float64Array): void {
  const linearRed = SRGB_TO_LINEAR[red];
  const linearGreen = SRGB_TO_LINEAR[green];
  const linearBlue = SRGB_TO_LINEAR[blue];
  const x = (linearRed * 0.4124564 + linearGreen * 0.3575761 + linearBlue * 0.1804375) / 0.95047;
  const y = linearRed * 0.2126729 + linearGreen * 0.7151522 + linearBlue * 0.072175;
  const z = (linearRed * 0.0193339 + linearGreen * 0.119192 + linearBlue * 0.9503041) / 1.08883;
  const fx = labTransfer(x);
  const fy = labTransfer(y);
  const fz = labTransfer(z);
  output[0] = 116 * fy - 16;
  output[1] = 500 * (fx - fy);
  output[2] = 200 * (fy - fz);
}

export function median(values: number[]): number {
  values.sort((left, right) => left - right);
  return values[Math.floor(values.length / 2)];
}
