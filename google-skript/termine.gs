/* Rheuma-Analyse: erst Termin wählen, dann bezahlen.
 *
 * Läuft als Google-Apps-Script-Web-App im Google-Konto service@rheumafrei.de
 * (Bereitstellen > Web-App: "Ausführen als: Ich", "Zugriff: Jeder").
 * Die Webseite und Digistore sprechen nicht direkt mit diesem Programm, sondern über
 * https://rheumafrei.de/api/termin (Datei api/termin.js). Google antwortet nämlich mit einer
 * Weiterleitung, und der Digistore-Benachrichtigung (IPN) folgt keiner.
 * Kopie dieses Quelltexts: Ordner rheumafrei.de/google-skript (wird nicht auf die Webseite geladen).
 *
 * Ablauf
 *  1. /analyse/termin fragt die freien Zeiten ab (aktion=frei).
 *  2. Der Kunde wählt eine Zeit, sagt, wie wir sprechen, und gibt seine Telefonnummer an.
 *     Das Programm hält die Zeit 2 Stunden frei (nur in der Tabelle). Im Kalender steht noch NICHTS.
 *  3. Der Kunde zahlt bei Digistore. Im Bestelllink steht custom=<Nummer der Reservierung>.
 *  4. Digistore meldet die Zahlung (IPN). Erst jetzt kommt der Termin in den Kalender,
 *     und der Kunde bekommt die Einladung von Google Kalender per E-Mail.
 *
 * Tabelle "Rheuma-Analyse Termine" (Google Drive): alle Reservierungen und Zahlungen.
 * Blatt "Meinungen" darin: Antworten auf die Frage ganz unten auf /analyse (aktion=meinung), ohne Namen.
 * Skripteigenschaft DS_PASSPHRASE: die IPN-Passphrase aus Digistore (trägt der Betreiber selbst ein).
 */

var EINSTELLUNGEN = {
  produktId: '787905',            // Digistore: Persönliche Rheuma-Analyse
  dauerMinuten: 60,
  startzeiten: ['10:00', '16:30'], // 2 Zeiten pro Tag = höchstens 10 pro Woche, wie auf Seite A versprochen (22.12.2026)
  wochentage: [1, 2, 3, 4, 5],    // 1 = Montag ... 5 = Freitag
  vorlaufStunden: 48,             // frühestens 2 Tage ab jetzt
  tageVoraus: 14,                 // höchstens 2 Wochen im Voraus
  gesperrt: ['2026-12-24', '2026-12-25', '2026-12-31', '2027-01-01'],
  haltenMinuten: 120,             // so lange bleibt eine gewählte Zeit ohne Zahlung frei gehalten
  maxOffen: 40,                   // Schutz vor Unfug: höchstens so viele offene Reservierungen
  erinnerungMinuten: [180, 30],   // Erinnerungen für Andreas im Kalender
  zeitzone: 'Europe/Berlin',
  tabelle: 'Rheuma-Analyse Termine'
};

var WEGE = {
  telefon: { name: 'Am Telefon', kurz: 'Telefon' },
  video: { name: 'Per Video', kurz: 'Video' },
  vorort: { name: 'Vor Ort in Königswinter', kurz: 'vor Ort' }
};

/* Texte im Kalender-Eintrag. Der Kunde sieht Titel und Beschreibung in seiner Einladung. */
var TEXTE = {
  titel: 'Rheuma-Analyse: {name} ({wie})',
  beschreibung: [
    'Deine persönliche Rheuma-Analyse mit Andreas Sadlowski. 60 Minuten nur für dich.',
    '',
    '{weg}',
    '',
    'Bitte schick mir vorher deine Unterlagen an service@rheumafrei.de: Blutwerte, Befunde und alles, was du nimmst. Ein Foto mit dem Handy reicht.',
    '',
    'Fragen? Ruf uns an: 02223 2959599 (Mo–Fr, 9–17 Uhr).',
    '',
    'Telefon: {telefon}',
    'Bestellnummer: {bestellung}'
  ].join('\n'),
  weg: {
    telefon: 'So sprechen wir: Am Telefon. Wir rufen dich zu deinem Termin an unter {telefon}.',
    video: 'So sprechen wir: Per Video. Den Link zum Gespräch bekommst du vorher von uns per E-Mail.',
    vorort: 'So sprechen wir: Bei mir in Königswinter bei Bonn. Die Adresse bekommst du vorher von uns per E-Mail.'
  },
  pruefen: 'ACHTUNG: {grund} Der Kunde hat bezahlt, hat aber noch KEINE Einladung bekommen. Bitte anrufen und einen neuen Termin ausmachen.'
};

