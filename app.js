/* Casa Nostra Barbearia — agendamento + painel (MVP)
   Persistência: banco na nuvem (Cloudflare D1, /api/state), com o banco
   local IndexedDB ("casa-nostra-barbearia", store "kv") e o localStorage
   como cópia de segurança ("barbearia-carli-v1" e "barbearia-carli-v1-backup").
   Sem internet, tudo funciona no navegador e sincroniza depois. */
"use strict";

const STORAGE_KEY = "barbearia-carli-v1";
const BACKUP_KEY = "barbearia-carli-v1-backup";
const DB_NAME = "casa-nostra-barbearia";
const DB_VERSION = 1;
const DB_STORE = "kv";
const DB_STATE_KEY = "state";
const WEEKDAYS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

function uid() {
  return "b" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}
function todayStr() {
  const d = new Date();
  return toDateStr(d);
}
function toDateStr(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return y + "-" + m + "-" + day;
}
function fmtDate(dateStr) {
  if (!dateStr) return "";
  const parts = dateStr.split("-");
  return parts[2] + "/" + parts[1] + "/" + parts[0];
}
function fmtBRL(value) {
  return Number(value || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}
function timeToMin(t) {
  const p = String(t).split(":");
  return Number(p[0]) * 60 + Number(p[1]);
}
function minToTime(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return String(h).padStart(2, "0") + ":" + String(m).padStart(2, "0");
}
function addMin(t, minutes) {
  return minToTime(timeToMin(t) + minutes);
}
function escapeHtml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function defaultState() {
  return {
    updatedAt: 0, // hora da última mudança neste aparelho (para a nuvem)
    clearedAt: 0, // hora do último "apagar tudo" (para a limpeza valer na nuvem)
    deletedBarbers: [], // ids de barbeiros excluídos (para não voltarem pela nuvem)
    deletedServices: [], // ids de serviços excluídos (para não voltarem pela nuvem)
    deletedBookings: [], // ids de agendamentos excluídos (para não voltarem pela nuvem)
    deletedAccounts: [], // chaves de contas excluídas (para não voltarem pela nuvem)
    settings: {
      updatedAt: 0, // hora da última mudança nas configurações
      shopName: "Casa Nostra Barbearia",
      whatsapp: "", // só números, ex.: 5511999999999
      openHour: "09:00",
      closeHour: "19:00",
      slotMinutes: 30,
      closedWeekdays: [0], // domingo fechado
      closedDates: [],
      goalEnabled: false, // meta do dia: desligada até o barbeiro ligar nas configurações
      goalValue: 300, // meta de faturamento por dia (R$)
      // Começo do zero: nenhum barbeiro e nenhum serviço pronto. O Jefferson
      // cria tudo manualmente nas Configurações e os dados vão para a nuvem.
      barbers: [],
      services: []
    },
    bookings: [],
    accounts: [] // contas do cliente: { name, phone (só números), password }
  };
}

function isValidState(s) {
  return !!s && typeof s === "object" &&
    !!s.settings && typeof s.settings === "object" &&
    Array.isArray(s.settings.barbers) && Array.isArray(s.settings.services) &&
    Array.isArray(s.bookings);
}
/* Completa campos que faltam com os padrões, sem apagar nada que já existe.
   Protege contra estados antigos ou parcialmente corrompidos.
   Serviços e barbeiros novos do padrão entram no final da lista, para quem
   já usava o site também receber os serviços novos sem perder nada. */
function normalizeState(s) {
  const d = defaultState();
  const settings = Object.assign({}, d.settings, s.settings || {});
  if (!Array.isArray(settings.barbers)) settings.barbers = d.settings.barbers;
  if (!Array.isArray(settings.services)) settings.services = d.settings.services;
  ["barbers", "services"].forEach(function (key) {
    const have = settings[key].map(function (x) { return x.id; });
    d.settings[key].forEach(function (item) {
      if (have.indexOf(item.id) === -1) settings[key].push(item);
    });
  });
  if (!Array.isArray(settings.closedWeekdays)) settings.closedWeekdays = d.settings.closedWeekdays;
  if (!Array.isArray(settings.closedDates)) settings.closedDates = [];
  if (!Array.isArray(s.accounts)) s.accounts = [];
  if (!Array.isArray(s.deletedBarbers)) s.deletedBarbers = [];
  if (!Array.isArray(s.deletedServices)) s.deletedServices = [];
  if (!Array.isArray(s.deletedBookings)) s.deletedBookings = [];
  if (!Array.isArray(s.deletedAccounts)) s.deletedAccounts = [];
  return {
    settings: settings, bookings: Array.isArray(s.bookings) ? s.bookings : [],
    accounts: s.accounts, updatedAt: s.updatedAt || 0, clearedAt: s.clearedAt || 0,
    deletedBarbers: s.deletedBarbers, deletedServices: s.deletedServices,
    deletedBookings: s.deletedBookings, deletedAccounts: s.deletedAccounts
  };
}
function parseStored(raw) {
  if (raw == null || raw === "") return { status: "empty", state: null };
  try {
    const s = JSON.parse(raw);
    return isValidState(s) ? { status: "ok", state: s } : { status: "corrupt", state: null };
  } catch (e) {
    return { status: "corrupt", state: null };
  }
}
function readStored(key) {
  try { return parseStored(localStorage.getItem(key)); } catch (e) { return { status: "corrupt", state: null }; }
}
function readLocalState() { return readStored(STORAGE_KEY); }
function readBackupState() { return readStored(BACKUP_KEY); }
/* Leitura síncrona (localStorage + cópia de segurança), usada como fallback
   quando o IndexedDB não está disponível. Não grava nada. */
function loadState() {
  const local = readLocalState();
  if (local.status === "ok") return normalizeState(local.state);
  const backup = readBackupState();
  if (backup.status === "ok") return normalizeState(backup.state);
  return defaultState();
}

/* ---------- banco local (IndexedDB) ---------- */
/* Toda gravação escreve no IndexedDB E mantém o localStorage atualizado como
   espelho, além de uma cópia de segurança. Na abertura, o IndexedDB é lido
   primeiro; se estiver vazio, os dados do localStorage são migrados para ele
   automaticamente; se o principal estiver corrompido, restaura da cópia. */
let db = null;
let idbWriteChain = Promise.resolve();

function idbSupported() {
  try { return typeof indexedDB !== "undefined" && !!indexedDB; } catch (e) { return false; }
}
function openDB() {
  return new Promise(function (resolve) {
    if (!idbSupported()) { resolve(null); return; }
    let req;
    try { req = indexedDB.open(DB_NAME, DB_VERSION); } catch (e) { resolve(null); return; }
    let done = false;
    const timer = setTimeout(function () {
      if (done) return;
      done = true;
      try { if (req.transaction) req.transaction.abort(); } catch (e) {}
      resolve(null);
    }, 3000);
    req.onupgradeneeded = function () {
      try {
        const database = req.result;
        if (!database.objectStoreNames.contains(DB_STORE)) database.createObjectStore(DB_STORE);
      } catch (e) {}
    };
    req.onsuccess = function () { if (!done) { done = true; clearTimeout(timer); resolve(req.result); } };
    req.onerror = function () { if (!done) { done = true; clearTimeout(timer); resolve(null); } };
    req.onblocked = function () { /* aguarda; o timeout resolve se travar */ };
  });
}
function idbGetState(database) {
  return new Promise(function (resolve, reject) {
    let tx, req;
    try {
      tx = database.transaction(DB_STORE, "readonly");
      req = tx.objectStore(DB_STORE).get(DB_STATE_KEY);
    } catch (e) { reject(e); return; }
    req.onsuccess = function () { resolve(req.result == null ? null : String(req.result)); };
    req.onerror = function () { reject(req.error || new Error("Falha ao ler o banco local.")); };
  });
}
function idbPutState(database, raw) {
  return new Promise(function (resolve, reject) {
    let tx;
    try { tx = database.transaction(DB_STORE, "readwrite"); } catch (e) { reject(e); return; }
    tx.oncomplete = function () { resolve(); };
    tx.onerror = function () { reject(tx.error || new Error("Falha ao gravar no banco local.")); };
    tx.onabort = function () { reject(tx.error || new Error("Gravação no banco local cancelada.")); };
    try { tx.objectStore(DB_STORE).put(raw, DB_STATE_KEY); } catch (e) { reject(e); }
  });
}
function idbClearState(database) {
  return new Promise(function (resolve, reject) {
    let tx;
    try { tx = database.transaction(DB_STORE, "readwrite"); } catch (e) { reject(e); return; }
    tx.oncomplete = function () { resolve(); };
    tx.onerror = function () { reject(tx.error || new Error("Falha ao limpar o banco local.")); };
    try { tx.objectStore(DB_STORE).clear(); } catch (e) { reject(e); }
  });
}
/* Espelho + cópia de segurança no localStorage, de forma síncrona. */
function persistLocal(s) {
  const raw = JSON.stringify(s);
  try { localStorage.setItem(STORAGE_KEY, raw); } catch (e) {}
  try { localStorage.setItem(BACKUP_KEY, raw); } catch (e) {}
}
function queueIdbWrite(raw) {
  if (!db) return;
  idbWriteChain = idbWriteChain
    .then(function () { return idbPutState(db, raw); })
    .catch(function () {});
}
/* Grava em todos os lugares. Retorna false só quando não conseguiu salvar
   em lugar nenhum (localStorage cheio/bloqueado E sem IndexedDB). Depois de
   salvar local, envia para a nuvem (em segundo plano). */
function saveState(s) {
  s.updatedAt = Date.now();
  const raw = JSON.stringify(s);
  let localOk = true;
  try { localStorage.setItem(STORAGE_KEY, raw); } catch (e) { localOk = false; }
  try { localStorage.setItem(BACKUP_KEY, raw); } catch (e) {}
  if (db) queueIdbWrite(raw);
  queueCloudPush(s);
  return localOk || !!db;
}
/* Abertura: IndexedDB primeiro; se vazio, migra do localStorage; se o
   principal estiver corrompido, restaura da cópia de segurança; sem nada,
   cria o estado inicial. Um estado válido nunca é sobrescrito por um vazio. */
async function bootState() {
  const local = readLocalState();
  const backup = readBackupState();
  let picked = null;
  try { db = await openDB(); } catch (e) { db = null; }
  if (db) {
    let rawIdb = null;
    try { rawIdb = await idbGetState(db); } catch (e) { rawIdb = null; }
    const fromIdb = parseStored(rawIdb);
    if (fromIdb.status === "ok") picked = normalizeState(fromIdb.state);
    else if (local.status === "ok") picked = normalizeState(local.state);
    else if (backup.status === "ok") picked = normalizeState(backup.state);
    else { picked = defaultState(); }
    persistLocal(picked);
    try { await idbPutState(db, JSON.stringify(picked)); } catch (e) {}
  } else {
    if (local.status === "ok") picked = normalizeState(local.state);
    else if (backup.status === "ok") picked = normalizeState(backup.state);
    else { picked = defaultState(); }
    persistLocal(picked);
  }
  // Depois do local, junta com a nuvem (ou sobe o local, se a nuvem está vazia).
  try {
    const synced = await syncWithCloud(picked);
    if (JSON.stringify(synced) !== JSON.stringify(picked)) {
      picked = synced;
      persistLocal(picked);
      try { if (db) await idbPutState(db, JSON.stringify(picked)); } catch (e) {}
      queueCloudPush(picked); // sobe o estado juntado para a nuvem
    }
  } catch (e) {}
  state = picked;
}
/* ---------- banco na nuvem (Cloudflare D1) ---------- */
/* O mesmo estado salvo no navegador também vai para a nuvem, para todos os
   aparelhos verem os mesmos dados. O navegador continua sendo cópia de
   segurança: sem internet, tudo funciona local e sincroniza depois. */
const CLOUD_URL = "/api/state";
let cloudUpdatedAt = 0; // updated_at da nuvem que vimos por último
let cloudOk = false; // a última sincronização com a nuvem deu certo?
let cloudPushChain = Promise.resolve();

function cloudFetchAvailable() {
  try { return typeof fetch === "function"; } catch (e) { return false; }
}
async function cloudGet() {
  if (!cloudFetchAvailable()) return null;
  let res;
  try { res = await fetch(CLOUD_URL, { method: "GET", cache: "no-store" }); } catch (e) { return null; }
  if (!res || !res.ok) return null;
  try { return await res.json(); } catch (e) { return null; }
}
async function cloudPut(data, updatedAt, baseUpdatedAt) {
  if (!cloudFetchAvailable()) return null;
  let res;
  try {
    res = await fetch(CLOUD_URL, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: data, updated_at: updatedAt, base_updated_at: baseUpdatedAt })
    });
  } catch (e) { return null; }
  if (!res) return null;
  if (res.status === 409) {
    try { return { conflict: true, cloud: await res.json() }; } catch (e) { return { conflict: true, cloud: null }; }
  }
  if (!res.ok) return null;
  try { return await res.json(); } catch (e) { return null; }
}
/* Junta duas listas pelo id (ou telefone): o que só existe de um lado entra,
   e quando os dois lados têm o mesmo item vence a edição mais recente; em
   empate, vence o lado local (este aparelho acabou de mudar). */
