import { describe, expect, it } from 'vitest';

/**
 * #680: both apps address the user as "siz", name each feature as the shared glossary does
 * (src/i18n/TERMINOLOGY.md) and keep developer terms out of user copy.
 */
const catalogs = import.meta.glob<Record<string, unknown>>('../locales/*/*.json', {
  eager: true,
  import: 'default',
});

function strings(locale: 'tr' | 'en', except: readonly string[] = []): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const [path, catalog] of Object.entries(catalogs)) {
    const match = /\/locales\/(\w+)\/(\w+)\.json$/.exec(path);
    if (!match || match[1] !== locale || except.includes(match[2])) continue;
    const walk = (node: unknown, key: string): void => {
      if (typeof node === 'string') out.push([`${match[2]}:${key}`, node]);
      else if (Array.isArray(node)) node.forEach((value, index) => walk(value, `${key}.${index}`));
      else if (node && typeof node === 'object') {
        for (const [child, value] of Object.entries(node)) walk(value, key ? `${key}.${child}` : child);
      }
    };
    walk(catalog, '');
  }
  return out;
}

function term(id: string): string | undefined {
  return new Map(strings('tr')).get(id);
}

describe('Turkish voice and glossary (#680)', () => {
  // Unambiguous "sen" forms: the pronoun, and second-person singular endings whose "siz" forms
  // add -iz / -ız / -uz / -üz ("edebilirsin" / "edebilirsiniz", "musun" / "musunuz").
  const SEN_FORMS =
    /(?<!\p{L})(?:sen|sana|seni|senin|sende|senden)(?!\p{L})|(?:abilir|ebilir|malı|meli)s[iı]n(?!\p{L})|[ıiuü]yorsun(?!\p{L})|(?:acak|ecek)s[ıi]n(?!\p{L})|(?<!\p{L})m[ıiuü]s[ıiuü]n(?!\p{L})/iu;

  it('addresses the user as siz', () => {
    expect(strings('tr').filter(([, value]) => SEN_FORMS.test(value))).toEqual([]);
  });

  // Mobile's en table showed English users untranslated Turkish; web's is held to the same check.
  it('keeps Turkish out of the en catalogue', () => {
    const tr = new Map(strings('tr'));
    // Turkish written in plain ASCII letters passes the letter check: mobile's en table once held
    // "Park oturumunu bitir?". Function words and the commonest such Turkish words count too.
    const turkishWords =
      /(?<![\p{L}'’])(?:ve|veya|bir|bu|ile|mi|mu|evet|olarak|daha|sonra|tekrar|deneyin|iptal|yeri\p{L}*|konum\p{L}*|oturum\p{L}*|otopark\p{L}*|tamam\p{L}*)(?![\p{L}'’])/iu;
    // English that names Turkish on purpose: the language's name and the password hint's letters.
    const namesTurkish = new Set([
      'settings:language.turkish',
      'validation:password.maxBytes',
    ]);
    // Words that read the same in both languages: the brand, vehicle classes and loanwords, and
    // the admin console's role and service names.
    const sameInBoth = new Set([
      'Parkio',
      'Sedan',
      'Hatchback',
      'SUV',
      'English',
      'Model',
      'Spam',
      'SUPER_ADMIN',
      '(moderation-service)',
    ]);
    const turkish = strings('en').filter(([id, value]) => {
      if (SEN_FORMS.test(value)) return true;
      if (namesTurkish.has(id)) return false;
      const copied =
        value === tr.get(id) && /\p{L}{3}/u.test(value.replace(/\{\{\w+\}\}/g, ''));
      return (
        /[çğıöşüâÇĞİÖŞÜÂ]/u.test(value) ||
        turkishWords.test(value) ||
        (copied && !sameInBoth.has(value))
      );
    });
    expect(turkish).toEqual([]);
  });

  it.each([
    ['navigation:primary.leaderboard', 'Sıralama'],
    ['parking:leaderboard.title', 'Sıralama'],
    ['parking:gamification.you', 'Siz'],
    ['navigation:secondary.impact', 'Katkılarım'],
    ['parking:gamification.title', 'Katkılarım'],
    ['navigation:shareSpot', 'Park yeri paylaş'],
    ['media:upload.title', 'Park yeri paylaş'],
    ['map:parkingSession.start.cta', 'Park ettim'],
    ['parking:spotDetail.claim', 'Buraya park ettim'],
    ['map:parkedCar.parkHere.cta', 'Buraya park ettim'],
    ['navigation:primary.mySpots', 'Yerlerim'],
    ['navigation:secondary.notifications', 'Bildirimler'],
    ['navigation:secondary.reports', 'Raporlarım'],
    ['parking:reports.title', 'Raporlarım'],
    ['analytics:title', 'Analitik'],
    ['settings:impact.trustScore', 'Güven puanı'],
    ['settings:trust.trustScore', 'Güven puanı'],
    ['common:spotStatus.PENDING_VALIDATION', 'Doğrulanıyor'],
    ['common:spotStatus.FILLED', 'Dolu'],
    ['common:legalStatus.LEGAL', 'Yasal görünüyor'],
    ['common:legalStatus.ILLEGAL_OR_RISKY', 'Yasadışı veya riskli'],
  ])('names %s "%s"', (id, expected) => {
    expect(term(id)).toBe(expected);
  });

  it('uses none of the retired names or typos', () => {
    const retired =
      /Bildirimlerim|Liderlik|Platform özeti|park noktas|Güven skor|Akıllı Dönüşü|Oyunlaştırma|promptu|bildirmediğiniz|Mevuut|Kayededildi/u;
    expect(strings('tr').filter(([, value]) => retired.test(value))).toEqual([]);
  });

  // The admin console's System and Security pages name services on purpose: they are for operators.
  it.each(['tr', 'en'] as const)('keeps developer terms out of %s user copy', (locale) => {
    const jargon =
      /backend|arka uç|ard uç|HttpOnly|jeton|token|jeokod|reverse geocoding|lastVerifiedAt|ILLEGAL_SPOT_REJECTED|(?<!\p{L})API(?!\p{L})|(?<!\d)403(?!\d)/iu;
    expect(strings(locale, ['admin']).filter(([, value]) => jargon.test(value))).toEqual([]);
  });
});