var SPALTEN = ['Nummer', 'Angelegt', 'Termin', 'Wie', 'Telefon', 'Status', 'Frei gehalten bis', 'Vorname',
  'Nachname', 'E-Mail', 'Bestellnummer', 'Zahlart', 'Kalender-Eintrag', 'Herkunft', 'Notiz'];
var S = { nummer: 1, angelegt: 2, termin: 3, wie: 4, telefon: 5, status: 6, bis: 7, vorname: 8, nachname: 9,
  email: 10, bestellung: 11, zahlart: 12, kalender: 13, herkunft: 14, notiz: 15 };
var STATUS = { reserviert: 'reserviert', abgelaufen: 'nicht bezahlt', ersetzt: 'neu gewählt', bezahlt: 'bezahlt',
  pruefen: 'BITTE PRÜFEN', ohne: 'bezahlt ohne Termin', erstattet: 'Geld zurück' };

var MEINUNGEN = { blatt: 'Meinungen', spalten: ['Datum', 'Meinung', 'Notiz'], hoechstens: 2000, zeichen: 3000 };

/* ---------- Web-App ---------- */

function doGet(e) {
  var p = (e && e.parameter) || {};
  try {
    if (p.aktion === 'frei') return json_(freieZeiten_());
    if (p.aktion === 'ipn') return text_('OK'); // Digistore prüft die Adresse manchmal per GET
    return json_({ ok: true });
  } catch (fehler) {
    console.error('doGet', fehler && fehler.stack || fehler);
    return json_({ ok: false, fehler: 'technik' });
  }
}

function doPost(e) {
  var p = (e && e.parameter) || {};
  if (p.aktion === 'ipn') {
    try {
      return text_(ipn_(e));
    } catch (fehler) {
      console.error('IPN', fehler && fehler.stack || fehler);
      return text_('FEHLER: technik');
    }
  }
  try {
    var daten = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (daten.aktion === 'reservieren') return json_(reservieren_(daten));
    if (daten.aktion === 'meinung') return json_(meinung_(daten));
    return json_({ ok: false, fehler: 'aktion' });
  } catch (fehler) {
    console.error('doPost', fehler && fehler.stack || fehler);
    return json_({ ok: false, fehler: 'technik' });
  }
}

/* ---------- Freie Zeiten ---------- */

function freieZeiten_() {
  var jetzt = jetzt_();
  var kandidaten = moeglicheZeiten_(jetzt);
  if (!kandidaten.length) return { ok: true, tage: [] };
  var belegt = kalenderBelegt_(kandidaten[0].start, kandidaten[kandidaten.length - 1].ende)
    .concat(gehalten_(zeilen_(blatt_()), jetzt.getTime(), ''));
  var tage = [], nachTag = {};
  kandidaten.forEach(function (k) {
    if (ueberschneidet_(k.start.getTime(), k.ende.getTime(), belegt)) return;
    if (!nachTag[k.tag]) {
      nachTag[k.tag] = { tag: k.tag, zeiten: [] };
      tage.push(nachTag[k.tag]);
    }
    nachTag[k.tag].zeiten.push(k.zeit);
  });
  return { ok: true, tage: tage };
}

/* Alle Zeiten nach den Regeln oben, ohne Blick in den Kalender.
   Frühestens 48 Stunden ab jetzt, höchstens bis zum Ende des Tages in tageVoraus Tagen (so zählt auch die Google-Buchungsseite). */
function moeglicheZeiten_(jetzt) {
  var E = EINSTELLUNGEN;
  var frueh = jetzt.getTime() + E.vorlaufStunden * 3600000;
  var heute = Utilities.formatDate(jetzt, E.zeitzone, 'yyyy-MM-dd');
  var liste = [];
  for (var i = 0; i <= E.tageVoraus; i++) {
    var tag = tagPlus_(heute, i);
    if (E.wochentage.indexOf(wochentag_(tag)) < 0 || E.gesperrt.indexOf(tag) >= 0) continue;
    for (var j = 0; j < E.startzeiten.length; j++) {
      var start = berlin_(tag, E.startzeiten[j]);
      if (start.getTime() < frueh) continue;
      liste.push({ tag: tag, zeit: E.startzeiten[j], start: start, ende: new Date(start.getTime() + E.dauerMinuten * 60000) });
    }
  }
  return liste;
}

