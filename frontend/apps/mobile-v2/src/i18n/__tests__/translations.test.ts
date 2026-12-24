import { interpolate } from '../LocaleProvider';
import { en, tr } from '../translations';

function placeholdersOf(template: string): string[] {
  return [...template.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
}

describe('translation catalog', () => {
  it('en mirrors every tr key (and no extras)', () => {
    const trKeys = Object.keys(tr).sort();
    const enKeys = Object.keys(en).sort();
    expect(enKeys).toEqual(trKeys);
  });

  it('placeholders match between locales for every key', () => {
    for (const key of Object.keys(tr) as (keyof typeof tr)[]) {
      expect({ key, placeholders: placeholdersOf(en[key]) }).toEqual({
        key,
        placeholders: placeholdersOf(tr[key]),
      });
    }
  });

  it('no empty strings', () => {
    for (const key of Object.keys(tr) as (keyof typeof tr)[]) {
      expect(tr[key].trim().length).toBeGreaterThan(0);
      expect(en[key].trim().length).toBeGreaterThan(0);
    }
  });
});

describe('interpolate', () => {
  it('replaces named params and leaves unknown tokens intact', () => {
    expect(interpolate('{time} kaldı', { time: '07:42' })).toBe('07:42 kaldı');
    expect(interpolate('Seviye {level} için günlük {limit}', { level: 3, limit: 120 })).toBe(
      'Seviye 3 için günlük 120',
    );
    expect(interpolate('missing {x}', {})).toBe('missing {x}');
  });
});

// #680: both apps address the user as "siz" and name each feature as the shared glossary does
// (frontend/apps/web/src/i18n/TERMINOLOGY.md).
describe('Turkish voice and glossary (#680)', () => {
  // Unambiguous "sen" forms: the pronoun, and second-person singular endings whose "siz" forms
  // add -iz / -ız / -uz / -üz ("edebilirsin" / "edebilirsiniz", "musun" / "musunuz").
  const SEN_FORMS =
    /(?<!\p{L})(?:sen|sana|seni|senin|sende|senden)(?!\p{L})|(?:abilir|ebilir|malı|meli)s[iı]n(?!\p{L})|[ıiuü]yorsun(?!\p{L})|(?:acak|ecek)s[ıi]n(?!\p{L})|(?<!\p{L})m[ıiuü]s[ıiuü]n(?!\p{L})/iu;

  it('addresses the user as siz', () => {
    const senStrings = Object.entries(tr).filter(([, value]) => SEN_FORMS.test(value));
    expect(senStrings).toEqual([]);
  });

  // The en table showed English users 11 Turkish values, three of them in "sen".
  it('keeps Turkish out of the en table', () => {
    const turkishLetters = /[çğıöşüâÇĞİÖŞÜÂ]/u;
    // Turkish written in plain ASCII letters passes the letter check: "Park oturumunu bitir?" once
    // sat in this table. Function words and the commonest such words in Parkio's Turkish count too.
    const turkishWords =
      /(?<![\p{L}'’])(?:ve|veya|bir|bu|ile|mi|mu|evet|olarak|daha|sonra|tekrar|deneyin|iptal|yeri\p{L}*|konum\p{L}*|oturum\p{L}*|otopark\p{L}*|tamam\p{L}*)(?![\p{L}'’])/iu;
    // English copy that names something Turkish on purpose: the language, a city, a provider,
    // the letters themselves, and the Turkish half of the first-run language line.
    const namesTurkish = new Set([
      'onboarding.language.subtitle',
      'onboarding.language.tr',
      'publicExplore.location.denied',
      'auth.passwordTooLong',
      'apiError.PASSWORD_TOO_LONG',
      'map.municipal.filters.hint',
      'map.empty.cities',
      'map.empty.showCity',
      'map.municipal.credits.izmir',
      'map.municipal.credits.istanbul',
    ]);
    // Words that read the same in both languages: the brand, vehicle classes and loanwords.
    // Units and initialisms ("{km} km", "AI") are shorter than three letters.
    const sameInBoth = new Set([
      'Parkio',
      'Sedan',
      'Hatchback',
      'SUV',
      'English',
      'Model',
      'Spam',
      'Beta',
      '35 ABC 123',
    ]);
    const turkish = Object.entries(en).filter(([key, value]) => {
      if (SEN_FORMS.test(value)) return true;
      if (namesTurkish.has(key)) return false;
      const copied =
        value === tr[key as keyof typeof tr] && /\p{L}{3}/u.test(value.replace(/\{\w+\}/g, ''));
      return (
        turkishLetters.test(value) ||
        turkishWords.test(value) ||
        (copied && !sameInBoth.has(value))
      );
    });
    expect(turkish).toEqual([]);
  });

  it('shows the first-run language line in both languages, in "siz"', () => {
    expect(tr['onboarding.language.title']).toBe('Dilinizi seçin');
    expect(en['onboarding.language.subtitle']).toBe(tr['onboarding.language.title']);
    expect(tr['onboarding.language.subtitle']).toBe(en['onboarding.language.title']);
  });

  it.each([
    ['tabs.leaderboard', 'Sıralama'],
    ['leaderboard.title', 'Sıralama'],
    ['leaderboard.you', 'Siz'],
    ['profile.menu.impact', 'Katkılarım'],
    ['impact.title', 'Katkılarım'],
    ['share.title', 'Park yeri paylaş'],
    ['map.empty.cta', 'Park yeri paylaş'],
    ['parkingSession.start.cta', 'Park ettim'],
    ['spot.claim', 'Buraya park ettim'],
    ['spot.claim.confirmCta', 'Buraya park ettim'],
    ['parkedCar.parkHere.cta', 'Buraya park ettim'],
    ['map.municipal.type.onStreet', 'Cadde üzeri'],
    ['assistant.titleFallback.onStreet', 'Cadde üzeri otopark'],
    ['decision.badge.SYSTEM_MIGRATION', 'Sistem geçişi'],
    ['tabs.mySpots', 'Yerlerim'],
    ['mySpots.title', 'Yerlerim'],
    ['notifications.title', 'Bildirimler'],
    ['profile.menu.reports', 'Raporlarım'],
    ['profile.menu.notifications', 'Tercihler'],
    ['profile.prefs.title', 'Tercihler'],
    ['profile.prefs.analytics', 'Anonim kullanım istatistikleri (isteğe bağlı)'],
    ['share.details.context', 'Park yerinin türü'],
    ['reports.tab.penalties', 'Kararlar ve itirazlar'],
    ['reports.title', 'Raporlarım'],
    ['profile.menu.analytics', 'Analitik'],
    ['mod.analytics.title', 'Analitik'],
    ['status.PENDING_VALIDATION', 'Doğrulanıyor'],
    ['status.FILLED', 'Dolu'],
    ['status.REVIEW_FAILED', 'Zamanında incelenemedi'],
    ['spot.verifyResult.INVALID', 'Burada park yeri yok'],
    ['rejection.source.AI_POLICY', 'Otomatik kontrol'],
    ['legal.LEGAL', 'Yasal görünüyor'],
    ['share.details.legal.LEGAL', 'Yasal görünüyor'],
    ['legal.ILLEGAL_OR_RISKY', 'Yasadışı veya riskli'],
    ['impact.source.PENALTY_ILLEGAL_RISK', 'Ceza: reddedilen paylaşım'],
    ['trust.UNTRUSTED', 'Çok düşük güven'],
  ] as const)('names %s "%s"', (key, term) => {
    expect(tr[key]).toBe(term);
  });

  // The next report hides a spot that was reported once and then confirmed, so the text counts drivers and
  // does not say "you, then another one". Only two of the answers show a warning on their own.
  it('says which reports warn about a spot and how many take it off the map', () => {
    for (const texts of [tr, en]) {
      const [warned, hidden] = texts['spot.verifySheet.reportEffect'].split(';');
      for (const answer of ['FILLED', 'ILLEGAL_OR_RISKY'] as const) {
        expect(warned).toContain(`"${texts[`spot.verifyResult.${answer}`]}"`);
      }
      expect(warned).not.toMatch(/sorun|problem/);
      expect(hidden).toMatch(/iki sürücü .* haritadan kalkar\.$|two drivers .* leaves the map\.$/);
    }
  });

  it.each([
    ['publicExplore.contribute.cta', 'Share a spot'],
    ['authGate.contribute.title', 'Share a spot'],
    ['publicExplore.teaser.community', '{count} community parking spots in this area'],
    ['authGate.community.body', 'Sign in to see community parking spots.'],
    ['spot.claim', 'I parked here'],
    ['spot.claim.confirmCta', 'I parked here'],
    ['status.REVIEW_FAILED', 'Not reviewed in time'],
    ['spot.verifyResult.INVALID', 'No parking spot here'],
    ['rejection.source.AI_POLICY', 'Automatic check'],
    ['profile.menu.notifications', 'Preferences'],
    ['profile.prefs.title', 'Preferences'],
    ['profile.prefs.analytics', 'Anonymous usage statistics (optional)'],
    ['share.details.context', 'Kind of place'],
    ['reports.tab.penalties', 'Decisions and appeals'],
    ['impact.source.PENALTY_ILLEGAL_RISK', 'Penalty: rejected share'],
    ['trust.UNTRUSTED', 'Very low trust'],
    ['map.municipal.access.PERMISSIVE', 'Open to the public'],
  ] as const)('names %s "%s" in English', (key, term) => {
    expect(en[key]).toBe(term);
  });

  // "Report" is for problems (a report to the moderators); a parking place is shared.
  it('does not call a shared parking spot a report in English', () => {
    const sharedAsReport =
      /report a parking spot|community-reported parking|spots others report|open-spot report|your report (?:was sent for|gets)|verify someone else.s report/iu;
    expect(Object.entries(en).filter(([, value]) => sharedAsReport.test(value))).toEqual([]);
  });

  it('has one word for the same thing', () => {
    // The trust score belongs to a person; a spot has its own reliability.
    expect(tr['mySpots.confidence']).not.toMatch(/Güven puanı/);
    expect(Object.entries(tr).filter(([, value]) => /arabayla|migrasyon/iu.test(value))).toEqual([]);
    // No button says "Yeniden dene" beside "Tekrar dene", for the screen reader too.
    expect(Object.entries(tr).filter(([, value]) => /yeniden dene$/iu.test(value))).toEqual([]);
    expect(tr['impact.stat.dailyViews']).toBe('günlük görüntüleme');
    // The percent sign comes before the number in Turkish.
    expect(Object.entries(tr).filter(([, value]) => /\{percent\}\s?%/u.test(value))).toEqual([]);
  });

  it('uses none of the retired names', () => {
    const retired =
      /Bildirimlerim|Liderlik|Katkıların(?!\p{L})|Platform özeti|park noktas|Güven skor|Akıllı Dönüşü|(?<!\p{L})Yer paylaş|Doluldu|Doğrulama bekliyor|İlk katkıçı/u;
    expect(Object.entries(tr).filter(([, value]) => retired.test(value))).toEqual([]);
  });
});
