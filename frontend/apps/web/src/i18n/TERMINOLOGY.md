# Parkio terminology (tr / en)

The one glossary for both Parkio apps. Turkish is the default language and English is first-class.

Where the copy lives:

- Web: `frontend/apps/web/src/i18n/locales/{tr,en}/*.json`.
- Mobile: `frontend/apps/mobile-v2/src/i18n/translations.ts` (`tr` and `en`).
- Server error messages that both apps show: `frontend/packages/types/src/api-error-catalogue.json`.
- The deprecated legacy app, `frontend/apps/mobile`, is not kept in step with this glossary.

To change a term, change it here first, then in both apps in the same pull request.

## Voice

Both apps address the user as **siz** (owner decision, 2026-11-30).

- **Sentences use siz.** That covers titles, body text, hints, questions, empty states, errors, toasts, confirmations and accessibility hints.
  - "Bağlantınızı kontrol edip tekrar deneyin."
  - "Hesabınız askıya alındı."
  - "Hâlâ parkta mısınız?"
- **Labels never use "sen".** Labels are buttons, links, menu items, tabs, chips and search-field placeholders.
  - A short command may use the bare verb, as web and this glossary do ("Kaydet", "Tekrar dene", "Giriş yap", "Park yeri paylaş"). It may also use the siz imperative ("Tekrar deneyin", "Ayarlayın", "Çıkış yapın"). Both read as formal on a button.
  - A label that names the user's own things takes the siz possessive and the siz imperative: "İlk park yerinizi paylaşın", "Seviyenizi yükseltin". Avoid "İlk yerini paylaş".
  - A label written from the user's side keeps the first person: "Konumumu kullan", "Park ettim", "Şifremi unuttum".
- **Confirmation questions use the passive optative or a siz question:** "Park oturumu bitirilsin mi?", "Ev adresiniz kaldırılsın mı?", "Park yerinden ayrılıyor musunuz?". Avoid "Park oturumunu bitir?".
- **No developer terms in user copy.**
  - No "backend", "arka uç" or "API".
  - No cookie or token details ("HttpOnly", "erişim jetonu").
  - No HTTP status codes, error codes such as `ILLEGAL_SPOT_REJECTED`, or field names such as `lastVerifiedAt`.
  - Say what the user can do instead. The admin console's System and Security pages may still name services, because they are written for operators.
- **Names are in sentence case** ("Park geçmişi"), except feature names ("Akıllı Dönüş") and document titles ("Kullanım Koşulları").
- **An accessible name holds the words on the control** (WCAG 2.5.3), because voice control users say what they see. Put the visible label first, then what it does: "Park ettim: mevcut konumunuzla park oturumu başlatın".

## Numbers and distances

- Turkish uses the decimal comma: "2,4 km". English uses the decimal point: "2.4 km".
- Distances:
  - under 1 km, in whole metres ("350 m");
  - from 1 km to under 10 km, with one decimal ("2,4 km");
  - from 10 km, in whole kilometres ("12 km").
- Radii drop a zero decimal: "1 km", "1,5 km", "2,5 km".
- Short units: m, km, dk (minutes) and sa (hours).
- English counts have a singular ("1 spot", "2 spots"). On the web a key with `{{count}}` before a noun has `_one` and `_other` forms, in both languages. Text with two numbers, or a number under another name, puts the noun first: "Free spaces: 1".

## Product areas and navigation

| Concept | Turkish | English | Notes |
|---|---|---|---|
| Brand | Parkio | Parkio | |
| Map | Harita | Map | |
| My spots (tab, nav, page title) | Yerlerim | My spots | Not "Park yerlerim". |
| Share (tab, nav) | Paylaş | Share | |
| Share a spot (action, page title) | Park yeri paylaş | Share a spot | Not "Yer paylaş" or "Park yeri bildir". |
| Leaderboard | Sıralama | Leaderboard | Not "Liderlik". A row's position is "Sıra". Mobile's English tab label is "Ranks", to fit the tab bar. |
| Impact (nav, menu item, page title) | Katkılarım | Impact | Not "Katkıların", "Katkılarınız" or "Etki". The English page title reads "Your Impact". |
| Community (eyebrow) | Topluluk | Community | |
| Notifications | Bildirimler | Notifications | No other area is named with "Bildirim". |
| My reports (nav, menu item, page title) | Raporlarım | My reports | Not "Bildirimlerim", which reads like "Bildirimler". |
| Profile (nav, page title) | Profil | Profile | The /profile heading matches the menu item that opens it. |
| Settings (eyebrow) | Ayarlar | Settings | |
| Account & preferences | Hesap ve tercihler | Account & preferences | No longer a page title. |
| Smart Return | Akıllı Dönüş | Smart Return | Feature name, always capitalised. A suffix takes an apostrophe, as on any name: "Akıllı Dönüş'ü", "Parkio'ya". |
| Parking history | Park geçmişi | Parking history | |
| Saved places | Kayıtlı yerler | Saved places | |
| Moderation | Moderasyon | Moderation | The list of open cases is "Moderasyon kuyruğu". |
| Analytics | Analitik | Analytics | Not "Platform özeti". |
| Admin console (nav) | Yönetim | Admin | |
| Admin (role label) | Yönetici | Admin | |
| Super admin (role label) | Süper Yönetici | Super admin | |