/* Kalender-Einträge, die eine Zeit belegen (wie die Google-Buchungsseite: "Frei" markierte zählen nicht) */
function kalenderBelegt_(von, bis) {
  return CalendarApp.getDefaultCalendar().getEvents(von, bis).filter(blockiert_).map(function (ev) {
    return [ev.getStartTime().getTime(), ev.getEndTime().getTime()];
  });
}

function blockiert_(ev) {
  try {
    if (ev.getMyStatus() === CalendarApp.GuestStatus.NO) return false; // selbst abgesagt
  } catch (e) {}
  try {
    if (typeof ev.getTransparency === 'function' && CalendarApp.EventTransparency) {
      return ev.getTransparency() !== CalendarApp.EventTransparency.TRANSPARENT;
    }
  } catch (e) {}
  return !ev.isAllDayEvent();
}

/* Zeiten, die gerade für jemanden frei gehalten werden */
function gehalten_(zeilen, t, ausser) {
  var dauer = EINSTELLUNGEN.dauerMinuten * 60000;
  return zeilen.filter(function (z) {
    return z.status === STATUS.reserviert && z.bis > t && z.start && z.nummer !== ausser;
  }).map(function (z) {
    return [z.start, z.start + dauer];
  });
}

function ueberschneidet_(von, bis, liste) {
  return liste.some(function (x) { return x[0] < bis && x[1] > von; });
}

/* ---------- Reservieren ---------- */

