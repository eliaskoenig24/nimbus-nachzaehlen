# OCV v0.1 – Spezifikation der verifizierten Stimme

Stand: 17.11.2026 · Entwurf

## 1. Garantien
OCV garantiert:
1. **Einmaligkeit:** pro Person (erkannt an Name und Geburtsdatum aus dem Chip) und Frage höchstens
   eine gezählte Stimme; pro Dokument ohnehin.
2. **Echtheit:** jede verifizierte Stimme geht auf ein staatlich signiertes Chip-Dokument zurück.
3. **Anonymität:** niemand (auch nicht der Betreiber) kann eine Stimme einer Person zuordnen.
4. **Unverknüpfbarkeit:** Stimmen derselben Person zu verschiedenen Fragen sind nicht verbindbar.
5. **Nachzählbarkeit:** jeder kann alle verifizierten Stimmen prüfen und das Ergebnis nachrechnen.

OCV garantiert NICHT: dass die Person am Handy der Inhaber ist (geprüft wird es per Gesichtsabgleich
auf dem Handy, aber nur so zuverlässig, wie dieser Täuschungen erkennt); dass Doppelstaatler nur eine
Stimme haben; dass Personen mit unterschiedlichen Namen in verschiedenen Dokumenten als eine Person
erkannt werden; dass zwei Menschen mit gleichem Namen und Geburtsdatum beide teilnehmen können (der
zweite wird abgelehnt); dass der Server Name und Geburtsdatum nicht speichert (er sieht sie kurz;
das ist eine Zusage, keine technische Garantie); dass ein Staat keine falschen Dokumente ausstellt; Schutz vor Druck;
Repräsentativität. Diese Grenzen werden öffentlich genannt.

## 2. Begriffe
| Begriff | Bedeutung |
| --- | --- |
| Dokument | Reisepass/Ausweis mit NFC-Chip, vom Staat signiert |
| Dokument-Nachweis | ZK-Nachweis vom Handy: „echtes Dokument, Staatsangehörigkeit X“ |
| Registrierungs-ID | für dasselbe Dokument + Domain + Scope immer gleich (ZKPassport: `uniqueIdentifier`) |
| Abstimmungs-Identität | Semaphore-Identität, geheimer Schlüssel nur auf dem Gerät |
| Commitment | öffentlicher Fingerabdruck der Abstimmungs-Identität |
| Landesgruppe | Semaphore-Gruppe je Staatsangehörigkeit (oder Sammelgruppe) |
| Stimmkennung | Semaphore-Nullifier mit Scope = Fragen-ID |
| Prüfprotokoll | öffentliche, append-only Liste aller verifizierten Stimmen |

## 3. Einmalige Verifizierung
0. Verifizieren und Abstimmen auf dem Handy (E12; Lenkung, keine Sperre).
1. Webseite erzeugt über das ZKPassport-SDK eine Anfrage mit Scope `registrierung` und öffnet damit
   das offizielle ZKPassport-Fenster (`verify.zkpassport.id`, E12);
   angefordert werden: Staatsangehörigkeit, Mindestalter (16, offen), Vorname, Nachname,
   Geburtsdatum, Ablaufdatum. Nur gültige Dokumente werden angenommen.
2. Fenster → ZKPassport-App → Chip lesen → Gesichtsabgleich mit dem Chipfoto (streng, mit
   Lebenderkennung, nur auf dem Handy) → Nachweis lokal erzeugen.
3. Server prüft den Nachweis selbst und erhält Registrierungs-ID (pro Dokument) + Staatsangehörigkeit.
   Aus Name (MRZ-Form, auf 30 Zeichen gekürzt) und Geburtsdatum bildet er mit einem geheimen
   Schlüssel den **Personenschlüssel** (HMAC-SHA256) und verwirft Name und Geburtsdatum.
4. Browser erzeugt Semaphore-Identität und sendet nur das Commitment.
5. Registrierungs-ID und Personenschlüssel neu → Commitment in die Landesgruppe eintragen.
6. Registrierungs-ID bekannt → **Gerätewechsel** (nicht neues Konto):
   altes Commitment entfernen, neues eintragen. Das neue darf nur bei Fragen abstimmen,
   die **nach** dem Wechsel eröffnet wurden. Wechsel werden öffentlich gezählt.
   Höchstens ein Wechsel in 7 Tagen (E11); erneutes Verifizieren mit demselben Gerät ist frei.