function mergeById(localList, cloudList, keyFn) {
  const map = {};
  const order = [];
  function put(item, isLocal) {
    const key = keyFn(item);
    const prev = map[key];
    if (!prev) { map[key] = item; order.push(key); return; }
    const prevT = prev.updatedAt || 0;
    const itemT = item.updatedAt || 0;
    if (itemT > prevT || (isLocal && itemT === prevT)) map[key] = item;
  }
  (cloudList || []).forEach(function (item) { put(item, false); });
  (localList || []).forEach(function (item) { put(item, true); });
  return order.map(function (k) { return map[k]; });
}
/* Chave de uma conta: o telefone só com números (ou o nome, quando não há
   telefone). É a mesma chave usada para juntar contas na sincronização. */
function accountKey(a) { return (a.phone || "").replace(/\D/g, "") || a.name; }
/* Junta dois estados sem perder nada: agendamentos, serviços, barbeiros e
   contas se unem pelo id, os excluídos continuam excluídos, e os outros
   campos das configurações seguem o lado com a edição mais recente. */
function mergeStates(local, cloud) {
  const l = normalizeState(local);
  const c = normalizeState(cloud);
  // "Apagar tudo" (ou importar uma cópia) vale sobre dados mais antigos:
  // se um lado foi limpo depois da última mudança do outro, fica o lado limpo.
  if ((c.clearedAt || 0) > (l.updatedAt || 0)) return c;
  if ((l.clearedAt || 0) > (c.updatedAt || 0)) return l;
  const localSettingsNewer = (l.settings.updatedAt || 0) >= (c.settings.updatedAt || 0);
  const settings = Object.assign({}, localSettingsNewer ? l.settings : c.settings);
  settings.barbers = mergeById(l.settings.barbers, c.settings.barbers, function (b) { return b.id; });
  settings.services = mergeById(l.settings.services, c.settings.services, function (s) { return s.id; });
  const deletedBarbers = Array.from(new Set([].concat(l.deletedBarbers || [], c.deletedBarbers || [])));
  const deletedServices = Array.from(new Set([].concat(l.deletedServices || [], c.deletedServices || [])));
  const deletedBookings = Array.from(new Set([].concat(l.deletedBookings || [], c.deletedBookings || [])));
  const deletedAccounts = Array.from(new Set([].concat(l.deletedAccounts || [], c.deletedAccounts || [])));
  settings.barbers = settings.barbers.filter(function (b) { return deletedBarbers.indexOf(b.id) === -1; });
  settings.services = settings.services.filter(function (s) { return deletedServices.indexOf(s.id) === -1; });
  const bookings = mergeById(l.bookings, c.bookings, function (b) { return b.id; })
    .filter(function (b) { return deletedBookings.indexOf(b.id) === -1; });
  const accounts = mergeById(l.accounts, c.accounts, accountKey)
    .filter(function (a) { return deletedAccounts.indexOf(accountKey(a)) === -1; });
  return {
    settings: settings,
    bookings: bookings,
    accounts: accounts,
    updatedAt: Math.max(l.updatedAt || 0, c.updatedAt || 0),
    clearedAt: Math.max(l.clearedAt || 0, c.clearedAt || 0),
    deletedBarbers: deletedBarbers,
    deletedServices: deletedServices,
    deletedBookings: deletedBookings,
    deletedAccounts: deletedAccounts
  };
}
/* Envia o estado para a nuvem, um por vez. Se a nuvem mudou desde a última
   vez que vimos (outro aparelho salvou), junta os dois e tenta de novo —
   nada se perde. Sem internet, só marca que a nuvem não foi alcançada. */
function queueCloudPush(s) {
  if (!cloudFetchAvailable()) return;
  let snapshot;
  try { snapshot = JSON.parse(JSON.stringify(s)); } catch (e) { return; }
  cloudPushChain = cloudPushChain.then(async function () {
    const updatedAt = snapshot.updatedAt || Date.now();
    const res = await cloudPut(snapshot, updatedAt, cloudUpdatedAt);
    if (!res) { cloudOk = false; updateStorageStatus(); return; }
    if (res.conflict) {
      const fresh = await cloudGet();
      if (fresh && fresh.data && isValidState(fresh.data)) {
        cloudUpdatedAt = fresh.updated_at || 0;
        state = mergeStates(state, fresh.data);
        saveState(state); // salva local e enfileira o envio do estado juntado
        rerenderAfterSync();
      }
      return;
    }
    cloudUpdatedAt = res.updated_at != null ? res.updated_at : updatedAt;
    cloudOk = true;
    updateStorageStatus();
  }).catch(function () {});
}
/* Redesenha a tela atual depois que a nuvem trouxe mudanças de outro aparelho. */
function rerenderAfterSync() {
  try { if ($("agenda")) renderPanel(); } catch (e) {}
  try { if ($("settings-form")) renderSettings(); } catch (e) {}
  try { if ($("booking-form")) refreshBookingForms(); } catch (e) {}
}
/* Na abertura: baixa a nuvem e junta com o estado local. Se a nuvem está
   vazia, sobe o estado local (primeira vez: é a migração dos dados do
   aparelho para a nuvem). Sem internet, segue só com o local. */
async function syncWithCloud(localPicked) {
  const cloud = await cloudGet();
  if (!cloud) return localPicked;
  if (!cloud.data) {
    const res = await cloudPut(localPicked, localPicked.updatedAt || 0, 0);
    if (res && !res.conflict) {
      cloudUpdatedAt = res.updated_at != null ? res.updated_at : (localPicked.updatedAt || 0);
      cloudOk = true;
    }
    return localPicked;
  }
  if (!isValidState(cloud.data)) return localPicked;
  cloudUpdatedAt = cloud.updated_at || 0;
  cloudOk = true;
  const merged = mergeStates(localPicked, cloud.data);
  // Se a nuvem foi apagada (começo do zero) depois da última mudança local,
  // a sessão deste aparelho era de uma conta que não existe mais.
  if ((cloud.data.clearedAt || 0) > (localPicked.updatedAt || 0)) {
    try { localStorage.removeItem(SESSION_KEY); } catch (e) {}
  }
  return merged;
}
function updateStorageStatus() {
  const el = $("data-storage-status");
  if (!el) return;
  if (cloudOk) {
    el.textContent = "Banco na nuvem ativo — os mesmos dados em todos os aparelhos, com cópia de segurança neste navegador.";
    return;
  }
  el.textContent = db
    ? "Banco local ativo — os dados ficam salvos neste navegador, com cópia de segurança."
    : "Banco local indisponível neste navegador — os dados ficam salvos no armazenamento do navegador.";
}

let state = defaultState(); // provisório até o boot carregar o estado salvo
let selectedSlot = null;

const $ = function (id) { return document.getElementById(id); };
/* Liga um evento só quando o elemento existe: o mesmo app.js roda na página
   do cliente (só agendamento) e na do painel (só painel e configurações). */
function on(id, event, fn) {
  const el = $(id);
  if (el) el.addEventListener(event, fn);
}
function scrollToEl(el) {
  if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ behavior: "smooth" });
}

/* ---------- lookups ---------- */
function serviceById(id) {
  return state.settings.services.find(function (s) { return s.id === id; }) || null;
}
function barberById(id) {
  return state.settings.barbers.find(function (b) { return b.id === id; }) || null;
}
function activeBarbers() {
  return state.settings.barbers.filter(function (b) { return b.active; });
}
function activeBookingsFor(dateStr, barberId) {
  return state.bookings.filter(function (b) {
    return b.date === dateStr && b.barberId === barberId &&
      b.status !== "cancelado" && b.status !== "falta";
  });
}
function isClosedDay(dateStr) {
  if (!dateStr) return false;
  if (state.settings.closedDates.indexOf(dateStr) !== -1) return true;
  const d = new Date(dateStr + "T12:00:00");
  return state.settings.closedWeekdays.indexOf(d.getDay()) !== -1;
}
function overlaps(aStart, aEnd, bStart, bEnd) {
  return timeToMin(aStart) < timeToMin(bEnd) && timeToMin(bStart) < timeToMin(aEnd);
}
function isSlotFree(dateStr, barberId, start, duration, ignoreId) {
  const barber = barberById(barberId);
  if (barber && barber.onLeave) return false; // barbeiro de folga
  const end = addMin(start, duration);
  if (timeToMin(end) > timeToMin(state.settings.closeHour)) return false;
  // horário de almoço do barbeiro
  if (barber && barber.lunchStart && barber.lunchEnd && timeToMin(barber.lunchEnd) > timeToMin(barber.lunchStart)) {
    if (overlaps(start, end, barber.lunchStart, barber.lunchEnd)) return false;
  }
  return !activeBookingsFor(dateStr, barberId).some(function (b) {
    if (ignoreId && b.id === ignoreId) return false;
    const svc = serviceById(b.serviceId);
    const dur = svc ? svc.duration : 30;
    return overlaps(start, end, b.time, addMin(b.time, dur));
  });
}
function freeBarberFor(dateStr, start, duration) {
  return activeBarbers().find(function (b) {
    return isSlotFree(dateStr, b.id, start, duration, null);
  }) || null;
}
function slotList(dateStr, serviceId, barberId, ignoreId) {
  const svc = serviceById(serviceId);
  if (!svc || !dateStr || isClosedDay(dateStr)) return [];
  const out = [];
  const step = state.settings.slotMinutes || 30;
  const nowMin = (dateStr === todayStr())
    ? new Date().getHours() * 60 + new Date().getMinutes()
    : -1;
  for (let t = timeToMin(state.settings.openHour); t + svc.duration <= timeToMin(state.settings.closeHour); t += step) {
    const start = minToTime(t);
    let free = t > nowMin; // horários já passados hoje não podem ser agendados
    if (free) {
      if (barberId === "any") {
        free = activeBarbers().some(function (b) { return isSlotFree(dateStr, b.id, start, svc.duration, ignoreId); });
      } else {
        free = isSlotFree(dateStr, barberId, start, svc.duration, ignoreId);
      }
    }
    out.push({ time: start, free: free });
  }
  return out;
}