function reservieren_(d) {
  var tag = String(d.tag || ''), zeit = String(d.zeit || ''), wie = String(d.wie || '');
  var telefon = String(d.telefon || '').replace(/\s+/g, ' ').trim();
  var ziffern = telefon.replace(/\D/g, '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tag) || EINSTELLUNGEN.startzeiten.indexOf(zeit) < 0) return { ok: false, fehler: 'zeit' };
  if (!WEGE.hasOwnProperty(wie)) return { ok: false, fehler: 'wie' };
  if (!/^[+0-9 ()\/.-]+$/.test(telefon) || ziffern.length < 6 || ziffern.length > 20) return { ok: false, fehler: 'telefon' };

  var jetzt = jetzt_(), t = jetzt.getTime();
  var passend = moeglicheZeiten_(jetzt).filter(function (k) { return k.tag === tag && k.zeit === zeit; })[0];
  if (!passend) return { ok: false, fehler: 'weg' };

  var sperre = LockService.getScriptLock();
  sperre.waitLock(20000);
  try {
    var blatt = blatt_();
    var zeilen = zeilen_(blatt);
    var vorher = String(d.vorher || '');
    zeilen.forEach(function (z) {
      if (z.status !== STATUS.reserviert) return;
      if (z.bis <= t) {
        aendern_(blatt, z.zeile, { status: STATUS.abgelaufen });
        z.status = STATUS.abgelaufen;
      } else if ((vorher && z.nummer === vorher) || z.telefon.replace(/\D/g, '') === ziffern) {
        aendern_(blatt, z.zeile, { status: STATUS.ersetzt }); // dieselbe Person wählt eine andere Zeit
        z.status = STATUS.ersetzt;
      }
    });
    var offen = zeilen.filter(function (z) { return z.status === STATUS.reserviert; }).length;
    if (offen >= EINSTELLUNGEN.maxOffen) return { ok: false, fehler: 'voll' };
    var von = passend.start.getTime(), bis = passend.ende.getTime();
    if (ueberschneidet_(von, bis, gehalten_(zeilen, t, '')) ||
        ueberschneidet_(von, bis, kalenderBelegt_(passend.start, passend.ende))) {
      return { ok: false, fehler: 'weg' };
    }
    var nummer = neueNummer_(zeilen);
    var herkunft = String(d.herkunft || '').replace(/[^\w .:\/-]/g, '').slice(0, 80);
    blatt.appendRow([nummer, jetzt, passend.start, WEGE[wie].name, telefon, STATUS.reserviert,
      new Date(t + EINSTELLUNGEN.haltenMinuten * 60000), '', '', '', '', '', '', herkunft, '']);
    return { ok: true, nummer: nummer, tag: tag, zeit: zeit, minuten: EINSTELLUNGEN.haltenMinuten };
  } finally {
    sperre.releaseLock();
  }
}

function neueNummer_(zeilen) {
  var zeichen = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', vorhanden = {};
  zeilen.forEach(function (z) { vorhanden[z.nummer] = true; });
  for (;;) {
    var n = 'T';
    for (var i = 0; i < 7; i++) n += zeichen.charAt(Math.floor(Math.random() * zeichen.length));
    if (!vorhanden[n]) return n;
  }
}

/* ---------- Meinungen (Frage ganz unten auf /analyse, seit 23.12.2026) ---------- */

/* Ohne Namen und Kontaktdaten. Die neueste Antwort steht oben. */
function meinung_(d) {
  if (String(d.falle || '')) return { ok: true }; // unsichtbares Feld ausgefüllt: ein Programm, kein Mensch
  var text = String(d.text || '').replace(/\r\n?/g, '\n').trim().slice(0, MEINUNGEN.zeichen);
  if (text.length < 2) return { ok: false, fehler: 'leer' };
  var sperre = LockService.getScriptLock();
  sperre.waitLock(20000);
  try {
    var blatt = meinungenBlatt_();
    if (blatt.getLastRow() > MEINUNGEN.hoechstens) return { ok: false, fehler: 'voll' };
    blatt.insertRowAfter(1);
    var zeile = blatt.getRange(2, 1, 1, 3);
    zeile.setFontWeight('normal').setWrap(true).setVerticalAlignment('top');
    blatt.getRange(2, 1).setNumberFormat('dd.MM.yyyy HH:mm');
    // In Anführungszeichen: So liest Google den Text nie als Formel, Zahl oder Datum
    zeile.setValues([[jetzt_(), '„' + text + '“', d.test === true ? 'TEST' : '']]);
    return { ok: true };
  } finally {
    sperre.releaseLock();
  }
}

function meinungenBlatt_() {
  var mappe = blatt_().getParent();
  var blatt = mappe.getSheetByName(MEINUNGEN.blatt);
  if (!blatt) {
    blatt = mappe.insertSheet(MEINUNGEN.blatt, mappe.getSheets().length);
    blatt.appendRow(MEINUNGEN.spalten);
    blatt.setFrozenRows(1);
    blatt.getRange(1, 1, 1, MEINUNGEN.spalten.length).setFontWeight('bold');
    blatt.setColumnWidth(1, 125);
    blatt.setColumnWidth(2, 460);
  }
  return blatt;
}

/* ---------- Digistore-Benachrichtigung (IPN) ---------- */

function ipn_(e) {
  var f = formular_(e && e.postData ? e.postData.contents : '');
  var ereignis = String(f.event || '');
  var signiert = Boolean(f.sha_sign || f.SHASIGN);
  if (ereignis === 'connection_test' && !signiert) return 'OK';
  var pass = PropertiesService.getScriptProperties().getProperty('DS_PASSPHRASE');
  if (!pass) {
    console.error('IPN: Skripteigenschaft DS_PASSPHRASE fehlt');
    return 'FEHLER: Passphrase fehlt';
  }
  if (!signaturGueltig_(f, pass)) {
    console.error('IPN: Signatur passt nicht', ereignis, f.order_id || '');
    return 'FEHLER: Signatur';
  }
  if (ereignis === 'connection_test') return 'OK';
  if (String(f.product_id || '') !== EINSTELLUNGEN.produktId) return 'OK';
  if (ereignis === 'on_payment') return zahlung_(f);
  if (ereignis === 'on_refund' || ereignis === 'on_chargeback') return erstattung_(f);
  return 'OK';
}

function zahlung_(f) {
  var nummer = String(f.custom || '').trim().toUpperCase();
  var bestellung = String(f.order_id || '').trim();
  var kunde = {
    vorname: String(f.address_first_name || f.buyer_first_name || f.billing_first_name || '').trim(),
    nachname: String(f.address_last_name || f.buyer_last_name || f.billing_last_name || '').trim(),
    email: String(f.email || f.buyer_email || '').trim(),
    telefon: String(f.address_phone_no || f.address_mobile_no || f.buyer_address_phone_no || '').trim(),
    zahlart: String(f.pay_method || '').trim(),
    bestellung: bestellung,
    test: String(f.api_mode || '') === 'test'
  };
  var sperre = LockService.getScriptLock();
  sperre.waitLock(25000);
  try {
    var blatt = blatt_();
    var zeilen = zeilen_(blatt);
    if (bestellung && zeilen.some(function (z) { return z.bestellung === bestellung; })) return 'OK'; // schon verarbeitet
    var z = nummer ? zeilen.filter(function (x) { return x.nummer === nummer && x.start; })[0] : null;
    if (!z || z.status === STATUS.bezahlt || z.status === STATUS.pruefen) {
      // Kauf ohne gewählten Termin (alter Weg) oder zweite Zahlung: nur in die Tabelle schreiben
      blatt.appendRow([nummer, jetzt_(), '', '', kunde.telefon, STATUS.ohne, '', kunde.vorname, kunde.nachname,
        kunde.email, bestellung, kunde.zahlart, '', '', (kunde.test ? 'TEST ' : '') + (z ? 'Zweite Zahlung zu ' + nummer : '')]);
      return 'OK';
    }
    var start = new Date(z.start), ende = new Date(z.start + EINSTELLUNGEN.dauerMinuten * 60000);
    var kalender = CalendarApp.getDefaultCalendar();
    var ev = kalender.getEvents(start, ende).filter(function (x) { return x.getTag('rf_nummer') === z.nummer; })[0];
    var grund = '';
    if (!ev) {
      if (z.start < jetzt_().getTime() + 3600000) grund = 'Der Termin war bei der Zahlung schon vorbei.';
      else if (ueberschneidet_(z.start, ende.getTime(), kalenderBelegt_(start, ende))) grund = 'Die Zeit war bei der Zahlung schon belegt.';
      ev = eintragen_(kalender, z, kunde, start, ende, grund);
    }
    aendern_(blatt, z.zeile, {
      status: grund ? STATUS.pruefen : STATUS.bezahlt,
      vorname: kunde.vorname, nachname: kunde.nachname, email: kunde.email, bestellung: bestellung,
      zahlart: kunde.zahlart, kalender: ev.getId(), notiz: (kunde.test ? 'TEST ' : '') + grund
    });
    return 'OK';
  } finally {
    sperre.releaseLock();
  }
}

function eintragen_(kalender, z, kunde, start, ende, grund) {
  var weg = wegAusName_(z.wie);
  var werte = {
    name: (kunde.vorname + ' ' + kunde.nachname).trim() || 'Kunde',
    wie: WEGE[weg].kurz,
    telefon: z.telefon || kunde.telefon || '-',
    bestellung: kunde.bestellung || '-'
  };
  werte.weg = fuellen_(TEXTE.weg[weg], werte);
  var titel = fuellen_(TEXTE.titel, werte);
  var text = fuellen_(TEXTE.beschreibung, werte);
  var optionen = { description: text };
  if (weg === 'vorort') optionen.location = 'Königswinter';
  if (grund) {
    titel = 'BITTE PRÜFEN – ' + titel;
    optionen.description = fuellen_(TEXTE.pruefen, { grund: grund }) + '\n\nE-Mail: ' + kunde.email + '\n\n' + text;
  } else if (kunde.email) {
    optionen.guests = kunde.email;
    optionen.sendInvites = true;
  }
  if (kunde.test) titel = 'TEST – ' + titel;
  var ev = kalender.createEvent(titel, start, ende, optionen);
  ev.setTag('rf_nummer', z.nummer);
  try {
    ev.removeAllReminders();
    EINSTELLUNGEN.erinnerungMinuten.forEach(function (m) { ev.addPopupReminder(m); });
  } catch (e) {
    console.warn('Erinnerung', e);
  }
  return ev;
}

function erstattung_(f) {
  var bestellung = String(f.order_id || '').trim();
  if (!bestellung) return 'OK';
  var sperre = LockService.getScriptLock();
  sperre.waitLock(25000);
  try {
    var blatt = blatt_();
    var datum = Utilities.formatDate(jetzt_(), EINSTELLUNGEN.zeitzone, 'dd.MM.yyyy');
    zeilen_(blatt).forEach(function (z) {
      if (z.bestellung !== bestellung) return;
      aendern_(blatt, z.zeile, {
        status: STATUS.erstattet,
        notiz: (f.event === 'on_chargeback' ? 'Rückbuchung am ' : 'Geld zurück am ') + datum +
          '. Den Kalender-Eintrag bitte selbst löschen, falls der Termin ausfällt.'
      });
    });
    return 'OK';
  } finally {
    sperre.releaseLock();
  }
}

/* Formulardaten wie PHP: "+" ist ein Leerzeichen, %XX wird entschlüsselt, doppelte Felder: das letzte zählt */
function formular_(text) {
  var f = {};
  String(text || '').split('&').forEach(function (teil) {
    if (!teil) return;
    var i = teil.indexOf('=');
    var k = entschluesseln_(i < 0 ? teil : teil.slice(0, i));
    if (k) f[k] = entschluesseln_(i < 0 ? '' : teil.slice(i + 1));
  });
  return f;
}

function entschluesseln_(s) {
  s = s.replace(/\+/g, ' ');
  try {
    return decodeURIComponent(s);
  } catch (e) {
    return unescape(s);
  }
}

/* Signatur nach Digistore (Funktion digistore_signature): Schlüssel sortiert, leere Werte weg,
   nach jedem "schlüssel=wert" die Passphrase, SHA-512, Großbuchstaben. */
function signaturGueltig_(f, pass) {
  var erhalten = String(f.sha_sign || f.SHASIGN || '').toUpperCase();
  return Boolean(erhalten) && (erhalten === signatur_(f, pass, false) || erhalten === signatur_(f, pass, true));
}

function signatur_(f, pass, gross) {
  var schluessel = Object.keys(f).filter(function (k) { return k !== 'sha_sign' && k !== 'SHASIGN'; });
  var form = function (k) { return gross ? k.toUpperCase() : k; };
  schluessel.sort(function (a, b) {
    var x = form(a), y = form(b);
    return x < y ? -1 : x > y ? 1 : 0;
  });
  var kette = '';
  schluessel.forEach(function (k) {
    var wert = f[k];
    if (wert === undefined || wert === null || wert === '') return;
    kette += form(k) + '=' + wert + pass;
  });
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_512, kette, Utilities.Charset.UTF_8);
  return bytes.map(function (b) {
    var h = (b & 0xff).toString(16);
    return h.length < 2 ? '0' + h : h;
  }).join('').toUpperCase();
}

