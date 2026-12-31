export const LEGACY_CLOUD_WEB_IMPORTS: Record<string, number>;
export const DUPLICATE_BASELINE_PATHS: string[];
export const EXACT_DUPLICATE_BASELINE: number;
export const LEGACY_SUPPRESSION_BUDGET: Record<string, number>;
export const LEGACY_TEST_SUPPRESSION_BUDGET: Record<string, number>;
export const LEGACY_RUST_ALLOW_BUDGET: Record<string, number>;

export interface VerifyBoundariesResult {
  errors: string[];
  cloudTotal: number;
  exactDupCount: number;
  suppressionTotal: number;
  testSuppressionTotal: number;
  rustAllowTotal: number;
  sharedCycleCount: number;
}

export function countRustAllowAttributes(text: string): number;

export function runVerifyBoundaries(
  root?: string,
  options?: {
    duplicateBaselinePaths?: string[];
    suppressionBudget?: Record<string, number>;
    testSuppressionBudget?: Record<string, number>;
    rustAllowBudget?: Record<string, number>;
  },
): VerifyBoundariesResult;
