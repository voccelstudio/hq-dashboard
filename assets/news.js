/* ===== NEWS SYSTEM =====
   4 categorías, feeds RSS externos.

   Decisiones:
   - Cache por categoría en localStorage con TTL. Sin esto, cada cambio de
     pestaña dispara N requests y el proxy (r.jina.ai: 20 req/min sin key)
     empieza a devolver 429.
   - Transporte en cadena: directo si la fuente sirve CORS, después el proxy
     que devuelve el XML crudo, después un proxy de respaldo. rss2json —el
     servicio que usaba hasta ahora— devuelve 403 de Cloudflare desde
     cualquier lado (verificado en navegador real: NetworkError), por eso
     ya no está.
   - Timeout por feed con AbortController. Un feed colgado no debe frenar la
     categoría entera.
   - Sin contenido inventado. Si no hay red, se muestra lo último cacheado
     con la hora real, o un estado de error claro. Un article que parece real
     pero es ficticio es peor que una lista vacía.
   - El estado de cada fuente es visible. Si 2 de 4 feeds caen, se dice.
*/

var NEWS_TTL = 20 * 60 * 1000;      // 20 min: cada cuánto revalidamos
var NEWS_STALE_TTL = 7 * 24 * 60 * 60 * 1000; // 7 días: cuánto vale lo cacheado offline
var NEWS_TIMEOUT = 9000;
var NEWS_PER_SOURCE = 6;
var NEWS_MAX_ITEMS = 18;

var NEWS_SOURCES = {
  ARCHITECTURE: [
    { name: 'ArchDaily', url: 'https://www.archdaily.com/feed' },
    { name: 'Designboom', url: 'https://www.designboom.com/feed' },
    { name: 'ArchRecord', url: 'https://www.architecturalrecord.com/rss/articles' },
    { name: 'Dezeen', url: 'https://www.dezeen.com/feed/' }
  ],
  TECH: [
    { name: 'TechCrunch', url: 'https://techcrunch.com/feed/' },
    { name: 'Ars Technica', url: 'https://arstechnica.com/feed/' },
    { name: 'Engadget', url: 'https://www.engadget.com/rss.xml' },
    { name: 'Wired', url: 'https://www.wired.com/feed/rss' },
    { name: 'Hacker News', url: 'https://news.ycombinator.com/rss' }
  ],
  MUSIC: [
    { name: 'Pitchfork', url: 'https://pitchfork.com/feed/feed-news/rss', cors: true },
    { name: 'Rolling Stone', url: 'https://www.rollingstone.com/feed/' },
    { name: 'Consequence of Sound', url: 'https://consequence.net/feed/', cors: true },
    { name: 'Stereogum', url: 'https://www.stereogum.com/feed' }
  ],
  LIFESTYLE: [
    { name: 'Lifehacker', url: 'https://lifehacker.com/feed/rss' },
    // Well+Good estaba acá, pero su /feed/ devuelve 301 a theSkimm.com: feed muerto.
    { name: 'Popular Mechanics', url: 'https://www.popularmechanics.com/rss' },
    { name: 'Apartment Therapy', url: 'https://www.apartmenttherapy.com/main.rss' },
    { name: 'GQ', url: 'https://www.gq.com/feed/rss' },
    { name: 'Conde Nast Traveler', url: 'https://www.cntraveler.com/feed/rss', cors: true },
    { name: 'Outside', url: 'https://www.outsideonline.com/feed/' }
  ]
};

/* --- cache --- */
// El bundle principal expone l(level, tag, msg) para el daemon log. Si no está
// (carga parcial, tests), caemos a console en vez de romper.
function newsLog(level, tag, msg) {
  try {
    if (typeof window.logNews === 'function') return window.logNews(level, tag, msg);
    if (typeof window.l === 'function') return window.l(level, tag, msg);
  } catch (e) { /* logging nunca debe romper la carga */ }
  if (typeof console !== 'undefined') console.log(`[${level}] ${tag}: ${msg}`);
}

function newsCacheKey(cat) { return 'sys_news_' + cat; }