// botão de instalar o aplicativo (só aparece quando o navegador oferece a instalação)
let deferredInstallPrompt = null;
window.addEventListener("beforeinstallprompt", function (e) {
  e.preventDefault();
  deferredInstallPrompt = e;
  const block = $("st-app-block");
  if (block) block.hidden = false;
});
on("st-install-app", "click", function () {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  deferredInstallPrompt = null;
  const block = $("st-app-block");
  if (block) block.hidden = true;
});
/* ---------- telas do painel (menu inferior) ---------- */
function showPanelView(name) {
  document.querySelectorAll(".view").forEach(function (v) { v.classList.remove("active"); });
  const view = $("view-" + name);
  if (view) view.classList.add("active");
  if (name === "home" || name === "agenda") renderPanel();
  if (name === "settings") renderSettings();
  if (name === "clients") renderClients();
  setBottomNav(name);
}

/* ---------- menu inferior fixo (painel) ---------- */
function setBottomNav(active) {
  document.querySelectorAll(".bottom-nav-item").forEach(function (btn) {
    btn.classList.toggle("active", btn.id === "nav-" + active);
  });
}
function bindBottomNav() {
  if (!$("nav-home")) return; // só na página do painel
  on("nav-home", "click", function () {
    showPanelView("home");
    try { window.scrollTo({ top: 0, behavior: "smooth" }); } catch (e) {}
  });
  on("nav-agenda", "click", function () {
    showPanelView("agenda");
    try { window.scrollTo({ top: 0, behavior: "smooth" }); } catch (e) {}
  });
  on("nav-clients", "click", function () {
    showPanelView("clients");
    try { window.scrollTo({ top: 0, behavior: "smooth" }); } catch (e) {}
  });
  on("nav-settings", "click", function () {
    showPanelView("settings");
  });
  on("home-to-agenda", "click", function () {
    showPanelView("agenda");
  });
}

/* ---------- login do cliente ---------- */
/* Por enquanto não há banco de dados online: as contas ficam salvas no
   navegador (junto com os agendamentos) e o login de teste é "cliente" /
   "123456". Quando chegar o banco na nuvem, as contas passam para lá. */
const SESSION_KEY = "barbearia-carli-session";
const DEMO_ACCOUNT = { login: "cliente", password: "123456", name: "Cliente" };

function getSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw);
    return s && s.name ? s : null;
  } catch (e) { return null; }
}
function setSession(session) {
  try { localStorage.setItem(SESSION_KEY, JSON.stringify(session)); } catch (e) {}
}
function clearSession() {
  try { localStorage.removeItem(SESSION_KEY); } catch (e) {}
}
function onlyDigits(v) { return String(v || "").replace(/\D/g, ""); }
function fmtPhone(digits) {
  const d = onlyDigits(digits);
  if (d.length === 11) return "(" + d.slice(0, 2) + ") " + d.slice(2, 7) + "-" + d.slice(7);
  if (d.length === 10) return "(" + d.slice(0, 2) + ") " + d.slice(2, 6) + "-" + d.slice(6);
  return d;
}
/* Número para o link wa.me: sempre com o código do país (55). */
function waNumber(digits) {
  const d = onlyDigits(digits);
  if (!d) return "";
  return d.indexOf("55") === 0 ? d : "55" + d;
}
/* Senha temporária de 6 números para a redefinição feita pela barbearia. */
function genTempPassword() {
  return String(Math.floor(100000 + Math.random() * 900000));
}
function findAccount(login) {
  const digits = onlyDigits(login);
  return (state.accounts || []).find(function (a) { return a.phone === digits; });
}
/* Olhinho para mostrar/esconder a senha no login. */
var EYE_OPEN = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
var EYE_CLOSED = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c6.5 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3.5 7 10 7a9.59 9.59 0 0 0 5.39-1.61"/><line x1="2" y1="2" x2="22" y2="22"/></svg>';
function resetPasswordToggle() {
  const input = $("lg-password");
  const btn = $("lg-password-toggle");
  if (!input || !btn) return;
  input.type = "password";
  btn.innerHTML = EYE_OPEN;
  btn.setAttribute("aria-label", "Mostrar senha");
  btn.title = "Mostrar senha";
}
function showLoginView() {
  const loginView = $("view-login");
  if (!loginView) return;
  resetPasswordToggle();
  document.querySelectorAll(".view").forEach(function (v) { v.classList.remove("active"); });
  loginView.classList.add("active");
  const area = $("user-area");
  if (area) area.hidden = true;
}
function showBookingView(session) {
  const bookingView = $("view-booking");
  if (!bookingView) return;
  /* Senha redefinida pela barbearia: o cliente precisa criar uma senha nova
     antes de agendar. */
  const acc = session && session.phone ? findAccount(session.phone) : null;
  /* Conta apagada pela barbearia (em outro aparelho, por exemplo): a sessão
     não vale mais, volta para o login. */
  if (session && session.phone && !acc) {
    clearSession();
    showLoginView();
    return;
  }
  if (acc && acc.mustChangePassword) {
    showMyBookingsView();
    openChangePassword("Sua senha foi redefinida pela barbearia. Crie uma senha nova para continuar.");
    return;
  }
  document.querySelectorAll(".view").forEach(function (v) { v.classList.remove("active"); });
  bookingView.classList.add("active");
  const area = $("user-area");
  if (area) {
    area.hidden = false;
    $("user-name").textContent = "Olá, " + session.name;
  }
  const phoneInput = $("bk-phone");
  if (phoneInput && session.phone) phoneInput.value = session.phone;
  const nameInput = $("bk-name");
  if (nameInput) nameInput.value = session.name;
}
function myBookings(session) {
  if (!session) return [];
  const phone = onlyDigits(session.phone || "");
  return state.bookings
    .filter(function (b) {
      if (phone && onlyDigits(b.phone || "") === phone) return true;
      return b.client === session.name;
    })
    .sort(function (a, b) {
      return (a.date + " " + a.time).localeCompare(b.date + " " + b.time);
    });
}
function renderMyBookings() {
  const list = $("my-bookings-list");
  if (!list) return;
  const mine = myBookings(getSession());
  list.innerHTML = "";
  $("my-bookings-empty").hidden = mine.length > 0;
  mine.forEach(function (b) {
    const svc = serviceById(b.serviceId);
    const barb = barberById(b.barberId);
    const div = document.createElement("div");
    div.className = "booking-row";
    div.innerHTML =
      '<div class="time">' + escapeHtml(fmtDate(b.date).slice(0, 5)) + '<br>' + escapeHtml(b.time) + '</div>' +
      '<div class="who"><div class="who-text"><strong>' + escapeHtml(svc ? svc.name : "") +
      '<span class="badge ' + b.status + '">' + STATUS_LABEL[b.status] + '</span></strong>' +
      '<small>com ' + escapeHtml(barb ? barb.name : "") + ' · ' + fmtBRL(svc ? svc.price : 0) + '</small></div></div>';
    list.appendChild(div);
  });
}
function showMyBookingsView() {
  const view = $("view-my-bookings");
  if (!view) return;
  document.querySelectorAll(".view").forEach(function (v) { v.classList.remove("active"); });
  view.classList.add("active");
  renderMyBookings();
}
function openChangePassword(note) {
  const form = $("change-password-form");
  if (!form) return;
  form.hidden = false;
  const noteEl = $("cp-note");
  if (noteEl) {
    if (note) { noteEl.textContent = note; noteEl.hidden = false; }
    else noteEl.hidden = true;
  }
  $("cp-error").hidden = true;
  $("cp-ok").hidden = true;
}
function tryLogin(login, password) {
  const clean = String(login || "").trim();
  if (clean.toLowerCase() === DEMO_ACCOUNT.login && password === DEMO_ACCOUNT.password) {
    return { ok: true, session: { name: DEMO_ACCOUNT.name, phone: "" } };
  }
  const acc = findAccount(clean);
  if (!acc) return { ok: false, error: "Conta não encontrada. Confira o número ou crie uma conta." };
  if (acc.password !== password) return { ok: false, error: "Senha incorreta. Tente de novo." };
  return { ok: true, session: { name: acc.name, phone: acc.phone } };
}
function goBackToBooking() {
  const session = getSession();
  if (session) showBookingView(session);
}
function bindClientAuth() {
  if (!$("view-login")) return; // só na página do cliente
  on("show-register", "click", function () {
    $("login-form").hidden = true;
    $("register-form").hidden = false;
    $("recover-form").hidden = true;
    $("rg-error").hidden = true;
  });
  on("show-login", "click", function () {
    $("register-form").hidden = true;
    $("recover-form").hidden = true;
    $("login-form").hidden = false;
    $("lg-error").hidden = true;
  });
  on("show-recover", "click", function () {
    $("login-form").hidden = true;
    $("register-form").hidden = true;
    $("recover-form").hidden = false;
    $("rc-error").hidden = true;
    $("rc-ok").hidden = true;
    $("rc-whatsapp").hidden = true;
  });
  on("show-login-2", "click", function () {
    $("recover-form").hidden = true;
    $("login-form").hidden = false;
    $("lg-error").hidden = true;
  });
  on("recover-form", "submit", function (e) {
    e.preventDefault();
    const err = $("rc-error");
    const phone = onlyDigits($("rc-phone").value);
    if (phone.length < 10) { err.textContent = "Informe o número de celular com DDD."; err.hidden = false; return; }
    const acc = findAccount(phone);
    if (!acc) { err.textContent = "Não encontramos uma conta com esse número. Confira o número ou crie uma conta."; err.hidden = false; return; }
    const shop = (state.settings.whatsapp || "").replace(/\D/g, "");
    if (!shop) { err.textContent = "A barbearia ainda não configurou o WhatsApp. Fale direto com a barbearia."; err.hidden = false; return; }
    err.hidden = true;
    const text = "Olá! Esqueci minha senha do agendamento na Casa Nostra Barbearia. Meu número é " + fmtPhone(phone) + ". Pode redefinir minha senha?";
    $("rc-whatsapp").href = "https://wa.me/" + shop + "?text=" + encodeURIComponent(text);
    $("rc-whatsapp").hidden = false;
    $("rc-ok").hidden = false;
  });
  on("change-password-btn", "click", function () {
    const form = $("change-password-form");
    if (!form) return;
    form.hidden = !form.hidden;
    if (!form.hidden) { $("cp-error").hidden = true; $("cp-ok").hidden = true; }
  });
  on("change-password-form", "submit", function (e) {
    e.preventDefault();
    const err = $("cp-error");
    const session = getSession();
    const acc = session && session.phone ? findAccount(session.phone) : null;
    if (!acc) { err.textContent = "Não dá para trocar a senha da conta de teste."; err.hidden = false; return; }
    const current = $("cp-current").value;
    const next = $("cp-new").value;
    const confirm = $("cp-confirm").value;
    if (acc.password !== current) { err.textContent = "A senha atual não confere."; err.hidden = false; return; }
    if (next.length < 4) { err.textContent = "A senha nova precisa ter pelo menos 4 caracteres."; err.hidden = false; return; }
    if (next !== confirm) { err.textContent = "As senhas novas não são iguais. Confira e tente de novo."; err.hidden = false; return; }
    acc.password = next;
    delete acc.mustChangePassword;
    acc.updatedAt = Date.now();
    saveState(state);
    err.hidden = true;
    $("cp-ok").hidden = false;
    $("cp-note").hidden = true;
    $("cp-current").value = "";
    $("cp-new").value = "";
    $("cp-confirm").value = "";
  });
  on("lg-password-toggle", "click", function () {
    const input = $("lg-password");
    const btn = $("lg-password-toggle");
    if (!input || !btn) return;
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    btn.innerHTML = show ? EYE_CLOSED : EYE_OPEN;
    btn.setAttribute("aria-label", show ? "Esconder senha" : "Mostrar senha");
    btn.title = show ? "Esconder senha" : "Mostrar senha";
    input.focus();
  });
  on("login-form", "submit", function (e) {
    e.preventDefault();
    const err = $("lg-error");
    const res = tryLogin($("lg-login").value, $("lg-password").value);
    if (!res.ok) { err.textContent = res.error; err.hidden = false; return; }
    err.hidden = true;
    setSession(res.session);
    showBookingView(res.session);
  });
  on("register-form", "submit", function (e) {
    e.preventDefault();
    const err = $("rg-error");
    const name = $("rg-name").value.trim();
    const phone = onlyDigits($("rg-phone").value);
    const password = $("rg-password").value;
    const confirm = $("rg-confirm").value;
    if (name.length < 2) { err.textContent = "Informe seu nome."; err.hidden = false; return; }
    if (phone.length < 10) { err.textContent = "Informe o número de celular com DDD."; err.hidden = false; return; }
    if (password.length < 4) { err.textContent = "A senha precisa ter pelo menos 4 caracteres."; err.hidden = false; return; }
    if (password !== confirm) { err.textContent = "As senhas não são iguais. Confira e tente de novo."; err.hidden = false; return; }
    if (findAccount(phone)) { err.textContent = "Já existe uma conta com esse número. Entre com a senha."; err.hidden = false; return; }
    if (!state.accounts) state.accounts = [];
    state.accounts.push({ name: name, phone: phone, password: password, updatedAt: Date.now() });
    saveState(state);
    const session = { name: name, phone: phone };
    setSession(session);
    err.hidden = true;
    showBookingView(session);
  });
  on("my-bookings-btn", "click", showMyBookingsView);
  on("back-to-booking", "click", goBackToBooking);
  on("my-bookings-back", "click", goBackToBooking);
  on("logout-btn", "click", function () {
    clearSession();
    const form = $("booking-form");
    if (form) {
      form.reset();
      $("bk-date").value = todayStr();
      $("booking-success").hidden = true;
      form.hidden = false;
    }
    $("login-form").hidden = false;
    $("register-form").hidden = true;
    $("recover-form").hidden = true;
    showLoginView();
  });
  const session = getSession();
  if (session) showBookingView(session);
  else showLoginView();
}

