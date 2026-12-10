# BSK Media Cloud

Własna „chmura” firmy BSK Media działająca na **Ugreen NAS DXP4800 Plus** pod adresem
**https://cloud.bskmedia.pl**:

- **Portal dla klientów.** Klienci logują się na konta, które dla nich zakładasz. Wysyłają pliki
  robocze, piszą wiadomości i pobierają pliki od Was.
- **Linki do pobrania.** Wysyłasz komuś np. grafikę 1 GB, a odbiorca pobiera ją prosto z NAS,
  bez logowania. Możesz ustawić termin ważności, limit pobrań i hasło.
- **BSK Backup.** Program na komputery pracowników. Każdy nowy lub zapisany plik trafia
  automatycznie na NAS, także po okresie bez internetu.

```
                 Internet                                     Biuro (NAS)
 klient ──► https://cloud.bskmedia.pl ──► router ──► Caddy (HTTPS) ──► portal BSK Cloud ──► SSD (baza) + HDD (pliki)
 pracownik (BSK Backup) ───────────────────────────────────────────────┘
```

## Gdzie to działa i dlaczego na NAS, a nie na Vercelu

Całość działa na Twoim NAS w Dockerze. **Vercel się tu nie nadaje**, bo:
- nie przechowuje plików, a funkcje Vercela przyjmują żądania do ok. 4,5 MB, więc pliku 1 GB nie da się przez niego wysłać;
- pliki i tak leżą na NAS, więc Vercel byłby zbędnym pośrednikiem: każdy plik szedłby dwa razy przez internet;
- potrzebne byłoby płatne zewnętrzne miejsce na pliki (S3 lub podobne), a wtedy NAS przestaje mieć sens.

Jedyne ograniczenie przy NAS to **prędkość wysyłania (upload) Twojego łącza w biurze**. Klient
pobiera plik 1 GB z prędkością, z jaką biuro wysyła dane do internetu. Przykład: przy 100 Mb/s
uploadu to ok. 1,5 minuty, przy 20 Mb/s ok. 7 minut.

## Gdzie leżą pliki na NAS

Portal korzysta z dwóch dysków:

```
SSD (szybki) — /volume1/bsk-cloud/            HDD (duży) — /volume2/bsk-dane/
├── (kod portalu, docker-compose.yml, .env)    ├── klienci/<login>/…
└── baza/bskcloud.db   baza danych portalu     ├── udostepnione/…
                                               ├── kopie-pracownikow/<komputer>/…
                                               ├── instalator/
                                               └── app/tmp/   pliki w trakcie wysyłki
```

Numer woluminu HDD (`volume2`, `volume3`…) sprawdzisz w UGOS: **Storage**. Ustawiasz go
w `.env` (`BSK_DATA_FOLDER`). Wszystkie pliki są w zwykłych folderach, widocznych też
w menedżerze plików UGOS i przez SMB:

```
/volume2/bsk-dane/
├── klienci/<login>/…                 pliki od klienta
│              └── od BSK Media/       pliki, które udostępniłeś klientowi w portalu
├── udostepnione/…                    pliki do wysyłania linkiem (możesz wrzucać tu przez SMB)
├── kopie-pracownikow/<komputer>/…    kopie z komputerów pracowników
│                     └── .wersje/     poprzednie wersje plików
└── instalator/                       program BSK Backup (pracownicy pobierają go z linku)
```

---

# Uruchomienie krok po kroku

## Krok 1. Przygotuj NAS (ok. 10 min)
1. W UGOS (**Files → Shared Folder → +**) utwórz dwa foldery współdzielone:
   - `bsk-cloud` na woluminie z **SSD** (portal i baza),
   - `bsk-dane` na woluminie z **HDD** (pliki),
   - `bsk-kopie` na drugim dysku, np. **SSD 1 TB** (codzienna kopia bazy i plików klientów).
   Jeśli na HDD nie ma jeszcze woluminu, utwórz go w **Storage**.
2. **App Center** → zainstaluj **Docker**.
3. **Panel sterowania → Terminal** → włącz **SSH**.
4. Ustaw NAS-owi **stały adres IP w sieci lokalnej**, np. `192.168.1.50`. Zrobisz to w ustawieniach
   sieci NAS albo przez rezerwację DHCP w routerze.

## Krok 2. Wgraj portal na NAS
Z komputera zaloguj się do NAS przez SSH (w Windows: PowerShell):
```bash
ssh twoj-login-nas@192.168.1.50
```
Na NAS pobierz kod i przygotuj konfigurację:
```bash
cd /volume1/bsk-cloud
sudo git clone https://github.com/BSK-Media/bsk-cloud.git portal
cd portal
sudo cp .env.example .env
openssl rand -hex 32
```
Jeśli na NAS nie ma `git` albo repozytorium jest prywatne, pobierz ZIP z GitHuba
(**Code → Download ZIP**) i rozpakuj go do `/volume1/bsk-cloud/portal` przez menedżer plików UGOS.

## Krok 3. Uzupełnij plik `.env`
```bash
ls -ln /volume1 /volume2
sudo nano .env
```
- `BSK_SECRET_KEY`: wklej wynik `openssl rand -hex 32` z kroku 2.
- `BSK_ADMIN_USERNAME` i `BSK_ADMIN_PASSWORD`: Twoje konto administratora. Hasło musi mieć
  min. 10 znaków, małe i wielkie litery oraz cyfrę.
