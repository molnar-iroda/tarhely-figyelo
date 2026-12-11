# Változások

## v0.6.1 – 2026-12-10

### Javítások (Juli 12-08 – 12-10-i tesztfutásai alapján)

- **„address-id ütközés” letöltési hiba** (Juli 12-10, 13995858): sok postafióknál a portál a háttérben a többi
  postafiók azonosítójával is küld kéréseket, és a program biztonsági ellenőrzése ilyenkor megállította a levél
  letöltését. Most a program újra kiválasztja a postafiókot, és egyszer újrapróbálja; a postafiók-váltás után
  pedig kifejezetten a várt azonosítóra vár. Az ellenőrzés megmarad: másik cég irata nem töltődhet le.
- **A „Kihagyott üzenettípusok” toleránsabb** (Juli 12-08/12-09: „a feladás igazolás most is megjön”): a portál a
  típust egybeírva adja („FeladasiIgazolas”); eddig a „Feladás igazolás” beírás nem illeszkedett rá, csak a
  „Feladási igazolás”. Most szavanként is illeszt, és a rag nem számít (pl. „ellenőrzés” = „ellenőrzésről”).
- **„[NINCS FELELŐS]” csak akkor, ha tényleg nincs**: ha a Postafiókok lapon a postafiókhoz címzett van beállítva,
  a levél nem kap „[NINCS FELELŐS]” jelölést, és nem számít bele a „céghez nem rendelhető” számba. A szűrő miatt
  kihagyott levelek sem számítanak bele.

### Új

- **Csak értesítés, letöltés nélkül – típus szerint** (Juli 12-08/12-10: ellenőrzés-értesítő): a Beállítások /
  Letöltés részben megadható, mely típusokat NE töltse le a program (nincs átvétel), csak e-mailben jelezze, hogy
  megjöttek, pl. „Ellenőrzés” vagy „Értesítés ellenőrzésről”. A jelzést a postafiókra beállított címzett, különben
  a céglista szerinti felelős, végül az alapértelmezett címzett kapja.
- **Közös (meghatalmazotti) postafiókok** (Juli 12-10, 1. és 3. kérdés): az iroda saját tárhelyére több ügyfél
  levele is érkezik. Az itt megadott postafiókoknál a levelet a tartalma (adószám, cégnév) rendeli céghez, és a
  céglista szerinti felelős kapja, akkor is, ha az ügyfél saját postafiókja ki van hagyva. Ha a cég nem derül ki,
  a postafiókra beállított címzett, ennek híján az alapértelmezett címzett kapja. A közös postafiók saját adószáma
  (amely a NAV-levelek tárgyában mindig ott áll) nem dönt: az ügyfélcég adószáma számít (Juli 12-11, INGÉFO).

## v0.6.0 – 2026-12-08

### Új

- **Értesítés az új, jóváhagyott verzióról.** Az új verzió kiadás után „jóváhagyásra vár”; a rendszergazda
  e-mailt kap a GitHubtól, és egy gombbal jóváhagyja. Ezután a kezelőfelület bal oldalán megjelenik:
  „Új verzió: v… – Jóváhagyta: …”, a **Részletek** gomb pedig megmutatja az újdonságokat. Az irodában a
  frissítést a rendszergazda telepíti (Intune-nal, lásd `docs/INTUNE.md`), ezért a program csak jelzi az új
  verziót, maga nem frissít.
- **Frissítés a programon belül (alapból kikapcsolva).** A program képes telepítő és rendszergazdai jog nélkül,
  az ellenőrzött (SHA-256) új programkód letöltésével frissíteni. Ezt a `FRISSITES_KODCSERE` repóváltozó
  kapcsolja: `nem` értékkel (ez van most beállítva) csak értesít. Ha bekapcsolják, és egy gép mégsem engedi futni
  az új verziót, a program visszaáll a régire, és jelzi, hogy a frissítést a rendszergazda telepíti.

## v0.5.1 – 2026-12-07

### Javítások

- **Túl nagy zip a tárhelyen** (Juli 12-03-i jelzése, 27532636): ha a letöltött zip kibontva 200 MB-nál nagyobb
  (vagy 2000-nél több fájlt tartalmaz), a levél már nem ragad letöltési hibában, amely minden futáskor újra
  hibalevelet küldött. A zip kibontatlanul a levél mappájában marad, a könyvelő pedig értesítést kap, amely
  megírja, miért nincs kibontva és hol találja a gépen.
- **Egy céghez több értesítendő kolléga** (Juli 12-02-i jelzése): eddig csak az első kolléga kapta meg a levelet.
  Most mindegyik megkapja, akár
  - ugyanabban a cellában vannak a címek, pontosvesszővel elválasztva (ez eddig is működött),
  - több e-mail oszlop van (pl. „Könyvelő e-mail” és „Könyvelő 2 e-mail”),
  - vagy a cég több sorban szerepel ugyanazzal az adószámmal (soronként egy kolléga).
  Ha az ismétlődő sorban más a cégnév, a program összevonja a címeket, de figyelmeztet, hogy ellenőrizd az adószámot.
  Adószám nélküli cégnél az azonos nevű sorok vonódnak össze.
- **Az ügyfél saját e-mail címére nem megy levél**: ha a céglistában az értesítendő kolléga címe mellett
  „Ügyfél e-mail” vagy „Cég e-mail” oszlop is van, azt a program nem használja (a Cégek lap figyelmeztet rá).
