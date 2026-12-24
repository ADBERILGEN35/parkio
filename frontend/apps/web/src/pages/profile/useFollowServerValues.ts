import { useEffect, useRef } from 'react';
import type { FieldValues, Path, PathValue, UseFormReturn } from 'react-hook-form';

/** Inputs hold strings ("5000") where the server holds numbers (5000); both mean the same value. */
function sameValue(left: unknown, right: unknown): boolean {
  return left === right || String(left) === String(right);
}

/** What the server stores for a typed value: user-service trims text fields. */
function trimText(_key: string, value: unknown): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

/**
 * Keeps a settings form in step with the server values it was loaded from. When newer server values
 * arrive (a save, a refetch, another tab), every field still showing the previous server value takes
 * the new one, and only the fields the user changed since keep their text and stay dirty. Dirty state
 * is computed against the newest server values, so a saved field is clean again and a later save
 * never sends an old value back over a newer one. `normalize` maps typed text to what the server
 * stores (trimmed by default), so "Ada " saved as "Ada" counts as the saved value. `sent` is what the
 * last save carried: the fields stay open while it runs, and one that the user has changed since keeps
 * its value, also when that is the old one again.
 */
export function useFollowServerValues<T extends FieldValues>(
  form: Pick<UseFormReturn<T>, 'getValues' | 'reset' | 'setValue'>,
  serverValues: T,
  normalize: (key: string, value: unknown) => unknown = trimText,
  sent?: object,
): void {
  const { getValues, reset, setValue } = form;
  const previous = useRef(serverValues);
  const answered = useRef(sent);

  useEffect(() => {
    if (previous.current === serverValues) return;
    let before: Record<string, unknown> = previous.current;
    previous.current = serverValues;
    // The first new values after a save are its answer.
    if (sent !== answered.current) before = { ...before, ...sent };
    answered.current = sent;

    const current = getValues() as Record<string, unknown>;
    // Messages already shown (a refused empty name) stay until the user edits the field.
    reset(serverValues, { keepErrors: true });
    for (const key of Object.keys(serverValues)) {
      const mine = current[key];
      const stored = normalize(key, mine);
      // Both sides in the stored form, so a value stored before a format rule still counts as itself.
      if (
        sameValue(stored, normalize(key, before[key])) ||
        sameValue(stored, normalize(key, serverValues[key]))
      ) {
        continue;
      }
      setValue(key as Path<T>, mine as PathValue<T, Path<T>>, { shouldDirty: true });
    }
  }, [getValues, normalize, reset, sent, serverValues, setValue]);
}
