import { useEffect, useRef } from 'react';
import type { FieldValues, Path, PathValue, UseFormReturn } from 'react-hook-form';

/** Inputs hold strings ("5000") where the server holds numbers (5000); both mean the same value. */
function sameValue(left: unknown, right: unknown): boolean {
  return left === right || String(left) === String(right);
}

/**
 * Keeps a settings form in step with the server values it was loaded from. When newer server values
 * arrive (a save, a refetch, another tab), every field still showing the previous server value takes
 * the new one, and only the fields the user changed since keep their text and stay dirty. Dirty state
 * is computed against the newest server values, so a saved field is clean again and a later save
 * never sends an old value back over a newer one.
 */
export function useFollowServerValues<T extends FieldValues>(
  form: Pick<UseFormReturn<T>, 'getValues' | 'reset' | 'setValue'>,
  serverValues: T,
): void {
  const { getValues, reset, setValue } = form;
  const previous = useRef(serverValues);

  useEffect(() => {
    const before = previous.current;
    previous.current = serverValues;
    if (before === serverValues) return;

    const current = getValues() as Record<string, unknown>;
    reset(serverValues);
    for (const key of Object.keys(serverValues)) {
      const mine = current[key];
      if (sameValue(mine, before[key]) || sameValue(mine, serverValues[key])) continue;
      setValue(key as Path<T>, mine as PathValue<T, Path<T>>, { shouldDirty: true });
    }
  }, [getValues, reset, serverValues, setValue]);
}