- **Postafiók-váltás**: ha a portál választógombja nem jelzi, hogy nyitva van-e a lista, a program most az
  opció láthatóságából dönt, így nem a fél perces végső tartalékkal vált postafiókonként.

## v0.5.0 – 2026-11-27

### Újdonságok

- **Postafiókok lap a kezelőfelületen.** A program beolvassa a tárhelyen elérhető postafiókokat
  (a lap *Postafiókok beolvasása* gombja; ez semmit nem tölt le), és postafiókonként beállítható, mi történjen velük:
  - **Letölt és küld**: letölti az új leveleket, és elküldi a céglista szerinti könyvelőnek, vagy az itt
    megadott címzettnek;
  - **Csak értesítés**: a levelet **nem tölti le és nem nyitja meg** (nincs átvétel), csak egy jelzést küld a
    megadott címzettnek, hogy új üzenet érkezett. Minden levélről egyszer;
  - **Kihagy**: a postafiókot nem nézi.
- **Titkos másolat ki-be kapcsolása** a Beállítások lapon (`titkos_masolat_be`). Kikapcsolva a címek
  megmaradnak, csak nem kapnak másolatot.
- **Letölti, de nem küldi tovább** (`csak_letoltes_tipusok`): az ilyen típusú vagy tárgyú leveleket a program
  letölti, de senkinek nem küldi el (pl. KNYLEK).
- A **kihagyott üzenettípusokat** (`kihagyott_tipusok`) a program már **letöltés előtt** kiszűri, így ezek nem
  minősülnek átvettnek. A típusnév ékezet, szóköz és kis-nagybetű nélkül is egyezik
  („Feladási igazolás” = „FeladasiIgazolas”).
- Egy futás végén az összefoglaló a letöltés nélküli értesítések számát is mutatja.
- **Verziószám mindenhol**, a gépekre telepítés és a frissítés nyomon követéséhez: a telepítőfájlok neve
  (`Tarhely-figyelo-Windows-0.5.0.exe`, `Tarhely-figyelo-Mac-AppleSilicon-0.5.0.dmg`,
  `Tarhely-figyelo-Mac-Intel-0.5.0.dmg`), a Windows *Alkalmazások* listája („Tárhely-figyelő 0.5.0”) és a
  telepítő fájltulajdonságai, a Mac DMG kötetneve, a kezelőfelület (bal felső sarok és az utolsó futás sora),
  a futásnapló, a kiküldött levelek lábléce, valamint a `tarhely.cmd --verzio` parancs. A README
  „Rendszergazdáknak” része leírja, hol olvasható ki (registry is).

### Javítások

- **Üres feladó a kiküldött levelekben.** Ha a beállításokban a feladó csak egy név volt (pl.
  „Tárhely-figyelő”), a levelek feladó nélkül mentek ki. Most ilyenkor a feladó címe az SMTP-felhasználó lesz
  (pl. „Tárhely-figyelő <tarhely@iroda.hu>”). Ha sem a feladóban, sem a felhasználónévben nincs e-mail-cím, a
  program már indításkor szól.
- **Leállt a futás postafiókváltáskor** („element is not visible”, időtúllépés). A program most megvárja, hogy a
  portál betöltésjelzője eltűnjön, a gombot a képernyőre görgeti, és többször próbálkozik. Ha egy postafiók
  mégsem nyílik meg, azt kihagyja, a hibát jelzi, és **a többi postafiókkal folytatja** (három egymás utáni
  hiba után áll le).
- **A kihagyott postafiókok listája nem működött**, ha a sorok „12345678 - Cégnév” alakban voltak megadva (a
  portál a neveket másképp írja). A program most az adószám alapján egyeztet; adószám nélkül továbbra is a
  névrészlet szerint.
- A kezelőfelület a listamezőket (pl. kihagyott postafiókok, címzettek) **vesszőnél is szétvágta**, ezért a
  vesszőt tartalmazó cégnevek szétestek. Most csak a sortörés választ el két tételt.
- Az Áttekintés nem mutatta az utolsó futás letöltés nélküli értesítéseinek számát; most mutatja.
- Az Áttekintés oldalon a lenyitott hibarészlet az 5 másodpercenkénti frissítéskor bezáródott; most nyitva
  marad.

### Frissítés előtt

- **A kihagyott postafiókok mostantól valóban kimaradnak.** Ha a listádban sok „adószám - név” sor van, azokat a
  postafiókokat a program az új verzióban már nem nézi. Az első futás előtt nézd át a **Postafiókok** lapon,
  melyik postafiók milyen módban van, és állítsd át, amit kell.
- A **próbafutás** is letölti az új leveleket (ez átvételnek számít). A „Csak értesítés” és a „Kihagy” módú
  postafiókokból a próbafutás sem tölt le semmit.
- A README letöltő gombjai mostantól a legfrissebb kiadás oldalára visznek (a fájlnevekben ott a verzió).
- Macen az első indításkor a rendszer újra rákérdezhet a megnyitásra és a Node hozzáférésére: engedélyezd.

## v0.4.0 – 2026-10-30

Első kiadás: Cégkapu-tárhelyek új leveleinek letöltése és továbbítása a felelős könyvelőnek, határidő-felismerés
(OCR-rel), Excel-napló, helyi kezelőfelület, ütemezés (Feladatütemező / launchd), Windows- és Mac-telepítő.
