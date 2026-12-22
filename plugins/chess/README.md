# Schach für Learn Harness

Unter **Einstellungen → Core plugins → Schach** aktivieren. In der Seitenleiste **Schach** öffnen. Beim Kennenlernen etwas über das eigene Spiel schreiben oder diktieren. Für den Unterricht ein Modell mit Werkzeugaufrufen in Learn Harness konfigurieren. Über das Zahnrad lassen sich Unterricht und Nachbereitung getrennt wählen. Standardmäßig folgen sie dem Hauptmodell und dem günstigen Modell (falls eingerichtet). Für Diktat gelten die Mikrofon- und Spracheinstellungen der App.

Im Unterricht eine Figur ziehen oder zwei Felder anklicken. Den Vorschlag ändern, mit einer Begründung abschicken oder eine Zwischenfrage stellen. Rechtsklick markiert ein Feld rot, Rechtsziehen zeichnet einen orangefarbenen Pfeil. Umschalt wählt Grün, Option (Alt) Blau und ⌘ oder Strg rote Pfeile bzw. orangefarbene Felder. Zum Entfernen die Geste wiederholen oder im Zugmodus direkt auf einen eigenen Pfeil oder ein markiertes Feld klicken. Ein Doppelklick auf ein leeres Feld im Zugmodus löscht alle eigenen Markierungen. Das geht auch mit dem Radierer. Beim Ziehen, bei einer Rückfrage und während des Abschickens bleiben sie sichtbar. Der Lehrer erhält deine Zeichnungen mit der Nachricht. Eine neue Aufgabe oder ein abgeschlossener Zug räumt das Brett auf. Alternativ die Werkzeuge über dem Brett verwenden. Lehrerhinweise sind violett. Varianten mit den Pfeiltasten durchgehen, mit Escape zum Entwurf zurückkehren. **Abschließen** wertet die Einheit aus und speichert die nächste Empfehlung. Die Rückkehr zur Startseite lässt die Einheit offen. Über den Verlauf bleiben alte Einheiten lesbar.

Eine neue Aufgabe enthält keine vorab erklärte Lösung. Für einen Denkanstoß die Glühbirne wählen. Konkrete Zugfolgen kannst du jederzeit im Gespräch anfordern. **Variante ansehen** erscheint, wenn der Lehrer eine Zugfolge zur Erklärung mitliefert. Bei einer Theorieerklärung oder nach deiner Antwort kann er selbst eine anbieten. In einer laufenden Aufgabe bleiben Entwurf und Begründung erhalten.

Die Sekundenangabe neben dem Schachlehrer öffnet Details zur Antwortzeit. Sie umfasst die Verarbeitung im Schach-Backend bis zur geprüften Antwort. Der Modellauftrag enthält auch CLI-Start, Werkzeugaufrufe und die abschließende Prüfung. Die Wahl von Modell und Denkstufe bleibt dir überlassen.

In Partien zählen Züge sofort. Stockfish spielt mit der vorab gewählten Stärke. In Trainingspartien kann der Lehrer bei Lerngelegenheiten eine Antwort auswählen und das Spiel anhalten. Nach der Partie die gemeinsame Analyse starten. Auch einzelne Standardpartien bis 800 Halbzüge sind per PGN oder öffentlichem HTTPS-Link importierbar. Der Linkabruf hängt von der Verfügbarkeit der Anbieter ab. Chess.com nutzt ggf. die öffentliche Monatsdatei. Nur die ausgewählte Partie wird übernommen.

## Daten und Grenzen

Die App speichert Lernstand, Entwürfe der Stunden, Züge und Unterricht lokal im aktiven Profil unter core-plugin-data/chess/schach-v1.json. Die Modellaufträge werden über Learn Harness im Profil protokolliert. Das gewählte Modell erhält relevanten Sitzungsverlauf, Brettstellungen und Lernprofil. Unterricht, Trainingsinterventionen und Nachbereitung können Kosten verursachen. Die Startseite und die freie Partie ohne Rückfragen kommen ohne Modellaufrufe aus. Regelprüfung und Stockfish laufen lokal. Begrenzte Suchtiefe, Positionsprüfung und legale Varianten garantieren weder historische Erreichbarkeit noch didaktisch korrekte Erklärungen.

## Entwicklung

