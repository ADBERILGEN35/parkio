import type { Translator } from './translate';
import type { TranslationKey } from './translations';

type WithOne<K extends TranslationKey> = K extends TranslationKey
  ? `${K}One` extends TranslationKey
    ? K
    : never
  : never;

/** Texts with a `{count}` that have a form of their own for one, under the same key plus `One`. */
export type CountedKey = WithOne<TranslationKey>;

/** "1 verification", "2 verifications". */
export function countLabel(t: Translator, key: CountedKey, count: number): string {
  return t(count === 1 ? (`${key}One` as TranslationKey) : key, { count });
}
