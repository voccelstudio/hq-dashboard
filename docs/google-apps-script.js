/**
 * Google Apps Script Web App para HQ Dashboard // Project Tracker
 *
 * HOJA (fila 1 = encabezados exactos):
 * id | proyecto | contexto | estado | prioridad | proxima_accion | esperando_de | ultima_actualizacion | notas
 *
 * DESPLIEGUE (Google Sheets):
 * 1) Abrí tu Google Sheet y dejá la fila 1 con los encabezados de arriba.
 * 2) Extensiones > Apps Script.
 * 3) Pegá este archivo completo en Code.gs (reemplazando el contenido).
 * 4) Guardá. (Opcional) Ejecutá "seedExampleRows" una vez para crear filas de ejemplo.
 * 5) Implementar > Nueva implementación > Tipo: Aplicación web.
 *    - Descripción: HQ Dashboard Project Tracker
 *    - Ejecutar como: Yo
 *    - Quién tiene acceso: Cualquier persona (Anyone)
 * 6) Copiá la URL "Web app" (termina en /exec) y pegala en el dashboard:
 *    SYSTEM_CONFIGURATION > DATA_SYNC > SHEETS_API_URL.
 *
 * NOTA: si cambiás el código, volvé a Implementar > Administrar implementaciones > Editar
 * y elegí "Nueva versión" para que la URL /exec sirva la versión nueva.
 */

const SHEET_NAME = 'Projects'; // Cambiá si tu pestaña se llama distinto. Si no existe, usa la primera hoja.
const HEADERS = [
  'id',
  'proyecto',
  'contexto',
  'estado',
  'prioridad',
  'proxima_accion',
  'esperando_de',
  'ultima_actualizacion',
  'notas'
];

function getSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  return ss.getSheetByName(SHEET_NAME) || ss.getSheets()[0];
}

function normalizeHeader_(h) {
  return String(h || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[áàä]/g, 'a')
    .replace(/[éèë]/g, 'e')
    .replace(/[íìï]/g, 'i')
    .replace(/[óòö]/g, 'o')
    .replace(/[úùü]/g, 'u');
}

function headerIndexMap_(sheet) {
  const lastCol = Math.max(sheet.getLastColumn(), HEADERS.length);
  const row = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  const map = {};
  row.forEach((h, i) => {
    const key = normalizeHeader_(h);
    if (key) map[key] = i; // 0-based
  });
  return map;
}

function isRowEmpty_(row) {
  return row.every((cell) => String(cell == null ? '' : cell).trim() === '');
}

function toIsoDate_(value) {
  if (value instanceof Date && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, Session.getScriptTimeZone() || 'UTC', 'yyyy-MM-dd');
  }
  const s = String(value == null ? '' : value).trim();
  return s;
}

function readItems_() {
  const sheet = getSheet_();
  const lastRow = sheet.getLastRow();
  const lastCol = Math.max(sheet.getLastColumn(), HEADERS.length);
  if (lastRow < 2) return [];

  const map = headerIndexMap_(sheet);
  const values = sheet.getRange(2, 1, lastRow - 1, lastCol).getValues();
  const items = [];

  values.forEach((row) => {
    if (isRowEmpty_(row)) return;
    const obj = {};
    HEADERS.forEach((h) => {
      const idx = Object.prototype.hasOwnProperty.call(map, h) ? map[h] : HEADERS.indexOf(h);
      let val = idx >= 0 && idx < row.length ? row[idx] : '';
      if (h === 'ultima_actualizacion') val = toIsoDate_(val);
      obj[h] = String(val == null ? '' : val).trim();
    });

    // Omitir filas sin proyecto ni id
    if (!obj.proyecto && !obj.id) return;
    items.push(obj);
  });

  return items;
}

function json_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * GET -> devuelve { updatedAt, items: [...] }
 * Opcional: ?action=list (default)
 */