/* ---------- Tabelle ---------- */

function blatt_() {
  var eig = PropertiesService.getScriptProperties();
  var id = eig.getProperty('TABELLE_ID');
  var mappe;
  if (id) {
    mappe = SpreadsheetApp.openById(id);
  } else {
    mappe = SpreadsheetApp.create(EINSTELLUNGEN.tabelle);
    mappe.setSpreadsheetTimeZone(EINSTELLUNGEN.zeitzone);
    eig.setProperty('TABELLE_ID', mappe.getId());
  }
  // das erste Blatt, das nicht "Meinungen" heißt (falls jemand die Blätter umsortiert)
  var blatt = mappe.getSheets().filter(function (b) { return b.getName() !== MEINUNGEN.blatt; })[0];
  if (blatt.getLastRow() === 0) {
    blatt.appendRow(SPALTEN);
    blatt.setFrozenRows(1);
    blatt.getRange(1, 1, 1, SPALTEN.length).setFontWeight('bold');
    ['A:A', 'D:F', 'H:O'].forEach(function (b) { blatt.getRange(b).setNumberFormat('@'); });
    blatt.getRange('B:B').setNumberFormat('dd.MM.yyyy HH:mm');
    blatt.getRange('C:C').setNumberFormat('ddd dd.MM.yyyy HH:mm');
    blatt.getRange('G:G').setNumberFormat('dd.MM.yyyy HH:mm');
  }
  return blatt;
}