/* ---------- booking (cliente) ---------- */
function renderPrices() {
  if (!$("price-list")) return; // página do painel não tem lista de serviços
  $("price-list").innerHTML = state.settings.services.map(function (s) {
    return '<div class="price-card' + (s.id === "corte-barba" ? " popular" : "") + '"' +
      ' data-card-service="' + s.id + '"><strong>' + escapeHtml(s.name) + '</strong>' +
      '<span class="price">' + fmtBRL(s.price) + '</span><br>' +
      '<small>' + s.duration + ' min</small>' +
      '<button type="button" class="btn ghost" data-service="' + s.id + '">Agendar este</button></div>';
  }).join("");
  document.querySelectorAll("#price-list [data-service]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      $("bk-service").value = btn.dataset.service;
      markSelectedPriceCard(btn.dataset.service);
      refreshSlots();
      scrollToEl($("booking-form"));
    });
  });
  markSelectedPriceCard($("bk-service").value);
}
function markSelectedPriceCard(serviceId) {
  document.querySelectorAll("#price-list .price-card").forEach(function (card) {
    card.classList.toggle("selected", card.dataset.cardService === serviceId);
  });
}
/* Chips de barbeiro: atalho visual que espelha o select #bk-barber.
   No carrossel, cada barbeiro é um card com a foto grande em destaque. */
function barberInitials(b) {
  if (!b || b.id === "any") return "✦";
  return b.name.split(" ").map(function (w) { return w[0]; }).join("").slice(0, 2).toUpperCase();
}
function barberAvatarHtml(b) {
  if (b && b.photo) {
    return '<span class="chip-avatar"><img src="' + escapeHtml(b.photo) + '" alt="" class="chip-avatar-img"></span>';
  }
  return '<span class="chip-avatar" aria-hidden="true">' + escapeHtml(barberInitials(b)) + '</span>';
}
/* Carrossel de barbeiros: as setas rolam a lista e desativam nas pontas.
   Teclado: setas ← → movem o foco entre os cards; Enter/Espaço seleciona. */
let barberCarouselBound = false;
function barberCarouselTrack() { return $("bk-barber-chips"); }
function barberCarouselStep() {
  const track = barberCarouselTrack();
  const first = track ? track.querySelector(".chip") : null;
  const w = first ? first.offsetWidth : 0;
  return (w || 136) + 12;
}
function updateCarouselArrows() {
  const track = barberCarouselTrack();
  const prev = $("bk-barber-prev");
  const next = $("bk-barber-next");
  if (!track || !prev || !next) return;
  const max = track.scrollWidth - track.clientWidth;
  prev.disabled = track.scrollLeft <= 4;
  next.disabled = track.scrollLeft >= max - 4;
}
function bindBarberCarousel() {
  if (barberCarouselBound) return;
  barberCarouselBound = true;
  const track = barberCarouselTrack();
  const prev = $("bk-barber-prev");
  const next = $("bk-barber-next");
  if (!track || !prev || !next) return;
  prev.addEventListener("click", function () {
    if (typeof track.scrollBy === "function") track.scrollBy({ left: -barberCarouselStep(), behavior: "smooth" });
  });
  next.addEventListener("click", function () {
    if (typeof track.scrollBy === "function") track.scrollBy({ left: barberCarouselStep(), behavior: "smooth" });
  });
  track.addEventListener("scroll", updateCarouselArrows, { passive: true });
  window.addEventListener("resize", updateCarouselArrows);
  track.addEventListener("keydown", function (e) {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const chips = Array.from(track.querySelectorAll(".chip"));
    const idx = chips.indexOf(document.activeElement);
    if (idx === -1) return;
    e.preventDefault();
    const target = chips[idx + (e.key === "ArrowRight" ? 1 : -1)];
    if (target) target.focus();
  });
  updateCarouselArrows();
}
function renderBarberChips() {
  const box = $("bk-barber-chips");
  if (!box) return;
  const chips = [{ id: "any", name: "Qualquer barbeiro" }].concat(activeBarbers());
  box.innerHTML = "";
  chips.forEach(function (b) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chip";
    chip.dataset.barber = b.id;
    chip.setAttribute("aria-pressed", "false");
    const onLeave = b.id !== "any" && b.onLeave;
    if (onLeave) {
      chip.classList.add("unavailable");
      chip.disabled = true;
      chip.innerHTML = barberAvatarHtml(b) + escapeHtml(b.name) + ' <span class="chip-tag">De folga</span>';
    } else {
      chip.innerHTML = barberAvatarHtml(b) + escapeHtml(b.name);
    }
    chip.addEventListener("click", function () {
      $("bk-barber").value = b.id;
      updateBarberChips();
      refreshSlots();
      if (typeof chip.scrollIntoView === "function") {
        chip.scrollIntoView({ behavior: "smooth", inline: "nearest", block: "nearest" });
      }
    });
    box.appendChild(chip);
  });
  bindBarberCarousel();
  updateBarberChips();
}
function updateBarberChips() {
  const sel = $("bk-barber");
  if (!sel) return; // página do painel não tem escolha de barbeiro
  const current = sel.value;
  document.querySelectorAll("#bk-barber-chips .chip").forEach(function (chip) {
    const on = chip.dataset.barber === current;
    chip.classList.toggle("selected", on);
    chip.setAttribute("aria-pressed", on ? "true" : "false");
  });
  updateCarouselArrows();
}
/* Resumo do agendamento: sempre visível ao lado do formulário. */
function updateSummary() {
  if (!$("bk-service") || !$("bk-sum-service")) return; // só na página do cliente
  const svc = serviceById($("bk-service").value);
  const barberId = $("bk-barber").value;
  const barb = barberId === "any" ? null : barberById(barberId);
  const dateStr = $("bk-date").value;
  $("bk-sum-service").textContent = svc ? svc.name + " · " + svc.duration + " min" : "—";
  $("bk-sum-barber").textContent = barb ? barb.name : (barberId === "any" ? "Qualquer barbeiro" : "—");
  $("bk-sum-date").textContent = dateStr ? fmtDate(dateStr) : "—";
  $("bk-sum-time").textContent = selectedSlot || "—";
  $("bk-sum-price").textContent = svc ? fmtBRL(svc.price) : "R$ 0,00";
  const line = $("bk-summary-line");
  if (line) {
    if (svc && selectedSlot) {
      line.textContent = "Resumo: " + svc.name + " com " + (barb ? barb.name : "primeiro barbeiro livre") +
        ", " + fmtDate(dateStr) + " às " + selectedSlot + " — total " + fmtBRL(svc.price) + ".";
    } else if (svc) {
      line.textContent = "Resumo: " + svc.name + " — " + fmtBRL(svc.price) + ". Escolha o dia e o horário para concluir.";
    } else {
      line.textContent = "";
    }
  }
}
function fillServiceSelect(select, services) {
  select.innerHTML = services.map(function (s) {
    return '<option value="' + s.id + '">' + escapeHtml(s.name) + ' — ' + fmtBRL(s.price) + ' (' + s.duration + ' min)</option>';
  }).join("");
}
function fillBarberSelect(select, includeAny) {
  let html = "";
  if (includeAny) html += '<option value="any">Qualquer barbeiro (primeiro livre)</option>';
  html += activeBarbers().map(function (b) {
    return '<option value="' + b.id + '">' + escapeHtml(b.name) + '</option>';
  }).join("");
  select.innerHTML = html;
}
function initBookingForm() {
  if (!$("booking-form")) return; // só na página do cliente
  fillServiceSelect($("bk-service"), state.settings.services);
  fillBarberSelect($("bk-barber"), true);
  renderBarberChips();
  $("bk-date").min = todayStr();
  $("bk-date").value = todayStr();
  ["bk-service", "bk-barber", "bk-date"].forEach(function (id) {
    $(id).addEventListener("change", refreshSlots);
  });
  refreshSlots();
}
function refreshSlots() {
  selectedSlot = null;
  const slotsEl = $("bk-slots");
  if (!slotsEl || !$("bk-date")) return; // só na página do cliente
  const hint = $("bk-slots-hint");
  const dateStr = $("bk-date").value;
  const serviceId = $("bk-service").value;
  const barberId = $("bk-barber").value;
  if (!dateStr || !serviceId) { slotsEl.innerHTML = ""; hint.textContent = "Escolha o serviço, o barbeiro e o dia para ver os horários livres."; updateSummary(); return; }
  if (isClosedDay(dateStr)) {
    slotsEl.innerHTML = "";
    hint.textContent = "A barbearia está fechada neste dia. Escolha outra data.";
    updateSummary();
    return;
  }
  const slots = slotList(dateStr, serviceId, barberId, null);
  if (!slots.length) { slotsEl.innerHTML = ""; hint.textContent = "Sem horários neste dia."; updateSummary(); return; }
  hint.textContent = "Horários riscados já estão ocupados.";
  slotsEl.innerHTML = "";
  slots.forEach(function (s) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "slot";
    btn.textContent = s.time;
    btn.disabled = !s.free;
    btn.addEventListener("click", function () {
      document.querySelectorAll("#bk-slots .slot").forEach(function (x) { x.classList.remove("selected"); });
      btn.classList.add("selected");
      selectedSlot = s.time;
      $("bk-error").hidden = true;
      updateSummary();
    });
    slotsEl.appendChild(btn);
  });
  updateBarberChips();
  markSelectedPriceCard(serviceId);
  updateSummary();
}

