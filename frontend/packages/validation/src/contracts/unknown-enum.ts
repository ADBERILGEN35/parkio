import type { SafeParseReturnType, ZodIssue } from 'zod';

/**
 * Display-only response fields and the value an enum member this build does not know reads as.
 * Keys are field paths with `*` for any array index, such as `items.*.parkingSource`.
 */
export type UnknownEnumFallbacks = Readonly<Record<string, string | null>>;

/** Where a response failed its contract, without the values it carried. */
export interface ContractIssueSummary {
  path: string;
  code: string;
}

export type ResponseParseResult<T> =
  | { success: true; data: T; droppedItems: number; fallbacksApplied: number }
  | { success: false; issues: readonly ContractIssueSummary[] };

interface ResponseSchema<T> {
  safeParse(data: unknown): SafeParseReturnType<unknown, T>;
}

type PathSegment = string | number;

function isUnknownEnumMember(issue: ZodIssue): boolean {
  return issue.code === 'invalid_enum_value' && typeof issue.received === 'string';
}

function pattern(path: readonly PathSegment[]): string {
  return path.map((segment) => (typeof segment === 'number' ? '*' : segment)).join('.');
}

function summarize(issues: readonly ZodIssue[]): ContractIssueSummary[] {
  return issues.map((issue) => ({ path: pattern(issue.path), code: issue.code }));
}

function containerAt(root: unknown, path: readonly PathSegment[]): unknown {
  let node = root;
  for (const segment of path) {
    if (node === null || typeof node !== 'object') return undefined;
    node = (node as Record<PathSegment, unknown>)[segment];
  }
  return node;
}

/**
 * Parse a server answer with a strict response schema, tolerating enum members added on the server
 * after this build. When the only problems are unknown enum strings, each one is resolved and the
 * answer parsed again: a field listed in `fallbacks` takes its fallback, and otherwise the nearest
 * enclosing list item is left out. Anything else (a malformed id, coordinate or amount, a missing
 * field, an unknown value outside any list) still fails.
 */
export function parseResponseContract<T>(
  schema: ResponseSchema<T>,
  data: unknown,
  fallbacks: UnknownEnumFallbacks = {},
): ResponseParseResult<T> {
  const first = schema.safeParse(data);
  if (first.success) return { success: true, data: first.data, droppedItems: 0, fallbacksApplied: 0 };
  const issues = first.error.issues;
  if (!issues.every(isUnknownEnumMember)) return { success: false, issues: summarize(issues) };

  const copy: unknown = JSON.parse(JSON.stringify(data));
  const removals = new Map<string, { listPath: PathSegment[]; index: number }>();
  let fallbacksApplied = 0;
  for (const issue of issues) {
    const fieldPattern = pattern(issue.path);
    if (Object.prototype.hasOwnProperty.call(fallbacks, fieldPattern)) {
      const parent = containerAt(copy, issue.path.slice(0, -1));
      const field = issue.path[issue.path.length - 1];
      if (parent !== null && typeof parent === 'object' && field !== undefined) {
        (parent as Record<PathSegment, unknown>)[field] = fallbacks[fieldPattern];
        fallbacksApplied += 1;
        continue;
      }
    }
    const itemDepth = issue.path.reduce<number>(
      (last, segment, depth) => (typeof segment === 'number' ? depth : last),
      -1,
    );
    if (itemDepth < 0) return { success: false, issues: summarize(issues) };
    const listPath = issue.path.slice(0, itemDepth);
    const index = issue.path[itemDepth] as number;
    removals.set(`${listPath.join('\u0000')}\u0001${index}`, { listPath, index });
  }

  // Deepest lists first, and higher indexes first within a list, so no removal shifts another.
  const ordered = [...removals.values()].sort(
    (a, b) => b.listPath.length - a.listPath.length || b.index - a.index,
  );
  for (const { listPath, index } of ordered) {
    const list = containerAt(copy, listPath);
    if (Array.isArray(list)) list.splice(index, 1);
  }

  const second = schema.safeParse(copy);
  if (!second.success) return { success: false, issues: summarize(second.error.issues) };
  return { success: true, data: second.data, droppedItems: removals.size, fallbacksApplied };
}
