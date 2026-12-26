export const WEB_TEST_TSC_BASELINE: Record<string, number>;

export interface CollectedWebTestDiagnostics {
  totalFiles: number;
  uncovered: string[];
  overlapped: string[];
  counts: Map<string, number>;
  samples: Map<string, string[]>;
}

export interface VerifyWebTestTypesResult {
  errors: string[];
  totalFiles: number;
  totalDiags: number;
  totalBudget: number;
  filesWithDiags: number;
}

export function collectWebTestDiagnostics(root?: string): CollectedWebTestDiagnostics;

export function runVerifyWebTestTypes(
  root?: string,
  options?: {
    baseline?: Record<string, number>;
    collected?: CollectedWebTestDiagnostics;
  },
): VerifyWebTestTypesResult;