7. Registrierungs-ID neu, Personenschlüssel bekannt (zweites Dokument derselben Person):
   - altes Dokument abgelaufen (ab Folgemonat) → neues Dokument übernimmt die Registrierung;
   - sonst → abgelehnt; Ablehnungen werden öffentlich gezählt.

Kleine Länder: Landesgruppen unter der Mindestgröße (Vorschlag 100) gehen in eine Sammelgruppe
„weitere Länder“; die Staatsangehörigkeit erscheint dann nicht im Stimmnachweis.

## 4. Stimmabgabe
1. Jede Frage hat eine ID und je Gruppe eine veröffentlichte, nur wachsende Liste zugelassener
   Mitglieder: alle Mitglieder bei Eröffnung, danach jede Person, die sich während der Laufzeit
   **zum ersten Mal** registriert (Späteinsteiger, E20). Zu jeder Listengröße gehört eine Wurzel.
   Ein Gerätewechsel fügt das neue Gerät nicht hinzu; nach einer Löschung rückt dieselbe Person bei
   den damals laufenden Fragen nicht nach.
2. Gerät erzeugt Semaphore-Nachweis: Gruppe = alle zugelassenen Mitglieder seiner Gruppe (neueste Wurzel),
   Scope = Fragen-ID, Nachricht = Antwort. Seit E54 lädt das Gerät dafür nicht mehr alle Mitglieder,
   sondern nur die Wurzeln aller Blöcke und seinen eigenen Block (§6.1). Die Beweistiefe richtet sich nach
   der Größe: mindestens 16, höchstens 32.
3. Server prüft Nachweis, Wurzel, Scope, Antwort (mit denselben Regeln wie das Auszählungsskript);
   schreibt Eintrag ins Prüfprotokoll; Quittung = Position + Prüfwert.
4. **Neu abstimmen:** gleiche Stimmkennung wird erneut protokolliert, gezählt wird nur die letzte.
5. Unverifizierte Stimmen: getrennt (zufällige Cookie-ID), nie im Prüfprotokoll, nur als eigene Zahl.
   (Im Prototyp nicht gebaut, E8.)

## 5. Prüfprotokoll und Auszählung
Eintrag: laufende Nr. (je Frage), Fragen-ID, Gruppen-ID, Wurzel, Stimmkennung, Antwort, Nachweis,
Hash des vorherigen Eintrags. Keine Uhrzeit, auch nicht gerundet (E8). Eine Hash-Kette je Frage;
erster Eintrag verweist auf `sha256("ocv-ledger-v1|genesis|<Fragen-ID>")`.
Scope einer Frage: `sha256("ocv-ledger-v1|scope|<Fragen-ID>")` als Zahl, modulo Feldgröße.

Regeln: nur anhängen; täglicher letzter Hash wird extern veröffentlicht; Stimmen gegen
nicht veröffentlichte Wurzeln sind ungültig; nach Fragenende Protokoll als Datei.

Dateiformat: `ocv-ledger-v2` für Fragen mit der ganzen Liste in `question.eligible` (vor E54),
`ocv-ledger-v3` für Fragen mit Baum in Blöcken: `question.trees` (je Gruppe `prefixSize`, `size`) und daneben
`trees` mit allen Mitgliedern (`leaves`) und jeder gültigen Wurzel (`roots`: je `size` und `root`, die erste bei
`prefixSize`, danach eine je Nachzügler). Die Einträge und ihre Hashes sind in beiden Formaten gleich.

Auszählung (quelloffenes Skript): Wurzeln aus den Mitgliedern nachrechnen → Hash-Kette prüfen → jeden Nachweis prüfen → je Stimmkennung
nur den letzten Eintrag → zählen gesamt und je Gruppe → Gruppen unter Mindestzahl nicht einzeln
ausweisen → mit veröffentlichtem Ergebnis vergleichen.

Stapel (T5): `GET …/ledger/bundles` (Übersicht: Größe, letzter Prüfwert, Wurzel, Wurzel je Stapel) und
`GET …/ledger/bundles/<n>` (256 Einträge, voll unveränderlich). `GET …/ledger?eintraege=nein` liefert Frage,
Mitglieder und Wurzeln ohne Einträge. Wer nachzählt, lädt nur neue Stapel und prüft gespeicherte gegen die Übersicht.