Im Projektstamm mit npm run plugins:setup vorbereiten, mit npm run plugins:build-core bauen. Im Plugin mit npm test die lokalen Regel-, Engine-, Modell- und Ablaufprüfungen starten. Der Integrationstest npm run test:browser verwendet einen isolierten Datenordner und benötigt einen Produktionsbuild der App und CHROME_PATH.

### Antwortzeiten und Qualität vergleichen

Im Projektstamm nach dem Build mit einer angemeldeten CLI ausführen. Der folgende Aufruf verbraucht je nach Anbieter Kontingent oder Geld.

```sh
node --import tsx plugins/chess/tests/benchmark.mjs --live antigravity:gemini-4-neon:medium antigravity:gemini-4-carbon:low
```

Der Test nutzt ein temporäres Profil und sechs synthetische Fälle. Mit `CHESS_CASES=create,ideas` lässt sich die Auswahl eingrenzen. Die JSONL-Ausgabe protokolliert je Fall Dauer bis zum fertigen Backend-Ergebnis in ms (10 ms Abfrageintervall), Zeit vor dem Modellauftrag, Annahme der geprüften Antwort, Aufrufe, Länge von Auftrag und Anweisungen in Zeichen sowie die Antwort. CLI-Anmeldung und ein erster Katalogabruf liegen außerhalb der einzelnen Messungen. Für eine Wiederholung den Befehl neu starten. Fehler getrennt von erfolgreichen Antwortzeiten auswerten.

Die automatischen Prüfungen decken nur einen Teil der Unterrichtsqualität ab. Bei `pin` muss der Lehrer die richtige Zugidee von der falschen Begründung trennen. Bei `hint` ist genau eine hilfreiche Frage ohne Zielfeld gefragt. Bei `mate` soll er das Matt aus dem offenen Entwurf samt Diagonale erklären und als Variante anbieten. Bei `guard` soll er vor der Antwort die Gefahr erkennen lassen. Bei `create` ist eine echte Springergabel gegen König und Turm ohne Lösungshinweis gefragt. Bei `ideas` soll er Lb5 und Lc4 vergleichen, den Bauern auf d7 als zweiten Blocker erkennen und eine übertragbare Suchfrage stellen.

## Lizenzen

Plugin-Code unter AGPL-3.0-only wie Learn Harness. Beigefügte Lizenztexte stehen in LICENSE und NOTICE.txt.

- Stockfish 19 Lite single-threaded, © Stockfish developers und Stockfish.js contributors, GPL-3.0. Unveränderte JS- und WASM-Dateien aus stockfish@19.0.2 (JS-Dateiendung in .cjs geändert). Quellcode und Buildanleitung unter https://github.com/nmrugg/stockfish.js/tree/v19.0.2 und https://github.com/official-stockfish/Stockfish.
- Figuren von Cburnett via Wikimedia Commons und chessboard-element, Farben angepasst, weiter unter CC BY-SA 3.0. https://commons.wikimedia.org/wiki/Category:SVG_chess_pieces und https://creativecommons.org/licenses/by-sa/3.0/
- chess.js (BSD-2-Clause), Preact (MIT), Lucide (ISC, MIT), DM Sans und JetBrains Mono (OFL-1.1).


## Lokaler Mac-Build

Nach Installation der Projekt- und Plugin-Abhängigkeiten erzeugt `bash plugins/chess/scripts/local-dmg.sh` aus dem Projektstamm ein lokales DMG für Apple Silicon unter `dist/local-schach/`. Das Skript benötigt Xcode. Es nutzt Ad-hoc-Signaturen und schaltet den öffentlichen Updatekanal in diesem Paket ab. Für das Laden des eingebetteten Electron-Frameworks wird die Team-ID-Prüfung für Bibliotheken nur im lokalen Build ausgenommen. Es erfolgt keine Apple-Notarisierung und kein Upload.

Auf dem Ziel-Mac Learn Harness beenden und die App aus dem DMG nach Programme ziehen. Die App verwendet den regulären Learn-Harness-Profilordner. Der Installer enthält keine Anmeldedaten oder Lernprofile. Falls macOS das Öffnen des lokal signierten Builds blockiert, nach dem ersten Startversuch unter **Systemeinstellungen → Datenschutz & Sicherheit** die Freigabe für diese App prüfen.
