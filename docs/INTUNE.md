# Tárhely-figyelő teljes telepítése Intune-nal (rendszergazdáknak)

A legtöbb új verzió a programon belül frissül, telepítő nélkül (a felhasználó a kezelőfelületen a
**Frissítés most** gombra kattint, miután a rendszergazda a GitHubon jóváhagyta a kiadást). **Teljes telepítés**
csak ebben a három esetben kell:

- **az első alkalommal**, vagyis annál a verziónál, amelyik a programon belüli frissítést hozza (az új indító miatt);
- ha egy verzió **új összetevőt** igényel (a program ezt ki is írja: „új összetevőket igényel”);
- ha a programon belüli frissítés **ki van kapcsolva** (a repóban a `FRISSITES_KODCSERE` változó értéke `nem`),
  vagy egy gépen **nem működik** (a program kiírja: „ezen a gépen a programon belüli frissítés nem működik”).

A telepítők a GitHub kiadás oldaláról tölthetők le:
https://github.com/molnar-iroda/tarhely-figyelo/releases

> Az alábbi lépéseket valódi Intune-bérlőben még nem próbáltuk. Először egy gépre (pl. a sajátodra) küldd ki,
> és ellenőrizd.

## Windows: Win32-alkalmazás

A telepítő **felhasználónként** telepít (`%LOCALAPPDATA%\Programs\Tarhely-figyelo`), rendszergazdai jogot nem
kér, ezért Intune-ban **felhasználói környezetben** kell futnia.

1. Csomagold be a telepítőt a Microsoft Win32 Content Prep Tool-lal:
   `IntuneWinAppUtil.exe -c <mappa> -s Tarhely-figyelo-Windows-<verzió>.exe -o <kimenet>`
2. Intune: **Apps → Windows → Add → Windows app (Win32)** → töltsd fel a `.intunewin` fájlt.
3. **Program**:
   - Telepítési parancs:
     `Tarhely-figyelo-Windows-<verzió>.exe /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /MERGETASKS=!utemezes`
     (a `!utemezes` miatt a felhasználó meglévő ütemezéséhez nem nyúl)
   - Eltávolítási parancs:
     `"%LOCALAPPDATA%\Programs\Tarhely-figyelo\unins000.exe" /VERYSILENT /SUPPRESSMSGBOXES`
   - **Install behavior: User**
   - Eszköz-újraindítás: nem kell.
4. **Detection rule** (Manually configure → Registry):
   - Kulcs: `HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Uninstall\{6F1E0C5A-3D77-4B7E-9C2B-7A5D3E8F1A42}_is1`
   - Érték: `DisplayVersion`, **Version comparison**, *Greater than or equal to*, `<verzió>` (pl. `0.6.0`)
5. **Assignments**: *Required* a felhasználóknak (vagy egy csoportnak, pl. Juli, Bálint).
6. Új verziónál: új alkalmazás (vagy a meglévő frissítése az új `.intunewin`-nel és az új verziószámmal a
   detection rule-ban). Ha az ütemezett futás éppen dolgozik, érdemes munkaidőn kívülre időzíteni.

A beállítások, a letöltött levelek és a jelszavak (`%APPDATA%\Tarhely-figyelo`, Windows hitelesítőadat-kezelő)
megmaradnak.

## Mac: DMG-alkalmazás

1. Intune: **Apps → macOS → Add → macOS app (DMG)**.
2. Töltsd fel a géphez illő DMG-t: `Tarhely-figyelo-Mac-AppleSilicon-<verzió>.dmg` (M-chip) vagy
   `Tarhely-figyelo-Mac-Intel-<verzió>.dmg`. Vegyes gépparknál két külön alkalmazás kell, külön csoportokkal.
3. Az Intune az `/Applications/Tarhely-figyelo.app`-ot telepíti / cseréli. Az alkalmazásazonosító (bundle ID):
   `hu.iroda.tarhely-figyelo`, a verzió (`CFBundleShortVersionString`) a kiadás verziószáma.
4. **Assignments**: *Required* a Mac-felhasználó(k) csoportjának.
5. A program nincs Apple-aláírással (csak ad-hoc). Az MDM-mel telepített alkalmazásnál a Gatekeeper
   általában nem kérdez rá, de az első kiküldés után ellenőrizd, hogy elindul-e. Ha nem:
   `xattr -dr com.apple.quarantine /Applications/Tarhely-figyelo.app` (pl. Intune shell scripttel).

Az adatok (`~/Library/Application Support/Tarhely-figyelo`), a Kulcskarikában tárolt jelszavak és a launchd-ütemezés
megmaradnak; az ütemezés ugyanarra az alkalmazás-útvonalra mutat.

## A programon belüli frissítés kikapcsolása

Ha nem szeretnéd, hogy a felhasználók maguk frissítsenek (csak Intune-nal): GitHub → a repó **Settings → Secrets and
variables → Actions → Variables → New repository variable**: név `FRISSITES_KODCSERE`, érték `nem`. Az ezután
jóváhagyott kiadásoknál a program csak kiírja, hogy új verzió van, és a rendszergazda telepíti; gombot nem mutat.
