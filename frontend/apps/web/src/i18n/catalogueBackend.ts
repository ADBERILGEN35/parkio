import i18n, { type BackendModule, type ResourceKey } from 'i18next';
import { STAFF_NAMESPACES } from './config';

type Catalogues = Readonly<Record<string, ResourceKey>>;

const isStaffNamespace = (namespace: string) =>
  (STAFF_NAMESPACES as readonly string[]).includes(namespace);

let english: Promise<Catalogues> | undefined;
let staff: Promise<Readonly<Record<string, Catalogues>>> | undefined;

// A failed request is forgotten, so the next language switch or staff page asks again.
function loadEnglish(): Promise<Catalogues> {
  english ??= import('./catalogues/en').then(
    (module) => module.catalogues,
    (error: unknown) => {
      english = undefined;
      throw error;
    },
  );
  return english;
}

function loadStaff(): Promise<Readonly<Record<string, Catalogues>>> {
  staff ??= import('./catalogues/staff').then(
    (module) => module.catalogues,
    (error: unknown) => {
      staff = undefined;
      throw error;
    },
  );
  return staff;
}

async function readCatalogue(language: string, namespace: string): Promise<ResourceKey> {
  if (isStaffNamespace(namespace)) {
    return (await loadStaff())[language]?.[namespace] ?? {};
  }
  // Turkish is part of the start-up files; another language falls back to it.
  return language === 'en' ? ((await loadEnglish())[namespace] ?? {}) : {};
}

/**
 * Reads the catalogues that are not part of the start-up files: English (one file for all its
 * namespaces) and the staff namespaces (one file for both languages).
 */
export const catalogueBackend: BackendModule = {
  type: 'backend',
  init() {},
  read(language, namespace, callback) {
    readCatalogue(language, namespace).then(
      (catalogue) => callback(null, catalogue),
      (error: unknown) => callback(error instanceof Error ? error : new Error(String(error)), null),
    );
  },
};

/**
 * Loads the moderation, analytics and administration catalogues before a staff page renders.
 * Unlike `i18n.loadNamespaces`, it rejects when the file cannot be fetched, so the route fails
 * like a missing page module instead of rendering translation keys.
 */
export async function loadStaffCatalogues(): Promise<void> {
  await loadStaff();
  await i18n.loadNamespaces([...STAFF_NAMESPACES]);
}