- `BSK_DATA_FOLDER`: folder na HDD, np. `/volume2/bsk-dane`.
- `BSK_DB_FOLDER`: folder na bazę na SSD, np. `/volume1/bsk-cloud/baza`.
- `BSK_BACKUP_FOLDER`: folder na kopię na drugim dysku, np. `/volume2/bsk-kopie`.
- `PUID` i `PGID`: liczby z polecenia `ls -ln` w wierszu folderu `bsk-dane`
  (kolumna 3 to UID, kolumna 4 to GID).
- `BSK_LAN_URL`: adres portalu w sieci biurowej, np. `http://192.168.10.24:8090`. BSK Backup na komputerach
  w biurze wysyła wtedy kopie prosto do NAS-a, z pominięciem internetu. Poza biurem automatycznie
  przełącza się na adres publiczny.
- Opcjonalnie: `BSK_DEFAULT_QUOTA_MB` (domyślny limit miejsca dla klienta) i `BSK_SMTP_*`
  (powiadomienia e-mail).

W edytorze nano zapisujesz przez Ctrl+O i Enter, wychodzisz przez Ctrl+X.

## Krok 4. Uruchom
```bash
sudo mkdir -p /volume1/bsk-cloud/baza && sudo chown PUID:PGID /volume1/bsk-cloud/baza
sudo docker compose up -d --build
sudo docker compose ps
```
W poleceniu `chown` wpisz liczby PUID i PGID z `.env`.
Oba kontenery (`bsk-cloud` i `bsk-caddy`) powinny mieć status *running*. W aplikacji Docker
w UGOS też je zobaczysz i stamtąd możesz je restartować oraz przeglądać logi.

## Krok 5. Podłącz domenę cloud.bskmedia.pl

**Wariant A (zalecany, jeśli masz publiczny adres IP).**
1. Sprawdź swój publiczny IP, np. na stronie *jakiejestmojeip*. Jeśli adres w routerze
   (WAN) jest inny niż ten ze strony, to masz CGNAT i musisz użyć wariantu B.
2. W panelu DNS domeny `bskmedia.pl` (u rejestratora) dodaj rekord:
   **typ A, nazwa `cloud`, wartość: Twój publiczny IP**.
   Jeśli IP jest zmienne, ustaw w routerze DDNS i zamiast rekordu A dodaj rekord CNAME na adres DDNS.
3. W routerze ustaw **przekierowanie portów (port forwarding)**:
   - port zewnętrzny **80** → `192.168.1.50`, port **8880**,
   - port zewnętrzny **443** → `192.168.1.50`, port **8443**.
