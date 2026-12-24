/**
 * Parkio marketing i18n — Turkish default, English on explicit choice.
 * Persists to localStorage key parkio.marketing.locale.
 */
(function (global) {
  const STORAGE_KEY = 'parkio.marketing.locale';
  const DICT = {
    tr: {
      'meta.title': 'Parkio | Park yeri aramadan önce haritaya bakın',
      'meta.description':
        'Yakınınızdaki otoparkları haritada görün, hesap açmanız gerekmez. Belediye paylaşıyorsa kaç boş yer olduğu da yazar. Yeni hesaplar için bekleme listesi açık.',
      'skip': 'İçeriğe atla',
      'brand.home': 'Parkio ana sayfa',
      'brand.tagline': 'Park haritası',
      'nav.aria': 'Ana menü',
      'nav.menu': 'Menü',
      'nav.home': 'Ana sayfa',
      'nav.product': 'Özellikler',
      'nav.how': 'Nasıl çalışır',
      'nav.trust': 'Kaynaklar',
      'nav.waitlist': 'Bekleme listesi',
      'nav.business': 'İş modeli',
      'nav.roadmap': 'Sırada ne var',
      'nav.founder': 'Kurucu',
      'lang.aria': 'Dil seçimi',
      'cta.explore': 'Haritayı aç',
      'cta.waitlist': 'Bekleme listesine katıl',
      'cta.context': 'Kayıtlar şu anda kapalı. Bekleme listesine katılın; açıldığında size e-posta gönderelim.',
      'cta.account': 'Hesabınız var mı?',
      'cta.signin': 'Giriş yap',
      'hero.eyebrow': 'Harita açık · Hesap gerekmez',
      'hero.h1.before': 'Park yeri aramadan önce',
      'hero.h1.accent': 'haritaya bakın.',
      'hero.lede':
        'Parkio yakınınızdaki otoparkları gösterir. Belediye paylaşıyorsa kaç boş yer olduğunu da görürsünüz. Hesabı olan sürücüler, gördükleri boş yerleri fotoğrafla paylaşır.',
      'status.pill': 'Bugün',
      'status.title': 'Ne açık, ne kapalı?',
      'status.map': 'Otopark haritası',
      'status.map.v': 'Açık, hesap gerekmez',
      'status.cities': 'Şehirler',
      'status.cities.v': 'Şimdilik bazı şehirler',
      'status.share': 'Boş yer paylaşma',
      'status.share.v': 'Hesabı olanlara açık',
      'status.account': 'Yeni hesap açma',
      'status.account.v': 'Şimdilik kapalı',
      'status.waitlist': 'Bekleme listesi',
      'status.waitlist.v': 'Açık',
      'status.note': 'Harita tarayıcınızda açılır:',
      'product.kicker': 'Özellikler',
      'product.h2': 'Parkio ile neler yapabilirsiniz?',
      'product.open': 'Hesap gerekmez',
      'product.account': 'Hesap gerekir',
      'product.f1.h': 'Yakındaki otoparklar',
      'product.f1.p': 'Size ya da gideceğiniz yere en yakın otoparkları haritada görün.',
      'product.f2.h': 'Boş yer sayısı',
      'product.f2.p': 'Belediye paylaşıyorsa otoparkta kaç boş yer olduğunu yola çıkmadan görün.',
      'product.f3.h': 'Sürücülerden boş yerler',
      'product.f3.p': 'Ayrıldığınız ya da gördüğünüz boş yeri fotoğrafla paylaşın; yakındaki bir sürücü bulsun.',
      'product.f4.h': 'Akıllı Dönüş',
      'product.f4.p':
        'Eve dönüş saatinizi seçin. Parkio, o saatten kısa süre önce evinizin çevresine bakar; paylaşılmış boş yer varsa haber verir.',
      'today.kicker': 'Hemen deneyin',
      'today.h2': 'Haritaya bakmak üç adım.',
      'today.intro': 'Telefonunuzun ya da bilgisayarınızın tarayıcısı yeter. Uygulama indirmeniz gerekmez.',
      'today.l1': 'Haritayı açın.',
      'today.l2': 'Gideceğiniz yeri yazın ya da konumunuzu açın.',
      'today.l3': 'Size uyan otoparka dokunun; bilgileri açılan kartta yazar.',
      'today.note': 'Varınca levhalara, çalışma saatlerine ve ücrete bakın.',
      'how.kicker': 'Nasıl çalışır',
      'how.h2': 'Sürücüler boş yerleri birbirine haber verir.',
      'how.intro': 'Bunun için hesap gerekir. Kayıtlar açılana kadar bekleme listesine katılabilirsiniz.',
      'how.s1.h': 'Paylaşın',
      'how.s1.p': 'Boş yerin fotoğrafını çekin ve yerini haritada işaretleyin.',
      'how.s2.h': 'Kontrol edilir',
      'how.s2.p': 'Fotoğraf otomatik olarak kontrol edilir. Uygunsa yer haritada görünür.',
      'how.s3.h': 'Güncel kalır',
      'how.s3.p':
        'Yer haritada yaklaşık 10 dakika kalır. Başka bir sürücü hâlâ boş derse süre uzar, oraya park ettiğini bildirirse yer kalkar.',
      'how.s4.h': 'Puan kazanın',
      'how.s4.p': 'Yer paylaştıkça ve başkalarının paylaştığı yerleri doğruladıkça puan kazanırsınız.',
      'trust.kicker': 'Kaynaklar',
      'trust.h2': 'Bilgi nereden geliyor?',
      'trust.intro':
        'Otopark bilgileri belediyelerin herkese açık verilerinden ve OpenStreetMap’ten gelir. Boş yerleri sürücüler paylaşır.',
      'trust.notice': 'Boş yer çabuk dolar. Parkio yer ayırmaz; siz varana kadar yer dolmuş olabilir.',
      'trust.r1.h': 'Kaynağı yazar',
      'trust.r1.p': 'Otoparkın kartında bilginin nereden geldiği yazar.',
      'trust.r2.h': 'Eski sayı gösterilmez',
      'trust.r2.p': 'Boş yer sayısının ne kadar önce alındığı yanında yazar. Sayı eskidiyse göstermeyiz.',
      'trust.r3.h': 'Her otoparkta sayı yok',
      'trust.r3.p': 'Boş yer sayısını yalnızca bazı otoparklar için alabiliyoruz.',
      'trust.r4.h': 'Parkio bağımsızdır',
      'trust.r4.p': 'Belediyelerin herkese açık verilerini göstermemiz ortaklık ya da onay anlamına gelmez.',
      'waitlist.kicker': 'Bekleme listesi',
      'waitlist.h2': 'Kayıtlar açıldığında haberiniz olsun.',
      'waitlist.intro':
        'Adınızı, soyadınızı ve e-posta adresinizi bırakın; kayıtlar açıldığında size e-posta gönderelim. Listeye katılmak hesap açmaz. Başka tanıtım e-postası göndermeyiz.',
      'waitlist.withdraw':
        'Listeden çıkmak ya da bilgilerinizi sildirmek için onay e-postasındaki bağlantıyı kullanın ya da info@parkio.dev adresine yazın.',
      'waitlist.privacy': 'Gizlilik Politikası',
      'waitlist.fullName': 'Ad soyad',
      'waitlist.email': 'E-posta adresi',
      'waitlist.consent':
        'Kayıtlar açıldığında Parkio’nun beni e-posta ile bilgilendirmesini kabul ediyorum. Onay için e-postamdaki bağlantıyı kullanacağım.',
      'waitlist.submit': 'Bekleme listesine katıl',
      'waitlist.submitting': 'Gönderiliyor…',
      'waitlist.success':
        'Teşekkürler! İlk kez katılıyorsanız size göndereceğimiz e-postadaki bağlantıyı açıp adresinizi onaylayın. E-posta çoğu zaman birkaç dakikada gelir; yoğun günlerde ertesi günü bulabilir. Göremezseniz istenmeyen e-posta klasörüne de bakın. Daha önce onayladıysanız bir şey yapmanız gerekmez.',
      'waitlist.error.invalid': 'Geçerli bir e-posta adresi yazın.',
      'waitlist.error.fullNameRequired': 'Adınızı ve soyadınızı yazın.',
      'waitlist.error.fullNameInvalid': 'Ad soyad yalnızca harf, boşluk, nokta, tire ve kesme işareti içerebilir.',
      'waitlist.error.consent': 'Devam etmek için onay kutusunu işaretleyin.',
      'waitlist.error.consentTime': 'Cihazınızın saati yanlış görünüyor. Saati düzeltip tekrar deneyin.',
      'waitlist.error.network': 'Bağlantı kurulamadı. İnternet bağlantınızı kontrol edip tekrar deneyin.',
      'waitlist.error.rate': 'Çok fazla deneme yapıldı. Lütfen daha sonra tekrar deneyin.',
      'waitlist.error.delivery':
        'Bilgilerinizi aldık ama onay e-postasını gönderemedik. Lütfen biraz sonra tekrar deneyin.',
      'waitlist.error.generic': 'Şu anda sizi listeye ekleyemedik. Lütfen tekrar deneyin.',
      'waitlist.unavailable':
        'Bekleme listesi şu anda kapalı. Elinizde onay ya da çıkış bağlantısı varsa onu kullanabilirsiniz.',
      'waitlist.mockNote': 'Deneme modu: hiçbir bilgi gönderilmez.',
      'waitlist.page.kicker': 'Bekleme listesi',
      'waitlist.page.confirm.title': 'Parkio | Bekleme listesi onayı',
      'waitlist.page.confirm.h1': 'E-posta adresinizi onaylayın',
      'waitlist.page.confirm.lede': 'Bekleme listesine eklenmek için düğmeye basın.',
      'waitlist.page.confirm.cta': 'Onayla',
      'waitlist.page.confirm.note': 'Bir sorunuz varsa bize yazın: info@parkio.dev',
      'waitlist.page.confirm.success': 'Bekleme listesindesiniz. Kayıtlar açıldığında size e-posta göndereceğiz.',
      'waitlist.page.confirm.invalid':
        'Bu onay bağlantısı geçersiz ya da süresi dolmuş. Listeye katılmak için ana sayfadaki formu yeniden doldurun.',
      'waitlist.page.withdraw.title': 'Parkio | Bekleme listesinden çıkış',
      'waitlist.page.withdraw.h1': 'Bekleme listesinden çıkın',
      'waitlist.page.withdraw.lede':
        'Düğmeye basınca e-posta adresiniz listeden silinir. Parkio hesabınız varsa etkilenmez.',
      'waitlist.page.withdraw.cta': 'Listeden çık',
      'waitlist.page.withdraw.note': 'Bir sorunuz ya da silme talebiniz varsa bize yazın: info@parkio.dev',
      'waitlist.page.withdraw.success':
        'E-posta adresiniz bekleme listesinden silindi. Sonradan yeniden katıldıysanız en son e-postadaki bağlantıyı kullanın.',
      'waitlist.page.withdraw.invalid':
        'Bu çıkış bağlantısı geçerli değil. Size gönderdiğimiz en son e-postadaki bağlantıyı kullanın ya da info@parkio.dev adresine yazın.',
      'waitlist.page.token.serverError': 'İşleminizi şu anda tamamlayamadık. Lütfen daha sonra tekrar deneyin.',
      'faq.kicker': 'SSS',
      'faq.h2': 'Merak edilenler',
      'faq.q1': 'Parkio nedir?',
      'faq.a1':
        'Park yeri ararken bakacağınız bir harita. Otoparkları gösterir; hesabı olan sürücüler boş yerleri de birbirine haber verir.',
      'faq.q2': 'Hesap açmam gerekiyor mu?',
      'faq.a2':
        'Otopark haritasına bakmak için gerekmez. Sürücülerin paylaştığı yerleri görmek, yer paylaşmak ve Akıllı Dönüş için gerekir. Yeni hesap açma şu anda kapalı.',
      'faq.q3': 'Parkio ücretli mi?',
      'faq.a3': 'Hayır. Parkio bugün ücretsizdir, uygulamada ödeme yoktur. Otoparkların kendi ücretleri olabilir.',
      'faq.q4': 'Benim şehrimde çalışıyor mu?',
      'faq.a4':
        'Harita şimdilik bazı şehirleri kapsıyor. Haritayı açıp gideceğiniz yeri yazın; çevresinde bildiğimiz otoparklar varsa görürsünüz.',
      'faq.q5': 'Telefon uygulaması var mı?',
      'faq.a5': 'Uygulama mağazalarında henüz yok. Haritayı telefonunuzun tarayıcısında açabilirsiniz.',
      'faq.q6': 'Parkio park yeri garanti eder mi?',
      'faq.a6': 'Hayır. Parkio bilgi verir, yer ayırmaz.',
      'faq.q7': 'Parkio belediyeye mi ait?',
      'faq.a7': 'Hayır. Parkio bağımsız bir girişimdir ve otopark işletmez.',
      'faq.q8': 'Bekleme listesinden nasıl çıkarım?',
      'faq.a8': 'Onay e-postasındaki çıkış bağlantısını açın ya da info@parkio.dev adresine yazın.',
      'faq.q9': 'Size nasıl ulaşabilirim?',
      'faq.a9': 'Bize e-posta yazın:',
      'business.kicker': 'İş modeli',
      'business.h2': 'Parkio nasıl gelir elde edecek?',
      'business.intro': 'Buna henüz karar vermedik. Önce Parkio’nun sürücülerin işine yaradığını görmek istiyoruz.',
      'business.c1.l': 'Bugün',
      'business.c1.h': 'Gelirimiz yok',
      'business.c1.p': 'Parkio kurucusunun imkânlarıyla yürüyor. Sattığımız bir ürün ya da ticari ortağımız yok.',
      'business.c2.l': 'Sürücüler',
      'business.c2.h': 'Kullanmak ücretsiz',
      'business.c2.p': 'Haritaya bakmak ve boş yer paylaşmak bugün ücretsiz.',
      'business.c3.l': 'İleride olabilir',
      'business.c3.h': 'Ek özellikler ve özet bilgiler',
      'business.c3.p':
        'Sürücülere isteğe bağlı ücretli özellikler; otopark işletmelerine, belediyelere ve ulaşım şirketlerine özet park bilgileri sunmayı düşünüyoruz.',
      'business.c4.l': 'Gizlilik',
      'business.c4.h': 'Kişisel bilgi satışı yok',
      'business.c4.p': 'Kimliğinizden, konum geçmişinizden ya da hareketlerinizden para kazanmayı planlamıyoruz.',
      'roadmap.kicker': 'Sırada ne var',
      'roadmap.h2': 'Önce işe yarasın, sonra büyüsün.',
      'roadmap.intro': 'Tarih vermiyoruz. Bir sonraki adımı, öncekinin işe yaradığını görünce atıyoruz.',
      'roadmap.now': 'Şimdi',
      'roadmap.now.h': 'Açık harita, kapalı kayıt',
      'roadmap.now.p': 'Harita herkese açık. Kayıtlar kapalıyken paylaşılan yerleri daha güvenilir hâle getiriyoruz.',
      'roadmap.next': 'Sonra',
      'roadmap.next.h': 'Telefon uygulaması, daha çok yer',
      'roadmap.next.p': 'Telefon uygulamasını geliştirmek ve haritaya yeni yerler eklemek istiyoruz.',
      'roadmap.later': 'Daha sonra',
      'roadmap.later.h': 'Yeni veri kaynakları',
      'roadmap.later.p':
        'Gerekli izinleri inceledikten sonra başka belediyelerin ve otopark işletmelerinin verilerini ekleyebiliriz.',
      'about.kicker': 'Kurucu',
      'about.h2': 'Parkio’yu kim yapıyor?',
      'about.intro': 'Parkio, Türkiye merkezli, bağımsız bir girişimdir.',
      'about.founder.l': 'Kurucu',
      'about.founder.p': 'Ürünü, yazılımı ve günlük işleri yürütüyor.',
      'about.founder.link': 'LinkedIn’de Oğuzhan Taşyaran',
      'about.contact.kicker': 'İletişim',
      'about.contact.h': 'Bize yazın',
      'about.contact.p': 'Ürün, veriler, gizlilik ya da iş hakkında sorunuz varsa bize e-posta gönderin.',
      'about.contact.linkedin': 'LinkedIn’de Parkio',
      'footer.copy': 'Otopark haritasına hesap açmadan bakabilirsiniz. Yeni hesaplar için bekleme listesi açık.',
      'footer.nav': 'Alt menü',
      'footer.linkedin.founder': 'Kurucu LinkedIn',
      'footer.linkedin.company': 'Şirket LinkedIn',
      'footer.contact': 'İletişim',
      'footer.privacy': 'Gizlilik',
      'footer.terms': 'Şartlar',
      'footer.rights': '© 2026 Parkio. Tüm hakları saklıdır.',
    },
    en: {
      'meta.title': 'Parkio | Check the map before you look for parking',
      'meta.description':
        'See the car parks near you on a map, no account needed. Where the city shares it, you also see how many spaces are free. A waitlist is open for new accounts.',
      'skip': 'Skip to content',
      'brand.home': 'Parkio home',
      'brand.tagline': 'Parking map',
      'nav.aria': 'Main menu',
      'nav.menu': 'Menu',
      'nav.home': 'Home',
      'nav.product': 'Features',
      'nav.how': 'How it works',
      'nav.trust': 'Sources',
      'nav.waitlist': 'Waitlist',
      'nav.business': 'Business',
      'nav.roadmap': 'What’s next',
      'nav.founder': 'Founder',
      'lang.aria': 'Language',
      'cta.explore': 'Open map',
      'cta.waitlist': 'Join the waitlist',
      'cta.context': 'Registration is closed right now. Join the waitlist and we will email you when it opens.',
      'cta.account': 'Already have an account?',
      'cta.signin': 'Sign in',
      'hero.eyebrow': 'The map is open · No account needed',
      'hero.h1.before': 'Before you look for parking,',
      'hero.h1.accent': 'check the map.',
      'hero.lede':
        'Parkio shows the car parks near you. Where the city shares it, you also see how many spaces are free. Drivers with an account share the free places they see, with a photo.',
      'status.pill': 'Today',
      'status.title': 'What is open, what is not?',
      'status.map': 'Car park map',
      'status.map.v': 'Open, no account needed',
      'status.cities': 'Cities',
      'status.cities.v': 'Some cities for now',
      'status.share': 'Sharing free places',
      'status.share.v': 'Open to account holders',
      'status.account': 'Opening a new account',
      'status.account.v': 'Closed for now',
      'status.waitlist': 'Waitlist',
      'status.waitlist.v': 'Open',
      'status.note': 'The map opens in your browser:',
      'product.kicker': 'Features',
      'product.h2': 'What can you do with Parkio?',
      'product.open': 'No account needed',
      'product.account': 'Account needed',
      'product.f1.h': 'Car parks nearby',
      'product.f1.p': 'See the car parks closest to you, or to where you are going, on a map.',
      'product.f2.h': 'Number of free spaces',
      'product.f2.p': 'Where the city shares it, see how many spaces are free before you set off.',
      'product.f3.h': 'Free places from drivers',
      'product.f3.p':
        'Share a free place you are leaving or have just seen, with a photo, so that a driver nearby can find it.',
      'product.f4.h': 'Smart Return',
      'product.f4.p':
        'Choose the time you drive home. Shortly before, Parkio looks around your home and tells you if a driver has shared a free place.',
      'today.kicker': 'Try it now',
      'today.h2': 'Three steps to check the map.',
      'today.intro': 'The browser on your phone or computer is enough. There is no app to download.',
      'today.l1': 'Open the map.',
      'today.l2': 'Type where you are going, or turn on your location.',
      'today.l3': 'Tap a car park that suits you; a card opens with its details.',
      'today.note': 'When you arrive, check the signs, the opening hours and the price.',
      'how.kicker': 'How it works',
      'how.h2': 'Drivers tell each other about free places.',
      'how.intro': 'You need an account for this. Until registration opens, you can join the waitlist.',
      'how.s1.h': 'Share',
      'how.s1.p': 'Take a photo of the free place and mark where it is on the map.',
      'how.s2.h': 'It gets checked',
      'how.s2.p': 'The photo is checked automatically. If it is fine, the place appears on the map.',
      'how.s3.h': 'It stays up to date',
      'how.s3.p':
        'The place stays on the map for about 10 minutes. If another driver says it is still free, it stays longer; if they say they have parked there, it goes.',
      'how.s4.h': 'Earn points',
      'how.s4.p': 'You earn points when you share places and when you confirm the places others share.',
      'trust.kicker': 'Sources',
      'trust.h2': 'Where does the information come from?',
      'trust.intro':
        'Car park details come from the open data of cities and from OpenStreetMap. Free places are shared by drivers.',
      'trust.notice':
        'Free places fill up quickly. Parkio does not hold a place for you; it may be taken by the time you arrive.',
      'trust.r1.h': 'The source is shown',
      'trust.r1.p': 'The card of a car park says where its details come from.',
      'trust.r2.h': 'No old numbers',
      'trust.r2.p':
        'Next to the number of free spaces you see how old it is. If it is too old, we do not show it.',
      'trust.r3.h': 'Not every car park has a number',
      'trust.r3.p': 'We only get the number of free spaces for some car parks.',
      'trust.r4.h': 'Parkio is independent',
      'trust.r4.p': 'Showing the open data of a city does not mean a partnership or an approval.',
      'waitlist.kicker': 'Waitlist',
      'waitlist.h2': 'Get notified when registration opens.',
      'waitlist.intro':
        'Leave your full name and email address and we will email you when registration opens. Joining the list does not open an account. We send no other promotional emails.',
      'waitlist.withdraw':
        'To leave the list or have your details deleted, use the link in the confirmation email or write to info@parkio.dev.',
      'waitlist.privacy': 'Privacy Policy',
      'waitlist.fullName': 'Full name',
      'waitlist.email': 'Email address',
      'waitlist.consent':
        'I agree that Parkio may email me when registrations open. I will confirm via the link in my email.',
      'waitlist.submit': 'Join the waitlist',
      'waitlist.submitting': 'Submitting…',
      'waitlist.success':
        'Thank you! If this is your first time joining, open the link in the email we send you and confirm your address. It usually arrives within minutes; on busy days it can take until the next day. If you cannot find it, look in your spam folder too. If you have already confirmed, there is nothing more to do.',
      'waitlist.error.invalid': 'Enter a valid email address.',
      'waitlist.error.fullNameRequired': 'Enter your full name.',
      'waitlist.error.fullNameInvalid':
        'Your name can contain only letters, spaces, periods, hyphens and apostrophes.',
      'waitlist.error.consent': 'Tick the consent box to continue.',
      'waitlist.error.consentTime': 'The clock on your device looks wrong. Correct it and try again.',
      'waitlist.error.network': 'We could not connect. Check your internet connection and try again.',
      'waitlist.error.rate': 'Too many attempts. Please try again later.',
      'waitlist.error.delivery':
        'We have your details, but we could not send the confirmation email. Please try again in a little while.',
      'waitlist.error.generic': 'We could not add you to the list right now. Please try again.',
      'waitlist.unavailable':
        'The waitlist is closed right now. If you have a link to confirm or to leave the list, you can still use it.',
      'waitlist.mockNote': 'Test mode: nothing is sent.',
      'waitlist.page.kicker': 'Waitlist',
      'waitlist.page.confirm.title': 'Parkio | Waitlist confirmation',
      'waitlist.page.confirm.h1': 'Confirm your email address',
      'waitlist.page.confirm.lede': 'Press the button to join the waitlist.',
      'waitlist.page.confirm.cta': 'Confirm',
      'waitlist.page.confirm.note': 'If you have a question, write to us: info@parkio.dev',
      'waitlist.page.confirm.success': 'You are on the waitlist. We will email you when registration opens.',
      'waitlist.page.confirm.invalid':
        'This confirmation link is invalid or has expired. To join the list, fill in the form on the home page again.',
      'waitlist.page.withdraw.title': 'Parkio | Leave the waitlist',
      'waitlist.page.withdraw.h1': 'Leave the waitlist',
      'waitlist.page.withdraw.lede':
        'Pressing the button deletes your email address from the list. If you have a Parkio account, it is not affected.',
      'waitlist.page.withdraw.cta': 'Leave the list',
      'waitlist.page.withdraw.note': 'If you have a question or want your details deleted, write to us: info@parkio.dev',
      'waitlist.page.withdraw.success':
        'Your email address was deleted from the waitlist. If you joined again later, use the link in our most recent email.',
      'waitlist.page.withdraw.invalid':
        'This link to leave the list is not valid. Use the link in our most recent email, or write to info@parkio.dev.',
      'waitlist.page.token.serverError': 'We could not complete this right now. Please try again later.',
      'faq.kicker': 'FAQ',
      'faq.h2': 'Questions and answers',
      'faq.q1': 'What is Parkio?',
      'faq.a1':
        'A map to check when you need to park. It shows car parks, and drivers with an account tell each other about free places.',
      'faq.q2': 'Do I need an account?',
      'faq.a2':
        'Not to look at the car park map. You need one to see the places drivers share, to share a place yourself and to use Smart Return. Opening a new account is closed right now.',
      'faq.q3': 'Does Parkio cost anything?',
      'faq.a3': 'No. Parkio is free today and there are no payments in the app. Car parks may charge their own fees.',
      'faq.q4': 'Does it work in my city?',
      'faq.a4':
        'The map covers some cities for now. Open it and type where you are going; if we know of car parks around there, you will see them.',
      'faq.q5': 'Is there a phone app?',
      'faq.a5': 'Not in the app stores yet. You can open the map in the browser on your phone.',
      'faq.q6': 'Does Parkio guarantee a parking place?',
      'faq.a6': 'No. Parkio gives you information; it does not hold a place.',
      'faq.q7': 'Does Parkio belong to the city?',
      'faq.a7': 'No. Parkio is an independent startup and does not run any car parks.',
      'faq.q8': 'How do I leave the waitlist?',
      'faq.a8': 'Open the link for leaving in the confirmation email, or write to info@parkio.dev.',
      'faq.q9': 'How can I reach you?',
      'faq.a9': 'Send us an email:',
      'business.kicker': 'Business',
      'business.h2': 'How will Parkio make money?',
      'business.intro': 'We have not decided yet. First we want to see that Parkio is useful to drivers.',
      'business.c1.l': 'Today',
      'business.c1.h': 'No income',
      'business.c1.p': 'Parkio runs on its founder’s own means. We sell nothing and have no commercial partners.',
      'business.c2.l': 'Drivers',
      'business.c2.h': 'Free to use',
      'business.c2.p': 'Looking at the map and sharing free places cost nothing today.',
      'business.c3.l': 'Maybe later',
      'business.c3.h': 'Extra features and summary data',
      'business.c3.p':
        'We are thinking about optional paid features for drivers, and about summary parking data for car park operators, cities and transport companies.',
      'business.c4.l': 'Privacy',
      'business.c4.h': 'No selling of personal data',
      'business.c4.p': 'We do not plan to make money from your identity, your location history or your movements.',
      'roadmap.kicker': 'What’s next',
      'roadmap.h2': 'Useful first, bigger later.',
      'roadmap.intro': 'We give no dates. We take the next step once we see that the last one works.',
      'roadmap.now': 'Now',
      'roadmap.now.h': 'Map open, registration closed',
      'roadmap.now.p':
        'The map is open to everyone. While registration is closed, we are making shared places more reliable.',
      'roadmap.next': 'Next',
      'roadmap.next.h': 'Phone app, more places',
      'roadmap.next.p': 'We want to improve the phone app and add new places to the map.',
      'roadmap.later': 'Later',
      'roadmap.later.h': 'New data sources',
      'roadmap.later.p':
        'After checking the permissions we need, we may add the data of more cities and car park operators.',
      'about.kicker': 'Founder',
      'about.h2': 'Who makes Parkio?',
      'about.intro': 'Parkio is an independent startup based in Türkiye.',
      'about.founder.l': 'Founder',
      'about.founder.p': 'Builds the product and the software and runs the day-to-day work.',
      'about.founder.link': 'Oğuzhan Taşyaran on LinkedIn',
      'about.contact.kicker': 'Contact',
      'about.contact.h': 'Write to us',
      'about.contact.p': 'If you have a question about the product, the data, privacy or business, send us an email.',
      'about.contact.linkedin': 'Parkio on LinkedIn',
      'footer.copy': 'You can look at the car park map without an account. A waitlist is open for new accounts.',
      'footer.nav': 'Footer menu',
      'footer.linkedin.founder': 'Founder LinkedIn',
      'footer.linkedin.company': 'Company LinkedIn',
      'footer.contact': 'Contact',
      'footer.privacy': 'Privacy',
      'footer.terms': 'Terms',
      'footer.rights': '© 2026 Parkio. All rights reserved.',
    },
  };

  function resolveLocale() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved === 'en' || saved === 'tr') return saved;
    } catch (_) {
      /* ignore */
    }
    // With blocked or empty storage, keep the language the document already shows.
    const docLang =
      typeof document !== 'undefined' && document.documentElement
        ? document.documentElement.lang
        : '';
    if (docLang === 'en' || docLang === 'tr') return docLang;
    return 'tr';
  }

  function linkLocale() {
    try {
      const params = new URLSearchParams(global.location && global.location.search ? global.location.search : '');
      const linkLang = params.get('lang');
      if (linkLang === 'en' || linkLang === 'tr') return linkLang;
    } catch (_) {
      /* ignore */
    }
    return null;
  }

  function t(locale, key) {
    return (DICT[locale] && DICT[locale][key]) || (DICT.tr && DICT.tr[key]) || key;
  }

  function applyLocale(locale) {
    const lang = locale === 'en' ? 'en' : 'tr';
    document.documentElement.lang = lang;
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const key = el.getAttribute('data-i18n');
      // A browser may still show the page of an earlier upload: a text that is gone keeps the words it has.
      if (!DICT.tr[key]) return;
      const value = t(lang, key);
      if (el.dataset.i18nAttr) {
        el.setAttribute(el.dataset.i18nAttr, value);
      } else {
        el.textContent = value;
      }
    });
    // Pages other than the landing page name their title key on <html data-i18n-title>.
    const titleKey = (document.documentElement.dataset && document.documentElement.dataset.i18nTitle) || 'meta.title';
    const title = t(lang, titleKey);
    const desc = t(lang, 'meta.description');
    document.title = title;
    const metaDesc = document.querySelector('meta[name="description"]');
    if (metaDesc) metaDesc.setAttribute('content', desc);
    document.querySelectorAll('[data-lang-option]').forEach((btn) => {
      const active = btn.getAttribute('data-lang-option') === lang;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.classList.toggle('is-active', active);
    });
    try {
      localStorage.setItem(STORAGE_KEY, lang);
    } catch (_) {
      /* ignore */
    }
    document.dispatchEvent(new CustomEvent('parkio:locale', { detail: { locale: lang } }));
  }

  function init() {
    // Email/confirm links may carry ?lang=; that seeds the initial page language
    // even when an older storage preference differs. After that, the language
    // switcher updates storage and wins for feedback re-renders.
    const fromLink = linkLocale();
    const locale = fromLink || resolveLocale();
    applyLocale(locale);
    document.querySelectorAll('[data-lang-option]').forEach((btn) => {
      btn.addEventListener('click', () => applyLocale(btn.getAttribute('data-lang-option')));
    });
  }

  global.ParkioI18n = { DICT, STORAGE_KEY, resolveLocale, linkLocale, applyLocale, t, init };
})(typeof window !== 'undefined' ? window : globalThis);
