import { apiErrorMessages } from '@parkio/types';
import common from '../locales/en/common.json';
import auth from '../locales/en/auth.json';
import navigation from '../locales/en/navigation.json';
import settings from '../locales/en/settings.json';
import map from '../locales/en/map.json';
import parking from '../locales/en/parking.json';
import media from '../locales/en/media.json';
import errors from '../locales/en/errors.json';
import validation from '../locales/en/validation.json';
import legal from '../locales/en/legal.json';
import explore from '../locales/en/explore.json';

/** The English catalogues every page may read (the staff ones are in `staff-en`). */
export const catalogues = {
  common,
  auth,
  navigation,
  settings,
  map,
  parking,
  media,
  // `errors:code.<CODE>` is the shared error catalogue (#674).
  errors: { ...errors, code: apiErrorMessages('en') },
  validation,
  legal,
  explore,
};
