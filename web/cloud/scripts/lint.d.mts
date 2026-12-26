export const LEGACY_ANY_BUDGET: Record<string, number>;

export interface EslintLintResultLike {
  messages?: Array<{ ruleId: string | null }>;
  suppressedMessages?: Array<{ ruleId: string | null }>;
}

export function countExplicitAnyFromResult(res: EslintLintResultLike): number;
export function hasInlineAnyRuleDisable(sourceText: string): boolean;
