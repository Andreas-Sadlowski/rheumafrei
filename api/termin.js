// Terminwahl fuer die Rheuma-Analyse: Vermittler zwischen Webseite/Digistore und dem
// Google-Terminprogramm (Apps Script im Konto service@rheumafrei.de, Quelltext: google-skript/termine.gs).
//
//  GET  /api/termin?aktion=frei   -> freie Zeiten (JSON)
//  POST /api/termin               <- {aktion:'reservieren', tag, zeit, wie, telefon, herkunft, vorher} als text/plain
//  POST /api/termin               <- {aktion:'meinung', text, falle, test}: Antwort auf die Frage ganz unten auf /analyse
//  POST /api/termin?aktion=ipn    <- Digistore-IPN (Formular). Antwort "OK", sonst versucht Digistore es spaeter nochmal.
//  GET  /api/termin?aktion=ipn    -> "OK" (Digistore prueft die Adresse)
//
// Warum ein Vermittler: Google antwortet mit einer Weiterleitung, und Digistore folgt keiner.
// Hier liegt kein Geheimnis: Die Digistore-Signatur prueft das Google-Programm selbst.

// Adresse der Web-App (Bereitstellung "Termine Rheuma-Analyse" vom 22.12.2026). Sie bleibt gleich, wenn man bei
// Google unter "Bereitstellungen verwalten" die Bereitstellung bearbeitet und eine neue Version waehlt.
const SKRIPT = process.env.TERMIN_SKRIPT_URL ||
  'https://script.google.com/macros/s/AKfycbwV8el8DXycB-nHG5bGpCdX-rRy1JOk71rarIt6GLWksxTw1tWMy27Z9SrE0TBfIVea/exec';

async function google(url, optionen = {}) {
  return fetch(url, {
    ...optionen,
    redirect: 'follow',
    signal: typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(25000) : undefined,
  });
}

// Digistore schickt ein Formular. Vercel hat es schon gelesen, darum wieder zusammensetzen.
function formular(body) {
  if (typeof body === 'string') return body;
  if (Buffer.isBuffer(body)) return body.toString('utf8');
  const teile = new URLSearchParams();
  for (const [k, w] of Object.entries(body || {})) {
    for (const einzeln of Array.isArray(w) ? w : [w]) teile.append(k, einzeln == null ? '' : String(einzeln));
  }
  return teile.toString();
}

async function json(antwort, res) {
  const text = await antwort.text();
  try {
    return res.status(200).json(JSON.parse(text));
  } catch {
    console.error('Terminprogramm antwortet ohne JSON', antwort.status, text.slice(0, 200));
    return res.status(502).json({ ok: false, fehler: 'technik' });
  }
}

export default async function handler(req, res) {
  const aktion = String(req.query?.aktion || '');
  res.setHeader('Cache-Control', 'no-store');

  if (aktion === 'ipn' && req.method !== 'POST') return res.status(200).send('OK');
  if (!SKRIPT) return res.status(503).json({ ok: false, fehler: 'technik' });

  try {
    if (aktion === 'ipn') {
      const antwort = await google(`${SKRIPT}?aktion=ipn`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: formular(req.body),
      });
      const text = (await antwort.text()).trim();
      console.log('IPN', text.slice(0, 80));
      if (text === 'OK') return res.status(200).send('OK');
      return res.status(500).send(text.slice(0, 200) || 'FEHLER');
    }

    if (req.method === 'GET' && aktion === 'frei') {
      return json(await google(`${SKRIPT}?aktion=frei`), res);
    }

    if (req.method === 'POST') {
      let daten = req.body;
      if (typeof daten === 'string') {
        try {
          daten = JSON.parse(daten);
        } catch {
          return res.status(400).json({ ok: false, fehler: 'aktion' });
        }
      }
      if (daten && daten.aktion === 'meinung') {
        daten = {
          aktion: 'meinung',
          text: String(daten.text || '').slice(0, 3000),
          falle: String(daten.falle || '').slice(0, 100),
          test: daten.test === true,
        };
      } else if (!daten || daten.aktion !== 'reservieren') {
        return res.status(400).json({ ok: false, fehler: 'aktion' });
      }
      return json(await google(SKRIPT, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(daten),
      }), res);
    }

    return res.status(405).json({ ok: false, fehler: 'aktion' });
  } catch (fehler) {
    console.error('Terminprogramm nicht erreichbar', fehler?.name, fehler?.message);
    if (aktion === 'ipn') return res.status(500).send('FEHLER: nicht erreichbar');
    return res.status(502).json({ ok: false, fehler: 'technik' });
  }
}