/* Die letzten 1000 Zeilen reichen: offene Reservierungen sind höchstens ein paar Tage alt */
function zeilen_(blatt) {
  var letzte = blatt.getLastRow();
  if (letzte < 2) return [];
  var ab = Math.max(2, letzte - 999);
  return blatt.getRange(ab, 1, letzte - ab + 1, SPALTEN.length).getValues().map(function (w, i) {
    var datum = function (v) { return v instanceof Date ? v.getTime() : 0; };
    return {
      zeile: ab + i,
      nummer: String(w[S.nummer - 1]),
      start: datum(w[S.termin - 1]),
      wie: String(w[S.wie - 1]),
      telefon: String(w[S.telefon - 1]),
      status: String(w[S.status - 1]),
      bis: datum(w[S.bis - 1]),
      bestellung: String(w[S.bestellung - 1])
    };
  });
}

function aendern_(blatt, zeile, neu) {
  var bereich = blatt.getRange(zeile, 1, 1, SPALTEN.length);
  var werte = bereich.getValues()[0];
  Object.keys(neu).forEach(function (k) { werte[S[k] - 1] = neu[k]; });
  bereich.setValues([werte]);
}

/* ---------- Hilfen ---------- */

function jetzt_() {
  return new Date();
}

function tagPlus_(tag, n) {
  var d = new Date(Date.UTC(+tag.slice(0, 4), +tag.slice(5, 7) - 1, +tag.slice(8, 10) + n));
  return d.getUTCFullYear() + '-' + zwei_(d.getUTCMonth() + 1) + '-' + zwei_(d.getUTCDate());
}

