export interface GeneticAlgorithmConfig {
  POPULATION_SIZE: number;
  GENERATIONS: number;
  MUTATION_RATE: number;
  ELITISM_COUNT: number;
  GRAVITY_WEIGHT: number;
  PROFILE: boolean;
  ROTATION_STEP_DEGREES: number;
  ROTATION_MODE: RotationMode;
}

export type RotationMode = 'five-degree' | 'trigonometric' | 'quarter-turn';

export interface NestingConfig {
  MAX_PIXEL_LIMIT: number;
  WORKGROUP_SIZE: number;
  paddingMM: number;
  GA: GeneticAlgorithmConfig;
  CURRENT_SCALE: number;
  sheetWidthMM: number;
  sheetHeightMM: number;
  widthPX: number;
  heightPX: number;
  paddingPX: number;
  sheetMask?: Uint8Array;
  sheetMaskSource?: {
    data: Uint8Array;
    width: number;
    height: number;
    widthMM?: number;
    heightMM?: number;
    pixelsPerMM?: number;
    calibrationConfidence?: number;
  };
  sheetMaskInsetMM?: number;
}

export interface NumberSanitizerOptions {
  min?: number;
  max?: number;
  integer?: boolean;
}

export const DEFAULT_WIDTH_MM = 1500;
export const DEFAULT_HEIGHT_MM = 3000;
export const MAX_SHEET_WIDTH_MM = 1500;
export const MAX_SHEET_HEIGHT_MM = 3000;
export const DEFAULT_MAX_PIXEL_LIMIT = 512;
export const DEFAULT_PADDING_MM = 3;
export const NESTING_SHEET_GAP_MM = 100;

export const DEFAULT_GA_CONFIG: GeneticAlgorithmConfig = {
  POPULATION_SIZE: 16,
  GENERATIONS: 10,
  MUTATION_RATE: 0.35,
  ELITISM_COUNT: 2,
  GRAVITY_WEIGHT: 0.15,
  PROFILE: true,
  ROTATION_STEP_DEGREES: 5,
  ROTATION_MODE: 'five-degree',
};

/**
 * Converts a value to a number and clamps it to the valid range.
 */
export const sanitizeNumber = (
  value: unknown,
  fallback: number,
  { min = Number.NEGATIVE_INFINITY, max = Number.POSITIVE_INFINITY, integer = false }: NumberSanitizerOptions = {}
): number => {
  const numericValue = Number(value);
  if (!Number.isFinite(numericValue)) return fallback;

  const normalizedValue = integer ? Math.trunc(numericValue) : numericValue;
  if (normalizedValue < min) return min;
  if (normalizedValue > max) return max;
  return normalizedValue;
};

/**
 * Ensures a dimension is a positive number of at least 1 mm.
 */
export const sanitizePositiveDimension = (value: unknown, fallback: number): number =>
  sanitizeNumber(value, fallback, { min: 1 });

/**
 * Builds a configuration for the supplied sheet dimensions while keeping
 * the longest edge within the configured pixel limit.
 */
export const buildDynamicConfig = (
  customWidthMM = DEFAULT_WIDTH_MM,
  customHeightMM = DEFAULT_HEIGHT_MM
): NestingConfig => {
  const widthMM = sanitizeNumber(
    customWidthMM,
    DEFAULT_WIDTH_MM,
    { min: 1, max: MAX_SHEET_WIDTH_MM }
  );
  const heightMM = sanitizeNumber(
    customHeightMM,
    DEFAULT_HEIGHT_MM,
    { min: 1, max: MAX_SHEET_HEIGHT_MM }
  );
  const maxDimensionMM = Math.max(widthMM, heightMM);
  const dynamicScale = maxDimensionMM > 0
    ? Math.min(1, DEFAULT_MAX_PIXEL_LIMIT / maxDimensionMM)
    : 1;

  return {
    MAX_PIXEL_LIMIT: DEFAULT_MAX_PIXEL_LIMIT,
    WORKGROUP_SIZE: 16,
    paddingMM: DEFAULT_PADDING_MM,
    GA: { ...DEFAULT_GA_CONFIG },
    CURRENT_SCALE: dynamicScale,
    sheetWidthMM: widthMM,
    sheetHeightMM: heightMM,
    widthPX: Math.ceil(widthMM * dynamicScale),
    heightPX: Math.ceil(heightMM * dynamicScale),
    paddingPX: Math.max(1, Math.ceil(DEFAULT_PADDING_MM * dynamicScale)),
  };
};

export const buildInitialConfig = (): NestingConfig =>
  buildDynamicConfig(DEFAULT_WIDTH_MM, DEFAULT_HEIGHT_MM);
