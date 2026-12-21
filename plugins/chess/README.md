# Schach für Learn Harness

Unter **Einstellungen → Core plugins → Schach** aktivieren. In der Seitenleiste **Schach** öffnen. Beim Kennenlernen etwas über das eigene Spiel schreiben oder diktieren. Für den Unterricht ein Modell mit Werkzeugaufrufen in Learn Harness konfigurieren. Über das Zahnrad lassen sich Unterricht und Nachbereitung getrennt wählen. Standardmäßig folgen sie dem Hauptmodell und dem günstigen Modell (falls eingerichtet). Für Diktat gelten die Mikrofon- und Spracheinstellungen der App.

Im Unterricht eine Figur ziehen oder zwei Felder anklicken. Den Vorschlag ändern, mit einer Begründung abschicken oder eine Zwischenfrage stellen. Mit Rechtsklick Felder einkreisen, mit gedrückter rechter Taste Pfeile ziehen. Alternativ die Werkzeuge über dem Brett verwenden. Varianten mit den Pfeiltasten durchgehen, mit Escape zum Entwurf zurückkehren. **Abschließen** wertet die Einheit aus und speichert die nächste Empfehlung. Die Rückkehr zur Startseite lässt die Einheit offen. Über den Verlauf bleiben alte Einheiten lesbar.

In Partien zählen Züge sofort. Stockfish spielt mit der vorab gewählten Stärke. In Trainingspartien kann der Lehrer bei Lerngelegenheiten eine Antwort auswählen und das Spiel anhalten. Nach der Partie die gemeinsame Analyse starten. Auch einzelne Standardpartien bis 800 Halbzüge sind per PGN oder öffentlichem HTTPS-Link importierbar. Der Linkabruf hängt von der Verfügbarkeit der Anbieter ab. Chess.com nutzt ggf. die öffentliche Monatsdatei. Nur die ausgewählte Partie wird übernommen.

## Daten und Grenzen

Die App speichert Lernstand, Entwürfe der Stunden, Züge und Unterricht lokal im aktiven Profil unter core-plugin-data/chess/schach-v1.json. Die Modellaufträge werden über Learn Harness im Profil protokolliert. Das gewählte Modell erhält relevanten Sitzungsverlauf, Brettstellungen und Lernprofil. Unterricht, Trainingsinterventionen und Nachbereitung können Kosten verursachen. Die Startseite und die freie Partie ohne Rückfragen kommen ohne Modellaufrufe aus. Regelprüfung und Stockfish laufen lokal. Begrenzte Suchtiefe, Positionsprüfung und legale Varianten garantieren weder historische Erreichbarkeit noch didaktisch korrekte Erklärungen.

## Entwicklung

Im Projektstamm mit npm run plugins:setup vorbereiten, mit npm run plugins:build-core bauen. Im Plugin mit npm test die lokalen Regel-, Engine-, Modell- und Ablaufprüfungen starten. Der Integrationstest npm run test:browser verwendet einen isolierten Datenordner und benötigt einen Produktionsbuild der App und CHROME_PATH.

## Lizenzen

Plugin-Code unter AGPL-3.0-only wie Learn Harness. Beigefügte Lizenztexte stehen in LICENSE und NOTICE.txt.

- Stockfish 19 Lite single-threaded, © Stockfish developers und Stockfish.js contributors, GPL-3.0. Unveränderte JS- und WASM-Dateien aus stockfish@19.0.2 (JS-Dateiendung in .cjs geändert). Quellcode und Buildanleitung unter https://github.com/nmrugg/stockfish.js/tree/v19.0.2 und https://github.com/official-stockfish/Stockfish.
- Figuren von Cburnett via Wikimedia Commons und chessboard-element, Farben angepasst, weiter unter CC BY-SA 3.0. https://commons.wikimedia.org/wiki/Category:SVG_chess_pieces und https://creativecommons.org/licenses/by-sa/3.0/
- chess.js (BSD-2-Clause), Preact (MIT), Lucide (ISC, MIT), DM Sans und JetBrains Mono (OFL-1.1).


## Lokaler Mac-Build

Nach Installation der Projekt- und Plugin-Abhängigkeiten erzeugt `bash plugins/chess/scripts/local-dmg.sh` aus dem Projektstamm ein lokales DMG für Apple Silicon unter `dist/local-schach/`. Das Skript benötigt Xcode. Es nutzt Ad-hoc-Signaturen und schaltet den öffentlichen Updatekanal in diesem Paket ab. Für das Laden des eingebetteten Electron-Frameworks wird die Team-ID-Prüfung für Bibliotheken nur im lokalen Build ausgenommen. Es erfolgt keine Apple-Notarisierung und kein Upload.

Auf dem Ziel-Mac Learn Harness beenden und die App aus dem DMG nach Programme ziehen. Die App verwendet den regulären Learn-Harness-Profilordner. Der Installer enthält keine Anmeldedaten oder Lernprofile. Falls macOS das Öffnen des lokal signierten Builds blockiert, nach dem ersten Startversuch unter **Systemeinstellungen → Datenschutz & Sicherheit** die Freigabe für diese App prüfen.
