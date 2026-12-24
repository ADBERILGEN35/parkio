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

function term(id: string, locale: 'tr' | 'en' = 'tr'): string | undefined {
  return new Map(strings(locale)).get(id);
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
    ['common:enums.UNTRUSTED', 'Çok düşük güven'],
    ['common:spotStatus.PENDING_VALIDATION', 'Doğrulanıyor'],
    ['common:spotStatus.FILLED', 'Dolu'],
    ['common:spotStatus.REVIEW_FAILED', 'Zamanında incelenemedi'],
    ['common:verificationResult.INVALID', 'Burada park yeri yok'],
    ['media:upload.submit', 'Paylaş'],
    ['media:upload.parkingContext', 'Park yerinin türü'],
    ['parking:spotDetail.parkingContext', 'Park yerinin türü'],
    ['parking:rejection.source.AI_POLICY', 'Otomatik kontrol'],
    ['map:municipal.facilityType.offStreet', 'Otopark'],
    ['map:municipal.freshness.static', 'Boş yer sayısı bilinmiyor'],
    ['common:freshness.recent', 'Az önce'],
    ['common:pointSource.PENALTY_ILLEGAL_RISK', 'Ceza: reddedilen paylaşım'],
    ['common:legalStatus.LEGAL', 'Yasal görünüyor'],
    ['common:legalStatus.ILLEGAL_OR_RISKY', 'Yasadışı veya riskli'],
    ['auth:login.forgotPassword', 'Şifremi unuttum'],
    ['auth:login.registerLink', 'Kayıt ol'],
    ['auth:authGate.register', 'Kayıt ol'],
    ['analytics:metricType.PARKING_CLAIMED', 'Park yeri alındı'],
    ['map:preview.directions', 'Yol tarifi'],
    ['common:help.title', 'Yardım ve iletişim'],
    ['auth:register.displayName', 'Görünen ad'],
    ['settings:profile.displayName', 'Görünen ad'],
    ['auth:register.joinWaitlist', 'Bekleme listesine katıl'],
  ])('names %s "%s"', (id, expected) => {
    expect(term(id)).toBe(expected);
  });

  it.each([
    ['navigation:shareSpot', 'Share a spot'],
    ['explore:contributeCta', 'Share a spot'],
    ['auth:authGate.contributeTitle', 'Share a spot'],
    ['auth:login.registerLink', 'Create account'],
    ['auth:authGate.register', 'Create account'],
    ['common:enums.UNTRUSTED', 'Very low trust'],
    ['common:enums.SUPER_ADMIN', 'Super admin'],
    ['common:spotStatus.REVIEW_FAILED', 'Not reviewed in time'],
    ['common:verificationResult.INVALID', 'No parking spot here'],
    ['media:upload.parkingContext', 'Kind of place'],
    ['parking:spotDetail.parkingContext', 'Kind of place'],
    ['parking:rejection.source.AI_POLICY', 'Automatic check'],
    ['map:municipal.facilityType.offStreet', 'Car park'],
    ['map:municipal.freshness.static', 'Free spaces not known'],
    ['common:pointSource.PENALTY_ILLEGAL_RISK', 'Penalty: rejected share'],
    ['admin:roles.SUPER_ADMIN', 'Super admin'],
    ['map:preview.directions', 'Directions'],
    ['common:help.title', 'Help and contact'],
    ['auth:register.displayName', 'Display name'],
    ['auth:register.joinWaitlist', 'Join the waitlist'],
  ])('names %s "%s" in English', (id, expected) => {
    expect(term(id, 'en')).toBe(expected);
  });

  it('uses none of the retired names or typos', () => {
    const retired =
      /Bildirimlerim|Liderlik|Platform özeti|park noktas|Güven skor|Akıllı Dönüşü|Oyunlaştırma|promptu|bildirmediğiniz|Mevuut|Kayededildi|^Talepler$|[Pp]ark tale[pb]|[Kk]aldırım (?:park|alan)|[Aa]rabayla|[İi]nceleme başarısız|[Pp]ark bağlam|AI (?:kararı|doğrulama)|[Kk]atkıcı|Cadde dışı|[Ss]tatik (?:tesis|bilgi)|[Rr]esmi envanter|kaynak bulunamad|^Yeniden dene$|Güvenilmez|^Yasak$/u;
    expect(strings('tr').filter(([, value]) => retired.test(value))).toEqual([]);
    const retiredEn = /Report a parking spot|reported by other users|curb space|Super Admin|\b[Ll]og(?:ged|ging)? out\b|[Rr]eview failed|[Pp]arking context|AI (?:decision|validation)|\bneighbors?\b|Off-street|[Ss]tatic (?:facility|info)|[Oo]fficial inventory|that resource|Untrusted|^Forbidden$/u;
    expect(strings('en').filter(([, value]) => retiredEn.test(value))).toEqual([]);
  });

  // The admin console's System and Security pages name services on purpose: they are for operators.
  it.each(['tr', 'en'] as const)('keeps developer terms out of %s user copy', (locale) => {
    const jargon =
      /backend|arka uç|ard uç|HttpOnly|jeton|token|jeokod|reverse geocoding|lastVerifiedAt|ILLEGAL_SPOT_REJECTED|(?<!\p{L})(?:API|URL)(?!\p{L})|(?<!\d)403(?!\d)|migrasyon|terminal parking|has provenance|basemap|map tiles|harita döşeme|this build(?!ing)|derlemede/iu;
    expect(strings(locale, ['admin']).filter(([, value]) => jargon.test(value))).toEqual([]);
  });
});