function whatsappLink(booking) {
  const number = (state.settings.whatsapp || "").replace(/\D/g, "");
  if (!number) return "";
  const svc = serviceById(booking.serviceId);
  const barb = barberById(booking.barberId);
  const text = "Olá! Quero confirmar meu horário na Casa Nostra Barbearia: " +
    (svc ? svc.name : "") + " com " + (barb ? barb.name : "") +
    ", dia " + fmtDate(booking.date) + " às " + booking.time +
    ". — " + booking.client;
  return "https://wa.me/" + number + "?text=" + encodeURIComponent(text);
}

on("booking-form", "submit", function (e) {
  e.preventDefault();
  const err = $("bk-error");
  const name = $("bk-name").value.trim();
  const dateStr = $("bk-date").value;
  const serviceId = $("bk-service").value;
  let barberId = $("bk-barber").value;
  const svc = serviceById(serviceId);
  if (!svc) { err.textContent = "Escolha um serviço."; err.hidden = false; return; }
  if (!dateStr) { err.textContent = "Escolha o dia."; err.hidden = false; return; }
  if (isClosedDay(dateStr)) { err.textContent = "A barbearia está fechada neste dia."; err.hidden = false; return; }
  if (!selectedSlot) { err.textContent = "Escolha um horário livre."; err.hidden = false; return; }
  if (name.length < 2) { err.textContent = "Informe seu nome."; err.hidden = false; return; }
  if (barberId === "any") {
    const free = freeBarberFor(dateStr, selectedSlot, svc.duration);
    if (!free) { err.textContent = "Esse horário acabou de ser ocupado. Escolha outro."; err.hidden = false; refreshSlots(); return; }
    barberId = free.id;
  } else if (!isSlotFree(dateStr, barberId, selectedSlot, svc.duration, null)) {
    err.textContent = "Esse horário acabou de ser ocupado. Escolha outro.";
    err.hidden = false; refreshSlots(); return;
  }
  const booking = {
    id: uid(), client: name, phone: $("bk-phone").value.trim(),
    serviceId: serviceId, barberId: barberId, date: dateStr, time: selectedSlot,
    status: "pendente", createdAt: new Date().toISOString(), updatedAt: Date.now(), notes: ""
  };
  state.bookings.push(booking);
  saveState(state);
  err.hidden = true;
  const barb = barberById(barberId);
  $("booking-success-text").textContent =
    svc.name + " com " + (barb ? barb.name : "") + " — " + fmtDate(dateStr) +
    " às " + selectedSlot + " — " + fmtBRL(svc.price) + ". Cliente: " + name + ".";
  const link = whatsappLink(booking);
  const waBtn = $("booking-whatsapp");
  if (link) {
    waBtn.href = link;
    waBtn.style.display = "";
    $("booking-whatsapp-hint").hidden = true;
  } else {
    waBtn.style.display = "none";
    $("booking-whatsapp-hint").hidden = false;
  }
  $("booking-success").hidden = false;
  $("booking-form").hidden = true;
  scrollToEl($("booking-success"));
});
on("booking-new", "click", function () {
  $("booking-form").reset();
  $("booking-form").hidden = false;
  $("booking-success").hidden = true;
  $("bk-date").value = todayStr();
  initBookingForm();
});

/* ---------- painel ---------- */
const STATUS_LABEL = { pendente: "Pendente", confirmado: "Confirmado", concluido: "Concluído", falta: "Falta", cancelado: "Cancelado" };

