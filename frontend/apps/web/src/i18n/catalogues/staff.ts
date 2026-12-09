import trModeration from '../locales/tr/moderation.json';
import trAnalytics from '../locales/tr/analytics.json';
import trAdmin from '../locales/tr/admin.json';
import enModeration from '../locales/en/moderation.json';
import enAnalytics from '../locales/en/analytics.json';
import enAdmin from '../locales/en/admin.json';

/**
 * The staff catalogues of both languages in one file: few people open staff pages, and the two
 * languages share their keys, so together they compress to much less than two files.
 */
export const catalogues = {
  tr: { moderation: trModeration, analytics: trAnalytics, admin: trAdmin },
  en: { moderation: enModeration, analytics: enAnalytics, admin: enAdmin },
};
