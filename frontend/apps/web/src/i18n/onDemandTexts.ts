import i18n from 'i18next';
import onDemand from './locales/tr/onDemand.json';

/**
 * The Turkish texts that only a few people read (`onDemand:…`): taking back an own share, the end of a
 * claim that can still be undone, the offer to share the place just left, a chosen car park that cannot be
 * shown, an answer that never came to a page that was left, and the way to the point history. The catalogues
 * in index.ts are downloaded by every visitor, so these come with the pages that show them: such a page
 * imports this file. English has them in its one catalogue file.
 *
 * Write the namespace in the key, `t('onDemand:withdraw.cta')`: it is not one of `I18N_NAMESPACES`, so
 * nothing waits for it or asks the backend for it.
 */
const add = () => i18n.addResourceBundle('tr', 'onDemand', onDemand);

// A page can be imported before i18next runs, which has no store to add to until then.
if (i18n.isInitialized) add();
else i18n.on('initialized', add);