describe('English counts (WX-10)', () => {
  // "1 spots": i18next picks _one or _other only for a key that has both and is given `count`.
  it('gives every counted noun a singular', () => {
    const en = new Map(strings('en'));
    // A number followed by a plural noun, with up to three words between ("3 municipal facilities").
    const counted = /\{\{(?:count|total)\}\}(?: [a-z-]+){0,3} [a-z]+s(?![a-z])/iu;
    const oneForm = [...en].filter(
      ([id, value]) =>
        counted.test(value) &&
        !(/_(?:one|other)$/.test(id) && ['one', 'other'].every((form) => en.has(id.replace(/_[a-z]+$/, `_${form}`)))),
    );
    expect(oneForm).toEqual([]);
  });

  it('has no suffix of an older i18next, which is never read', () => {
    expect([...strings('tr'), ...strings('en')].filter(([id]) => /_plural$/.test(id))).toEqual([]);
  });
});

describe('accessible names (WCAG 2.5.3)', () => {
  // Voice control users say what they see, so a button's name must hold the words on the button.
  it.each([
    ['map:parkingSession.start.cta', 'map:parkingSession.start.a11y'],
    ['map:parkedCar.parkHere.cta', 'map:parkedCar.parkHere.a11y'],
    ['map:parkingSession.findMyCar', 'map:parkingSession.findMyCarAria'],
    ['map:parkingSession.maps.cta', 'map:parkingSession.maps.a11y'],
    ['map:parkingSession.share.cta', 'map:parkingSession.share.a11y'],
    ['map:parkingSession.complete.cta', 'map:parkingSession.complete.a11y'],
    ['map:parkingSession.cancel.cta', 'map:parkingSession.cancel.a11y'],
    ['map:municipal.detail.openInMaps', 'map:municipal.detail.openInMapsA11y'],
    ['map:preview.directions', 'map:preview.directionsA11y'],
    ['map:assistant.entryPrompt', 'map:assistant.entryAria'],
    ['explore:contributeCta', 'explore:contributeCtaAria'],
    ['settings:parkingHistory.openMaps', 'settings:parkingHistory.openMapsA11y'],
    ['settings:parkingHistory.share', 'settings:parkingHistory.shareA11y'],
    ['settings:parkingHistory.delete', 'settings:parkingHistory.deleteA11y'],
    ['settings:parkingHistory.deleteAll', 'settings:parkingHistory.deleteAllA11y'],
  ])('%s is part of %s', (label, name) => {
    for (const locale of ['tr', 'en'] as const) {
      const shown = term(label, locale);
      expect(shown).toBeTruthy();
      expect(term(name, locale)?.toLocaleLowerCase(locale)).toContain(shown?.toLocaleLowerCase(locale));
    }
  });
});