4. Uruchom z certyfikatem: `sudo docker compose --profile direct up -d --build`.
5. Po kilku minutach od zmiany DNS otwórz **https://cloud.bskmedia.pl**. Certyfikat HTTPS
   (Let's Encrypt) pobierze się sam.

**Wariant B (Cloudflare Tunnel: bez otwierania portów, działa przy CGNAT).**
DNS domeny musi być w Cloudflare (plan darmowy wystarczy).
1. W Cloudflare przejdź do **Zero Trust → Networks → Tunnels → Create tunnel** i skopiuj token
   do `CLOUDFLARE_TUNNEL_TOKEN` w `.env`.
2. W tunelu dodaj *Public hostname*: `cloud.bskmedia.pl` → `HTTP` → `gateway:80`
   (rozdzielacz: `/office` → edytor dokumentów, reszta → portal).
3. Uruchom: `sudo docker compose --profile tunnel up -d --build`.

Darmowy Cloudflare przyjmuje najwyżej 100 MB w jednym żądaniu. Portal i BSK Backup wysyłają duże pliki
**w kawałkach po 50 MB**, więc ten limit ich nie dotyczy. Przerwana wysyłka wznawia się od miejsca
przerwania. Pobieranie linkiem nie ma limitu.

## Krok 6. Pierwsze logowanie
1. Otwórz `https://cloud.bskmedia.pl` i zaloguj się kontem z `.env`.
2. Usuń hasło z pliku `.env`, bo konto już jest w bazie:
   `sudo nano .env`, wyczyść `BSK_ADMIN_PASSWORD=`, a potem uruchom `sudo docker compose up -d`.

## Krok 7. Program BSK Backup dla pracowników (raz)
Program dla Windows buduje się **automatycznie na GitHubie** po każdej zmianie i trafia do wydania
`bsk-backup-latest` (zakładka **Releases**). Na NAS wystarczy jedno polecenie przez SSH, które pobiera
ZIP i rozpakowuje 4 pliki (`bsk-backup.exe`, `bsk-backup-agent.exe`, `install-windows.ps1`,
`uninstall-windows.ps1`) do **`bsk-dane/instalator`**:
```bash
sudo docker exec bsk-cloud python -c "import io,urllib.request,zipfile; zipfile.ZipFile(io.BytesIO(urllib.request.urlopen('https://github.com/BSK-Media/BSK-Cloud/releases/download/bsk-backup-latest/BSK-Backup-windows.zip').read())).extractall('/data/instalator'); print('OK')"
```
To samo polecenie aktualizuje program.

Od teraz pracownicy pobierają program **bezpośrednio z NAS** przez link z portalu.

---

# Codzienna obsługa (panel administratora)

## Konta klientów
1. **+ Klient** → wpisz login, osobę kontaktową, firmę, e-mail i **limit miejsca** (MB, `0` = bez limitu).
2. Po zapisaniu zobaczysz **raz** adres, login i hasło. Przekaż je klientowi.
   Przy pierwszym logowaniu klient musi ustawić własne hasło.
3. Na stronie klienta możesz:
   - przeglądać jego pliki i wiadomości;
   - wysyłać mu pliki (trafiają do „od BSK Media”);
   - zmienić limit miejsca;
   - nadać nowe hasło;
   - zablokować konto (klient natychmiast traci dostęp).

**Limit miejsca** liczy tylko pliki wysłane przez klienta. To, co Ty mu udostępniasz, się nie
wlicza. Klient widzi pasek zajętego miejsca, a po przekroczeniu limitu wysyłka zostaje odrzucona.

## Linki do pobrania (np. grafika 1 GB)
Masz trzy sposoby:
- **Plik klienta:** na stronie klienta przy pliku kliknij **Link**. Powstaje link ważny 7 dni.
- **Wyślij i utwórz link:** w zakładce **Linki do pobrania** przeciągnij plik, ustaw ważność,
  limit pobrań i hasło.
- **Plik już na NAS (najlepsze dla dużych plików):** skopiuj plik w biurze przez sieć do folderu
  `bsk-dane/udostepnione`. Kopiowanie w sieci lokalnej jest najszybsze. Potem w **Linki do pobrania**
  wybierz plik z listy i kliknij **Utwórz link**.

Link ma postać `https://cloud.bskmedia.pl/s/Xy7…`. Odbiorca otwiera stronę z nazwą i rozmiarem
pliku i klika **Pobierz**. Plik idzie prosto z NAS, a przerwane pobieranie można wznowić.
W zakładce widzisz liczbę pobrań i możesz w każdej chwili **wyłączyć** link.

## Kopie komputerów pracowników
1. **+ Komputer** → nazwa (np. `LAPTOP-ANNA`), pracownik, opcjonalnie limit miejsca.
2. Portal pokaże **link instalacyjny** (ważny 7 dni, maks. 5 pobrań). Wyślij go pracownikowi.
3. Pracownik na swoim komputerze:
   1. otwiera link i klika **Pobierz BSK-Backup.zip**;
   2. rozpakowuje ZIP (prawy przycisk → *Wyodrębnij wszystkie*);
   3. klika dwukrotnie **ZAINSTALUJ.cmd**;
   4. jeśli pojawi się niebieskie okno SmartScreen, wybiera *Więcej informacji → Uruchom mimo to*.
      Program nie ma płatnego podpisu cyfrowego, stąd to ostrzeżenie.

   Nie potrzebuje uprawnień administratora ani wpisywania czegokolwiek, bo token jest już w paczce.
4. Program działa w tle, startuje sam po zalogowaniu i kopiuje **Pulpit** i **Dokumenty**
   (także te w OneDrive).
5. W portalu, na stronie komputera, widzisz wszystkie pliki z kopii, wyszukiwarkę, ostatni kontakt
   i poprzednie wersje każdego pliku do pobrania.

Jak działa program:
- reaguje na utworzenie, zapis, skopiowanie i przeniesienie pliku;
- odczekuje ok. 10 s, aż plik przestanie się zmieniać, i wysyła tylko pliki faktycznie zmienione;
- pomija pliki tymczasowe i systemowe (`~$*.docx`, `*.tmp`, `Thumbs.db`, `node_modules`, `.git` …);
- **bez internetu** pliki czekają w kolejce na dysku i wysyłają się same po powrocie połączenia,
  także po restarcie komputera;
- co godzinę skanuje foldery, więc nic nie umknie, a co ok. 2 minuty sprawdza ustawienia z panelu;
- usunięcie pliku na komputerze **nie** usuwa go z kopii, a nadpisanie zachowuje poprzednią wersję
  (domyślnie 10 wersji, ustawienie `BSK_BACKUP_KEEP_VERSIONS`);
- przy przekroczeniu limitu miejsca komputer wstrzymuje wysyłkę na godzinę i zapisuje to w dzienniku;
- **Nowy link instalacyjny** lub **Wyłącz urządzenie** natychmiast odcina stary token,
  np. po zwolnieniu pracownika, kradzieży laptopa albo reinstalacji.

**Zdalna kontrola z panelu** (od BSK Backup 1.3.0), karta *Program na komputerze* na stronie komputera:
- **Synchronizuj teraz**: program w ciągu ok. 2 minut skanuje foldery i wysyła zaległe pliki,
  także po wcześniejszej przerwie (brak sieci, limit). Panel pokazuje, kiedy synchronizację wykonano.
- **Wersja programu** na liście komputerów i na stronie komputera. **Aktualizacja jest automatyczna**:
  gdy w `bsk-dane/instalator` jest nowsza wersja (polecenie z kroku 7), program sam ją pobiera,
  sprawdza sumę kontrolną, podmienia pliki i uruchamia się ponownie. Nie trzeba nic robić u pracownika.
- **Raport z komputera**: liczba plików w kolejce, ostatnia wysyłka, obserwowane foldery, pliki,
  których nie udało się wysłać (np. otwarta skrzynka Outlooka), ostatnie ostrzeżenia i błędy z dziennika.
- **Autostart** (od 1.4.0): program przy każdym starcie sam zakłada zadanie „BSK Backup” w Harmonogramie
  zadań Windows (przy logowaniu i co 10 minut, jeśli nie działa; także na baterii) oraz wpis w rejestrze,
  bez uprawnień administratora. Panel pokazuje stan autostartu i ostrzega, gdy antywirus go zablokował.
- **Alert e-mail** do administratora (`BSK_NOTIFY_EMAIL`), gdy komputer nie łączy się z serwerem
  od 3 dni (`BSK_DEVICE_ALERT_DAYS`, 0 = wyłączone). Jeden e-mail na każdą przerwę.

Inne foldery niż Pulpit i Dokumenty ustawisz w panelu (*Ustawienia* komputera) albo u pracownika poleceniem:
```powershell
& "$env:LOCALAPPDATA\Programs\BSKBackup\bsk-backup.exe" configure --folder "C:\Projekty" --folder "D:\Klienci"
```
Stan programu u pracownika:
```powershell
& "$env:LOCALAPPDATA\Programs\BSKBackup\bsk-backup.exe" status
```
Dziennik programu: `%LOCALAPPDATA%\BSKBackup\bsk-backup.log`.

## Dziennik
Zakładka **Dziennik** pokazuje logowania (także nieudane), wysłane i usunięte pliki, pobrania
linkami i instalatora oraz zmiany kont.

---

# Kopia na drugi dysk
Portal codziennie kopiuje do `BSK_BACKUP_FOLDER`:
- **bazę danych**: spójną migawkę, 14 ostatnich dni,
- **pliki klientów** i **pliki do linków**: tylko nowe i zmienione. Pliki usunięte w portalu zostają w kopii.

Kopie komputerów pracowników są pomijane, bo to już są kopie. Stan ostatniej kopii, wolne miejsce
i przycisk **Zrób kopię teraz** znajdziesz w panelu admina. Odtworzenie bazy polega na zatrzymaniu portalu
i skopiowaniu wybranego `bsk-kopie/baza/bskcloud-RRRR-MM-DD.db` jako `bsk-cloud/baza/bskcloud.db`.

# Edycja dokumentów online (Excel, Word, PowerPoint)
Ty i klient możecie otworzyć ten sam plik w przeglądarce i edytować go jednocześnie. Zmiany drugiej
osoby widać na żywo, a po zamknięciu edytora nowa wersja trafia na NAS (poprzednie w `.wersje/`).
Działa na serwerze dokumentów **ONLYOFFICE Docs** (wersja Community, darmowa, do 20 jednoczesnych
połączeń). Potrzebuje ok. 2–3 GB RAM.

Uruchomienie:
1. W `.env` ustaw `BSK_OFFICE_URL=https://cloud.bskmedia.pl/office` i `BSK_OFFICE_SECRET`
   (losowy, np. `od -An -tx1 -N24 /dev/urandom | tr -d ' \n'`).
2. Edytor działa pod tym samym adresem co portal (`/office`). W Cloudflare trasa `cloud.bskmedia.pl`
   musi wskazywać na `HTTP` → `gateway:80`.
3. `sudo docker compose --profile tunnel --profile office up -d --build`. Pierwszy start serwera
   dokumentów trwa 1–3 minuty.

Przy plikach `.xlsx`, `.docx`, `.pptx`, `.ods`, `.odt`, `.csv` pojawi się przycisk **Edytuj online**.
W panelu klienta jest też **Nowy arkusz / Nowy dokument**.

# Galeria, katalogi, Mój dysk, kosz, wyszukiwarka
- **Katalogi:** tworzysz je u klienta i na swoim dysku (np. „Kampania jesień 2026”), także zagnieżdżone.
  Na NAS są zwykłymi folderami. Klient wrzuca pliki do katalogu, który ma otwarty.
- **Galeria:** miniatury zdjęć (JPG, PNG, WEBP, TIFF, HEIC, PSD), pierwszej strony PDF/AI i klatki z wideo.
  Kliknięcie otwiera podgląd pełnoekranowy (strzałki ←/→, przesuwanie palcem, odtwarzanie wideo i audio,
  PDF). Można też przełączyć na widok listy.
- **Całe foldery:** przeciągnij foldery z pulpitu albo kliknij **Wybierz folder**. Struktura podfolderów zostaje
  odtworzona jako katalogi, a pliki systemowe (Thumbs.db, .DS_Store, desktop.ini) są pomijane.
- **Zaznaczanie wielu plików:** przycisk **☑ Zaznacz** (albo pole wyboru na miniaturze), potem **Przenieś** do
  katalogu albo **Do kosza**. Działa też **Zaznacz wszystko**.
- **Wersje:** plik o tej samej nazwie w tym samym katalogu staje się nową wersją (v2, v3…), a poprzednia
  zostaje w `.wersje/`.
- **Mój dysk:** prywatna przestrzeń administratora w `bsk-dane/klienci/_prywatne/<login>`, niewidoczna dla klientów.
  W biurze można ją podłączyć jako dysk sieciowy w Windows (`net use M: "\\IP-NAS\bsk-dane\klienci\_prywatne\<login>"
  /user:"BSK Group" * /persistent:yes`). Portal co 2 minuty (i przy otwarciu Mój dysk) synchronizuje spis z folderem:
  pliki i katalogi dodane, zmienione lub usunięte w Eksploratorze pojawiają się w portalu. Nazwa udziału: `BSK_SMB_SHARE`.
- **Kosz:** usunięte pliki (także przez klienta) można przywrócić przez 30 dni, potem znikają.
- **Wyszukiwarka** (u góry ekranu): pliki, katalogi, klienci i kopie pracowników. Klient przeszukuje tylko swoje pliki.

# Agent AI (lokalnie na NAS)
Agent pracuje w tle i pilnuje stron klientów oraz potencjalnych klientów. Wszystko działa na NAS: model
językowy uruchamia kontener **Ollama** (sam procesor, bez wysyłania danych do zewnętrznych usług AI).

Co robi:
- **co 15 minut** sprawdza, czy strona działa (kod HTTP, czas odpowiedzi, certyfikat SSL). Awarię i powrót
  strony zgłasza od razu e-mailem;
- **raz w tygodniu** robi audyt SEO i wydajności: tytuł, opis, nagłówki H1, alt obrazów, viewport, język,
  adres kanoniczny, Open Graph, robots.txt, sitemap, HTTPS, kompresja, czas odpowiedzi, ciężkie obrazy,
  uszkodzone linki. Lokalny model pisze do tego zalecenia po polsku;
- przygotowuje **gotowy e-mail** z adresem odbiorcy: dla klienta raport z propozycją poprawek, dla
  potencjalnego klienta krótką pierwszą wiadomość. Adres bierze z konta klienta w portalu, z formularza albo
  znajduje go na stronie (linki mailto, podstrona kontaktowa). **Agent nic nie wysyła sam**: w panelu
  poprawiasz treść i klikasz *Otwórz w poczcie*;
- **sam wyszukuje nowe firmy**: w panelu zaznaczasz branże (jedną, kilka albo
  „Wszystkie branże”) i miasto (np. „dentysta, Wrocław”), a agent raz
  na dobę pobiera z publicznej bazy OpenStreetMap firmy, które mają stronę WWW, i dodaje kilka nowych jako
  „potencjalny klient” (audyt, adres e-mail z bazy albo ze strony, gotowy e-mail);
- **codziennie o 7:00** (`BSK_AGENT_HOUR`) wysyła podsumowanie: co zrobił, co nie działa, wyniki audytów,
  zalecenia i gotowe e-maile.

**Pełna ocena strony** (każda strona raz w tygodniu, nowe firmy od razu po znalezieniu): SEO, szybkość,
technologia (CMS lub kreator, wiek jQuery i Bootstrapa, stary HTML, Flash, rok w stopce, PHP, nagłówki
bezpieczeństwa), analityka, dane strukturalne, kontakt i sprzedaż (telefon, formularz, wezwania do działania,
media społecznościowe, RODO), treść, do 8 podstron oraz **wygląd na zrzutach ekranu** (komputer i telefon)
oceniany przez model AI rozpoznający obrazy. Wynik: oceny 0–10 w 8 obszarach, **werdykt** (przebudowa strony /
odświeżenie wyglądu / optymalizacja / drobne poprawki), szacowany wiek strony, potrzeba rebrandingu, usługi do
zaproponowania z priorytetem, argumenty do rozmowy i szybkie poprawki. Zrzuty robi kontener `zrzuty`
(Chromium, Gotenberg) z profilu `ai`.

Na stronie każdej firmy i klienta jest też **podgląd przy udostępnianiu** (karta jak na Facebooku / Messengerze /
LinkedInie z obrazkiem og:image, sprawdzenie jego wymiarów) i **wynik w Google**, z gotowymi brakującymi
znacznikami do wklejenia, oraz sekcja **Skrypty i obciążenie strony**: z kluczem PageSpeed — skrypty, które
wykonują się najdłużej, najcięższe pliki i nieużywany kod, usługi zewnętrzne (Tag Manager, czaty, piksele)
z czasem blokowania i pliki blokujące wyświetlenie; bez klucza — rozmiary plików JavaScript.
**Google Analytics 4** (to samo konto usługi, rola „Wyświetlający”, włączone Google Analytics Data API):
użytkownicy, sesje, kluczowe zdarzenia, zaangażowanie, wykres 28 dni, kanały, strony i urządzenia; spadki
odwiedzin i konwersji trafiają do alarmów i raportu.

**Raport strony** (kliknięcie strony klienta lub firmy) ma zakładki: *Przegląd*, *Błędy i zalecenia* (wszystkie
uwagi z audytu, integracji i Google PageSpeed z instrukcją naprawy i zyskiem czasu), *Szybkość* (telefon / komputer:
wyniki, metryki z progami Google, dane prawdziwych użytkowników, element LCP i jego fazy, zalecenia Google,
skrypty, usługi zewnętrzne, kolejność wczytywania plików, klatki wczytywania, historia), *Analityka* (GA4) i
*Wyniki w Google* (Search Console) z wyborem okresu i porównaniem (poprzedni okres / rok wcześniej) i wykresami,
*SEO i udostępnianie*, *Technologia* i *Integracje*. Zakładka **Plan optymalizacji** łączy PageSpeed, Network i audyt
w konkretne zadania (problem z plikami i czasami → kroki → spodziewany zysk) z gotowym kodem: PHP do wtyczki
Code Snippets (preload LCP, defer skryptów, asynchroniczny CSS, opóźniony Tag Manager, porządki WordPress /
WooCommerce, czcionki), `.htaccess` (pamięć podręczna, kompresja) i HTML; całość do pobrania jako jeden plik PHP,
plus podsumowanie lokalnego modelu AI (diagnoza, kolejność prac z czasem, cel).

**Opiekunowie klientów**: na karcie klienta (Klienci → klient → „Opiekunowie klienta”) administrator udostępnia cały
profil wybranym pracownikom. Pracownik ma w menu „Klienci” swoich klientów jako podzakładki i pracuje jak administrator:
pliki i katalogi, wysyłanie (także do akceptacji), komentarze, wiadomości, nowe dokumenty; dostaje e-maile o nowych
plikach i wiadomościach od klienta. Danych konta klienta (hasło, blokada, limit, osoby z dostępem) nie zmienia.

**Opiekunowie stron**: na stronie klienta (zakładka Przegląd → „Opiekunowie strony”) administrator udostępnia raport
wybranym pracownikom. Pracownik widzi w menu „Strony klientów” swoje strony jako podzakładki i cały raport (wszystkie
zakładki, audyt, test szybkości, plan optymalizacji, podsumowanie AI) — bez kluczy dostępowych i bez innych stron.

Panel agenta ma w menu bocznym podzakładki: *Przegląd* (co robi teraz, model, podsumowanie),
*Gotowe e-maile*, *Strony klientów*, *Nowe firmy*, *Sieć biurowa*, *Dziennik* i *Ustawienia i klucze*.

Integracje (opcjonalne, klucze w panelu **Agent AI → Ustawienia i klucze** i na stronie klienta;
zapisywane w bazie w formie zaszyfrowanej):
- **WordPress / WooCommerce**: hasło aplikacji WordPress i klucz REST API WooCommerce (tylko odczyt). Agent
  codziennie sprawdza wersję WordPressa i PHP, nieaktualne wtyczki, nieudane zamówienia i spadki sprzedaży;
- **Google Search Console**: konto usługi Google (plik JSON). Agent porównuje kliknięcia i pozycje z poprzednim
  tygodniem i zgłasza spadki; **PageSpeed Insights**: klucz API Google (wynik Lighthouse na telefonie);
- **sieć biurowa**: router, switche i punkty dostępowe (ping co 5 minut, z SNMP także restarty i stan portów);
- **ocena potencjału** każdej znalezionej firmy (0–100 z uzasadnieniem), a raport dzienny ma kafelki,
  priorytetowe problemy, nowe firmy z oceną i gotowe e-maile.

Uruchomienie (raz):
1. W `.env` (opcjonalnie): `BSK_AI_MODEL` (domyślnie `qwen3.8:27b`; model zmienisz też w panelu), `BSK_AI_FOLDER` (domyślnie
   `/volume1/bsk-cloud/ollama`, SSD), `BSK_AGENT_HOUR`. Poczta (`BSK_SMTP_*`, `BSK_NOTIFY_EMAIL`) musi działać.
2. `sudo docker compose --profile tunnel --profile office --profile lan --profile ai up -d --build`
3. Panel → **Agent AI** → *Pobierz model* (kilka–kilkanaście GB, raz). Potem dodaj strony.

Strony klientów dodajesz w panelu pojedynczo albo wklejając całą listę adresów (*Dodaj wiele stron naraz*).

**Wybór modelu.** Domyślny jest `qwen3.8:27b`: najnowsza generacja Qwen, która według testów producenta
najlepiej trzyma się instrukcji (format e-maili, oceny w JSON) i rozumie też obrazy. Jeśli Ollama udostępnia wersję
w wyższej precyzji (`qwen3.8:27b-q8_0`, ok. 30 GB RAM), wybierz ją w panelu. Na procesorze model pisze powoli,
ale agent pracuje całą dobę w tle, a Ty widzisz tylko wyniki. Model zmieniasz w panelu (*Zmień model*, także
dowolna nazwa z ollama.com/library), potem *Pobierz model*. Karta **Co robi agent** pokazuje na żywo, nad czym
pracuje, a **Zadania agenta** — harmonogram.

Model na procesorze NAS jest wolniejszy niż usługi w chmurze, ale agent pracuje w tle, więc to nie przeszkadza.
Bez kontenera Ollama agent działa dalej: monitoruje, audytuje i przygotowuje e-maile z szablonu, tylko bez AI.
Pierwsze e-maile z ofertą do firm, które nie wyraziły zgody na kontakt handlowy, mogą naruszać polskie przepisy
— dlatego agent tylko przygotowuje szkice, a decyzja o wysyłce należy do Ciebie.

# Stan NAS
**Stan NAS** w menu administratora pokazuje to samo co Menedżer zadań UGOS, odświeżane co 5 sekund:
temperaturę i obciążenie procesora, wentylatory, pamięć RAM (używana / pamięć podręczna / wolna), ruch
na każdej karcie sieciowej (LAN 1, LAN 2), dyski (temperatura, obciążenie, odczyt i zapis) oraz wykresy
z ostatnich 10 minut. Portal czyta te dane z systemu NAS przez `/proc` i `/sys` zamontowane w
`docker-compose.yml` **tylko do odczytu**. Czujnik, którego NAS nie udostępnia, po prostu się nie pokazuje.

# Zespół i wspólne pliki
- **Zespół** (menu administratora): zakładasz konta pracowników (imię, login, opcjonalnie e-mail). Portal
  generuje hasło do przekazania; przy pierwszym logowaniu pracownik ustawia własne. Możesz nadać nowe hasło,
  zablokować konto albo je usunąć (pliki wysłane przez pracownika zostają).
- **Wspólne** (`/team`): przestrzeń robocza całego zespołu: katalogi, galeria z miniaturami, wysyłanie całych
  folderów (z zachowaniem struktury), wersje plików, przenoszenie, zaznaczanie wielu plików, edycja online.
  Na NAS: `bsk-dane/klienci/_wspolne`. Usunięte pliki trafiają do kosza administratora (30 dni).
- Pracownik po zalogowaniu widzi **tylko** wspólne pliki, wyszukiwarkę i swoje konto. Nie widzi klientów,
  Twojego dysku, kopii komputerów ani ustawień. Przy „Wspólne” w menu admina licznik nowych plików od zespołu.

# Transfery (jak WeTransfer)
**Transfery → Nowy transfer**: przeciągnij pliki, wpisz tytuł, wiadomość i (opcjonalnie) e-mail odbiorcy,
termin ważności i hasło. Odbiorca dostaje link `https://cloud.bskmedia.pl/t/…` (także e-mailem):
- strona w barwach BSK Cloud z tłem z Twoich realizacji (dodajesz je w *Tła strony pobierania*),
- lista plików z miniaturami, podgląd zdjęć, pobieranie pojedynczo lub **wszystkiego jako ZIP**,
- Ty dostajesz e-mail, gdy odbiorca pobierze pliki, a w panelu widzisz licznik pobrań,
- po terminie link przestaje działać, a pliki znikają z NAS po kolejnych 7 dniach (możesz też wyłączyć lub
  usunąć transfer od razu).

# Akceptacja projektów
- Przy wysyłce plików klientowi zaznacz **Prześlij do akceptacji**. Plik dostaje znaczek „Do akceptacji”.
- Klient otwiera plik i może kliknąć **Akceptuję** albo **Poprawki**, dodać komentarz, a przyciskiem
  **📌 Zaznacz na obrazie** wstawić numerowaną pinezkę w konkretnym miejscu grafiki.
- Każdy komentarz i zmiana statusu trafiają do rozmowy z klientem i w e-mailu do drugiej strony.
- Nowa wersja pliku (ta sama nazwa) wraca do statusu „Do akceptacji”; pinezki z poprzedniej wersji są oznaczone.

# Kilka osób z jednej firmy
Na karcie klienta: **Osoby z dostępem → Dodaj osobę z firmy**. Każda osoba ma własny login i hasło, ale
wszyscy widzą te same pliki, katalogi i wiadomości firmy. Przy plikach i wiadomościach widać, kto je dodał.

# Duże pliki i archiwa
**Wysyłka z przeglądarki** (Ty i klienci): każdy plik zapisuje się od razu po wysłaniu, a trzy pliki lecą
jednocześnie. Na ekranie widać postęp, prędkość i szacowany czas, a komputer nie usypia w trakcie. Jeśli
wysyłka się przerwie, przeciągnij ten sam folder jeszcze raz: pliki, które już są na serwerze (ta sama nazwa,
rozmiar i data), zostaną pominięte. Pliki, których nie udało się wysłać, są wymienione na końcu.

**Import z NAS** (dziesiątki i setki GB): w biurze skopiuj foldery w Eksploratorze do
`\\IP-NAS\bsk-dane\import`, potem w **Mój dysk** albo na karcie klienta zaznacz je w sekcji
*Import z NAS* i kliknij **Importuj**. Pliki są przenoszone w obrębie dysku (bez ponownego kopiowania),
struktura folderów zostaje zachowana, a import działa na serwerze, więc możesz zamknąć stronę.

**Tryb biurowy (ten sam adres, pełna prędkość sieci lokalnej):**
1. Cloudflare → *My Profile → API Tokens → Create Token → Edit zone DNS*: strefa `bskmedia.pl`.
   Token wpisz do `.env` jako `CLOUDFLARE_API_TOKEN`.
2. Tryb biurowy dostaje własny adres w sieci LAN (port 443 samego NAS zajmuje UGOS). W `.env` ustaw
   `BSK_LAN_IP` (wolny adres, np. `192.168.10.250`), `BSK_LAN_PARENT` (karta NAS, `ip -4 -br addr`),
   `BSK_LAN_SUBNET` i `BSK_LAN_GATEWAY`. W routerze zarezerwuj ten adres, żeby DHCP go nikomu nie dał.
3. Uruchom: `sudo docker compose --profile tunnel --profile office --profile lan up -d --build`.
   Sam NAS nie widzi tego adresu (tak działa macvlan) — sprawdzaj z komputera w biurze.
4. W routerze (lokalny DNS / statyczne wpisy DNS) dodaj: `cloud.bskmedia.pl → BSK_LAN_IP`.
   Jeśli router tego nie ma, dopisz na komputerze w `C:\Windows\System32\drivers\etc\hosts`
   linię `192.168.10.250 cloud.bskmedia.pl`.
5. Przy formularzu wysyłki pojawi się znaczek **⚡ Sieć biurowa — pełna prędkość**. Poza biurem
   **🌐 Przez internet**, a adres jest ten sam.

# Aplikacja na telefon (PWA)
Portal instaluje się jako aplikacja, bez sklepu z aplikacjami:
- **Android (Chrome):** otwórz `https://cloud.bskmedia.pl` → **Zainstaluj aplikację** (w menu portalu albo w menu Chrome ⋮).
- **iPhone (Safari):** otwórz `https://cloud.bskmedia.pl` → **Udostępnij** → **Do ekranu początkowego**.

Aplikacja ma ikonę BSK Cloud, działa na pełnym ekranie z dolnym menu (Pulpit, Klienci, Mój dysk, Szukaj),
trzyma miniatury w pamięci telefonu i pokazuje ekran „Brak połączenia”, gdy nie ma internetu.
Przy logowaniu zaznacz **Zapamiętaj mnie**, żeby sesja trwała 30 dni (domyślnie 12 godzin).

# Wiadomości i powiadomienia
- Rozmowa z klientem odświeża się sama co kilka sekund, a nowa wiadomość daje sygnał dźwiękowy.
  Po kliknięciu **Włącz powiadomienia** pojawiają się też powiadomienia systemowe przeglądarki.
- Licznik nowych wiadomości i plików jest w menu (**Klienci**, u klienta **Wiadomości**) oraz przy każdym
  kliencie na liście.
- E-mail do Ciebie przychodzi o nowej wiadomości lub plikach od klienta. E-mail do klienta wychodzi
  o Twojej odpowiedzi i nowych plikach, jeśli ma podany e-mail i zaznaczoną opcję. Z jednej rozmowy
  wychodzi najwyżej jeden e-mail na 5 minut.

**Poczta na Hostingerze.** W hPanel → *E-maile* utwórz skrzynkę, np. `cloud@bskmedia.pl`, i wpisz w `.env`:
```
BSK_SMTP_HOST=smtp.hostinger.com
BSK_SMTP_PORT=465
BSK_SMTP_USER=cloud@bskmedia.pl
BSK_SMTP_PASSWORD=hasło-tej-skrzynki
BSK_SMTP_FROM=cloud@bskmedia.pl
BSK_NOTIFY_EMAIL=twoj-adres@bskmedia.pl
```
Potem uruchom `sudo docker compose up -d app` i w **Moje konto** kliknij **Wyślij e-mail testowy**.

# Bezpieczeństwo i utrzymanie
- Ruch jest szyfrowany (HTTPS). Hasła są zapisane jako bcrypt, a po wielu błędnych logowaniach
  następuje blokada. Formularze mają ochronę CSRF, strona ma nagłówki bezpieczeństwa (CSP, HSTS).
  Linki do pobrania mają losowe adresy i nie są indeksowane przez wyszukiwarki.
- **RAID to nie kopia zapasowa.** W UGOS (*Kopia zapasowa i synchronizacja*) ustaw kopię folderów
  `bsk-dane` i `bsk-cloud/baza` na dysk USB i/lub do chmury, zgodnie z zasadą 3-2-1.
- Aktualizacja portalu (plik `.env` i dane zostają):
  ```bash
  cd /volume1/bsk-cloud && sudo curl -fL -o portal.tar.gz https://codeload.github.com/BSK-Media/BSK-Cloud/tar.gz/refs/heads/main && sudo tar -xzf portal.tar.gz -C portal --strip-components=1 && sudo rm portal.tar.gz && cd portal && sudo docker compose --profile tunnel up -d --build
  ```
  Dane w `bsk-dane` i baza w `bsk-cloud/baza` pozostają nienaruszone.
- Aktualizacja BSK Backup: uruchom ponownie polecenie z kroku 7 (pobiera najnowszy build). Programy od wersji 1.3.0 zaktualizują się same; starsze trzeba zainstalować ponownie z nowego linku.
  Ponowna instalacja nadpisuje program i zachowuje kolejkę.

# Dla programisty
```bash
pip install -r server/requirements-dev.txt -r agent/requirements.txt
(cd server && python -m pytest -q)
(cd agent && python -m pytest -q)
```
Lokalny start portalu:
```bash
cd server
BSK_DATA_DIR=./dev-data BSK_SECRET_KEY=$(openssl rand -hex 32) BSK_COOKIE_SECURE=false \
BSK_ADMIN_USERNAME=admin BSK_ADMIN_PASSWORD=ZmienMnie123 BSK_PUBLIC_URL=http://127.0.0.1:8000 \
uvicorn app.main:create_app --factory --reload
```
Ręczne budowanie programu dla Windows: `agent\build-windows.bat` (wymaga Pythona 3.11+).
macOS/Linux: `python3 bsk_backup.py configure --server … --token …` + `agent/macos-launchagent.plist`.