function wochentag_(tag) { // 0 = Sonntag, 1 = Montag ...
  return new Date(Date.UTC(+tag.slice(0, 4), +tag.slice(5, 7) - 1, +tag.slice(8, 10))).getUTCDay();
}

/* Uhrzeit in Deutschland als Zeitpunkt (Winterzeit +1, Sommerzeit +2) */
function berlin_(tag, zeit) {
  var utc = Date.UTC(+tag.slice(0, 4), +tag.slice(5, 7) - 1, +tag.slice(8, 10), +zeit.slice(0, 2), +zeit.slice(3, 5));
  for (var stunden = 1; stunden <= 2; stunden++) {
    var d = new Date(utc - stunden * 3600000);
    if (Utilities.formatDate(d, EINSTELLUNGEN.zeitzone, 'yyyy-MM-dd HH:mm') === tag + ' ' + zeit) return d;
  }
  return new Date(utc - 3600000);
}

function zwei_(n) {
  return (n < 10 ? '0' : '') + n;
}

function wegAusName_(name) {
  for (var k in WEGE) if (WEGE.hasOwnProperty(k) && WEGE[k].name === name) return k;
  return 'telefon';
}

function fuellen_(vorlage, werte) {
  return String(vorlage).replace(/\{(\w+)\}/g, function (ganz, k) {
    return werte.hasOwnProperty(k) ? String(werte[k]) : ganz;
  });
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function text_(s) {
  return ContentService.createTextOutput(s).setMimeType(ContentService.MimeType.TEXT);
}

/* ---------- Für die Einrichtung (im Editor oben auswählen und "Ausführen") ---------- */

/* Einmal ausführen: legt die Tabelle an und fragt nach den Berechtigungen. */
function einrichten() {
  var blatt = blatt_();
  console.log('Tabelle: ' + blatt.getParent().getUrl());
  console.log('Kalender: ' + CalendarApp.getDefaultCalendar().getName());
  console.log('Passphrase eingetragen: ' + (PropertiesService.getScriptProperties().getProperty('DS_PASSPHRASE') ? 'ja' : 'NEIN'));
  pruefen();
}

/* Zeigt die freien Zeiten und welche Kalender-Einträge als belegt zählen (ohne Titel). */
function pruefen() {
  freieZeiten_().tage.forEach(function (t) { console.log('frei ' + t.tag + ': ' + t.zeiten.join(' ')); });
  var k = moeglicheZeiten_(jetzt_());
  if (!k.length) return;
  CalendarApp.getDefaultCalendar().getEvents(k[0].start, k[k.length - 1].ende).forEach(function (ev) {
    var z = EINSTELLUNGEN.zeitzone;
    console.log((blockiert_(ev) ? 'belegt ' : 'zählt nicht ') +
      Utilities.formatDate(ev.getStartTime(), z, 'dd.MM. HH:mm') + ' bis ' + Utilities.formatDate(ev.getEndTime(), z, 'dd.MM. HH:mm') +
      (ev.isAllDayEvent() ? ' (ganztägig)' : ''));
  });
}