### 5.1 Unterschriebener Stand (Checkpoint, T4)
`GET /api/questions/<id>/ledger/checkpoint` liefert den aktuellen Stand im offenen Format C2SP `tlog-checkpoint`
als „signed note“ (wie Certificate-Transparency-Logs): Zeile 1 `nimbus.vote/frage/<id>`, Zeile 2 Anzahl der Einträge,
Zeile 3 Merkle-Wurzel (RFC 6962, wie die Stapel, base64), Leerzeile, dann `— nimbus.vote <base64(Schlüssel-ID ‖
Ed25519-Unterschrift)>`. Der öffentliche Prüfschlüssel (`nimbus.vote+<id>+<base64>`) liegt im Nachzähl-Repo
(`schluessel.txt`). Zwei Stände, die nicht in dasselbe Protokoll passen, beweisen ein gespaltenes Protokoll.

## 6. Datenmodell
| Tabelle | Felder | Öffentlich |
| --- | --- | --- |
| registrations | registration_id, commitment, group_id, rotated_at | nein (getrennt, verschlüsselt) |
| groups | group_id, members (commitments), root | ja |
| questions | question_id, text, options, opens_at, closes_at, eligible (nur vor E54: je Gruppe leaves, sizes, roots) | ja |
| tree_nodes | je Gruppe alle Knoten des Baums (Ebene 0 bis 32) | ja (nachrechenbar aus groups) |
| question_trees, question_late_members, question_roots, question_nodes, question_frozen_nodes | je Frage und Gruppe: Größe bei Eröffnung und jetzt, Spitzen, Nachzügler, gültige Wurzeln, Knoten der Frage auf Ebene 8 und 16, Werte bei Eröffnung von später geänderten Knoten | ja |
| ledger | siehe §5 | ja |
| unverified_votes | question_id, option, cookie_id, hour_bucket | nur als Summe |

Nie gespeichert: Name, Geburtsdatum, Dokumentnummer, Foto, IP zu Stimmen, genaue Zeiten, Geräte-IDs.

### 4.6 Stimmen über ein Relais (Oblivious HTTP, optional)
Eine Plattform darf Stimmen nach RFC 9458 annehmen (Suite X25519, HKDF-SHA256, AES-128-GCM). Durch die Annahmestelle dürfen
nur die Stimme selbst und die Abfragen gehen, die das Gerät direkt danach macht, sonst verrät deren Zeitpunkt die IP-Adresse.
Der öffentliche Schlüssel gehört in den veröffentlichten Code, nicht in eine Abfrage, damit jedes Gerät denselben bekommt.
Relais und Plattform müssen von verschiedenen Betreibern stammen.

### 5.1 Merkle-Baum und Stapel (Startplan A1)
Zusätzlich zur Kette ein Merkle-Baum nach RFC 6962 über die `entryHash`-Werte in Reihenfolge: Blatt
`sha256(0x00 ‖ entryHash)`, Knoten `sha256(0x01 ‖ links ‖ rechts)`, Teilung an der größten Zweierpotenz unter n, leerer Baum
`sha256("")`. Das Protokoll wird in Stapeln zu 256 Einträgen ausgeliefert (`/api/questions/<id>/ledger/bundles/<n>`, Stapel n
umfasst seq n·256+1 bis (n+1)·256). Die Übersicht (`…/bundles`, Format `ocv-bundles-v1`) enthält Größe, letzten Prüfwert, Wurzel
und die Wurzel jedes Stapels. Weil jeder volle Stapel ein Teilbaum ist, ergibt sich die Wurzel allein aus den Stapelwurzeln.
Der Anker `ocv-anchor-v2` hält je Frage zusätzlich `root` fest. Noch nicht: unterschriebener Stand (braucht einen Schlüssel),
Nachzählen Stapel für Stapel.

### 6.0 Mitgliederprotokoll (Startplan R2)
Je Gruppe eine Hash-Kette aller Änderungen: `join` (neuer Mensch), `rejoin` (bekannter Mensch, neues Gerät), `leave`
(Platz wird leer), `void` (Platz war schon vor dem Protokoll leer). Kein Name, keine Uhrzeit. Start
`sha256("ocv-members-v1|genesis|<Gruppe>")`, Eintrag `sha256("ocv-members-v1|entry|" + kanonisches JSON ohne entryHash)`.
Nachspielen ergibt die Mitgliederliste. Jede Frage speichert `memberSeq`, die Länge des Protokolls bei Eröffnung: Die ersten
`prefixSize` Mitglieder der Frage müssen genau dem Stand nach `memberSeq` Einträgen entsprechen, jeder Nachzügler muss ein
späterer `join` sein (nie `rejoin`). Der Anker (`ocv-anchor-v2`) hält Länge und letzten Prüfwert jedes Protokolls fest.
Grenze: Ob hinter einem `join` ein neuer Mensch steht, bestätigt erst ein unabhängiger Zeuge.

