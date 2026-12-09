import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { parseResponseContract } from './unknown-enum';

const schema = z
  .object({
    mode: z.enum(['A', 'B']).nullish(),
    groups: z.array(
      z
        .object({
          id: z.string().uuid(),
          kind: z.enum(['X', 'Y']),
          tags: z.array(z.object({ code: z.enum(['T1', 'T2']) }).strip()),
        })
        .strip(),
    ),
  })
  .strip();

const ID_1 = '00000000-0000-4000-8000-000000000001';
const ID_2 = '00000000-0000-4000-8000-000000000002';
const ID_3 = '00000000-0000-4000-8000-000000000003';

describe('parseResponseContract', () => {
  it('returns a valid answer unchanged', () => {
    const data = { mode: 'A', groups: [{ id: ID_1, kind: 'X', tags: [{ code: 'T1' }] }] };
    expect(parseResponseContract(schema, data)).toEqual({
      success: true,
      data,
      droppedItems: 0,
      fallbacksApplied: 0,
    });
  });

  it('applies fallbacks and leaves out the innermost list item of every other unknown value', () => {
    const data = {
      mode: 'C',
      groups: [
        { id: ID_1, kind: 'Z', tags: [{ code: 'T3' }] },
        { id: ID_2, kind: 'X', tags: [{ code: 'T3' }, { code: 'T1' }, { code: 'T4' }, { code: 'T2' }] },
        { id: ID_3, kind: 'Y', tags: [] },
      ],
    };

    const result = parseResponseContract(schema, data, { mode: null });

    expect(result).toEqual({
      success: true,
      droppedItems: 4,
      fallbacksApplied: 1,
      data: {
        mode: null,
        groups: [
          { id: ID_2, kind: 'X', tags: [{ code: 'T1' }, { code: 'T2' }] },
          { id: ID_3, kind: 'Y', tags: [] },
        ],
      },
    });
    expect(data.groups).toHaveLength(3);
  });

  it('fails an unknown value outside any list that has no fallback', () => {
    const result = parseResponseContract(schema, { mode: 'C', groups: [] });
    expect(result).toEqual({ success: false, issues: [{ path: 'mode', code: 'invalid_enum_value' }] });
  });

  it('fails when anything other than an unknown enum string is wrong, without echoing values', () => {
    const result = parseResponseContract(schema, {
      groups: [
        { id: 'not-a-uuid', kind: 'Z', tags: [] },
        { id: ID_2, kind: 7, tags: [] },
      ],
    });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result)).not.toContain('not-a-uuid');
    if (!result.success) {
      expect(result.issues.map((issue) => issue.path)).toEqual(
        expect.arrayContaining(['groups.*.id', 'groups.*.kind']),
      );
    }
  });
});
