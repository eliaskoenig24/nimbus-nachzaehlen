# Nimbus nachzählen

[Nimbus](https://nimbus.vote) ist ein Prototyp einer neutralen Abstimmungsplattform: jeder
verifizierte Mensch eine anonyme Stimme pro Frage, jede Stimme öffentlich nachzählbar.

Dieses Repository enthält **nur, was man zum Nachzählen braucht**: das Auszählungsskript, die
Spezifikation (`ocv-spec.md`) und die täglich gesicherten Anker und Prüfprotokolle. Der übrige Code
der Plattform wird nach dem ersten Test veröffentlicht.

## Selbst nachzählen

Du brauchst [Node.js](https://nodejs.org) ab Version 24.

```bash
git clone <dieses Repository>
cd <Ordner>
npm install
node count.ts https://nimbus.vote/api/questions/<fragen-id>/ledger
```

Das Skript prüft die Frage, die Hash-Kette und **jeden einzelnen** anonymen Nachweis und zählt pro
Stimmkennung nur die letzte Stimme. Ergebnis `alles geprüft und in Ordnung` und Exit-Code 0 heißt:
Das Protokoll ist in sich stimmig und so gezählt, wie die Plattform es zeigen sollte.

### Gegen einen früheren Anker prüfen

```bash
node count.ts protokolle/<fragen-id>.json --anchor anker/<datum>.json
```

Ein Anker hält für jede Frage fest, wie viele Einträge es an diesem Tag gab und welcher Prüfwert
zuletzt stand. Fehlt später ein Eintrag oder wurde einer geändert, meldet das Skript einen Fehler.

## Täglicher Anker

Eine GitHub Action (`.github/workflows/anker.yml`) läuft jeden Tag:

1. lädt den aktuellen Anker von `https://nimbus.vote/api/anchor` nach `anker/<datum>.json`,
2. lädt jedes Prüfprotokoll Stapel für Stapel (je 256 Einträge) nach `stapel/<fragen-id>/<nummer>.json` und setzt es
   in `protokolle/<fragen-id>.json` zusammen. Ein voller Stapel wird nie ein zweites Mal geladen; hat er sich seit dem
   Speichern verändert, schlägt der Lauf sofort fehl,
3. zählt jedes Protokoll gegen den letzten früheren Anker nach,
4. lädt den von Nimbus unterschriebenen Stand jeder Frage nach `staende/<fragen-id>/<größe>.txt` und prüft, dass er
   und **jeder früher gespeicherte Stand** zum heutigen Protokoll passt (nur mit Datei `schluessel.txt`, dem
   öffentlichen Prüfschlüssel von Nimbus),
5. holt für jeden Anker einen Zeitstempel (nächster Abschnitt),
6. speichert alles als Commit, auch die Mitgliederprotokolle (`mitglieder/`).

Unterschriebene Stände kann Nimbus nicht abstreiten. Wer irgendwann einen Stand gespeichert hat, der nicht zum
heutigen Protokoll passt, hält einen Beweis in der Hand, dass Nimbus verschiedenen Menschen verschiedene Protokolle
gezeigt hat.

Schlägt Schritt 3 fehl, wird der Lauf rot. Die Commit-Geschichte ist der öffentliche Beleg.

## Zeitstempel in Bitcoin

Neben jedem Anker liegt eine Beweisdatei `anker/<datum>.json.ots` ([OpenTimestamps](https://opentimestamps.org), offenes
Verfahren). Sie belegt, dass genau dieser Anker **spätestens** zu einem bestimmten Zeitpunkt existierte. Dafür musst du weder
Nimbus noch GitHub vertrauen. Übertragen wird nur ein Hashwert. Die Bestätigung aus Bitcoin dauert meist einige Stunden, der
nächste tägliche Lauf trägt sie nach.

Schnell prüfen, ob alle Anker zu ihren Beweisen passen (ohne Netz, vergleicht nur die Hashwerte):

```bash
node zeitstempel.ts --pruefen
```

Einen Beweis bis in den Bitcoin-Block prüfen (Python 3 nötig):

```bash
python3 -m venv ots && ots/bin/pip install --require-hashes -r requirements.txt
ots/bin/ots --no-bitcoin verify anker/<datum>.json.ots
```

Das Programm nennt Blocknummer und Merkle-Wurzel; vergleiche sie mit einem Block-Explorer deiner Wahl. Ganz ohne Vertrauen in
andere geht es mit einem eigenen Bitcoin-Knoten, dann ohne `--no-bitcoin`.

Die Zeitstempel gibt es erst seit Ende Dezember 2026. Ältere Anker wurden nachträglich gestempelt: Ihr Beweis zeigt nur, dass
es sie zu diesem späteren Zeitpunkt gab.

## Grenzen (ehrlich)

- Ein Zeitstempel beweist nur, **wann** ein Anker spätestens existierte. Er beweist nicht, dass die Stimmen echt sind, und nicht,
  dass Nimbus nicht zusätzlich einen zweiten, anderen Anker gestempelt hat.

- Gezählt wird weiter das ganze Protokoll in einem Durchgang. Bei sehr vielen Stimmen (viele Millionen) braucht das
  viel Arbeitsspeicher und Zeit; das Laden ist durch die Stapel schon klein, das Zählen noch nicht.

- Der Betreiber von Nimbus ist auch Besitzer dieses Repositorys und könnte die Geschichte hier
  umschreiben (Force-Push). Schutz bietet, dass **andere** das Repository klonen oder forken: Ihre
  Kopien kann niemand nachträglich ändern. Wer mitprüfen will, forkt es und lässt die Action selbst
  laufen.
- Das Nachzählen zeigt, dass alle gezählten Stimmen von registrierten Mitgliedern stammen und keine
  doppelt zählt. Ob jedes Mitglied ein echter, einmaliger Mensch ist, beruht auf der Registrierung
  mit Ausweis-Chip; das kann dieses Repository nicht prüfen.
- Ergebnisse von Nimbus sind **nicht repräsentativ**.
