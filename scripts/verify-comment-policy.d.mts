export interface ExtractedComment {
  startLine: number;
  endLine: number;
  text: string;
  kind: 'jsdoc' | 'doc' | 'plain';
}

export interface CommentViolation {
  file: string;
  line: number;
  preview: string;
}

export interface CommentScanResult {
  violations: CommentViolation[];
  allowedUrlCount: number;
  allowedDocCount: number;
  allowedDirectiveCount: number;
}

export function extractTsComments(filePath: string, text: string): ExtractedComment[];
export function extractRustComments(text: string): ExtractedComment[];
export function isAllowedComment(commentText: string, kind: ExtractedComment['kind']): boolean;
export function parseUnifiedDiffAddedLines(diffText: string): Map<string, Set<number>>;
export function shouldScanPath(relPath: string): boolean;
export function scanAddedNonUrlComments(
  filePath: string,
  content: string,
  addedLines: Set<number>,
  removedComments?: Set<string>,
): CommentScanResult;