## Account

| Concept | Turkish | English | Notes |
|---|---|---|---|
| Sign in | Giriş yap | Sign in | |
| Register (link) | Kayıt ol | Create account | The form's button is "Hesap oluştur". |
| Waitlist | Bekleme listesi | Waitlist | The landing page's list, while registration is closed. The link is "Bekleme listesine katıl" / "Join the waitlist", as there. |
| Sign out | Çıkış yap | Sign out | |
| Display name | Görünen ad | Display name | The name other users can read. Not "Ad soyad" / "Full name", which only the landing page's waitlist asks for. |
| Email | E-posta | Email | |
| Password | Şifre | Password | |
| Change password | Şifreyi değiştir | Change password | |
| Help and contact | Yardım ve iletişim | Help and contact | The address people can write to, with the terms and the privacy policy. |
| Terms of use | Kullanım Koşulları | Terms of use | Document title. |
| Privacy policy | Gizlilik Politikası | Privacy policy | Document title. |

## Spots and actions

| Concept | Turkish | English | Notes |
|---|---|---|---|
| Parking spot | Park yeri | Spot, parking spot | "Topluluk park yeri" when it must be told apart from a municipal facility. Not "park noktası". |
| Municipal facility | Belediye otoparkı, belediye tesisi | Municipal facility | |
| Kind of facility `OFF_STREET` | Otopark | Car park | Not "Cadde dışı" / "Off-street". `ON_STREET` is "Cadde üzeri" / "On-street". |
| No live occupancy (a facility) | Boş yer sayısı bilinmiyor | Free spaces not known | Not "Statik tesis bilgisi" / "Static facility information". |
| A share (the act, or the shared spot) | Paylaşım | Share | |
| Take an own share back | Paylaşımı geri çek | Withdraw listing | Only before the spot is taken or ends. Its state is then "Geri çekildi" / "Withdrawn", not "Süresi doldu". |
| View spot | Park yerini görüntüle | View spot | |
| Directions (to a spot) | Yol tarifi | Directions | Opens the place in an external map. Only for a live spot of another driver. |
| Verify a spot | Doğrula | Verify | |
| Start a parking session | Park ettim | I parked | Saves where you parked, at your current location. Not "Buraya park et". |
| Claim a spot, or park at a municipal facility | Buraya park ettim | I parked here | A claimed spot is then "alındı" (taken). |
| Claims (staff metrics) | Alınan park yerleri | Claims | Not "Talepler", which means requests. |
| Parked at the roadside (source of a session) | Yol kenarı parkı | Curb parking | Not "Kaldırım parkı", which reads as parking on the pavement. Mobile says "Yol kenarında" / "At the curb". |
| Driving (Smart Return question) | Araç kullanmak, araçla | Driving; the answer "Not by car" | Not "arabayla": the vehicle can be a motorcycle. Mobile asks "Bugün araçla mı çıktınız?" / "Did you leave by car today?". The control "Arabamı bul" keeps its name. |
| Report a problem | Verb: bildirmek ("Sorun bildir", "Bu yeri bildir"). Noun: rapor ("Raporunuz alındı", "Raporlarım"). | Report | A community signal about a spot stays "bildirim": "topluluk bildirimi", "doluluk bildirimi". |
| Appeal | İtiraz | Appeal | |
| Moderation case | Vaka | Case | A notice to the person whose account it is about says "inceleme" / "review". |
| Automatic check (who rejected a share) | Otomatik kontrol | Automatic check | Not "AI kararı" / "AI decision". |
| Points | Puan | Points | |
| Level | Seviye | Level | |
| Trust score | Güven puanı | Trust score | |
| You (badge) | Siz | You | Not "Sen". |
| Locked | Kilitli | Locked | |
| Fresh (trust) | Yeni | Fresh | |
| `UNTRUSTED` (trust level) | Çok düşük güven | Very low trust | Read by its owner. Not "Güvenilmez" / "Untrusted". |
| Recent (trust, 10 to 30 minutes) | Az önce | Recent | Not "Yakın": beside a distance it reads as "near". |