function doGet(e) {
  try {
    const action = String((e && e.parameter && e.parameter.action) || 'list').toLowerCase();
    if (action === 'ping') {
      return json_({ ok: true, updatedAt: new Date().toISOString(), message: 'pong' });
    }

    const items = readItems_();
    return json_({
      ok: true,
      updatedAt: new Date().toISOString(),
      count: items.length,
      items
    });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

/**
 * POST -> preparado para actualizar estado o agregar una nota desde el dashboard a futuro.
 *
 * Body JSON esperado (ejemplos):
 * 1) Actualizar estado:
 *    { "action": "update_status", "id": "PRJ-001", "estado": "DONE" }
 *
 * 2) Agregar/actualizar nota (append):
 *    { "action": "append_note", "id": "PRJ-001", "nota": "Llamar al cliente" }
 *
 * 3) Upsert de fila completa (por id):
 *    { "action": "upsert", "item": { "id": "PRJ-001", "proyecto": "...", ... } }
 *
 * IMPORTANTE: para POST desde un navegador (fetch) puede requerir que la Web App
 * esté desplegada como "Cualquier persona" y usar Content-Type: text/plain para evitar preflight CORS.
 */
function doPost(e) {
  try {
    const body = parseBody_(e);
    const action = String(body.action || '').toLowerCase();

    if (action === 'update_status') {
      return json_(updateStatus_(body.id, body.estado));
    }
    if (action === 'append_note') {
      return json_(appendNote_(body.id, body.nota || body.note || ''));
    }
    if (action === 'upsert') {
      return json_(upsertItem_(body.item || body));
    }

    return json_({ ok: false, error: 'UNKNOWN_ACTION', allowed: ['update_status', 'append_note', 'upsert'] });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function parseBody_(e) {
  if (!e || !e.postData || !e.postData.contents) return {};
  const raw = e.postData.contents;
  try {
    return JSON.parse(raw);
  } catch (err) {
    // soporta form-encoded payload=<json>
    if (e.parameter && e.parameter.payload) return JSON.parse(e.parameter.payload);
    throw new Error('INVALID_JSON_BODY');
  }
}

function findRowById_(sheet, id) {
  const target = String(id || '').trim();
  if (!target) return -1;
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return -1;
  const map = headerIndexMap_(sheet);
  const idCol = (Object.prototype.hasOwnProperty.call(map, 'id') ? map.id : 0) + 1; // 1-based
  const values = sheet.getRange(2, idCol, lastRow - 1, 1).getValues();
  for (let i = 0; i < values.length; i++) {
    if (String(values[i][0] || '').trim() === target) return i + 2; // sheet row
  }
  return -1;
}

function ensureHeaders_() {
  const sheet = getSheet_();
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
    return;
  }
  const map = headerIndexMap_(sheet);
  const missing = HEADERS.filter((h) => !Object.prototype.hasOwnProperty.call(map, h));
  if (missing.length) {
    const startCol = sheet.getLastColumn() + 1;
    sheet.getRange(1, startCol, 1, missing.length).setValues([missing]);
  }
}

function updateStatus_(id, estado) {
  if (!id) return { ok: false, error: 'MISSING_ID' };
  if (!estado) return { ok: false, error: 'MISSING_ESTADO' };
  const sheet = getSheet_();
  ensureHeaders_();
  const row = findRowById_(sheet, id);
  if (row < 0) return { ok: false, error: 'NOT_FOUND', id: String(id) };

  const map = headerIndexMap_(sheet);
  const estadoCol = (Object.prototype.hasOwnProperty.call(map, 'estado') ? map.estado : HEADERS.indexOf('estado')) + 1;
  const updatedCol = (Object.prototype.hasOwnProperty.call(map, 'ultima_actualizacion') ? map.ultima_actualizacion : HEADERS.indexOf('ultima_actualizacion')) + 1;

  sheet.getRange(row, estadoCol).setValue(String(estado).trim());
  sheet.getRange(row, updatedCol).setValue(Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'UTC', 'yyyy-MM-dd'));
  return { ok: true, action: 'update_status', id: String(id), estado: String(estado).trim() };
}

function appendNote_(id, nota) {
  if (!id) return { ok: false, error: 'MISSING_ID' };
  const text = String(nota || '').trim();
  if (!text) return { ok: false, error: 'MISSING_NOTA' };
  const sheet = getSheet_();
  ensureHeaders_();
  const row = findRowById_(sheet, id);
  if (row < 0) return { ok: false, error: 'NOT_FOUND', id: String(id) };

  const map = headerIndexMap_(sheet);
  const notesCol = (Object.prototype.hasOwnProperty.call(map, 'notas') ? map.notas : HEADERS.indexOf('notas')) + 1;
  const updatedCol = (Object.prototype.hasOwnProperty.call(map, 'ultima_actualizacion') ? map.ultima_actualizacion : HEADERS.indexOf('ultima_actualizacion')) + 1;
  const cell = sheet.getRange(row, notesCol);
  const prev = String(cell.getValue() || '').trim();
  const stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'UTC', 'yyyy-MM-dd HH:mm');
  const entry = '[' + stamp + '] ' + text;
  cell.setValue(prev ? (prev + '\n' + entry) : entry);
  sheet.getRange(row, updatedCol).setValue(Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'UTC', 'yyyy-MM-dd'));
  return { ok: true, action: 'append_note', id: String(id) };
}

function upsertItem_(item) {
  if (!item || typeof item !== 'object') return { ok: false, error: 'MISSING_ITEM' };
  const id = String(item.id || '').trim();
  if (!id) return { ok: false, error: 'MISSING_ID' };
  const sheet = getSheet_();
  ensureHeaders_();
  const map = headerIndexMap_(sheet);
  let row = findRowById_(sheet, id);
  if (row < 0) row = sheet.getLastRow() + 1;

  HEADERS.forEach((h) => {
    if (!Object.prototype.hasOwnProperty.call(item, h)) return;
    const col = (Object.prototype.hasOwnProperty.call(map, h) ? map[h] : HEADERS.indexOf(h)) + 1;
    let val = item[h];
    if (h === 'ultima_actualizacion' && !val) {
      val = Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'UTC', 'yyyy-MM-dd');
    }
    sheet.getRange(row, col).setValue(String(val == null ? '' : val).trim());
  });

  // ensure id written
  const idCol = (Object.prototype.hasOwnProperty.call(map, 'id') ? map.id : 0) + 1;
  sheet.getRange(row, idCol).setValue(id);
  return { ok: true, action: 'upsert', id: id, row: row };
}

/**
 * Utilidad opcional: crea encabezados + filas de ejemplo.
 * Ejecutala manualmente desde el editor de Apps Script si querés arrancar rápido.
 */
function seedExampleRows() {
  const sheet = getSheet_();
  ensureHeaders_();
  if (sheet.getLastRow() > 1) return; // no pisar datos existentes
  const rows = [
    ['PRJ-001', 'HQ Dashboard', 'DEV', 'ACTIVE', 'HIGH', 'Conectar Project Tracker a Sheets', '', '2026-04-06', 'Configurar URL en SYSTEM_CONFIGURATION.'],
    ['PRJ-002', 'Casa / Remodelación', 'ARCH', 'WAITING', 'MED', 'Confirmar presupuesto de materiales', 'Proveedor', '2026-04-02', 'Esperando cotización.'],
    ['PRJ-003', 'Portfolio web', 'PRODUCT', 'BLOCKED', 'MED', 'Definir copy final de landing', 'Contenido', '2026-03-28', 'Faltan assets.']
  ];
  sheet.getRange(2, 1, rows.length, HEADERS.length).setValues(rows);
}