function bookingRow(b) {
  const svc = serviceById(b.serviceId);
  const barb = barberById(b.barberId);
  const div = document.createElement("div");
  div.className = "booking-row";
  const photoHtml = (barb && barb.photo)
    ? '<img class="who-photo" src="' + escapeHtml(barb.photo) + '" alt="Foto de ' + escapeHtml(barb.name) + '">'
    : "";
  div.innerHTML =
    '<div class="time">' + escapeHtml(b.time) + '</div>' +
    '<div class="who">' + photoHtml + '<div class="who-text"><strong>' + escapeHtml(b.client) +
    '<span class="badge ' + b.status + '">' + STATUS_LABEL[b.status] + '</span></strong>' +
    '<small>' + escapeHtml(svc ? svc.name : "") + ' · ' + escapeHtml(barb ? barb.name : "") +
    ' · ' + fmtBRL(svc ? svc.price : 0) +
    (b.phone ? ' · ' + escapeHtml(b.phone) : '') + '</small></div></div>';
  const actions = document.createElement("div");
  actions.className = "row-actions";
  function addBtn(label, cls, fn) {
    const btn = document.createElement("button");
    btn.type = "button"; btn.className = "btn small " + cls; btn.textContent = label;
    btn.addEventListener("click", fn);
    actions.appendChild(btn);
  }
  if (b.status === "pendente") addBtn("Confirmar", "primary", function () { setStatus(b.id, "confirmado"); });
  if (b.status === "pendente" || b.status === "confirmado") {
    addBtn("Concluir", "ghost", function () { setStatus(b.id, "concluido"); });
    addBtn("Falta", "ghost", function () { setStatus(b.id, "falta"); });
  }
  if (b.status !== "cancelado" && b.status !== "concluido") {
    addBtn("Remarcar", "ghost", function () { toggleReschedule(div, b); });
    addBtn("Cancelar", "danger", function () { setStatus(b.id, "cancelado"); });
  }
  div.appendChild(actions);
  return div;
}
function setStatus(id, status) {
  const b = state.bookings.find(function (x) { return x.id === id; });
  if (!b) return;
  b.status = status;
  b.updatedAt = Date.now();
  saveState(state);
  renderPanel();
}
function toggleReschedule(rowEl, b) {
  const existing = rowEl.querySelector(".reschedule");
  if (existing) { existing.remove(); return; }
  const svc = serviceById(b.serviceId);
  const form = document.createElement("div");
  form.className = "reschedule";
  form.innerHTML =
    '<label><span>Dia</span><input type="date" class="rs-date" value="' + b.date + '" min="' + todayStr() + '"></label>' +
    '<label><span>Horário</span><select class="rs-time"></select></label>' +
    '<button type="button" class="btn small primary rs-save">Salvar</button>';
  rowEl.appendChild(form);
  const dateInput = form.querySelector(".rs-date");
  const timeSelect = form.querySelector(".rs-time");
  function fillTimes() {
    const slots = slotList(dateInput.value, b.serviceId, b.barberId, b.id);
    const currentFree = slots.some(function (s) { return s.time === b.time; });
    timeSelect.innerHTML = slots.filter(function (s) { return s.free; }).map(function (s) {
      return '<option value="' + s.time + '"' + (s.time === b.time ? " selected" : "") + '>' + s.time + '</option>';
    }).join("") || '<option value="">Sem horário livre</option>';
    if (!currentFree && dateInput.value === b.date) {
      // mantém o horário atual visível mesmo que o slot não apareça como livre
      const opt = document.createElement("option");
      opt.value = b.time; opt.textContent = b.time + " (atual)"; opt.selected = true;
      timeSelect.prepend(opt);
    }
  }
  dateInput.addEventListener("change", fillTimes);
  fillTimes();
  form.querySelector(".rs-save").addEventListener("click", function () {
    const newDate = dateInput.value;
    const newTime = timeSelect.value;
    if (!newDate || !newTime) return;
    if (isClosedDay(newDate)) { alert("A barbearia está fechada neste dia."); return; }
    if (!isSlotFree(newDate, b.barberId, newTime, svc ? svc.duration : 30, b.id)) {
      alert("Esse horário já está ocupado para este barbeiro.");
      return;
    }
    b.date = newDate; b.time = newTime;
    b.updatedAt = Date.now();
    saveState(state);
    renderPanel();
  });
}
function renderPanel() {
  if (!$("agenda")) return; // só na página do painel
  const dateStr = $("panel-date").value || todayStr();
  const homeDate = $("home-date");
  if (homeDate) {
    const d = new Date();
    const s = d.toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    homeDate.textContent = s.charAt(0).toUpperCase() + s.slice(1);
  }
  const query = $("panel-search").value.trim().toLowerCase();
  const dayBookings = state.bookings
    .filter(function (b) { return b.date === dateStr; })
    .filter(function (b) {
      if (!query) return true;
      return b.client.toLowerCase().indexOf(query) !== -1 ||
        (b.phone || "").toLowerCase().indexOf(query) !== -1;
    })
    .sort(function (a, b2) { return a.time.localeCompare(b2.time); });
  const agenda = $("agenda");
  agenda.innerHTML = "";
  dayBookings.forEach(function (b) { agenda.appendChild(bookingRow(b)); });
  $("agenda-empty").hidden = dayBookings.length > 0;

  const active = dayBookings.filter(function (b) { return b.status !== "cancelado" && b.status !== "falta"; });
  const total = active.reduce(function (sum, b) {
    const svc = serviceById(b.serviceId);
    return sum + (svc ? svc.price : 0);
  }, 0);
  $("stat-count").textContent = String(active.length);
  $("stat-total").textContent = fmtBRL(total);
  const done = dayBookings.filter(function (b) { return b.status === "concluido"; });
  const doneTotal = done.reduce(function (sum, b) { const svc = serviceById(b.serviceId); return sum + (svc ? svc.price : 0); }, 0);
  $("stat-count-sub").textContent = done.length > 0
    ? done.length + (done.length === 1 ? " concluído" : " concluídos")
    : "Nenhum concluído ainda";
  $("stat-total-sub").textContent = done.length > 0 ? fmtBRL(doneTotal) + " já recebido" : "Nada recebido ainda";
  const now = new Date();
  const next = state.bookings
    .filter(function (b) { return b.date === dateStr && (b.status === "pendente" || b.status === "confirmado"); })
    .filter(function (b) { return b.time >= minToTime(now.getHours() * 60 + now.getMinutes()) || b.date !== todayStr(); })
    .sort(function (a, b2) { return a.time.localeCompare(b2.time); })[0];
  if (next) {
    const svc = serviceById(next.serviceId);
    const barb = barberById(next.barberId);
    $("stat-next").textContent = next.client;
    $("stat-next-sub").textContent = next.time + (svc ? " · " + svc.name : "") + (barb ? " com " + barb.name : "");
  } else {
    $("stat-next").textContent = "Livre";
    $("stat-next-sub").textContent = "Nenhum atendimento marcado";
  }

  const homeNext = $("home-next");
  if (homeNext) {
    const upcoming = state.bookings
      .filter(function (b) { return b.date === todayStr() && (b.status === "pendente" || b.status === "confirmado"); })
      .sort(function (a, b2) { return a.time.localeCompare(b2.time); })
      .slice(0, 2); // só os 2 próximos da fila
    homeNext.innerHTML = "";
    upcoming.forEach(function (b) { homeNext.appendChild(bookingRow(b)); });
    $("home-next-empty").hidden = upcoming.length > 0;
  }

  // horários livres hoje
  const freeEl = $("home-free-slots");
  if (freeEl) {
    const today = todayStr();
    const firstSvc = state.settings.services[0];
    const slots = firstSvc ? slotList(today, firstSvc.id, "any", null) : [];
    const free = slots.filter(function (s) { return s.free; });
    $("home-free-count").textContent = free.length === 0
      ? "Sem horários livres hoje."
      : free.length + (free.length === 1 ? " horário livre hoje." : " horários livres hoje.");
    freeEl.innerHTML = "";
    free.forEach(function (s) {
      const chip = document.createElement("span");
      chip.className = "chip";
      chip.textContent = s.time;
      freeEl.appendChild(chip);
    });
    $("home-free-empty").hidden = free.length > 0;
  }

  // meta do dia (só aparece quando ligada nas configurações)
  const goalCard = $("home-goal-card");
  if (goalCard) {
    const enabled = !!state.settings.goalEnabled;
    goalCard.hidden = !enabled;
    if (enabled) {
      const goal = state.settings.goalValue >= 0 ? state.settings.goalValue : 300;
      const earned = state.bookings
        .filter(function (b) { return b.date === todayStr() && b.status === "concluido"; })
        .reduce(function (sum, b) { const svc = serviceById(b.serviceId); return sum + (svc ? svc.price : 0); }, 0);
      const pct = goal > 0 ? Math.min(100, Math.round(earned / goal * 100)) : 0;
      $("home-goal-text").textContent = fmtBRL(earned) + " de " + fmtBRL(goal) + " (" + pct + "%)";
      $("home-goal-fill").style.width = pct + "%";
      $("home-goal-left").textContent = earned >= goal ? "Meta batida!" : "Faltam " + fmtBRL(goal - earned) + " para bater a meta.";
    }
  }

  // semana em resumo: atendimentos de cada dia desta semana (segunda a domingo)
  const weekEl = $("home-week");
  if (weekEl) {
    const labels = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"];
    const now = new Date();
    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
    const isoOf = function (d) {
      return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
    };
    const days = [];
    let max = 0;
    for (let i = 0; i < 7; i++) {
      const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
      const iso = isoOf(d);
      const dayBookings = state.bookings.filter(function (b) {
        return b.date === iso && b.status !== "cancelado" && b.status !== "falta";
      });
      const value = dayBookings.reduce(function (sum, b) { const svc = serviceById(b.serviceId); return sum + (svc ? svc.price : 0); }, 0);
      days.push({ iso: iso, label: labels[i], count: dayBookings.length, value: value });
      if (dayBookings.length > max) max = dayBookings.length;
    }
    weekEl.innerHTML = "";
    days.forEach(function (day) {
      const col = document.createElement("div");
      col.className = "week-col" + (day.iso === todayStr() ? " week-today" : "");
      const h = max > 0 ? Math.max(8, Math.round(day.count / max * 72)) : 8;
      const val = '<span class="week-value">' + fmtBRL(day.value).replace(",00", "") + '</span>';
      col.innerHTML = '<span class="week-count">' + day.count + '</span>' +
        '<div class="week-bar" style="height:' + h + 'px"></div>' +
        '<span class="week-day">' + day.label + '</span>' + val;
      weekEl.appendChild(col);
    });
  }

  const history = state.bookings
    .filter(function (b) { return b.status === "concluido" || b.status === "falta" || b.status === "cancelado"; })
    .sort(function (a, b2) { return (b2.date + b2.time).localeCompare(a.date + a.time); })
    .slice(0, 20);
  const histEl = $("history");
  histEl.innerHTML = "";
  history.forEach(function (b) {
    const row = bookingRow(b);
    const who = row.querySelector(".who small");
    if (who) who.textContent = fmtDate(b.date) + " · " + who.textContent;
    histEl.appendChild(row);
  });
  $("history-empty").hidden = history.length > 0;
}
/* ---------- tema claro/escuro (só no painel) ---------- */
var THEME_KEY = "barbearia-carli-theme";
var SUN_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>';
var MOON_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
function currentTheme() {
  try { return localStorage.getItem(THEME_KEY) === "light" ? "light" : "dark"; } catch (e) { return "dark"; }
}
function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  try { localStorage.setItem(THEME_KEY, theme); } catch (e) {}
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = theme === "light" ? "#f7f5f0" : "#0f0e0c";
  const btn = $("theme-toggle");
  if (btn) {
    const light = theme === "light";
    btn.innerHTML = light ? MOON_SVG : SUN_SVG;
    btn.setAttribute("aria-label", light ? "Tema escuro" : "Tema claro");
    btn.title = light ? "Tema escuro" : "Tema claro";
  }
}
function initPanel() {
  if (!$("panel-date")) return; // só na página do painel
  applyTheme(currentTheme());
  on("theme-toggle", "click", function () {
    applyTheme(currentTheme() === "light" ? "dark" : "light");
  });
  $("panel-date").value = todayStr();
  $("panel-date").addEventListener("change", renderPanel);
  $("panel-search").addEventListener("input", renderPanel);
  $("panel-today").addEventListener("click", function () { $("panel-date").value = todayStr(); renderPanel(); });
  fillServiceSelect($("mn-service"), state.settings.services);
  fillBarberSelect($("mn-barber"), false);
  $("mn-date").value = todayStr();
  $("mn-date").min = todayStr();
  function fillManualTimes() {
    const slots = slotList($("mn-date").value, $("mn-service").value, $("mn-barber").value, null);
    $("mn-time").innerHTML = slots.map(function (s) {
      return '<option value="' + s.time + '"' + (s.free ? "" : " disabled") + '>' + s.time + (s.free ? "" : " (ocupado)") + '</option>';
    }).join("");
  }
  ["mn-service", "mn-barber", "mn-date"].forEach(function (id) { $(id).addEventListener("change", fillManualTimes); });
  fillManualTimes();
  $("manual-form").addEventListener("submit", function (e) {
    e.preventDefault();
    const err = $("mn-error");
    const svc = serviceById($("mn-service").value);
    const dateStr = $("mn-date").value;
    const time = $("mn-time").value;
    const name = $("mn-name").value.trim();
    if (!svc || !dateStr || !time) { err.textContent = "Preencha serviço, dia e horário."; err.hidden = false; return; }
    if (name.length < 2) { err.textContent = "Informe o nome do cliente."; err.hidden = false; return; }
    if (isClosedDay(dateStr)) { err.textContent = "A barbearia está fechada neste dia."; err.hidden = false; return; }
    if (!isSlotFree(dateStr, $("mn-barber").value, time, svc.duration, null)) {
      err.textContent = "Esse horário já está ocupado para este barbeiro."; err.hidden = false; return;
    }
    state.bookings.push({
      id: uid(), client: name, phone: $("mn-phone").value.trim(),
      serviceId: svc.id, barberId: $("mn-barber").value, date: dateStr, time: time,
      status: "confirmado", createdAt: new Date().toISOString(), updatedAt: Date.now(), notes: ""
    });
    saveState(state);
    err.hidden = true;
    $("manual-form").reset();
    $("mn-date").value = todayStr();
    fillManualTimes();
    renderPanel();
  });
  renderPanel();
}

/* ---------- foto do barbeiro ---------- */
/* A foto é opcional (campo `photo`, data URL JPEG quadrado, no máximo 256px).
   Barbeiros antigos, sem foto, continuam mostrando as iniciais. */
const BARBER_PHOTO_MAX_URL = 1000000; // data URL final: recusa se passar de ~1 MB
const BARBER_PHOTO_TOO_BIG_URL = 250000; // acima disso, tenta uma versão menor

function showSettingsError(msg) {
  const err = $("st-error");
  err.textContent = msg;
  err.hidden = false;
}
/* Recolhe os nomes/ativos digitados nas linhas de barbeiro antes de qualquer
   ação que redesenhe as configurações (foto, excluir), para não perder o que
   ainda não foi salvo com "Salvar configurações". */
