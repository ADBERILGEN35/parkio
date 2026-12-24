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
import onDemand from '../locales/en/onDemand.json';

/**
 * The English catalogues every page may read (the staff ones are in `staff.ts`), without the messages
 * of the shared error catalogue, which catalogueBackend.ts adds. Texts only: this file is an entry of
 * the build (vite-plugins/fileAddress.ts), so code it shared with the start-up files would become one
 * more start-up file.
 */
export const catalogues = {
  common,
  auth,
  navigation,
  settings,
  map,
  parking,
  media,
  errors,
  validation,
  legal,
  explore,
  onDemand,
};