### Spot status

| Status | Turkish | English |
|---|---|---|
| `PENDING_VALIDATION` | Doğrulanıyor | Validating |
| `PENDING_REVIEW` | İncelemede | Under review |
| `REVIEW_FAILED` | Zamanında incelenemedi | Not reviewed in time |
| `ACTIVE` | Aktif | Active |
| `VERIFIED` | Doğrulandı | Verified |
| `SUSPICIOUS` | Şüpheli | Suspicious |
| `FILLED` | Dolu | Filled |
| `EXPIRED` | Süresi doldu | Expired |
| `REJECTED` | Reddedildi | Rejected |

### Legal status

A spot's legal status is advisory, never a guarantee, so the `LEGAL` label hedges.

| Value | Turkish | English |
|---|---|---|
| `LEGAL` | Yasal görünüyor | Looks legal |
| `UNCERTAIN` | Belirsiz | Uncertain |
| `ILLEGAL_OR_RISKY` | Yasadışı veya riskli | Illegal or risky |

### Parking context

The apps call this "Park yerinin türü" / "Kind of place", never "Park bağlamı" / "Parking context".

| Value | Turkish | English |
|---|---|---|
| `STREET_PARKING` | Cadde parkı | Street parking |
| `OPEN_PARKING_LOT` | Açık otopark | Open parking lot |
| `INDOOR_PARKING` | Kapalı otopark | Indoor parking |
| `MALL_PARKING` | AVM otoparkı | Mall parking |
| `RESIDENTIAL_AREA` | Konut alanı | Residential area |
| `OFFICE_AREA` | Ofis alanı | Office area |

### Car parks of the cities

| Concept | Turkish | English | Notes |
|---|---|---|---|
| Closed now | Şu anda kapalı | Closed now | Only while the city says so on a fresh reading. A street: "Şu anda hizmet vermiyor" / "Not in service now". |
| Access `PUBLIC`, `PERMISSIVE` | Herkese açık | Public access, Open to the public | Not "İzinli erişim", which reads as "with a permit only". |
| Row from a list of the city | Belediye listesi, Kasım 2022 | City list, November 2022 | The month of the list, never the time of our import. |
| İZELMAN's streets (source) | İzmir Büyükşehir Belediyesi / İZELMAN (yol kenarı) | İzmir Büyükşehir Belediyesi / İZELMAN (street parking) | An institution keeps its Turkish name; only the note is translated. |
| Credits of the data | Veri kaynakları ve lisanslar | Data sources and licences | Beside the source line of a car park. |
| Opening hours | 07:00–23:00, 24 saat açık | 07:00–23:00, Open 24 hours | The two times alone: most lists name no day. "24 saat açık" is left out while the car park is closed. |
| Payment | Ücretli, Belediyeye göre ücretsiz, İlk 15 dakika ücretsiz | Paid parking; Free, according to the city; First 15 min free | What the city says, never an amount. |

### Vehicle types

| Value | Turkish | English |
|---|---|---|
| `SEDAN` | Sedan | Sedan |
| `HATCHBACK` | Hatchback | Hatchback |
| `SUV` | SUV | SUV |
| `VAN` | Panelvan | Van |
| `MOTORCYCLE` | Motosiklet | Motorcycle |
| `SMALL_CAR` | Küçük araç | Small car |
| `TRUCK` | Kamyonet | Truck |
| `ANY` | Tüm araçlar | All vehicles |

