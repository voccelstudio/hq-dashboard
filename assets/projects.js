/* ===== PROJECT TRACKER / SHEETS UPLINK =====
   Conecta a un Google Apps Script Web App (JSON) para leer proyectos.
   - Cache en localStorage para modo offline.
   - Si no hay URL o falla la red, muestra cache o datos de ejemplo.
   - Sin dependencias; respeta la estética/variables del dashboard.
*/
(function () {
  'use strict';

  var URL_KEY = 'sys_sheets_api_url';
  var CACHE_KEY = 'sys_projects_cache';
  var FETCH_TIMEOUT = 9000;

  var SAMPLE = [
    { id: 'PRJ-001', proyecto: 'HQ Dashboard', contexto: 'DEV', estado: 'ACTIVE', prioridad: 'HIGH', proxima_accion: 'Conectar Project Tracker a Sheets', esperando_de: '', ultima_actualizacion: '2026-04-06', notas: 'Módulo nuevo. Configurar SHEETS_API_URL en SYSTEM_CONFIGURATION > DATA_SYNC.' },
    { id: 'PRJ-002', proyecto: 'Casa / Remodelación', contexto: 'ARCH', estado: 'WAITING', prioridad: 'MED', proxima_accion: 'Confirmar presupuesto de materiales', esperando_de: 'Proveedor', ultima_actualizacion: '2026-04-02', notas: 'Esperando cotización actualizada.' },
    { id: 'PRJ-003', proyecto: 'Portfolio web', contexto: 'PRODUCT', estado: 'BLOCKED', prioridad: 'MED', proxima_accion: 'Definir copy final de landing', esperando_de: 'Contenido', ultima_actualizacion: '2026-03-28', notas: 'Bloqueado por falta de assets.' },
    { id: 'PRJ-004', proyecto: 'Rutina personal', contexto: 'PERSONAL', estado: 'DONE', prioridad: 'LOW', proxima_accion: 'Revisar objetivos del mes', esperando_de: '', ultima_actualizacion: '2026-03-20', notas: 'Ciclo cerrado.' }
  ];

  var state = {
    items: [],
    updatedAt: null,
    source: 'NONE', // LIVE | CACHE | SAMPLE | ERROR
    loading: false,
    contextFilter: 'ALL',
    statusFilter: 'ALL'
  };

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]; }); }
  function norm(s) { return String(s == null ? '' : s).trim(); }
  function upper(s) { return norm(s).toUpperCase(); }

  function getUrl() { return norm(localStorage.getItem(URL_KEY) || ''); }
  function setUrl(v) {
    var val = norm(v);
    if (val) localStorage.setItem(URL_KEY, val);
    else localStorage.removeItem(URL_KEY);
  }

  function readCache() {
    try {
      var raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      var d = JSON.parse(raw);
      if (!d || !Array.isArray(d.items)) return null;
      return d;
    } catch (e) { return null; }
  }

  function writeCache(items, updatedAt) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ items: items, updatedAt: updatedAt || new Date().toISOString(), cachedAt: new Date().toISOString() }));
    } catch (e) { /* quota */ }
  }

  function normalizeItem(raw, idx) {
    var r = raw || {};
    // accept both exact headers and a few common variants
    var get = function () {
      for (var i = 0; i < arguments.length; i++) {
        var k = arguments[i];
        if (r[k] != null && norm(r[k]) !== '') return norm(r[k]);
        // case-insensitive fallback
        var lk = k.toLowerCase();
        for (var rk in r) { if (rk.toLowerCase() === lk && norm(r[rk]) !== '') return norm(r[rk]); }
      }
      return '';
    };
    var item = {
      id: get('id', 'ID') || ('PRJ-' + String(idx + 1).padStart(3, '0')),
      proyecto: get('proyecto', 'project', 'nombre', 'name') || 'UNTITLED',
      contexto: upper(get('contexto', 'context', 'frente', 'category')) || 'GENERAL',
      estado: upper(get('estado', 'status', 'state')) || 'ACTIVE',
      prioridad: upper(get('prioridad', 'priority')) || 'MED',
      proxima_accion: get('proxima_accion', 'next_action', 'next', 'accion') || '--',
      esperando_de: get('esperando_de', 'waiting_for', 'waiting', 'blocked_by') || '',
      ultima_actualizacion: get('ultima_actualizacion', 'updated', 'last_update', 'fecha') || '',
      notas: get('notas', 'notes', 'note') || ''
    };
    // normalize known statuses
    var st = item.estado;
    if (st === 'IN_PROGRESS' || st === 'IN PROGRESS' || st === 'DOING' || st === 'WIP') item.estado = 'ACTIVE';
    if (st === 'PENDING' || st === 'ON_HOLD' || st === 'ON HOLD' || st === 'HOLD') item.estado = 'WAITING';
    if (st === 'COMPLETE' || st === 'COMPLETED') item.estado = 'DONE';
    return item;
  }

  function normalizePayload(payload) {
    var items = [];
    var updatedAt = null;
    if (Array.isArray(payload)) {
      items = payload;
    } else if (payload && typeof payload === 'object') {
      if (Array.isArray(payload.items)) items = payload.items;
      else if (Array.isArray(payload.data)) items = payload.data;
      else if (Array.isArray(payload.rows)) items = payload.rows;
      updatedAt = payload.updatedAt || payload.updated_at || payload.lastSync || null;
    }
    var out = [];
    for (var i = 0; i < items.length; i++) {
      var it = normalizeItem(items[i], i);
      // skip fully empty rows
      var empty = !norm(items[i] && (items[i].proyecto || items[i].project || items[i].nombre || items[i].name)) && !norm(items[i] && (items[i].proxima_accion || items[i].next_action || items[i].next));
      // but keep rows that at least have an id+proyecto or proyecto
      var hasProject = norm(it.proyecto) && it.proyecto !== 'UNTITLED';
      var hasId = norm(items[i] && (items[i].id || items[i].ID));
      if (!hasProject && !hasId) continue;
      // also skip rows where everything meaningful is empty
      if (!hasProject && !norm(it.proxima_accion || '') && !norm(it.notas || '')) continue;
      out.push(it);
    }
    return { items: out, updatedAt: updatedAt };
  }

  function fetchWithTimeout(url, ms) {
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = setTimeout(function () { try { if (ctrl) ctrl.abort(); } catch (e) {} }, ms);
    return fetch(url, { method: 'GET', cache: 'no-store', signal: ctrl ? ctrl.signal : undefined })
      .then(function (res) {
        clearTimeout(timer);
        if (!res.ok) throw new Error('HTTP_' + res.status);
        return res.json();
      })
      .catch(function (err) { clearTimeout(timer); throw err; });
  }

  function formatTime(iso) {
    if (!iso) return '--';
    try {
      var d = new Date(iso);
      if (isNaN(d.getTime())) return String(iso);
      return d.toLocaleString('es-PY', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch (e) { return String(iso); }
  }

  function statusClass(st) {
    st = upper(st);
    if (st === 'ACTIVE') return 'is-active';
    if (st === 'WAITING') return 'is-waiting';
    if (st === 'BLOCKED') return 'is-blocked';
    if (st === 'DONE') return 'is-done';
    return 'is-other';
  }

  function priorityClass(p) {
    p = upper(p);
    if (p === 'HIGH' || p === 'ALTA' || p === 'P1') return 'p-high';
    if (p === 'LOW' || p === 'BAJA' || p === 'P3') return 'p-low';
    return 'p-med';
  }

  function uniqueContexts(items) {
    var seen = {};
    var out = [];
    for (var i = 0; i < items.length; i++) {
      var c = upper(items[i].contexto || 'GENERAL');
      if (!c) c = 'GENERAL';
      if (!seen[c]) { seen[c] = true; out.push(c); }
    }
    out.sort();
    return out;
  }

  function setSyncUI(statusText, mode) {
    var el = $('projectsSyncStatus');
    if (el) {
      el.textContent = statusText;
      el.className = 'projects-sync-status ' + (mode || '');
    }
    var btn = $('projectsSyncBtn');
    if (btn) {
      btn.classList.toggle('syncing', !!state.loading);
      btn.disabled = !!state.loading;
    }
  }

  function renderFilters() {
    var wrap = $('projectContextFilters');
    if (!wrap) return;
    var ctxs = uniqueContexts(state.items);
    var html = '<button class="viz-btn' + (state.contextFilter === 'ALL' ? ' active' : '') + '" data-filter="context" data-value="ALL" type="button">ALL</button>';
    for (var i = 0; i < ctxs.length; i++) {
      var c = ctxs[i];
      html += '<button class="viz-btn' + (state.contextFilter === c ? ' active' : '') + '" data-filter="context" data-value="' + esc(c) + '" type="button">' + esc(c) + '</button>';
    }
    wrap.innerHTML = html;
    wrap.querySelectorAll('[data-filter="context"]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.contextFilter = btn.getAttribute('data-value') || 'ALL';
        renderFilters();
        renderList();
      });
    });

    // status buttons (static in HTML, but we need to sync active state)
    var swrap = $('projectStatusFilters');
    if (swrap) {
      swrap.querySelectorAll('[data-filter="status"]').forEach(function (btn) {
        var v = btn.getAttribute('data-value') || 'ALL';
        btn.classList.toggle('active', v === state.statusFilter);
        btn.onclick = function () {
          state.statusFilter = v;
          renderFilters();
          renderList();
        };
      });
    }
  }

  function getFiltered() {
    return state.items.filter(function (it) {
      var okCtx = state.contextFilter === 'ALL' || upper(it.contexto) === state.contextFilter;
      var okSt = state.statusFilter === 'ALL' || upper(it.estado) === state.statusFilter;
      return okCtx && okSt;
    });
  }

  function renderList() {
    var list = $('projectsList');
    var count = $('projectsCount');
    var items = getFiltered();
    if (count) count.textContent = String(items.length);

    if (!list) return;
    if (!items.length) {
      var msg = !getUrl() && state.source === 'SAMPLE'
        ? 'NO_PROJECT_DATA // CONFIGURE_SHEETS_API_URL IN SYSTEM_CONFIGURATION'
        : 'NO_MATCHING_PROJECTS // ADJUST_FILTERS';
      list.innerHTML = '<div class="loading">' + esc(msg) + '</div>';
      renderDashboardSummary();
      return;
    }

    list.innerHTML = items.map(function (it) {
      var st = upper(it.estado);
      var wait = norm(it.esperando_de);
      var showWait = wait && (st === 'WAITING' || st === 'BLOCKED' || wait !== '--');
      var notes = norm(it.notas);
      var notesId = 'pn-' + esc(it.id).replace(/[^a-zA-Z0-9_-]/g, '');
      return '' +
        '<article class="project-card ' + statusClass(st) + '">' +
          '<div class="project-card-top">' +
            '<div class="project-id">' + esc(it.id) + '</div>' +
            '<div class="project-badges">' +
              '<span class="project-badge context">' + esc(it.contexto || 'GENERAL') + '</span>' +
              '<span class="project-badge status ' + statusClass(st) + '">' + esc(st) + '</span>' +
              '<span class="project-badge priority ' + priorityClass(it.prioridad) + '">PRI:' + esc(it.prioridad || 'MED') + '</span>' +
            '</div>' +
          '</div>' +
          '<div class="project-name">' + esc(it.proyecto) + '</div>' +
          '<div class="project-next"><span class="project-label">NEXT_ACTION</span><span class="project-value">' + esc(it.proxima_accion || '--') + '</span></div>' +
          '<div class="project-grid">' +
            '<div class="project-field' + (showWait ? ' is-waiting' : '') + '"><span class="project-label">ESPERANDO_DE</span><span class="project-value">' + esc(wait || '--') + '</span></div>' +
            '<div class="project-field"><span class="project-label">ULTIMA_ACTUALIZACION</span><span class="project-value">' + esc(it.ultima_actualizacion || '--') + '</span></div>' +
          '</div>' +
          (notes
            ? '<details class="project-notes"><summary><span class="material-symbols-outlined">notes</span>NOTAS</summary><div class="project-notes-body" id="' + notesId + '">' + esc(notes) + '</div></details>'
            : '<div class="project-notes-empty"><span class="project-label">NOTAS</span><span class="project-value muted">--</span></div>') +
        '</article>';
    }).join('');

    renderDashboardSummary();
  }

  function renderDashboardSummary() {
    var box = $('projectsDashSummary');
    var status = $('projectsDashStatus');
    if (!box) return;
    var active = state.items.filter(function (it) {
      var st = upper(it.estado);
      return st === 'ACTIVE' || st === 'WAITING' || st === 'BLOCKED';
    });
    // sort: BLOCKED, WAITING, ACTIVE then priority
    var weight = { BLOCKED: 0, WAITING: 1, ACTIVE: 2, DONE: 3 };
    active.sort(function (a, b) {
      var wa = weight[upper(a.estado)]; if (wa == null) wa = 2;
      var wb = weight[upper(b.estado)]; if (wb == null) wb = 2;
      if (wa !== wb) return wa - wb;
      return 0;
    });
    var show = active.slice(0, 4);
    if (status) {
      var label = state.source === 'LIVE' ? 'LIVE' : (state.source === 'CACHE' ? 'CACHE' : (state.source === 'SAMPLE' ? 'SAMPLE' : 'OFFLINE'));
      status.textContent = label + ' // ' + String(active.length) + ' OPEN';
      status.style.color = state.source === 'LIVE' ? 'var(--success)' : (state.source === 'CACHE' || state.source === 'SAMPLE' ? 'var(--warn)' : 'var(--on-surface-dim)');
    }
    if (!show.length) {
      box.innerHTML = '<div class="loading">NO_ACTIVE_PROJECTS</div>';
      return;
    }
    box.innerHTML = show.map(function (it) {
      var st = upper(it.estado);
      return '' +
        '<div class="projects-dash-row">' +
          '<span class="project-badge status ' + statusClass(st) + '">' + esc(st) + '</span>' +
          '<span class="projects-dash-name">' + esc(it.proyecto) + '</span>' +
          '<span class="projects-dash-next">' + esc(it.proxima_accion || '--') + '</span>' +
        '</div>';
    }).join('') + (active.length > show.length ? '<div class="projects-dash-more">+' + (active.length - show.length) + ' MORE // OPEN PROJECTS VIEW</div>' : '');
  }

  function setSourceMeta() {
    var src = $('projectsSource');
    var last = $('projectsLastSync');
    if (src) {
      var url = getUrl();
      if (state.source === 'LIVE') src.textContent = 'SHEETS_LIVE';
      else if (state.source === 'CACHE') src.textContent = url ? 'LOCAL_CACHE (OFFLINE)' : 'LOCAL_CACHE';
      else if (state.source === 'SAMPLE') src.textContent = 'SAMPLE_DATA';
      else src.textContent = url ? 'CONFIGURED' : 'NOT_CONFIGURED';
    }
    if (last) last.textContent = formatTime(state.updatedAt);
  }

  async function syncProjects(force) {
    if (state.loading) return;
    var url = getUrl();
    var cached = readCache();

    if (!url) {
      state.items = (cached && cached.items && cached.items.length) ? cached.items.map(function (r, i) { return normalizeItem(r, i); }) : SAMPLE.slice();
      state.updatedAt = (cached && (cached.updatedAt || cached.cachedAt)) || null;
      state.source = (cached && cached.items && cached.items.length) ? 'CACHE' : 'SAMPLE';
      setSyncUI(state.source === 'CACHE' ? 'UPLINK: CACHE_MODE' : 'UPLINK: SAMPLE_MODE', state.source === 'CACHE' ? 'warn' : 'warn');
      setSourceMeta();
      renderFilters();
      renderList();
      return;
    }

    state.loading = true;
    setSyncUI('SYNCING...', 'loading');
    try {
      var payload = await fetchWithTimeout(url, FETCH_TIMEOUT);
      var normalized = normalizePayload(payload);
      state.items = normalized.items;
      state.updatedAt = normalized.updatedAt || new Date().toISOString();
      state.source = 'LIVE';
      writeCache(state.items, state.updatedAt);
      setSyncUI('UPLINK: LIVE', 'ok');
      setSourceMeta();
      renderFilters();
      renderList();
      toast('Projects synced', 'ok', 'SHEETS');
    } catch (err) {
      var fallback = readCache();
      if (fallback && Array.isArray(fallback.items) && fallback.items.length) {
        state.items = fallback.items.map(function (r, i) { return normalizeItem(r, i); });
        state.updatedAt = fallback.updatedAt || fallback.cachedAt || null;
        state.source = 'CACHE';
        setSyncUI('UPLINK: CACHE_MODE', 'warn');
        setSourceMeta();
        renderFilters();
        renderList();
        toast('Sync failed — showing cache', 'warn', 'SHEETS');
      } else {
        state.items = SAMPLE.slice();
        state.updatedAt = null;
        state.source = 'SAMPLE';
        setSyncUI('UPLINK: OFFLINE', 'err');
        setSourceMeta();
        renderFilters();
        renderList();
        toast('Sync failed — showing sample', 'warn', 'SHEETS');
      }
      console.warn('[PROJECTS] sync error', err);
    } finally {
      state.loading = false;
      var btn = $('projectsSyncBtn');
      if (btn) { btn.classList.remove('syncing'); btn.disabled = false; }
    }
  }

  function toast(msg, type, tag) {
    try {
      if (typeof window.showToast === 'function') return window.showToast(msg, type, tag);
      if (typeof window.m === 'function') return window.m(msg, type, tag);
    } catch (e) {}
    // fallback toast
    var c = $('toastContainer');
    if (!c) return;
    var t = document.createElement('div');
    t.className = 'toast';
    t.innerHTML = '<span class="tag">[ ' + esc(tag || 'SYS') + ' ]</span><span class="msg">' + esc(msg) + '</span>';
    c.appendChild(t);
    setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 3000);
  }

  /* Settings integration (bundle owns modal; we hook around it) */
  function loadSheetsField() {
    var input = $('setSheetsApiUrl');
    if (input) input.value = getUrl();
  }
  function saveSheetsField() {
    var input = $('setSheetsApiUrl');
    if (input) setUrl(input.value);
  }

  function wireSettings() {
    var btn = $('settingsBtn');
    if (btn) btn.addEventListener('click', function () { setTimeout(loadSheetsField, 0); });
    var save = $('settingsSaveBtn');
    if (save) save.addEventListener('click', function () { saveSheetsField(); setTimeout(function () { syncProjects(false); }, 0); });
    // also save on Enter in the field
    var input = $('setSheetsApiUrl');
    if (input) input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); saveSheetsField(); syncProjects(false); }
    });
  }

  function wireSync() {
    var btn = $('projectsSyncBtn');
    if (btn) btn.addEventListener('click', function () { syncProjects(true); });
  }

  // Refresh when view becomes active
  function wireView() {
    document.addEventListener('view:changed', function (e) {
      if (e && e.detail && e.detail.view === 'projects') {
        // if never loaded, load; otherwise keep
        if (!state.items.length) syncProjects(false);
      }
    });
  }

  function init() {
    loadSheetsField();
    wireSettings();
    wireSync();
    wireView();
    // initial load (uses cache/sample; will fetch if URL configured)
    syncProjects(false);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  // expose for debugging/manual refresh
  window.ProjectTracker = { sync: syncProjects, getState: function () { return state; } };
})();
