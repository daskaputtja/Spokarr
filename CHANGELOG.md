# Changelog

All notable changes to Spokarr. The format follows [Keep a Changelog](https://keepachangelog.com/),
versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- **Silo.** Spokarr works with [Silo](https://siloserver.org) through Silo's Audiobookshelf-compatible
  port and recognises it on its own. With Silo it leaves out the two calls Silo ignores (the Audible match
  and the "Requested by" tag), takes Audible chapters straight from Audnexus in the region the book was
  verified in (Silo's chapter search finds nothing), still only when the running time is within 1 %, and,
  if Silo's own address is entered under Settings → Audiobookshelf, scans only the new book's folder
  instead of the whole library. Silo identifies a book by its tags and folder name, not by `metadata.json`.
- **Verification before import.** A finished download goes into the library only once it has shown that it
  is the recording that was requested: the ASIN in the store it was requested from is still listed, its
  title, series position and narrators are unchanged, it is not a dramatisation or an abridged edition
  unless that was asked for, the release name does not point to another book, and the running time of
  the files is within 1 % of Audible's (a setting). Spokarr reads the running time from the files itself
  (M4B/M4A, MP3, FLAC, Ogg/Opus, WAV). Anything else is held under **Needs review**, in the download
  folder and outside the library, with the reasons; it can be imported anyway, checked again or turned
  down (its files are deleted and that release is not picked automatically again). On by default under
  Settings → General → Verification before import. Books imported by Chaptarr itself are not covered.

### Fixed
- **Another book of a series was picked for a request.** For *Dune*, releases of *Dune Messiah* and
  *Children of Dune* scored as high as *Dune* itself and could be downloaded automatically; *Golden Son*
  came within 5 points of *Red Rising*. A release now has to name the title on its own, not as part of a
  longer one, a series number in the release name has to be the book's own position (in any of its
  series), and bundles (“Books 1-3”, box sets, omnibus editions) are never picked for a single book.

## [0.16.0] – 2026-12-08

### Changed
- **A tidier look**, same colours, same layout:
  - Spokarr brings its own typeface, Plus Jakarta Sans, and serves it itself – nothing is loaded from a
    font service. Until now everybody saw their system font.
  - The sidebar is larger and bolder; the open page is marked more quietly, administration has its own
    heading, and those who approve requests see how many are waiting next to *Requests* (on a phone in
    the bottom bar).
  - Book covers stand on their own, with title, author and length below; the state is a small chip
    with a coloured dot.
  - Requests: smaller cover, state chip, and the download progress as a thin line along the bottom.
  - Settings: the tabs are a row of pills, fields have one height, and on a wide screen the label stands
    to the left of its field. *About* opens with the version and whether it is up to date.
  - Details: figures of equal width, a short fade when the page changes (off with "reduce motion"),
    one focus ring everywhere, thin scrollbars, a clearer empty state.

## [0.15.0] – 2026-12-08

### Added
- **Chaptarr as the indexer.** With Chaptarr connected and no indexer or Prowlarr set up in Spokarr,
  *View releases* searches the indexers you have in Chaptarr – MyAnonamouse, for one – and lists what
  they have, with Spokarr's match score; releases Chaptarr's own profiles would reject are listed and
  marked. *Download* has Chaptarr grab the picked release with its own download client and import it,
  and Spokarr follows it like any book handed to Chaptarr. Looking at releases adds the book to Chaptarr
  unmonitored, so nothing is downloaded until you pick. When Chaptarr searched no indexer, or its
  indexers failed, Spokarr says so instead of "no results". A manual request can be searched this way by
  those whose requests need no approval. With an indexer or Prowlarr in Spokarr nothing changes. Checked
  against Chaptarr 0.9.1000 (#28, requested by @zenmaster14).
- **Report a bug** under *Settings → About* and next to the log: opens the bug report on GitHub with
  your version and Audible store filled in.

### Changed
- The log says what a search did: every query with the indexer, its categories and the number of
  results, and – when nothing was usable – the best results with what spoke against them. When nothing
  came back at all, it points to the categories, the usual reason (an indexer that keeps audiobooks under
  3050 or a category of its own).

## [0.14.6] – 2026-12-08

### Fixed
- A book that was removed from Audiobookshelf no longer stays "available": the book page offers *Request*
  again instead of a *Listen* button that leads nowhere, and the request goes through instead of failing
  with "already requested". A book counts as removed only when Audiobookshelf has answered and the linked
  item is gone – not while Audiobookshelf is unreachable or the import has not been scanned yet. Follows
  and reading lists do not request a removed book again on their own (#124, reported by @mattmattox).

## [0.14.5] – 2026-12-08

28 fixes by @mattmattox, each with its own issue and test, checked against real Audiobookshelf,
qBittorrent and SABnzbd containers.

### Fixed

Audiobookshelf
- A slow or restarting Audiobookshelf no longer counts as an empty library: the last good list is kept,
  so follows and reading lists do not request owned books again, and book pages do not wait for it
  (#285, #286).
- After an import Spokarr asks for a plain scan, not a forced one. The forced scan re-read every book's
  metadata.json and undid chapters, Audible matches and edits made in Audiobookshelf (#237, #238).
- Linking an imported book runs in the background, so one finished download no longer holds up the
  progress of all others; `requests.json` is only written when something changed, not every 15 s
  (#287, #288, #289).
- A restart during the Audiobookshelf match no longer leaves "not scanned yet" for good (#291, #292).

Download clients
- *Retry* after a failed import imports the finished download from the client instead of adding it again,
  which qBittorrent refused ("not found in download client") (#239, #240).
- qBittorrent: Spokarr's torrents get no stop condition, so "Torrent stop condition" no longer leaves
  them paused for good (#241, #242).
- SABnzbd: finished downloads are found with "Archive all completed jobs", an encrypted RAR is reported
  instead of staying paused, a paused queue shows as paused (#251, #252, #253, #254); a wrong API key and
  the hostname check are reported as such (#255, #256).
- Transmission: labels with a comma (#264, #265), a clear message for the host whitelist and the web-UI
  address accepted as URL (#261, #262, #263); Transmission and Deluge show a tracker's refusal
  (#259, #260).
- An unreachable download client costs one timeout per poll, not one per download (#283, #284).

Search
- Prowlarr: Spokarr waits for slow indexers instead of failing every search as "not reachable", and says
  "took too long" when it was that (#247, #248); releases without a `<guid>` get a stable key
  (#249, #250).

Pre-orders
- "Not released" is kept when the download client is down (#229, #230); "not found" is notified after
  the release-day search (#233, #234); no *Request again* on an approved pre-order (#235, #236).

Sign-in
- SSO: *Test* works for a provider that only signs with HS256 (#243, #244); no automatic SSO launch
  right after signing out (#245, #246).
- The Spokarr address is stored without a "#/" part, which identity providers refused in the
  redirect URI (#268, #269).

Interface
- Book page: *View releases* stays open while the search runs (#272, #279).
- Requests page: no needless redraws, focus and busy buttons are kept (#275, #280).
- Dialogs: keyboard focus and Escape, and they fit a phone in German (#273, #278, #281).
- After signing out, no dialog or menu of the ended session covers the login; the *More* menu works with
  the keyboard; a page that was left no longer replaces the one shown now (#274, #276, #277, #290, #282).

Other
- A leftover `.tmp` file from an interrupted save (after a PUID/PGID change) no longer blocks every save
  and sign-in (#266, #267).
- The log file is written completely before Spokarr exits (#270, #271).
- ntfy: a server URL that includes the topic is accepted (#257, #258).
- Discover: the first retry of a failed row comes after a minute, not at once (#231, #232).

## [0.14.4] – 2026-12-08

### Added
- **Search term of one's own** under *View releases*: when the release names call a book differently
  than Audible, search with any term and download a release from that list. The term is kept with the
  request, so *Retry* and *Search again* find the picked release again.

### Fixed
- Books with a subtitle in their Audible title ("Handbuch für den genügsamen Zauberer: Überleben im
  mittelalterlichen England") were not found: release names mostly leave the subtitle out. When the full
  title finds nothing usable, Spokarr now also searches the title without the subtitle, and with the
  author's surname in front. Such a release only counts when it names the author. Titles whose first part
  says nothing on its own ("Folge 240: und die schwarze Rose") keep their subtitle.
- The hint under *Indexer → Categories* mentions that some indexers file audiobooks in a category of their
  own (Treasure Maps: 3050), which has to be added.

## [0.14.3] – 2026-12-02

Twelve more fixes by @mattmattox, seven of them reworked after review (see the pull requests for the
reasoning). Thanks also to @wrngwrld for #22.

### Fixed

Release scoring
- Full-cast editions no longer lose to single-narrator readings; narrators are also matched by surname
  ("read by Jim Dale"), radio plays and full casts ("voller Besetzung") count for a book that is one. A
  release posted before this edition came out ranks lower (10 points), but stays usable – Audible's date is
  the listing date and older recordings are re-listed often (#22 by @wrngwrld, #40).
- "Gekürzte Lesung" counts as abridged, "Ungekürzte Lesung" as unabridged (#219, #220).
- Author initials like "JP Delaney" or "TR Ragan" are no longer read as a language code (#221, #222).
- Titles with an apostrophe match release names without it ("Handmaids Tale") (#223, #224).
- `[ESP]` is Spanish; Polish, Russian, Portuguese and Swedish releases no longer pass as English (#227, #228).

Download clients
- qBittorrent: every torrent gets its own folder (`contentLayout=Subfolder`, `root_folder` for versions
  before 4.3.2), so with "Don't create subfolder" the whole download folder is no longer imported as the
  book. A finished torrent without its own folder is reported instead of imported (#86, #87).
- NZBGet: paused par2 repair volumes are left out of progress and ETA, so a download no longer stops at
  80–90 %. A group paused by hand keeps its real progress (#69, #70).

Requests and Discover
- Pre-orders are searched on their release date even with "search again" off. A search that failed after
  the release is retried like any other, not every five minutes (#94, #95).
- "Request again" no longer takes over another person's approved pre-order that is waiting for its
  release date. A "not found" request that is only searched again now and then can still be requested
  again, as the book page offers (#133, #134).
- A book not found in Audiobookshelf after import no longer forces a full library scan every ten
  minutes for a day: one scan on the first retry, after that only the item list is read (#67, #68).
- A short Audible failure no longer leaves Discover empty for 30 minutes: a failed row is loaded again
  after one minute, then with a growing pause up to ten minutes. Only that row is asked again, the good
  rows keep their cache (#127, #128).

Tests
- Test servers take a port the system picks, so two test files no longer collide on a busy machine
  (#225, #226).

## [0.14.2] – 2026-12-02

84 fixes from the community in one release – almost all reported and fixed by @mattmattox, each with
its own test. Thanks also to @johnkattenhorn, @Copsypate and @wrngwrld.

### Changed
- Chaptarr: a 10-character ASIN that is a valid ISBN-10 is looked up as `isbn:<asin>` first; the title
  search stays as the fallback (#19, #20 by @johnkattenhorn).
- Linking an import to Audiobookshelf: the Author/Title fallback is now used for Chaptarr only, so a new
  import can no longer be linked to another ABS item with the same author and title and overwrite its
  metadata. The ABS library mount (`ABS_LIBRARY_MOUNT`) has to be right for the exact-path match (#98, #99).
- Goodreads import replaces the "to-read" shelf instead of adding to it: books that left the shelf are
  removed from the list. An empty export changes nothing (#167, #168).
- A failed save (full disk, read-only data folder) is reported (HTTP 507) instead of being claimed as a
  success and lost on restart. On first start with an unwritable data folder Spokarr now stops with
  `save_failed` instead of running unsaved (#173, #174).

### Fixed

Download clients and indexers
- SABnzbd: a job queued behind 200 others was marked failed ("not found in download client") (#41, #42).
- A slow indexer in a search-again run no longer holds up download status and imports for minutes: the
  search runs in the background (#84, #85).
- qBittorrent: each download gets its own tag, so a retry can no longer pick up the request's old
  torrent (#30, #33). Torrents are started even when qBittorrent is set to add them stopped (#215, #216).
- Deluge: labels with spaces or accents are made valid for the Label plugin instead of silently not
  being set (#217, #218).
- Remote path mapping works for download clients on Windows (`D:\…`, UNC) and "/" as client path no
  longer turns mapping off (#57, #58).
- Prowlarr: torrents with an unknown seed count no longer count as "no seeders" (#118, #119).
- Newznab: numeric character references (`&#039;`, `&#233;`) are decoded, so accented titles match
  (#157, #158). Language tags like `[FRE / MP3]` and ISO 639-2 codes (`fre`, `deu`, `dut`) are
  recognised (#21 by @Copsypate, #23).
- Releases: usable releases come first before the list is cut to 40 (#153, #154). A manual request in
  Turkish is accepted, as the form offers it (#80, #81).
- Retry removes the failed torrent before sending the release again (#90, #91). Retry searches again
  when the picked release is gone (#120, #121). "Search again" on a stalled download tries another
  release instead of the same one (#147, #148).
- A finished or failed download is no longer shown as "Stalled" (#161, #162), and there is no false
  stalled alert after the host slept or Spokarr was stopped for hours (#169, #170).

Import and Audiobookshelf
- Folder names fit the 255-byte limit, so long Japanese, Chinese or Korean titles import (#49, #50).
- Wrapper folders are flattened even with a stray file (`Thumbs.db`, `desktop.ini`, `.txt`) beside
  them (#195, #196), and `.par2`/`.sfv`/`.nfo` files are removed after flattening (#65, #66).
- Brackets that are part of the title stay in `metadata.json` ("The (Honest) Truth …") (#179, #180).
- A restart while an import is finishing no longer fails the request or imports the book twice (#145,
  #146). No empty job folder is left after a cross-filesystem copy (#159, #160).
- A book that imported fine is no longer marked failed when Audiobookshelf is briefly unreachable
  (#61, #62). A re-downloaded book forgets the old Audiobookshelf item and gets linked when ABS scans
  late (#209, #210).
- Ebook-only or missing Audiobookshelf items no longer count as an owned audiobook (#177, #178).
  Follows and reading lists recognise owned books without an ASIN in Audiobookshelf (#63, #64).
- With several book libraries in Audiobookshelf and none chosen, the library Spokarr imports into is
  used (#203, #204).
- Chaptarr: only an audio file counts as the finished audiobook, not an ebook (#141, #142).
- Picking a release while the book is importing is refused instead of starting a download that is
  never imported (#155, #156).

Requests, follows and reading lists
- Only a pending request can be declined (#143, #144). Asking again for a declined book is dated now
  (#122, #123).
- A request deleted during its search takes back the download it sent to the client (#207, #208).
- A requested book that Audible no longer lists still opens from its request (#131, #132).
- A pre-order follows Audible's current release date when it moves (#205, #206).
- Another volume of a series is no longer downloaded, sent to Chaptarr or matched from a reading list
  as the requested book ("Book 1" vs "Book 2") (#175, #176).
- Follows: a new book is announced once (#137, #138); changing the Audible region or content language
  no longer reports the whole backlist as new (#139, #140); following a long series reports its new
  parts (#36, #37); books beyond 5 per check are requested on later checks (#45, #46); series that
  differ only in punctuation ("Die drei ???" / "Die drei !!!") are two series (#38, #39).
- Reading lists: a failed automatic request is tried again (#43, #44); a removed book stays removed
  after the next sync (#193, #194); authors with "Jr." match (#114, #115); long Hardcover "Want to
  Read" lists are read in full (#51, #52); a failed Hardcover sync shows its reason (#191, #192).
- Disabled users no longer get books requested automatically in their name (#92, #93).
- My lists: the "{n} new" count on a follow counts like the Discover row (#213, #214). The "New book"
  message from a follow no longer says "Requested by" (#211, #212).

Discover, series and pages
- Discover rows and series lists no longer come up empty when Audible's first page has no title in the
  content language (#55, #56). Every sort can be chosen on Discover (#108, #109); the series page's
  "Popular" keeps the best-seller order (#110, #111); series sorted by part list box sets with their
  first part and unnumbered books last (#73, #74).
- Series pages label books with that series and its part (#187, #188).
- Genre pages and a row's own page follow the content language and the row's settings right away
  (#59, #60, #106, #107). An incomplete category tree no longer hides genres for 24 hours (#125, #126).
- Expired cache entries are released (#129, #130).
- Titles in Japanese, Chinese, Cyrillic or Greek match releases, Chaptarr books and list entries; ø, æ,
  ł are folded (#78, #79).
- A plain release date is that day in every time zone (#102, #103).
- A late answer no longer replaces the page the person has moved on to (#116, #117). Book and Requests
  pages keep refreshing after a failed look (#183, #184). The Requests page no longer adds another
  polling loop on every filter click (#71, #72). The search box keeps the space typed before a pause
  (#181, #182).

Settings, users and running Spokarr
- Spokarr shuts down cleanly on SIGTERM/SIGINT and saves its state, so `docker stop` no longer waits
  10 s and kills it (#171, #172).
- Docker: the container starts despite a refused chown and hands `logs/` to PUID:PGID (#151, #152).
- `UPDATE_CHECK=false` also works on an existing installation (#149, #150), and saving the settings no
  longer waits for GitHub (#100, #101).
- Settings: genre names with a comma stay whole (#104, #105); a content language outside the menu is
  kept (#163, #164); Test or Save on the Audiobookshelf tab keeps unsaved single sign-on entries (#189,
  #190). Invite links use a newly saved Spokarr address (#165, #166).
- Users: the list says who is disabled and editing does not enable them again (#112, #113); a demoted
  admin starts from the request permission only (#185, #186); a user renamed in Audiobookshelf is
  renamed on import instead of being added twice (#197, #198).
- Switching language on the login page no longer launches SSO after sign-out or an error (#135, #136).
- A cookie of another app on the same host that is not URI-encoded no longer breaks every request (#31,
  #32). Request bodies are decoded once and limited in bytes, per route (#47, #48).
- Discord embeds stay within Discord's limits for books with many narrators (#53, #54).
- Log: the level is decided from the message, not from book titles in it (#199, #200); Windows paths
  are no longer split across lines after a restart (#201, #202).

#77 is already part of 0.14.1; #40, #68, #70, #87, #95, #128 and #134 followed in 0.14.3.

## [0.14.1] – 2026-12-01

### Fixed
- A data file that is not valid JSON (hand-edited with a typo, empty after a power cut) was treated as
  missing, and the next save wrote the empty default over it: settings, requests or accounts were gone.
  Spokarr now keeps a copy (`*.corrupt-…`) and stops with a clear message instead. A byte order mark is
  accepted, `sessions.json` is simply started anew, and files are flushed to disk before they replace the
  old ones (#34, #35 by @mattmattox).
- Requests can no longer get stuck: a request whose search or hand-off to the download client failed is
  marked failed and can be requested again, and a restart during an import picks the import up again
  instead of leaving it in "processing" forever (#25, #26, #27, #29 by @mattmattox).
- A request is searched only once at a time, so a background retry overlapping with an approve or a
  second request no longer downloads the book twice (#82, #83 by @mattmattox).
- Torrent imports no longer write `metadata.json` through the hardlink into the seeding torrent's own
  file (#96, #97 by @mattmattox).
- Active users were signed out 30 days after signing in: the session was extended, the browser cookie
  was not. It is renewed now (#75, #76 by @mattmattox).
- A stored password, API key, token or webhook can be removed again (*Remove* next to the field) (#88,
  #89 by @mattmattox).
- A usenet download that unpacks to a single file is moved into the book folder instead of being renamed
  to it (`ENOTDIR`) (#24, #77 by @jcam2803).
- `npm test` runs the new test suite.

## [0.14.0] – 2026-11-29

### Added
- **Set and forget** (#15):
  - **Searching again**: approved requests without a good release are searched again every 12 hours
    (*Settings → General*, 0 = off), a few at a time. Pre-orders are not searched before their release
    date. The requests list shows when the next search is due.
  - **Follow authors and series** from their page. Spokarr checks twice a day; new books show up in a row
    at the top of Discover, or are requested automatically (through the person's normal approval). New
    notification event *New book*.
  - **Reading lists** on the new page *My lists*: Hardcover “Want to Read” (API token, synced every
    6 hours) and a Goodreads library export (CSV, “to-read” shelf – Goodreads ended its shelf RSS feeds).
    Entries are matched to Audible by title and author, shown on Discover and, if wanted, requested five
    at a time.
- **Log** (*Settings → Log*): everything Spokarr does, with warnings and errors marked – including the
  error messages people see in the interface and searches that found nothing. Filter for problems,
  search, live view and download as a text file. Kept in `data/logs/spokarr.log` (2 MB, one older file),
  so it survives a restart. API keys, passwords, tokens and Discord webhooks are masked, also in the
  console output.


### Added
- **SSO auto-launch** (Settings → Audiobookshelf → Single sign-on): signed-out visitors go straight to
  the provider. `?autoLaunch=0` shows the login page with the password form, as in Audiobookshelf. No
  redirect after signing out or after a failed attempt (#10).
- The ASIN on the book page links to the book on the configured Audible store (#14).
- **Turkish** as content language and in release scoring (`Turkish`, `Türkçe`, `TR`).

### Fixed
- Releases with a single folder inside ("_", "[M4B] Author - Title") were imported one level too deep,
  so Audiobookshelf missed `metadata.json` and the cover. That folder's content now moves up (#16).
- Books Audiobookshelf had not scanned within two minutes are looked for again every 10 minutes for a
  day, so the ABS match, chapters and the "Requested by" tag still happen (#16).
- Language detection: capital short codes (`FR`, `DE`, `ES`, `IT`, `EN`, `JP`, `TR`) and `VFF`/`VFQ`
  count as language tags; English names like "A Novel (Unabridged) By …" are recognised as English for
  books in other languages. Words of the book's own title no longer count ("It") (#16).
- Translators and preface writers from Audible ("… — Translator") are no longer listed as authors (#16).
- Title words with accents match release names without them ("Kürk" ↔ "Kurk").
- Chaptarr: a title that only adds a subtitle or an alternate title is accepted ("Start with Why: How
  Great Leaders …", "The Hobbit, or There and Back Again") (#17, #18 by @johnkattenhorn).
- An SSO error on the login page no longer shows empty brackets.

## [0.13.0] – 2026-11-27

### Added
- **Chaptarr as backend** (Settings → Download clients → Chaptarr): approved requests are handed to
  Chaptarr instead of being searched and downloaded by Spokarr – like Seerr with Sonarr/Radarr. The book
  is looked up by title and author (series suffixes ignored, box sets, workbooks and summaries skipped),
  added as a monitored audiobook (only that book) and searched. Spokarr shows Chaptarr's queue progress
  and, once the file is there, scans Audiobookshelf, matches the ASIN and tags the requester. "Search
  again" asks Chaptarr to search once more. Root folder and profiles are picked from lists after the
  connection test. Requested on Reddit – thanks!

### Changed
- The requests list no longer shows a size of 0 for releases without one.

## [0.12.0] – 2026-11-27

### Added
- **Deluge** as torrent client (Deluge 2.x and 1.3, through the web interface): address and web
  password, optional label (Label plugin) and download folder, path mapping, connection test with
  version and a note when the Label plugin is off. If the web interface is not connected to a daemon,
  Spokarr connects it to the first one. Used for torrents when qBittorrent and Transmission are off.
  Suggested on Reddit – thanks!

## [0.11.0] – 2026-11-27

### Added
- **Single sign-on (OIDC)** with Authentik, Authelia, Keycloak, Pocket ID and other OpenID Connect
  providers (Settings → Audiobookshelf → Single sign-on). The person is matched to their Audiobookshelf
  account by username (`preferred_username`, configurable), otherwise by verified email. Authorization
  code flow with PKCE, ID tokens checked against the provider's keys. The password form can be hidden
  behind a link. Requested by heschdy and peanutbother (#10) – thanks!
- **Hide genres on Discover** (Settings → General → Hide genres): books of these genres no longer show
  up in Popular, New releases and your own rows; search and genre rows are not affected. Suggested by
  hymner (#13) – thanks!
- The **book page shows the genre** (Audible's category path); every step opens the genre search.

## [0.10.1] – 2026-11-26

### Fixed
- **Wrong book for short titles:** a request for "The Knot" downloaded "Untying the Knot" by another
  author, because every word of a short title was in the release name. Titles of one or two words
  (articles not counted) now need the author in the release name as well; otherwise the release is
  still listed, but not picked automatically. Reported by hymner (#11) – thanks!
- Author and narrator lists only show books the person is really credited on (Audible's filter also
  returned "Dale Carnegie" for "Jim Dale"). By TheLord83 (#12).

### Added
- Setting *Release selection → Author must be in the release name* to apply the author check to every
  title. Off by default, because many releases (especially German usenet ones) leave the author out.
- Releases show "Author in name" / "Author not named" among the reasons.

## [0.10.0] – 2026-11-25

### Added
- **Author, narrator and series are links** on the book page (header and details table). Each opens a
  list of its own: all books of the author, all books read by the narrator, or all parts of a series
  in order. A book in two series links both. By TheLord83 (#9) – thanks!
- **Sort orders** for these lists (popular, newest, oldest, best rated, longest, title A–Z, and part
  number for a series), for the keyword search (relevance plus the same orders), for the requests list
  (newest, oldest, title, status) and for the releases of a book (match, largest, newest, most seeders,
  source).

## [0.9.0] – 2026-11-25

### Added
- **Manual requests** for books that are not, or no longer, in the Audible catalog (older readings such
  as Nigel Planer's Discworld, radio plays, CD editions): title, author, narrator, language, year,
  abridged. Spokarr searches the indexers with title (and title + narrator), scores the releases as usual
  and – if wanted – only picks releases that name the narrator. The book is imported with its own
  metadata and not matched against Audible, so the current edition does not overwrite the narrator.
  "Request manually" on the search results and the requests page. Suggested on Reddit – thanks!
- Manual requests are made in two steps: search first, then **pick a release** from the list (best
  matches on top, with score and reasons). Nothing is downloaded before that. Without auto-approve the
  pick waits for approval, and the admin sees which release was chosen.
- Type "radio play" for manual requests: radio plays are preferred instead of penalised.

### Fixed
- An author reading their own book counted as narrator match for every release (the author's name is in
  all of them); now only with an explicit "read by" / "gelesen von".
- Open dialogs stayed on screen after navigating with the back button.

## [0.8.0] – 2026-11-25

### Added
- **Invite links** (Users → Invite): the person opens the link, picks a username and password, and
  Spokarr creates the account in Audiobookshelf and in Spokarr with the default permissions, then signs
  them in. Valid for 1, 7 or 30 days, once, 5×, 10× or unlimited; list with use count, copy and delete.
- **Update notice**: admins see "Update available" at the bottom left, linking to the release notes; the
  version number links to its release. Checks the GitHub API twice a day, can be switched off
  (Settings → General, or `UPDATE_CHECK=false`).
- **Reverse proxy support**: `TRUST_PROXY` (default `auto`: trust `X-Forwarded-*` from private addresses).
  Behind HTTPS the session cookie is marked `Secure`; sign-in limits count per visitor. README section with
  Nginx Proxy Manager and Caddy examples.
- About page: author, AI disclosure, releases, icon credits.

### Changed
- Language switch EN | DE instead of a dropdown, also on the sign-in page.
- Settings are more compact: service logos, switched-off services collapse to one line, fields side by
  side where it fits.

### Fixed
- Hidden checkboxes of disabled switches showed up at the right edge of the window (user dialog).
- `X-Forwarded-For` was trusted from anyone, so the sign-in limit could be bypassed by sending the header.

## [0.7.0] – 2026-11-25

### Added
- **Transmission** as a torrent client (RPC; tested with Transmission 4.1.4). Progress, ETA, paused and
  queued states, local errors, label and download folder, path mapping, removal on retry; torrents keep
  seeding and are hardlinked into the library. Spokarr resolves indexer links itself, so redirects to
  magnet links (common with Prowlarr) work. If qBittorrent and Transmission are both enabled,
  qBittorrent is used.

## [0.6.0] – 2026-11-25

### Added
- **Genres**: genre rows on Discover (setting *Genres* or `DISCOVER_GENRES`, picked from all Audible
  categories of the store), genre search with sorting (popular, current bestsellers, newest, best
  rated, oldest, longest) and a setting for the number of books per row. The category tree is only
  loaded when genres are used and cached for 24 h. Thanks @TheLord83 (#6, #3)
- **Row pages**: a Discover row heading opens the row as a page of its own with up to 150 titles.
  Thanks @TheLord83 (#8)

### Fixed
- Cache entries that are still being computed are shared, so two simultaneous requests no longer do
  the same work twice.

## [0.5.2] – 2026-11-25

### Fixed
- A different book with the same title was shown as already in the library (e.g. *Erlösung* by
  Dalzelle vs. Hamilton). The title fallback now also requires the author and only applies to library
  items without ASIN; the author is taken from the folder name if ABS has none. Thanks @TheLord83 (#5, #2)
- Audible answered `503` for minutes after a burst of catalog requests. At most three requests run at
  once now, with retries and backoff on `429`/`502`/`503`. Thanks @TheLord83 (#7)

## [0.5.1] – 2026-11-24

### Fixed
- Import failed with `EXDEV` when downloads and library are on different mounts (e.g. two NFS exports).
  Spokarr now copies and removes the source; a source that cannot be removed (e.g. `.fuse_hidden` files
  on Unraid/NFS) only logs a warning. Thanks @TheLord83 (#4)

## [0.5.0] – 2026-11-24

### Added
- **NZBGet** as a usenet download client (JSON-RPC; tested with NZBGet 26.3). Progress, ETA, paused and
  post-processing states, failed downloads (incl. damaged/password-protected), removal on retry, path
  mapping. If SABnzbd and NZBGet are both enabled, SABnzbd is used.

## [0.4.2] – 2026-11-24

### Added
- `PUID`/`PGID` like linuxserver.io images (default 1000/1000). The container starts as root only to
  hand the data folder to that user, then drops root.
- Unraid template (`unraid/spokarr.xml`).

### Fixed
- A data folder created by Docker (owned by root) could not be written, so settings were not saved.

## [0.4.1] – 2026-11-24

### Added
- Better chapters for releases split into many files (e.g. one file per CD track): consecutive files
  with the same title tag become one chapter. Without usable tags, Audible chapters are used – but only
  if the runtime matches within 1 %, so chapter marks never drift.

## [0.4.0] – 2026-11-24

### Added
- Notifications via Discord webhook and ntfy: new request, approved, available, declined, problem,
  stalled – selectable per channel, English or German, with cover, narrator, requester and link.
- Stalled download detection (no progress for a configurable number of hours). “Search again”
  replaces a stalled download only when another release was found and removes the old one from the
  download client.
- Settings: notifications tab, Spokarr address for links, stall time.

### Fixed
- SABnzbd behind a URL base (e.g. `http://server/sabnzbd`) was not reachable.

## [0.3.0] – 2026-11-24

### Added
- Prowlarr as indexer source (one search across all Prowlarr indexers, usenet and torrent).
- qBittorrent as download client (4.1+, tested with 5.3). Torrents keep seeding; files are hardlinked
  (or copied) into the library.
- Path mapping per download client.
- Release list shows type and seeders.

### Changed
- Releases without a matching download client and torrents without seeders are never picked
  automatically.
- Dramatizations, radio dramas and radio adaptations are recognised.

## [0.2.1] – 2026-11-24

### Added
- Multi-arch Docker images (amd64, arm64) on `ghcr.io/blugdeg/spokarr`.
- Automatic checks for pull requests.

## [0.2.0] – 2026-11-24

### Added
- Sign-in with Audiobookshelf accounts; first administrator becomes owner, Spokarr creates its own
  Audiobookshelf API key.
- Users with roles and permissions, import from Audiobookshelf.
- Request approval workflow; imported books are tagged “Requested by <name>”.
- Settings pages with connection tests.

## [0.1.0] – 2026-11-24

### Added
- First public version: Audible catalog, Newznab search with release scoring, SABnzbd, import into
  Audiobookshelf, English and German interface.

[0.5.1]: https://github.com/BlugDeg/Spokarr/releases/tag/v0.5.1
[0.5.0]: https://github.com/BlugDeg/Spokarr/releases/tag/v0.5.0
[0.4.2]: https://github.com/BlugDeg/Spokarr/releases/tag/v0.4.2
[0.4.1]: https://github.com/BlugDeg/Spokarr/releases/tag/v0.4.1
[0.4.0]: https://github.com/BlugDeg/Spokarr/releases/tag/v0.4.0
[0.3.0]: https://github.com/BlugDeg/Spokarr/releases/tag/v0.3.0
[0.2.1]: https://github.com/BlugDeg/Spokarr/releases/tag/v0.2.1
[0.2.0]: https://github.com/BlugDeg/Spokarr/releases/tag/v0.2.0
[0.1.0]: https://github.com/BlugDeg/Spokarr/commits/main