function collectBarberEdits() {
  document.querySelectorAll("[data-barber-name]").forEach(function (input) {
    const b = barberById(input.dataset.barberName);
    if (b) b.name = input.value.trim() || b.name;
  });
  document.querySelectorAll("[data-barber-active]").forEach(function (input) {
    const b = barberById(input.dataset.barberActive);
    if (b) b.active = input.checked;
  });
  document.querySelectorAll("[data-barber-lunch-start]").forEach(function (input) {
    const b = barberById(input.dataset.barberLunchStart);
    if (b) b.lunchStart = input.value || "";
  });
  document.querySelectorAll("[data-barber-lunch-end]").forEach(function (input) {
    const b = barberById(input.dataset.barberLunchEnd);
    if (b) b.lunchEnd = input.value || "";
  });
  document.querySelectorAll("[data-barber-leave]").forEach(function (input) {
    const b = barberById(input.dataset.barberLeave);
    if (b) b.onLeave = input.checked;
  });
}
function cropPhotoToDataUrl(img, side, size, quality) {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const sx = (img.naturalWidth - side) / 2;
  const sy = (img.naturalHeight - side) / 2;
  ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
  return canvas.toDataURL("image/jpeg", quality);
}
function downscalePhotoDataUrl(dataUrl, done) {
  let img;
  try { img = new Image(); } catch (e) { done(dataUrl); return; }
  let finished = false;
  function finish(result) { if (!finished) { finished = true; done(result); } }
  // Se a imagem não decodificar (ambiente sem suporte), usa a original —
  // o tamanho final ainda é verificado em handleBarberPhotoFile.
  setTimeout(function () { finish(dataUrl); }, 5000);
  img.onload = function () {
    try {
      const side = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
      if (!side) { finish(dataUrl); return; }
      let out = cropPhotoToDataUrl(img, side, 256, 0.8);
      if (!out) { finish(dataUrl); return; }
      if (out.length > BARBER_PHOTO_TOO_BIG_URL) {
        out = cropPhotoToDataUrl(img, side, 192, 0.7) || out;
      }
      finish(out);
    } catch (e) { finish(dataUrl); }
  };
  img.onerror = function () { finish(dataUrl); };
  img.src = dataUrl;
}
function handleBarberPhotoFile(barberId, file) {
  const b = barberById(barberId);
  if (!b) return;
  if (!file) return; // usuário cancelou a escolha
  if (!file.type || file.type.indexOf("image/") !== 0) {
    showSettingsError("Escolha um arquivo de imagem (JPG ou PNG) para a foto do barbeiro.");
    return;
  }
  if (file.size > 10 * 1024 * 1024) {
    showSettingsError("Essa foto é muito grande (mais de 10 MB). Escolha uma foto menor.");
    return;
  }
  const reader = new FileReader();
  reader.onerror = function () { showSettingsError("Não consegui ler essa foto. Tente outra imagem."); };
  reader.onload = function () {
    downscalePhotoDataUrl(String(reader.result), function (photoUrl) {
      if (!photoUrl || photoUrl.length > BARBER_PHOTO_MAX_URL) {
        showSettingsError("Essa foto ficou muito grande para salvar. Escolha uma foto menor.");
        return;
      }
      collectBarberEdits();
      b.photo = photoUrl;
      b.updatedAt = Date.now();
      if (!saveState(state)) {
        delete b.photo;
        showSettingsError("Não consegui salvar a foto (espaço cheio). Tente uma foto menor.");
        return;
      }
      $("st-error").hidden = true;
      renderSettings();
      refreshBookingForms();
    });
  };
  reader.readAsDataURL(file);
}

/* ---------- configurações ---------- */
function renderSettings() {
  if (!$("settings-form")) return; // só na página do painel
  const s = state.settings;
  $("st-whatsapp").value = s.whatsapp || "";
  $("st-open").value = s.openHour;
  $("st-close").value = s.closeHour;
  $("st-slot").value = s.slotMinutes;
  $("st-goal-enabled").checked = !!s.goalEnabled;
  $("st-goal-value").value = s.goalValue >= 0 ? s.goalValue : 300;
  $("st-goal-value").disabled = !s.goalEnabled; // sem a meta ligada, o valor fica apagado
  $("st-closed-dates").value = (s.closedDates || []).join("\n");
  const wd = $("st-closed-weekdays");
  wd.innerHTML = "";
  WEEKDAYS.forEach(function (label, i) {
    const chip = document.createElement("label");
    chip.className = "chip";
    chip.innerHTML = '<input type="checkbox" value="' + i + '"' + (s.closedWeekdays.indexOf(i) !== -1 ? " checked" : "") + '> ' + label;
    wd.appendChild(chip);
  });
  const barbersEl = $("st-barbers");
  barbersEl.innerHTML = "";
  s.barbers.forEach(function (b) {
    const row = document.createElement("div");
    row.className = "editor-row barber-row";
    const thumb = b.photo
      ? '<img src="' + escapeHtml(b.photo) + '" alt="">'
      : escapeHtml(barberInitials(b));
    row.innerHTML =
      '<div class="barber-row-top">' +
      '<span class="barber-photo-thumb" aria-hidden="true">' + thumb + '</span>' +
      '<input type="text" value="' + escapeHtml(b.name) + '" data-barber-name="' + b.id + '" aria-label="Nome do barbeiro">' +
      '<label class="btn small ghost barber-photo-btn">Foto<input type="file" class="barber-photo-input" accept="image/*" data-barber-photo="' + b.id + '" aria-label="Foto do barbeiro ' + escapeHtml(b.name) + '"></label>' +
      (b.photo ? '<button type="button" class="btn small ghost" data-barber-photo-del="' + b.id + '">Remover foto</button>' : "") +
      '</div>' +
      '<div class="barber-row-bottom">' +
      '<label class="switch-mini">Ativo<span class="switch"><input type="checkbox" data-barber-active="' + b.id + '"' + (b.active ? " checked" : "") + '><span class="switch-track"><span class="switch-thumb"></span></span></span></label>' +
      '<label class="switch-mini">De folga<span class="switch"><input type="checkbox" data-barber-leave="' + b.id + '"' + (b.onLeave ? " checked" : "") + '><span class="switch-track"><span class="switch-thumb"></span></span></span></label>' +
      '<label class="lunch-field">Almoço <input type="time" value="' + escapeHtml(b.lunchStart || "") + '" data-barber-lunch-start="' + b.id + '" aria-label="Início do almoço de ' + escapeHtml(b.name) + '"> às <input type="time" value="' + escapeHtml(b.lunchEnd || "") + '" data-barber-lunch-end="' + b.id + '" aria-label="Fim do almoço de ' + escapeHtml(b.name) + '"></label>' +
      '<button type="button" class="btn small danger" data-barber-del="' + b.id + '">Excluir</button>' +
      '</div>';
    barbersEl.appendChild(row);
  });
  barbersEl.querySelectorAll("[data-barber-photo]").forEach(function (input) {
    input.addEventListener("change", function () {
      handleBarberPhotoFile(input.dataset.barberPhoto, input.files && input.files[0]);
      input.value = ""; // permite escolher a mesma foto de novo
    });
  });
  barbersEl.querySelectorAll("[data-barber-photo-del]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      const b = barberById(btn.dataset.barberPhotoDel);
      if (!b) return;
      collectBarberEdits();
      delete b.photo;
      b.updatedAt = Date.now();
      saveState(state);
      renderSettings(); refreshBookingForms();
    });
  });
  barbersEl.querySelectorAll("[data-barber-del]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      const id = btn.dataset.barberDel;
      if (state.bookings.some(function (b) { return b.barberId === id; })) {
        if (!confirm("Este barbeiro tem agendamentos. Excluir mesmo assim? Os agendamentos antigos continuam no histórico.")) return;
      }
      state.settings.barbers = state.settings.barbers.filter(function (b) { return b.id !== id; });
      if (state.deletedBarbers.indexOf(id) === -1) state.deletedBarbers.push(id);
      saveState(state);
      renderSettings(); refreshBookingForms();
    });
  });
  const servicesEl = $("st-services");
  servicesEl.innerHTML = "";
  s.services.forEach(function (svc) {
    const row = document.createElement("div");
    row.className = "editor-row";
    row.innerHTML =
      '<input type="text" value="' + escapeHtml(svc.name) + '" data-service-name="' + svc.id + '" aria-label="Nome do serviço">' +
      '<input type="number" class="small" min="0" step="0.01" value="' + svc.price + '" data-service-price="' + svc.id + '" aria-label="Preço">' +
      '<input type="number" class="small" min="15" step="15" value="' + svc.duration + '" data-service-duration="' + svc.id + '" aria-label="Duração em minutos">' +
      '<button type="button" class="btn small danger" data-service-del="' + svc.id + '">Excluir</button>';
    servicesEl.appendChild(row);
  });
  servicesEl.querySelectorAll("[data-service-del]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      const id = btn.dataset.serviceDel;
      if (state.bookings.some(function (b) { return b.serviceId === id; })) {
        if (!confirm("Este serviço tem agendamentos. Excluir mesmo assim?")) return;
      }
      state.settings.services = state.settings.services.filter(function (x) { return x.id !== id; });
      if (state.deletedServices.indexOf(id) === -1) state.deletedServices.push(id);
      saveState(state);
      renderSettings(); refreshBookingForms();
    });
  });
}
/* Apaga a conta de um cliente e os agendamentos dele. A chave da conta vai
   para deletedAccounts e os agendamentos para deletedBookings, para a
   exclusão valer em todos os aparelhos e não voltar pela nuvem. */
