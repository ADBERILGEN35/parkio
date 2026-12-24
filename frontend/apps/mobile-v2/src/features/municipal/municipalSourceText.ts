import { MUNICIPAL_CANONICAL_LABEL_IZELMAN, MUNICIPAL_CANONICAL_LABEL_IZELMAN_ROADSIDE } from '@parkio/geo';
import type { Translator } from '@/i18n/translate';

/** The sources in the reader's language: an institution keeps its Turkish name, the note after it does not. */
export function municipalSourceText(sourceLine: string | null, t: Translator): string | null {
  return (
    sourceLine?.replace(
      MUNICIPAL_CANONICAL_LABEL_IZELMAN_ROADSIDE,
      `${MUNICIPAL_CANONICAL_LABEL_IZELMAN} (${t('map.municipal.roadsideSource')})`,
    ) ?? null
  );
}