function readNewsCache(cat) {
  try {
    var raw = localStorage.getItem(newsCacheKey(cat));
    if (!raw) return null;
    var d = JSON.parse(raw);
    if (!d || !Array.isArray(d.items)) return null;
    // JSON no preserva Date: vuelve como string ISO. Hay que revivirlo o el
    // sort (a.date.getTime()) revienta con "getTime is not a function".
    d.items.forEach(function (i) {
      if (i.date && !(i.date instanceof Date)) i.date = parseDate(i.date);
      if (i.fetchedAt) i.fetchedAt = new Date(i.fetchedAt);
    });
    return d;
  } catch (e) { return null; }
}

function writeNewsCache(cat, items, health) {
  try {
    localStorage.setItem(newsCacheKey(cat), JSON.stringify({
      items: items,
      health: health,
      at: Date.now()
    }));
  } catch (e) { /* cuota llena: no es crítico, seguimos sin cache */ }
}

/* --- helpers --- */
function stripHTML(html) {
  if (!html) return '';
  var d = document.createElement('div');
  d.innerHTML = String(html);
  return (d.textContent || '').replace(/\s+/g, ' ').trim();
}

function firstImage(html) {
  if (!html) return null;
  var m = html.match(/<img[^>]+src=["']([^"']+)["']/i);
  if (m) return m[1];
  m = html.match(/(https?:\/\/[^\s"'<>]+\.(?:jpg|jpeg|png|webp|gif))/i);
  return m ? m[1] : null;
}

// Feeds mandan RFC822 ("Mon, 05 Jan 2026 10:00:00 GMT"), ISO, o basura.
// Date.parse devuelve NaN y un NaN en el sort rompe el orden de toda la lista.
function parseDate(raw) {
  if (!raw) return null;
  var t = Date.parse(raw);
  if (!isNaN(t)) return new Date(t);
  // último recurso: "hace 3 horas", "2 days ago"
  var rel = String(raw).match(/(\d+)\s*(min|hour|day|week|month)/i);
  if (rel) {
    var n = parseInt(rel[1], 10);
    var mult = { min: 6e4, hour: 36e5, day: 864e5, week: 6048e5, month: 2592e6 };
    var ms = mult[rel[2].toLowerCase()] || 0;
    if (ms) return new Date(Date.now() - n * ms);
  }
  return null;
}

function formatDate(d) {
  // Acepta Date o string: la cache devuelve ISO y los items nuevos, Date.
  var dt = d instanceof Date ? d : (d ? new Date(d) : null);
  if (!dt || isNaN(dt.getTime())) return 'UNKNOWN';
  var now = Date.now();
  var diff = now - dt.getTime();
  if (diff < 0) diff = 0;
  var mins = Math.floor(diff / 6e4);
  if (mins < 60) return mins + 'M AGO';
  var hrs = Math.floor(mins / 60);
  if (hrs < 24) return hrs + 'H AGO';
  var days = Math.floor(hrs / 24);
  if (days < 30) return days + 'D AGO';
  return dt.toISOString().slice(0, 10);
}

// El mismo artículo en dos feeds: comparar títulos normalizados es más barato
// y más robusto que comparar URLs (que traen utm_* distintos).
function titleKey(t) {
  return String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 80);
}

function dedupe(items) {
  var seen = {};
  var out = [];
  for (var i = 0; i < items.length; i++) {
    var k = titleKey(items[i].title);
    if (!k || seen[k]) continue;
    seen[k] = 1;
    out.push(items[i]);
  }
  return out;
}

/* --- transporte de una fuente ---
   Casi ningún feed sirve CORS, así que el navegador exige un proxy. Se probó
   todo el mercado gratuito (25/oct-2026, en navegador real, no con curl):
     rss2json      403 challenge de Cloudflare      ❌ (lo que usaba)
     corsproxy.io  401, pide API key                ❌
     allorigins    5xx / timeout                    ❌ (solo de respaldo)
     codetabs      no conecta                       ❌
   Lo que sí anda: pedirle el XML crudo a r.jina.ai con X-Return-Format,
   que además contesta con CORS (preflight incluido) en ~0.6 s. Cuota anónima
   de 20 req/min por IP, por eso hay cache y por eso el orden importa. */
var NEWS_PROXY = 'https://r.jina.ai/';                          // XML crudo
var NEWS_PROXY_BACKUP = 'https://api.allorigins.win/raw?url=';  // respaldo

/* Busca por nombre local para tolerar namespaces (dc:date, content:encoded,
   media:content): un XML con prefijos no se puede usar con querySelector. */
function feedChild(node, names) {
  var kids = node.children || [];
  for (var i = 0; i < kids.length; i++) {
    var ln = (kids[i].localName || kids[i].nodeName || '').toLowerCase();
    if (names.indexOf(ln) !== -1) return kids[i];
  }
  return null;
}

function feedText(node, names) {
  var el = feedChild(node, names);
  return el ? String(el.textContent || '').trim() : '';
}

function parseFeedXML(xml, src) {
  var doc = new DOMParser().parseFromString(xml, 'text/xml');
  if (!doc || doc.getElementsByTagName('parsererror').length) throw new Error('XML invalido');

  var nodes = doc.getElementsByTagName('item');      // RSS 2.0
  if (!nodes.length) nodes = doc.getElementsByTagName('entry');  // Atom
  if (!nodes.length) throw new Error('sin <item>');

  var out = [];
  for (var i = 0; i < nodes.length && out.length < NEWS_PER_SOURCE; i++) {
    var n = nodes[i];
    var title = feedText(n, ['title']);
    if (!title) continue;

    var linkEl = feedChild(n, ['link']);
    // RSS guarda la URL como texto; Atom la trae en el atributo href.
    var link = linkEl ? (linkEl.getAttribute('href') || String(linkEl.textContent || '').trim()) : '';
    var desc = feedText(n, ['description', 'summary', 'encoded']);
    var media = feedChild(n, ['enclosure', 'content']);
    var thumb = media ? (media.getAttribute('url') || '') : '';

    out.push({
      title: stripHTML(title),
      desc: stripHTML(desc).slice(0, 220),
      source: src.name,
      url: link || '#',
      thumb: thumb || firstImage(desc),
      date: parseDate(feedText(n, ['pubdate', 'published', 'updated', 'date']))
    });
  }
  if (!out.length) throw new Error('sin entradas con titulo');
  return out;
}

// Devuelve {name, ok, items} o {name, ok:false, error} — nunca tira, porque
// una fuente caída no debe frenar a las demás de la categoría.
async function fetchSource(src) {
  var ctrl = new AbortController();
  var timer = setTimeout(function () { ctrl.abort(); }, NEWS_TIMEOUT);

  // Directo primero solo si la fuente sirve CORS (sin cuota ni intermediario);
  // el último intento es directo aunque no lo sirva, por si lo habilitó.
  var attempts = [];
  if (src.cors) attempts.push({ url: src.url });
  attempts.push({ url: NEWS_PROXY + src.url, headers: { 'X-Return-Format': 'html' } });
  attempts.push({ url: NEWS_PROXY_BACKUP + encodeURIComponent(src.url) });
  attempts.push({ url: src.url });

  var last = 'sin respuesta';
  try {
    for (var i = 0; i < attempts.length; i++) {
      try {
        var init = { signal: ctrl.signal };
        if (attempts[i].headers) init.headers = attempts[i].headers;
        var res = await fetch(attempts[i].url, init);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return { name: src.name, ok: true, items: parseFeedXML(await res.text(), src) };
      } catch (err) {
        // Un timeout agota el presupuesto de la fuente entera: los intentos
        // siguientes usarían el mismo signal ya abortado.
        last = (err && err.name === 'AbortError') ? 'timeout' : (err && err.message) || 'error';
        if (err && err.name === 'AbortError') break;
      }
    }
    return { name: src.name, ok: false, error: last };
  } finally {
    clearTimeout(timer);
  }
}

/* --- estado de salud por categoría ---
   El feed se monta en varios paneles (noticias del terminal, seccion de
   product design), así que el render recibe los ids en vez de hardcodearlos. */
var newsHealth = {};

function renderHealth(cat, healthId) {
  var el = document.getElementById(healthId || 'newsHealth');
  if (!el) return;
  var h = newsHealth[cat];
  if (!h) { el.textContent = ''; el.removeAttribute('title'); return; }
  if (!h.total) { el.textContent = 'OFFLINE'; el.title = 'Sin fuentes'; return; }
  var good = h.ok;
  if (good === h.total) {
    el.textContent = good + '/' + h.total + ' FEEDS';
    el.style.color = '';
  } else if (good > 0) {
    el.textContent = good + '/' + h.total + ' FEEDS';
    el.style.color = 'var(--warn)';
    el.title = 'Sin respuesta: ' + (h.failed || []).join(', ');
  } else {
    el.textContent = 'ALL FEEDS DOWN';
    el.style.color = 'var(--error)';
    el.title = 'Sin respuesta: ' + (h.failed || []).join(', ');
  }
}

/* --- render --- */
function newsItemHTML(item, idx) {
  var thumb = item.thumb
    ? ' style="background-image:url(&quot;' + String(item.thumb).replace(/"/g, '&quot;') + '&quot;)"'
    : '';
  var url = String(item.url || '#');
  // javascript: en un feed remoto es un vector de XSS. Solo permitimos http(s).
  if (!/^https?:\/\//i.test(url)) url = '#';

  return '<div class="news-item-container">' +
    '<a class="news-item" href="' + url.replace(/"/g, '&quot;') + '" target="_blank" rel="noopener noreferrer">' +
      '<div class="news-thumb"' + thumb + '></div>' +
      '<div class="news-content">' +
        '<div class="news-source">[ ' + item.source.replace(/[<>]/g, '') + ' ]' +
          (item.cached ? '<span class="news-cached" title="Sin red — mostrando lo último leído"> CACHED</span>' : '') +
        '</div>' +
        '<div class="news-title">' + item.title.replace(/[<>]/g, '') + '</div>' +
        '<div class="news-desc" id="newsDesc-' + idx + '">' + item.desc.replace(/[<>]/g, '') + '</div>' +
        '<div class="news-meta">' +
          '<span><span class="label">PUBLISHED:</span> ' + formatDate(item.date) + '</span>' +
          (item.cached
            ? '<span style="color:var(--warn)">READ ' + formatDate(new Date(item.fetchedAt)) + '</span>'
            : '<button class="viz-btn" onclick="translateNews(event, \'newsDesc-' + idx + '\')" style="margin-left:auto;font-size:9px;padding:2px 6px;height:auto">TRANSLATE</button>') +
        '</div>' +
      '</div>' +
    '</a></div>';
}

function renderNewsEmpty(cat, reason) {
  var msgs = {
    offline: 'SIN CONEXIÓN — no hay cache guardado para esta categoría todavía.\n\nAbrí el dashboard con red una vez para|archivear el feed.',
    rate:  'RATE LIMIT del agregador. Probá en unos minutos.\n\nLos artículos cacheados se muestran si los hay.',
    fail:  'No se pudo leer ningún feed de esta categoría.\n\nPuede ser un problema de red o que las fuentes esten caída.'
  };
  return '<div class="empty-msg" style="white-space:pre-wrap">' +
    '<div style="color:var(--error);font-weight:700">[ SIGNAL_LOST ]</div>' +
    '<div style="margin-top:12px">' + (msgs[reason] || msgs.fail) + '</div>' +
    '<div style="margin-top:12px;color:var(--outline-bright)">CAT: ' + cat + '</div>' +
    '</div>';
}

function renderNews(cat, items, stale, listId) {
  var el = document.getElementById(listId || 'newsList');
  if (!el) return;
  if (!items.length) {
    el.innerHTML = renderNewsEmpty(cat, stale);
    return;
  }
  el.innerHTML = items.map(newsItemHTML).join('');
  newsLog('OK', 'NEWS', 'Loaded ' + items.length + ' entries from ' + cat + (stale ? ' (cache)' : ''));
}

/* --- carga principal --- */
var newsInFlight = {};

async function loadNews(force, mount) {
  // mount describe DÓNDE se renderiza: ids + qué categoría está activa.
  mount = mount || window.newsMount;
  var cat = (mount && mount.cat) || window.currentNewsCat || 'ARCHITECTURE';
  var listId = (mount && mount.listId) || 'newsList';
  var healthId = (mount && mount.healthId) || 'newsHealth';
  var ns = (mount && mount.ns) || '';

  var listEl = document.getElementById(listId);
  if (!listEl) return;

  // dedupe: si esta categoría ya se está cargando, no se dispara otra vez
  var flightKey = ns + cat;
  if (newsInFlight[flightKey]) return newsInFlight[flightKey];

  var sources = (mount && mount.sources && mount.sources[cat]) || NEWS_SOURCES[cat] || NEWS_SOURCES.ARCHITECTURE;
  var cached = readNewsCache(ns + cat);
  var fresh = cached && !force && (Date.now() - cached.at) < NEWS_TTL;

  if (fresh) {
    renderNews(cat, cached.items, false, listId);
    renderHealth(cat, healthId);
    return cached.items;
  }

  // Cacheado pero vencido: se muestra igual mientras revalidamos en background.
  if (cached && !force) {
    renderNews(cat, cached.items.map(function (i) {
      return Object.assign({}, i, { cached: true, fetchedAt: cached.at });
    }), false, listId);
  } else if (!listEl.querySelector('.news-item-container')) {
    listEl.innerHTML = '<div class="loading">FETCHING_FEED</div>';
  }

  var job = (async function () {
    var results = await Promise.all(sources.map(fetchSource));

    var items = [];
    var health = { total: sources.length, ok: 0, failed: [] };
    results.forEach(function (r) {
      if (r.ok) { health.ok++; items = items.concat(r.items); }
      else { health.failed.push(r.name + ' (' + r.error + ')'); }
    });
    newsHealth[cat] = health;

    items = dedupe(items);
    // Orden por fecha real. Sin fecha = al final, no mezclado con el resto.
    // El sort va sobre strings/Date indistinto porque la cache devuelve ISO.
    items.sort(function (a, b) {
      var ta = a.date ? new Date(a.date).getTime() : 0;
      var tb = b.date ? new Date(b.date).getTime() : 0;
      if (isNaN(ta)) ta = 0;
      if (isNaN(tb)) tb = 0;
      return tb - ta;
    });
    items = items.slice(0, NEWS_MAX_ITEMS);

    if (items.length) {
      writeNewsCache(ns + cat, items, health);
      renderNews(cat, items, false, listId);
      renderHealth(cat, healthId);
      if (health.ok < health.total) {
        newsLog('WARN', 'NEWS', health.ok + '/' + health.total + ' feeds — ' + health.failed.join(', '));
      }
      return items;
    }

    // Cero items de la red. Último recurso: lo cacheado, mientras no expire.
    var fallback = readNewsCache(ns + cat);
    if (fallback && fallback.items.length && (Date.now() - fallback.at) < NEWS_STALE_TTL) {
      renderNews(cat, fallback.items.map(function (i) {
        return Object.assign({}, i, { cached: true, fetchedAt: fallback.at });
      }), false, listId);
      renderHealth(cat, healthId);
      newsLog('WARN', 'NEWS', 'Feeds caídos — mostrando cache de ' + cat);
      return fallback.items;
    }

    var rateLimited = health.failed.some(function (f) { return /short period|api key/i.test(f); });
    renderNews(cat, [], navigator.onLine === false ? 'offline' : (rateLimited ? 'rate' : 'fail'), listId);
    renderHealth(cat, healthId);
    newsLog('ERR', 'NEWS', 'Sin items en ' + cat + ' (' + health.failed.join(', ') + ')');
    return [];
  })();

  newsInFlight[flightKey] = job;
  try {
    return await job;
  } finally {
    delete newsInFlight[flightKey];
  }
}

/* Monta un panel de feed: tabs de categoría, refresh, y carga inicial.
   Un "mount" = { listId, healthId, catsId, refreshId, sources, defaultCat, ns } */
function mountNewsFeed(m) {
  var state = { cat: m.defaultCat, listId: m.listId, healthId: m.healthId,
                sources: m.sources, ns: m.ns || '' };

  var tabs = document.querySelectorAll('#' + m.catsId + ' .viz-btn');
  tabs.forEach(function (tab) {
    tab.addEventListener('click', function () {
      tabs.forEach(function (b) { b.classList.remove('active'); });
      tab.classList.add('active');
      state.cat = tab.dataset.cat;
      if (m.onCatChange) m.onCatChange(state.cat);
      loadNews(true, state);
    });
  });

  var refresh = document.getElementById(m.refreshId);
  if (refresh) {
    refresh.addEventListener('click', function () { loadNews(true, state); });
  }

  loadNews(false, state);
  return state;
}

// Disponible en cuanto carga este archivo: design.js lo necesita durante
// DOMContentLoaded, que se dispara antes de que corra el bundle diferido.
window.mountNewsFeed = mountNewsFeed;

/* --- init --- */
function initNews() {
  // El botón TRANSLATE vive en el markup que renderiza este módulo, así que el
  // handler también. El bundle ya no lo expone (el markup viejo se fue con él).
  window.translateNews = function (event, id) {
    if (event) { event.preventDefault(); event.stopPropagation(); }
    var el = document.getElementById(id);
    if (!el) return;
    var btn = event && event.currentTarget;
    var original = el.dataset.original || el.textContent;

    // Segundo click: volver al original sin volver a pegarle a la API.
    if (el.dataset.translated === '1') {
      el.textContent = original;
      el.dataset.translated = '';
      if (btn) btn.textContent = 'TRANSLATE';
      return;
    }

    el.dataset.original = original;
    if (btn) btn.textContent = '...';

    // Sin API key, el endpoint público de MyMemory es la opción que no pide
    // signup. Si falla, el texto queda intacto — nunca se pierde contenido.
    var url = 'https://api.mymemory.translated.net/get?q=' +
      encodeURIComponent(original.slice(0, 480)) + '&langpair=en|es';
    fetch(url)
      .then(function (r) { return r.json(); })
      .then(function (d) {
        var t = d && d.responseData && d.responseData.translatedText;
        if (!t || d.responseStatus !== 200) throw new Error('no translation');
        el.textContent = t;
        el.dataset.translated = '1';
        if (btn) btn.textContent = 'ORIGINAL';
      })
      .catch(function () {
        if (btn) btn.textContent = 'TRANSLATE';
      });
  };

  // Reconectar: si vuelve la red y no hay nada cacheado, reintentar.
  window.addEventListener('online', function () {
    var cat = window.currentNewsCat || 'ARCHITECTURE';
    var c = readNewsCache(cat);
    if (!c || !c.items.length) loadNews(true, window.newsMount);
  });

  // Refresco automático
  if (window.newsAutoRefresh) window.newsAutoRefresh();

  // Montaje del panel de noticias del terminal.
  window.newsMount = window.mountNewsFeed({
    catsId: 'newsCategories',
    listId: 'newsList',
    healthId: 'newsHealth',
    refreshId: 'refreshNewsBtn',
    sources: NEWS_SOURCES,
    defaultCat: 'ARCHITECTURE',
    onCatChange: function (cat) { window.currentNewsCat = cat; }
  });
}

function scheduleNewsAutoRefresh() {
  window.newsAutoRefresh = function () {
    if (window.newsRefreshTimer) clearInterval(window.newsRefreshTimer);
    window.newsRefreshTimer = null;

    // Respeta el toggle del panel de settings (sys_settings.autoNews).
    var on = true;
    try {
      var s = JSON.parse(localStorage.getItem('sys_settings') || '{}');
      if (typeof s.autoNews === 'boolean') on = s.autoNews;
    } catch (e) { /* settings corrupto: refrescamos igual */ }
    if (!on) return;

    // 30 min, alineado con el TTL de cache: cuando dispara, la cache venció.
    window.newsRefreshTimer = setInterval(function () { loadNews(false); }, 30 * 60 * 1000);
  };
}

scheduleNewsAutoRefresh();