function deleteClientAccount(phone) {
  const digits = onlyDigits(phone);
  if (!digits) return 0;
  const mine = (state.bookings || []).filter(function (b) { return onlyDigits(b.phone || "") === digits; });
  mine.forEach(function (b) {
    if (state.deletedBookings.indexOf(b.id) === -1) state.deletedBookings.push(b.id);
  });
  state.bookings = (state.bookings || []).filter(function (b) { return onlyDigits(b.phone || "") !== digits; });
  state.accounts = (state.accounts || []).filter(function (a) { return onlyDigits(a.phone || "") !== digits; });
  if (state.deletedAccounts.indexOf(digits) === -1) state.deletedAccounts.push(digits);
  saveState(state);
  return mine.length;
}
/* ---------- clientes (painel) ---------- */
let clientReset = null; // { phone, temp, saved }
function renderClients() {
  const list = $("clients-list");
  if (!list) return; // só na página do painel
  const accounts = (state.accounts || []).slice().sort(function (a, b) {
    return String(a.name || "").localeCompare(String(b.name || ""));
  });
  $("clients-empty").hidden = accounts.length > 0;
  list.innerHTML = "";
  accounts.forEach(function (acc) {
    const row = document.createElement("div");
    row.className = "client-row";
    const who = '<div class="client-who"><strong>' + escapeHtml(acc.name || "") + '</strong>' +
      '<small>' + escapeHtml(fmtPhone(acc.phone)) + '</small></div>';
    if (clientReset && clientReset.phone === acc.phone && !clientReset.saved) {
      row.innerHTML = who +
        '<input type="text" class="client-temp-input" value="' + escapeHtml(clientReset.temp) + '" data-client-temp="' + escapeHtml(acc.phone) + '" aria-label="Senha temporária de ' + escapeHtml(acc.name || "") + '" inputmode="numeric">' +
        '<button type="button" class="btn small primary" data-client-save="' + escapeHtml(acc.phone) + '">Salvar</button>' +
        '<button type="button" class="btn small ghost" data-client-cancel>Cancelar</button>';
    } else if (clientReset && clientReset.phone === acc.phone && clientReset.saved) {
      const text = "Olá, " + acc.name + "! Sua senha temporária da Casa Nostra Barbearia é " + clientReset.temp + ". Entre com ela no agendamento e crie uma senha nova.";
      row.innerHTML = who +
        '<p class="client-temp">Senha temporária: <strong>' + escapeHtml(clientReset.temp) + '</strong></p>' +
        '<a class="btn small whatsapp" href="https://wa.me/' + waNumber(acc.phone) + '?text=' + encodeURIComponent(text) + '" target="_blank" rel="noopener">Enviar pelo WhatsApp</a>' +
        '<button type="button" class="btn small ghost" data-client-cancel>Fechar</button>';
    } else {
      row.innerHTML = who +
        '<button type="button" class="btn small ghost" data-client-reset="' + escapeHtml(acc.phone) + '">Redefinir senha</button>' +
        '<button type="button" class="btn small danger" data-client-del="' + escapeHtml(acc.phone) + '">Apagar</button>';
    }
    list.appendChild(row);
  });
  list.querySelectorAll("[data-client-reset]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      clientReset = { phone: btn.dataset.clientReset, temp: genTempPassword(), saved: false };
      renderClients();
    });
  });
  list.querySelectorAll("[data-client-cancel]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      clientReset = null;
      renderClients();
    });
  });
  list.querySelectorAll("[data-client-save]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      const phone = btn.dataset.clientSave;
      const input = list.querySelector('[data-client-temp="' + phone + '"]');
      const temp = input ? input.value.trim() : "";
      if (temp.length < 4) { if (input) input.focus(); return; }
      const acc = (state.accounts || []).find(function (a) { return a.phone === phone; });
      if (!acc) return;
      acc.password = temp;
      acc.mustChangePassword = true;
      acc.updatedAt = Date.now();
      saveState(state);
      clientReset = { phone: phone, temp: temp, saved: true };
      renderClients();
    });
  });
  list.querySelectorAll("[data-client-del]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      const phone = btn.dataset.clientDel;
      const acc = (state.accounts || []).find(function (a) { return a.phone === phone; });
      if (!acc) return;
      const digits = onlyDigits(phone);
      const count = (state.bookings || []).filter(function (b) { return digits && onlyDigits(b.phone || "") === digits; }).length;
      const msg = count > 0
        ? "Excluir " + acc.name + " (" + fmtPhone(phone) + ")? Os " + count + (count === 1 ? " agendamento dele" : " agendamentos dele") + " também serão apagados. Isso não pode ser desfeito."
        : "Excluir " + acc.name + " (" + fmtPhone(phone) + ")? Isso não pode ser desfeito.";
      if (!confirm(msg)) return;
      deleteClientAccount(phone);
      clientReset = null;
      renderClients();
    });
  });
}
/* Redesenha os formulários depois de uma mudança nas configurações.
   Toca só nos elementos da página atual (cliente ou painel). */
function refreshBookingForms() {
  renderPrices();
  const bkSvc = $("bk-service");
  if (bkSvc) {
    const svcVal = bkSvc.value;
    fillServiceSelect(bkSvc, state.settings.services);
    if (serviceById(svcVal)) bkSvc.value = svcVal;
    const barbVal = $("bk-barber").value;
    fillBarberSelect($("bk-barber"), true);
    if (barbVal === "any" || barberById(barbVal)) $("bk-barber").value = barbVal;
    renderBarberChips();
    refreshSlots();
  }
  const mnSvc = $("mn-service");
  if (mnSvc) {
    fillServiceSelect(mnSvc, state.settings.services);
    fillBarberSelect($("mn-barber"), false);
  }
  renderPanel();
}
on("st-barber-add", "click", function () {
  const name = $("st-barber-new").value.trim();
  if (name.length < 2) return;
  state.settings.barbers.push({ id: uid(), name: name, active: true, updatedAt: Date.now() });
  $("st-barber-new").value = "";
  saveState(state);
  renderSettings(); refreshBookingForms();
});
on("st-service-add", "click", function () {
  const name = $("st-service-new-name").value.trim();
  const price = Number($("st-service-new-price").value);
  const duration = Number($("st-service-new-duration").value) || 30;
  if (name.length < 2 || !(price >= 0)) return;
  state.settings.services.push({ id: uid(), name: name, price: price, duration: duration, updatedAt: Date.now() });
  $("st-service-new-name").value = "";
  $("st-service-new-price").value = "";
  $("st-service-new-duration").value = "";
  saveState(state);
  renderSettings(); refreshBookingForms();
});
on("settings-form", "submit", function (e) {
  e.preventDefault();
  const err = $("st-error");
  const open = $("st-open").value;
  const close = $("st-close").value;
  const slot = Number($("st-slot").value);
  if (!open || !close || timeToMin(close) <= timeToMin(open)) {
    err.textContent = "O fechamento precisa ser depois da abertura."; err.hidden = false; return;
  }
  if (!(slot >= 15 && slot <= 120)) { err.textContent = "O intervalo precisa ser entre 15 e 120 minutos."; err.hidden = false; return; }
  const whatsapp = $("st-whatsapp").value.replace(/\D/g, "");
  if ($("st-whatsapp").value.trim() && whatsapp.length < 10) {
    err.textContent = "Informe o WhatsApp com DDD (só números)."; err.hidden = false; return;
  }
  // barbeiros (nome e ativo; a foto é salva na hora da escolha)
  collectBarberEdits();
  // almoço: início e fim juntos, com o fim depois do início
  const badLunch = state.settings.barbers.find(function (b) {
    if (!b.lunchStart && !b.lunchEnd) return false;
    return !b.lunchStart || !b.lunchEnd || timeToMin(b.lunchEnd) <= timeToMin(b.lunchStart);
  });
  if (badLunch) {
    err.textContent = "O almoço de " + badLunch.name + " precisa de início e fim, com o fim depois do início.";
    err.hidden = false; return;
  }
  // serviços
  document.querySelectorAll("[data-service-name]").forEach(function (input) {
    const svc = serviceById(input.dataset.serviceName);
    if (svc) svc.name = input.value.trim() || svc.name;
  });
  document.querySelectorAll("[data-service-price]").forEach(function (input) {
    const svc = serviceById(input.dataset.servicePrice);
    if (svc) svc.price = Math.max(0, Number(input.value) || 0);
  });
  document.querySelectorAll("[data-service-duration]").forEach(function (input) {
    const svc = serviceById(input.dataset.serviceDuration);
    if (svc) svc.duration = Math.max(15, Number(input.value) || 30);
  });
  state.settings.whatsapp = whatsapp;
  state.settings.openHour = open;
  state.settings.closeHour = close;
  state.settings.slotMinutes = slot;
  state.settings.goalEnabled = $("st-goal-enabled").checked;
  const goal = Number($("st-goal-value").value);
  state.settings.goalValue = goal >= 0 ? goal : 300;
  state.settings.closedWeekdays = Array.from(document.querySelectorAll("#st-closed-weekdays input:checked")).map(function (i) { return Number(i.value); });
  state.settings.closedDates = $("st-closed-dates").value.split("\n").map(function (x) { return x.trim(); }).filter(function (x) { return /^\d{4}-\d{2}-\d{2}$/.test(x); });
  // marca a hora desta mudança, para a nuvem saber qual edição é a mais recente
  const nowSettings = Date.now();
  state.settings.updatedAt = nowSettings;
  state.settings.barbers.forEach(function (b) { b.updatedAt = nowSettings; });
  state.settings.services.forEach(function (s) { s.updatedAt = nowSettings; });
  saveState(state);
  err.hidden = true;
  $("st-saved").hidden = false;
  setTimeout(function () { $("st-saved").hidden = true; }, 3000);
  refreshBookingForms();
});
// liga/desliga o campo do valor da meta junto com o interruptor
on("st-goal-enabled", "change", function () {
  $("st-goal-value").disabled = !$("st-goal-enabled").checked;
});
on("data-export", "click", function () {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "barbearia-carli-dados.json";
  a.click();
  URL.revokeObjectURL(a.href);
});
on("data-import", "change", function () {
  const file = this.files && this.files[0];
  const msg = $("data-import-msg");
  if (!file) return;
  const reader = new FileReader();
  reader.onerror = function () {
    msg.textContent = "Não consegui ler esse arquivo.";
    msg.hidden = false;
  };
  reader.onload = function () {
    let parsed = null;
    try { parsed = JSON.parse(String(reader.result)); } catch (e) { parsed = null; }
    if (!parsed || !isValidState(parsed)) {
      msg.textContent = "Esse arquivo não é uma cópia de segurança válida da Casa Nostra Barbearia.";
      msg.hidden = false;
      return;
    }
    if (!confirm("Importar esta cópia de segurança? Os dados atuais (agendamentos e configurações) serão substituídos.")) return;
    state = normalizeState(parsed);
    state.clearedAt = Date.now(); // a cópia importada vira a verdade na nuvem
    saveState(state);
    renderPrices(); initBookingForm(); initPanel(); renderSettings(); renderClients();
    msg.textContent = "Cópia de segurança importada com sucesso!";
    msg.hidden = false;
  };
  reader.readAsText(file);
  this.value = ""; // permite importar o mesmo arquivo de novo
});
on("data-reset", "click", function () {
  if (!confirm("Apagar TODOS os agendamentos e configurações? Isso não pode ser desfeito.")) return;
  try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
  try { localStorage.removeItem(BACKUP_KEY); } catch (e) {}
  state = defaultState();
  state.clearedAt = Date.now(); // a limpeza vale na nuvem e nos outros aparelhos
  // Apaga o banco primeiro e só depois grava o estado novo, na mesma fila,
  // para a limpeza não apagar o estado recém-criado.
  if (db) {
    idbWriteChain = idbWriteChain
      .then(function () { return idbClearState(db); })
      .catch(function () {});
  }
  saveState(state);
  renderPrices(); initBookingForm(); initPanel(); renderSettings(); renderClients();
});

/* ---------- init ---------- */
/* A inicialização aguarda o banco local para não perder nem sobrescrever
   nenhum dado salvo; se o banco não existir, usa só o localStorage. */
function initUI() {
  renderPrices();
  initBookingForm();
  initPanel();
  renderSettings();
  renderClients();
  updateStorageStatus();
  bindClientAuth();
  bindBottomNav();
}
bootState().then(initUI).catch(function () {
  try { state = loadState(); } catch (e) { state = defaultState(); }
  initUI();
});
