import {
  MUNICIPAL_CANONICAL_LABEL_IZELMAN,
  MUNICIPAL_CANONICAL_LABEL_IZELMAN_ROADSIDE,
  municipalDataSourceLabels,
} from '@parkio/geo';
import type { MunicipalFacility } from '@parkio/types';
import type { TFunction } from 'i18next';

/** A source's label in the reader's language: the institution keeps its Turkish name, the note after it does not. */
export function sourceLabelText(label: string, t: TFunction): string {
  return label === MUNICIPAL_CANONICAL_LABEL_IZELMAN_ROADSIDE
    ? `${MUNICIPAL_CANONICAL_LABEL_IZELMAN} (${t('municipal.roadsideSource', { ns: 'map' })})`
    : label;
}

/** The sources of a car park, as every surface names them. */
export function municipalSourceTexts(
  facility: Pick<MunicipalFacility, 'contributingSourceKeys' | 'sourceLabel'>,
  t: TFunction,
): string[] {
  return municipalDataSourceLabels(facility).map((label) => sourceLabelText(label, t));
}