### 6.0.1 Aufnahmerunden (E56)
Neue Mitglieder kommen nur in vollen Runden zu 21 in eine laufende Frage: Die Wurzeln einer Frage liegen bei `prefixSize`
und danach nur bei `prefixSize + k·21`. Eine Wurzel dazwischen würde eine einzelne neue Person erkennbar machen; das
Nachzählen meldet sie („Aufnahmerunde kleiner als 21“). Wer noch wartet, steht nicht im Baum und kann noch nicht abstimmen.

### 6.1 Baum in Blöcken (E54)
Der Baum ist Semaphores LeanIMT (Poseidon, ein einzelner linker Knoten wandert unverändert nach oben). Daraus folgt:
ein vollständiger, ausgerichteter Teil von 2^l Mitgliedern hat immer denselben Knoten, egal was danach kommt.
- **Kachel** = 256 Mitglieder (Ebene 8), **Block** = 65.536 Mitglieder (Ebene 16).
- **Baum einer Frage** = die Mitglieder der Gruppe bei Eröffnung (Positionen 0 bis prefixSize − 1, mit ihrem
  Wert bei Eröffnung) und danach die Nachzügler. Ändert sich ein Mitglied der Gruppe später (Gerätewechsel,
  Löschung), werden zuerst seine Knoten auf Ebene 0, 8 und 16 mit dem alten Wert für jede früher eröffnete
  Frage festgehalten, auch für beendete.
- **Spitzen (frontier):** die höchstens 33 Knoten vollständiger Teile, aus denen die Wurzel folgt. Nach jedem
  Nachzügler etwa 32 Hashes, nie der ganze Baum.
- **Für Geräte:** `GET /api/questions/<id>/tree` (je Gruppe Größe, Wurzel, Wurzeln aller Blöcke, der letzte
  ggf. unvollständig) und `GET /api/questions/<id>/blocks/<gruppe>/<n>` (Mitglieder des Blocks und Wurzeln
  seiner Kacheln). Das Gerät rechnet seine Kachel, dann die Kachelwurzeln zur Blockwurzel, dann die
  Blockwurzeln zur Wurzel, und prüft jede Stufe gegen die nächste. Der Server erfährt nur, welcher Block
  geladen wurde (einer von bis zu 65.536 Mitgliedern), nie welches Mitglied. Ein vollständiger Block ändert
  sich nie mehr.
- **Grenze heute:** Die Prüfdatei liegt das ganze Protokoll mit allen Mitgliedern bei; bei sehr großen Fragen
  ersetzt das Protokoll in Stapeln (Schritt 2 in `docs/grundstock.md`) diese Datei.

## 7. Sicherheitsanforderungen
| Nr. | Anforderung | Ab |
| --- | --- | --- |
| S1 | Doppelte Registrierungs-ID → nie zweites Konto | Prototyp |
| S2 | Inhaber kann fremde Registrierung seines Dokuments per Neu-Verifizierung übernehmen; Wechsel öffentlich gezählt | Prototyp |
| S3 | Stimmen nur gegen für die Frage veröffentlichte Wurzeln; jede Wurzel aus den ersten n zugelassenen Mitgliedern nachrechenbar; Gerätewechsel und Löschen+Neu-Registrieren bringen keinen zweiten Platz in einer laufenden Frage; gilt unverändert für den Baum in Blöcken (§6.1) | Prototyp |
| S4 | Keine IPs/genauen Zeiten zu Stimmen in Logs | Prototyp |
| S5 | Auszählung + Server-Code quelloffen | Pilot |
| S6 | Auffälligkeiten je Land erkennen und markieren | Pilot |
| S7 | Active Authentication prüfen, wo möglich | Pilot |
| S8 | Optionaler lokaler Gesichtsabgleich mit Chipfoto | später |
| S9 | Externe Sicherheitsprüfung | Phase 2 |
| S10 | Challenge „Fälscht uns“ | Pilot |

Bekannte Grenze passbasierter Nachweise: Wer einen Pass einmal ausgelesen hat, kann ihn vor dem
Inhaber registrieren (→ S2).

## 8. Offene Entscheidungen
- Mindestalter 16 oder 18?
- Altersgruppen offenlegen (erst ab Pilot, grob)?
- Mindestgröße Landesgruppe (Vorschlag 100)?
- Wo wird der tägliche Hash veröffentlicht (Vorschlag: öffentliches Git-Repo)?
