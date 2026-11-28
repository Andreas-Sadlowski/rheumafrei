/* Herkunft der Besucher merken und an die Digistore-Bestelllinks haengen (seit 28.11.2026).
   Auswertung in Digistore: Statistiken > Allgemeine Statistiken > Diagramm "Bruttoumsatz" > Gruppieren nach UTM-Quelle
   (auch UTM-Medium, UTM-Kampagne, UTM-Begriff).
   Dieselbe Datei liegt auf rheumafrei.de und andreas-sadlowski.de: Aenderungen immer in beiden Ordnern machen.
   Es werden keine Personendaten gespeichert, nur z. B. "tiktok" und der Zeitpunkt. */
(function () {
  'use strict';

  var SPEICHER = 'rf_herkunft';
  var HALTBAR = 90 * 24 * 60 * 60 * 1000;
  var EIGENE = /(^|\.)(rheumafrei\.de|andreas-sadlowski\.de)$/i;
  /* Rueckkehr von Kasse, Zahlung oder Klick-Tipp ist keine neue Herkunft */
  var NICHT_ZAEHLEN = /(^|\.)(digistore24\.com|digistore24-app\.com|checkout-ds24\.com|paypal\.com|klarna\.com|stripe\.com|klicktipp\.com)$/i;
  var SOZIAL = /^(instagram|facebook|tiktok|youtube)$/;

  function sauber(w) {
    return String(w || '').toLowerCase()
      .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
      .replace(/[^a-z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  }

  function eintrag(s, m, c, t, k) {
    return { s: sauber(s), m: sauber(m), c: sauber(c), t: sauber(t), k: sauber(k) };
  }

  /* Von welcher fremden Seite kommt der Besucher? */
  function ausVerweis(verweis, eigenerHost) {
    var u;
    try { u = new URL(verweis); } catch (e) { return null; }
    var h = u.hostname.toLowerCase();
    if (u.protocol === 'android-app:') {
      if (h === 'com.google.android.gm') return eintrag('email', 'link');
      if (h === 'com.google.android.googlequicksearchbox') return eintrag('google', 'suche');
    }
    if (!h || h === eigenerHost || EIGENE.test(h) || NICHT_ZAEHLEN.test(h)) return null;
    if (/^(deref-(web|gmx)[-.]|mail\.google\.|outlook\.(live|office)\.|email\.t-online\.|mail\.yahoo\.)/.test(h)) return eintrag('email', 'link');
    if (/(^|\.)instagram\.com$/.test(h)) return eintrag('instagram', 'link');
    if (/(^|\.)(facebook\.com|fb\.com|fb\.me)$/.test(h)) return eintrag('facebook', 'link');
    if (/(^|\.)tiktok\.com$/.test(h)) return eintrag('tiktok', 'link');
    if (/(^|\.)(youtube\.com|youtu\.be)$/.test(h)) return eintrag('youtube', 'link');
    if (/(^|\.)(chatgpt\.com|chat\.openai\.com|perplexity\.ai|gemini\.google\.com|claude\.ai|copilot\.microsoft\.com)$/.test(h)) return eintrag(h.replace(/^www\./, ''), 'ki');
    if (/(^|\.)google(\.[a-z]{2,3}){1,2}$/.test(h)) return eintrag('google', 'suche');
    if (/(^|\.)(bing\.com|duckduckgo\.com|ecosia\.org|startpage\.com|search\.yahoo\.com|qwant\.com)$/.test(h) || /^suche\./.test(h)) {
      return eintrag(h.replace(/^(www|suche|search)\./, ''), 'suche');
    }
    return eintrag(h.replace(/^www\./, ''), 'verweis');
  }

  /* Eingebaute Browser der Apps verraten sich oft nur ueber ihre Kennung */
  function ausApp(kennung) {
    if (/Instagram/i.test(kennung)) return eintrag('instagram', 'app');
    if (/FBAN|FBAV|FB_IAB|FBIOS/.test(kennung)) return eintrag('facebook', 'app');
    if (/musical_ly|BytedanceWebview|TikTok|trill_/i.test(kennung)) return eintrag('tiktok', 'app');
    return null;
  }

  /* Liefert die neue Herkunft oder null, wenn dieser Seitenaufruf nichts Neues verraet */
  function bestimme(adresse, verweis, kennung, alt, jetzt) {
    var u = new URL(adresse), p = u.searchParams, eigen = u.hostname.toLowerCase();
    var vonSeite = ausVerweis(verweis, eigen), vonApp = ausApp(kennung || '');
    var innen = false;
    try { var vh = new URL(verweis).hostname.toLowerCase(); innen = vh === eigen || EIGENE.test(vh); } catch (e) {}

    if (p.get('gclid') || p.get('gbraid') || p.get('wbraid')) {
      return eintrag('google', 'anzeige', p.get('utm_campaign'), p.get('utm_term'), p.get('utm_content'));
    }
    if (p.get('rf_von')) { /* Uebergabe zwischen den eigenen Webseiten */
      var v = p.get('rf_von').split('~');
      return eintrag(v[0], v[1], v[2], v[3], v[4]);
    }
    if (p.get('utm_source')) {
      var e = eintrag(p.get('utm_source'), p.get('utm_medium') || 'link', p.get('utm_campaign'), p.get('utm_term'), p.get('utm_content'));
      if (e.s === 'social') { /* Linkseite: die genaue Plattform ermitteln */
        var genau = (vonSeite && SOZIAL.test(vonSeite.s) && vonSeite.s) || (vonApp && vonApp.s) ||
          (alt && SOZIAL.test(alt.s) && jetzt - alt.z < 24 * 60 * 60 * 1000 && alt.s);
        if (genau) e.s = genau;
      }
      return e;
    }
    if (p.get('msclkid')) return eintrag('bing', 'anzeige');
    if (p.get('ttclid')) return eintrag('tiktok', 'anzeige');
    if (p.get('fbclid')) { /* haengt Facebook/Instagram an jeden Link, nicht nur an Anzeigen */
      var insta = (vonSeite && vonSeite.s === 'instagram') || (vonApp && vonApp.s === 'instagram');
      return eintrag(insta ? 'instagram' : 'facebook', 'link');
    }
    if (vonSeite) return vonSeite;
    if (vonApp && !innen) return vonApp;
    return null;
  }

  function parameter(h) {
    var liste = [['utm_source', h.s], ['utm_medium', h.m], ['utm_campaign', h.c], ['utm_term', h.t], ['utm_content', h.k]];
    return liste.filter(function (x) { return x[1]; });
  }

  /* Bestelllink: Herkunft anhaengen. Andere eigene Webseite: Herkunft uebergeben. */
  function neuerLink(href, basis, h) {
    var u = new URL(href, basis), host = u.hostname.toLowerCase(), hier = new URL(basis).hostname.toLowerCase();
    if (/(^|\.)(digistore24\.com|checkout-ds24\.com)$/.test(host) && /^\/(product|redir)\//.test(u.pathname)) {
      if (u.searchParams.get('utm_source')) return null;
      parameter(h || { s: 'unbekannt', m: 'direkt' }).forEach(function (x) { u.searchParams.set(x[0], x[1]); });
      return u.href;
    }
    var andere = h && EIGENE.test(host) && host.replace(/^www\./, '') !== hier.replace(/^www\./, '');
    if (andere) {
      u.searchParams.set('rf_von', [h.s, h.m, h.c, h.t, h.k].join('~'));
      return u.href;
    }
    return null;
  }

  window.rfHerkunft = { bestimme: bestimme, neuerLink: neuerLink };

  try {
    var jetzt = Date.now(), gemerkt = null;
    try {
      gemerkt = JSON.parse(window.localStorage.getItem(SPEICHER) || 'null');
      if (gemerkt && !(gemerkt.s && jetzt - gemerkt.z < HALTBAR)) gemerkt = null;
    } catch (e) { gemerkt = null; }

    var neu = bestimme(window.location.href, document.referrer, navigator.userAgent, gemerkt, jetzt);
    var herkunft = gemerkt;
    if (neu && neu.s) {
      neu.z = jetzt;
      herkunft = neu;
      try { window.localStorage.setItem(SPEICHER, JSON.stringify(neu)); } catch (e) {}
    }

    /* Eingebautes Digistore-Bestellformular (/kaufen): es haengt das Feld "query" an seine Adresse an.
       Diese Datei muss dort VOR digistore.js eingebunden sein. */
    var formulare = function () {
      Array.prototype.forEach.call(document.querySelectorAll('my-order-form'), function (f) {
        var bisher = f.getAttribute('query') || '';
        if (f.shadowRoot || /utm_source=/.test(bisher)) return;
        var teile = parameter(herkunft || { s: 'unbekannt', m: 'direkt' })
          .map(function (x) { return x[0] + '=' + encodeURIComponent(x[1]); }).join('&');
        f.setAttribute('query', bisher ? bisher + '&' + teile : teile);
      });
    };

    var anpassen = function (a) {
      try {
        var ziel = neuerLink(a.getAttribute('href'), window.location.href, herkunft);
        if (ziel) a.href = ziel;
      } catch (e) {}
    };
    var alle = function () { formulare(); Array.prototype.forEach.call(document.querySelectorAll('a[href]'), anpassen); };
    alle();
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', alle);
    /* Sicherheitsnetz fuer Links, die erst spaeter entstehen */
    var beiKlick = function (ev) {
      var a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
      if (a) anpassen(a);
    };
    document.addEventListener('click', beiKlick, true);
    document.addEventListener('auxclick', beiKlick, true);
  } catch (e) {}
})();