The profile's vehicle (`MOTORCYCLE` … `TRUCK`) and a spot's suitable sizes (`SEDAN` … `ANY`) are two lists, mapped in [docs/ai-context/02-domain-rules.md](../../../../../docs/ai-context/02-domain-rules.md#vehicle-types-vehicle-fit) (#811). Every option, chip and badge uses the short names above. "Tüm araçlar" / "All vehicles" is only ever `ANY`; a spot that lists sizes shows them (spot details name every size; mobile cards and the map sheet show two and "+N").

The forms add a second line or a hint so each option can be matched to the other list:

| Where | Turkish | English |
|---|---|---|
| Web profile, under `SMALL_CAR` | Hatchback | Hatchback |
| Web share form, under `HATCHBACK` | Küçük araç | Small car |
| Web share form, under `ANY` | Kamyonet dahil | Trucks included |
| Web share form, field hint | Uyanların tümünü seçin. “Tüm araçlar” tek başına seçilir. | Select all that fit. “All vehicles” is chosen on its own. |
| Mobile share step, field hint | Uyanların tümünü seçin. Hatchback, profildeki küçük araçtır; kamyonete yalnızca “Tüm araçlar” uyar. | Select all that fit. In your profile, a hatchback is “Small car”; only “All vehicles” fits a truck. |
| Mobile "+N" size chip, read by screen readers | {count} boyut daha | and {count} more |
| Mobile profile, under the chips | Küçük araç, park yeri paylaşırken “Hatchback” olarak geçer. | When you share a spot, a small car is listed as “Hatchback”. |
| Truck note (profile, both apps, when `TRUCK` is chosen; read out by screen readers) | Kamyonete yalnızca “Tüm araçlar” olarak işaretlenen park yerleri uyar. | Only spots marked “All vehicles” fit a truck. |

### Verification results

| Value | Turkish | English |
|---|---|---|
| `AVAILABLE` | Müsait | Available |
| `FILLED` | Dolu | Filled |
| `INVALID` | Burada park yeri yok | No parking spot here |
| `ILLEGAL_OR_RISKY` | Yasadışı veya riskli | Illegal or risky |
| `WRONG_VEHICLE_SIZE` | Araç boyutu uymuyor | Vehicle size doesn't fit |

### Report reasons

| Value | Turkish | English |
|---|---|---|
| `FAKE_PHOTO` | Sahte fotoğraf | Fake photo |
| `DUPLICATE_PHOTO` | Yinelenen fotoğraf | Duplicate photo |
| `OLD_PHOTO` | Eski fotoğraf | Old photo |
| `WRONG_LOCATION` | Yanlış konum | Wrong location |
| `NOT_A_PARKING_SPOT` | Park yeri değil | Not a parking spot |
| `ILLEGAL_OR_RISKY` | Yasadışı veya riskli | Illegal or risky |
| `WRONG_VEHICLE_SIZE` | Araç boyutu uymuyor | Vehicle size doesn't fit |
| `PRIVATE_PROPERTY` | Özel mülk | Private property |
| `SPAM_BEHAVIOR` | Spam | Spam |
| `ABUSE_REPORT` | Hakaret veya kötüye kullanım | Abuse or harassment |

A report's target is "Park yeri", "Kullanıcı" or "Fotoğraf" (not "Medya"); in English, "Parking spot", "User" or "Photo".

### Violation reasons

| Value | Turkish | English |
|---|---|---|
| `NO_PARKING_SIGN` | Park yasağı levhası | No-parking sign |
| `GARAGE_ENTRANCE` | Garaj girişi | Garage entrance |
| `BUS_STOP` | Otobüs durağı | Bus stop |
| `PEDESTRIAN_CROSSING` | Yaya geçidi | Pedestrian crossing |
| `FIRE_HYDRANT` | Yangın musluğu | Fire hydrant |
| `SIDEWALK` | Kaldırım üstü | On the sidewalk |
| `TRAFFIC_FLOW_BLOCKING` | Trafiği engelliyor | Blocks traffic |
| `PRIVATE_PROPERTY` | Özel mülk | Private property |
| `OTHER` | Diğer | Other |

### Point history

The list on the Impact page and every link to it are called "Puan geçmişi" in Turkish and "Point history" in English.

These labels are neutral. The gamification service records the owner's reward and the verifier's or claimer's reward under the same source, so a label must fit both.

| Source | Turkish | English |
|---|---|---|
| `PARKING_UPLOAD` | Park yeri paylaşıldı | Spot shared |
| `PARKING_VERIFIED` | Park yeri doğrulandı | Spot verified |
| `PARKING_CLAIMED` | Park yeri alındı | Spot claimed |
| `PARKING_FILLED_BY_USER` | Park yeri dolu işaretlendi | Spot marked filled |
| `PENALTY_FAKE` | Ceza: sahte içerik | Penalty: fake content |
| `PENALTY_SPAM` | Ceza: spam | Penalty: spam |
| `PENALTY_ILLEGAL_RISK` | Ceza: reddedilen paylaşım | Penalty: rejected share |
