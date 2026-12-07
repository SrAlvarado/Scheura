// Motor de sincronización de «Pareja»: copia reducida del personal (src/sync/engine.ts) para la base 'scheura-pareja'.
// Mismo servidor, mismo protocolo y mismo cifrado de extremo a extremo; el espacio y la clave salen del código de pareja.
// Last-write-wins por registro, lápidas para los borrados, supresión del eco. Sin adjuntos.
// Estado persistente en meta: couple.code, couple.cursor, couple.pushedUpTo, couple.lastSyncAt, couple.lastError
// (+ couple.memberId y couple.linkedAt, que gestiona repo.ts).
import { API_URL, serverEnabled } from '../lib/config';
import type { SyncChange, SyncRequest, SyncResponse, SyncTable } from '../../shared/protocol';
import { decryptJson, deriveKeys, encryptJson, type SyncKeys } from '../sync/crypto';
import { applyRemote, cdb, COUPLE_TABLES, flushTombstones, getMeta, onCoupleLocalChange, setMeta, type CoupleTable, type CoupleTombstone } from './db';
import type { Activity } from './types';

export const CK = {
  code: 'couple.code',
  cursor: 'couple.cursor',
  pushedUpTo: 'couple.pushedUpTo',
  lastSyncAt: 'couple.lastSyncAt',
  lastError: 'couple.lastError',
  memberId: 'couple.memberId',
  linkedAt: 'couple.linkedAt',
} as const;

const MAX_BATCH = 500;
const TOMBSTONE_GRACE = 5000;
const REQUEST_TIMEOUT = 30_000;
const LIVE_INTERVAL = 3000;
const IDLE_INTERVAL = 60_000;
const LOCAL_DEBOUNCE = 400;

type Row = { id: string; updatedAt?: number } & Record<string, unknown>;

export interface CoupleSyncResult {
  ok: boolean;
  applied: number;
  error?: string;
}

// ---------- Estado en memoria ----------

let syncing = false;
const syncingListeners = new Set<() => void>();
function setSyncing(v: boolean) {
  syncing = v;
  syncingListeners.forEach((fn) => fn());
}
export const isCoupleSyncing = () => syncing;
export function onCoupleSyncing(fn: () => void): () => void {
  syncingListeners.add(fn);
  return () => { syncingListeners.delete(fn); };
}

let keysCache: { code: string; keys: Promise<SyncKeys> } | null = null;
export function coupleKeys(code: string): Promise<SyncKeys> {
  if (keysCache?.code !== code) {
    const keys = deriveKeys(code);
    keys.catch(() => { if (keysCache?.keys === keys) keysCache = null; });
    keysCache = { code, keys };
  }
  return keysCache.keys;
}

/** updatedAt de registros recién llegados del servidor: no hace falta reenviarlos (evita el eco). */
const appliedFromRemote = new Map<string, number>();

/** Actividad nueva llegada por sync. `initial` = vino en la primera descarga completa del espacio en este dispositivo. */
export interface RemoteActivityEvent {
  rows: Activity[];
  initial: boolean;
}
const activityListeners = new Set<(e: RemoteActivityEvent) => void>();
export function onRemoteActivity(fn: (e: RemoteActivityEvent) => void): () => void {
  activityListeners.add(fn);
  return () => { activityListeners.delete(fn); };
}
const remoteListeners = new Set<() => void>();
/** Tras aplicar cambios descargados (cualquiera). */
export function onCoupleRemoteChange(fn: () => void): () => void {
  remoteListeners.add(fn);
  return () => { remoteListeners.delete(fn); };
}

// ---------- Configuración ----------

/** Deja este dispositivo apuntando al espacio `code` (normalizado) desde cero. */
export async function configureCouple(code: string, memberId: string, cursor = 0): Promise<void> {
  resetEngine();
  await cdb.meta.bulkPut([
    { key: CK.code, value: code },
    { key: CK.cursor, value: cursor },
    { key: CK.pushedUpTo, value: 0 },
    { key: CK.memberId, value: memberId },
    { key: CK.linkedAt, value: Date.now() },
  ]);
}

/** Olvida el estado en memoria (al salir / cambiar de espacio). */
export function resetEngine() {
  appliedFromRemote.clear();
  failures = 0;
  nextAllowedAt = 0;
}

/** Sincroniza ya (ignora la espera por errores). Nunca lanza. */
export function coupleSyncNow(): Promise<CoupleSyncResult> {
  failures = 0;
  nextAllowedAt = 0;
  return requestSync();
}

// ---------- Bucle ----------

let running: Promise<CoupleSyncResult> | null = null;
let queued: Promise<CoupleSyncResult> | null = null;
let failures = 0;
let nextAllowedAt = 0;

/** Nunca hay dos sincronizaciones a la vez: si hay una en marcha, se encola (como mucho) una más. */
export function requestSync(): Promise<CoupleSyncResult> {
  if (queued) return queued;
  if (running) {
    queued = running.then(() => {
      queued = null;
      return start();
    });
    return queued;
  }
  return start();
}
function start(): Promise<CoupleSyncResult> {
  running = runSync().finally(() => { running = null; });
  return running;
}

let liveCount = 0;
/** Lo que el bucle hace al cambiar el modo «en vivo» (null si no hay bucle). */
let kick: (() => void) | null = null;

/** Mientras haya alguien «en vivo», sincroniza cada ~3 s con la app visible. Devuelve la función para soltarlo. */
export function acquireLive(): () => void {
  liveCount++;
  kick?.();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    liveCount--;
  };
}
export const isLive = () => liveCount > 0;

/** Pide una sincronización pronto (p. ej. tras configurar el espacio). */
export function nudgeCoupleSync() {
  if (kick) kick();
  else void requestSync();
}

/**
 * Bucle automático. Disparadores: al arrancar, tras cambios locales (400 ms), cada 3 s con un suscriptor «en vivo»
 * y la app visible, cada 60 s si solo está visible, al volver a la app y al recuperar conexión. Espera exponencial si falla.
 */
export function startEngineLoop(): () => void {
  if (!serverEnabled()) return () => undefined;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let debounce: ReturnType<typeof setTimeout> | undefined;
  const visible = () => document.visibilityState === 'visible';

  const schedule = () => {
    clearTimeout(timer);
    if (stopped || !visible()) return;
    const base = liveCount > 0 ? LIVE_INTERVAL : IDLE_INTERVAL;
    timer = setTimeout(() => void tick(), Math.max(base, nextAllowedAt - Date.now()));
  };
  const tick = async () => {
    if (stopped) return;
    clearTimeout(timer);
    if (Date.now() >= nextAllowedAt && (await getMeta<string>(CK.code))) await requestSync();
    schedule();
  };

  const offLocal = onCoupleLocalChange(() => {
    clearTimeout(debounce);
    debounce = setTimeout(() => void tick(), LOCAL_DEBOUNCE);
  });
  const onVisible = () => { if (visible()) void tick(); else clearTimeout(timer); };
  const onOnline = () => { failures = 0; nextAllowedAt = 0; void tick(); };
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('online', onOnline);
  kick = () => { if (!stopped) void tick(); };
  void tick();

  return () => {
    stopped = true;
    kick = null;
    offLocal();
    clearTimeout(timer);
    clearTimeout(debounce);
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('online', onOnline);
  };
}

// ---------- Una sincronización ----------

class SyncError extends Error {}

function describe(e: unknown): string {
  return e instanceof SyncError ? e.message
    : e instanceof DOMException && e.name === 'AbortError' ? 'El servidor no responde'
    : e instanceof TypeError ? 'Sin conexión con el servidor'
    : 'No se pudo sincronizar';
}

async function runSync(): Promise<CoupleSyncResult> {
  if (!serverEnabled()) return { ok: false, applied: 0, error: 'Servidor no configurado' };
  const code = await getMeta<string>(CK.code);
  if (!code) return { ok: false, applied: 0, error: 'Sin espacio de pareja' };
  setSyncing(true);
  try {
    const applied = await syncOnce(code);
    failures = 0;
    nextAllowedAt = 0;
    if (applied > 0) remoteListeners.forEach((fn) => fn());
    return { ok: true, applied };
  } catch (e) {
    const message = describe(e);
    if (!(e instanceof SyncError) && !(e instanceof TypeError)) console.warn('[pareja]', e);
    failures++;
    nextAllowedAt = Date.now() + Math.min(3000 * 2 ** (failures - 1), 5 * 60_000);
    if ((await getMeta<string>(CK.code)) === code) await setMeta(CK.lastError, message);
    return { ok: false, applied: 0, error: message };
  } finally {
    setSyncing(false);
  }
}

async function syncOnce(code: string): Promise<number> {
  const { key, space } = await coupleKeys(code);
  await flushTombstones();
  const startedAt = Date.now();
  const pushedUpTo = (await getMeta<number>(CK.pushedUpTo)) ?? 0;
  let cursor = (await getMeta<number>(CK.cursor)) ?? 0;
  const initial = cursor === 0;

  const pending = await collect(key, pushedUpTo);
  let applied = 0;
  const newActivity: Activity[] = [];
  let i = 0;
  for (;;) {
    const changes = pending.slice(i, i + MAX_BATCH);
    i += changes.length;
    const res = await post({ space, cursor, changes });
    const r = await applyIncoming(key, res.changes, code);
    applied += r.applied;
    newActivity.push(...r.activity);
    if ((await getMeta<string>(CK.code)) !== code) throw new SyncError('Has salido del espacio');
    cursor = res.cursor;
    await setMeta(CK.cursor, cursor);
    if (i >= pending.length && !res.more) break;
  }
  await cdb.meta.bulkPut([
    { key: CK.pushedUpTo, value: startedAt },
    { key: CK.lastSyncAt, value: Date.now() },
  ]);
  await cdb.meta.delete(CK.lastError);
  for (const [k, at] of appliedFromRemote) if (at <= startedAt) appliedFromRemote.delete(k);
  if (newActivity.length > 0) {
    const e: RemoteActivityEvent = { rows: newActivity, initial };
    activityListeners.forEach((fn) => fn(e));
  }
  return applied;
}

async function post(body: SyncRequest): Promise<SyncResponse> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT);
  try {
    const r = await fetch(`${API_URL}/v1/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!r.ok) {
      let detail = '';
      try { detail = ((await r.json()) as { error?: string }).error ?? ''; } catch { /* sin cuerpo */ }
      throw new SyncError(`Error del servidor (${r.status})${detail ? `: ${detail}` : ''}`);
    }
    const res = (await r.json()) as SyncResponse;
    if (typeof res?.cursor !== 'number' || !Array.isArray(res.changes)) throw new SyncError('Respuesta del servidor no válida');
    return res;
  } finally {
    clearTimeout(timer);
  }
}

const aadOf = (table: string, id: string) => `${table}|${id}`;
const isCoupleTable = (t: string): t is CoupleTable => (COUPLE_TABLES as readonly string[]).includes(t);

// ---------- Subida ----------

async function collect(key: CryptoKey, since: number): Promise<SyncChange[]> {
  const { rows, tombstones } = await cdb.transaction('r', [...COUPLE_TABLES, 'tombstones'], async () => {
    const rows: { table: CoupleTable; row: Row }[] = [];
    for (const table of COUPLE_TABLES) {
      const list = (await cdb.table(table).where('updatedAt').above(since).toArray()) as Row[];
      for (const row of list) rows.push({ table, row });
    }
    const tombstones = (await cdb.tombstones.where('deletedAt').above(Math.max(0, since - TOMBSTONE_GRACE)).toArray()) as CoupleTombstone[];
    return { rows, tombstones };
  });
  const out: SyncChange[] = [];
  for (const { table, row } of rows) {
    const updatedAt = row.updatedAt ?? 0;
    if (appliedFromRemote.get(`${table}:${row.id}`) === updatedAt) continue;
    out.push({ table, id: row.id, updatedAt, deleted: false, data: await encryptJson(key, row, aadOf(table, row.id)) });
  }
  for (const t of tombstones) {
    if (!isCoupleTable(t.table)) continue;
    out.push({ table: t.table as SyncTable, id: t.id, updatedAt: t.deletedAt, deleted: true });
  }
  return out;
}

// ---------- Bajada ----------

type Incoming =
  | { kind: 'delete'; table: CoupleTable; id: string; updatedAt: number }
  | { kind: 'row'; table: CoupleTable; id: string; updatedAt: number; row: Row };

async function decryptAll(key: CryptoKey, changes: SyncChange[]): Promise<Incoming[]> {
  const items: Incoming[] = [];
  for (const c of changes) {
    if (!isCoupleTable(c.table)) continue;
    try {
      if (c.deleted) items.push({ kind: 'delete', table: c.table, id: c.id, updatedAt: c.updatedAt });
      else if (c.data) {
        const row = await decryptJson<Row>(key, c.data, aadOf(c.table, c.id));
        items.push({ kind: 'row', table: c.table, id: c.id, updatedAt: c.updatedAt, row: { ...row, id: c.id, updatedAt: c.updatedAt } });
      }
    } catch (e) {
      console.warn('[pareja] cambio ignorado (no se pudo descifrar)', c.table, c.id, e);
    }
  }
  return items;
}

/**
 * Aplica cambios del servidor con last-write-wins. Devuelve cuántos se aplicaron y las filas de actividad nuevas.
 * Si `code` se indica y ya no es el espacio configurado (se salió mientras tanto), no escribe nada.
 */
export async function applyIncoming(key: CryptoKey, changes: SyncChange[], code?: string): Promise<{ applied: number; activity: Activity[] }> {
  if (changes.length === 0) return { applied: 0, activity: [] };
  const items = await decryptAll(key, changes);
  return applyRemote([...COUPLE_TABLES, 'tombstones', 'meta'], async () => {
    let applied = 0;
    const activity: Activity[] = [];
    if (code !== undefined && (await cdb.meta.get(CK.code))?.value !== code) return { applied, activity };
    for (const it of items) {
      const table = cdb.table(it.table);
      const local = (await table.get(it.id)) as Row | undefined;
      if (local && (local.updatedAt ?? 0) >= it.updatedAt) continue;
      const tkey = `${it.table}:${it.id}`;
      if (it.kind === 'delete') {
        if (local) { await table.delete(it.id); applied++; }
        appliedFromRemote.delete(tkey);
        continue;
      }
      const tomb = await cdb.tombstones.get(tkey);
      if (tomb && tomb.deletedAt >= it.updatedAt) continue; // borrado aquí después: gana el borrado
      if (tomb) await cdb.tombstones.delete(tkey);
      await table.put(it.row);
      appliedFromRemote.set(tkey, it.updatedAt);
      applied++;
      if (it.table === 'activity' && !local) activity.push(it.row as unknown as Activity);
    }
    return { applied, activity };
  });
}

// ---------- Sondeo (unirse sin subir nada) ----------

export interface Probe {
  cursor: number;
  changes: SyncChange[];
  /** Miembros vivos del espacio (estado final tras LWW), ya descifrados. */
  members: { id: string; name?: string }[];
  key: CryptoKey;
}

/** Descarga todo el espacio sin subir nada y sin tocar la base local. Lanza Error con mensaje en español si falla. */
export async function probeSpace(code: string): Promise<Probe> {
  const { key, space } = await coupleKeys(code);
  let cursor = 0;
  const changes: SyncChange[] = [];
  try {
    for (;;) {
      const res = await post({ space, cursor, changes: [] });
      changes.push(...res.changes);
      cursor = res.cursor;
      if (!res.more) break;
    }
  } catch (e) {
    throw new Error(`${describe(e)}. Inténtalo de nuevo en un momento.`);
  }
  const latest = new Map<string, SyncChange>();
  for (const c of changes) {
    if (c.table !== 'members') continue;
    const prev = latest.get(c.id);
    if (!prev || prev.updatedAt <= c.updatedAt) latest.set(c.id, c);
  }
  const members: Probe['members'] = [];
  for (const it of await decryptAll(key, [...latest.values()])) {
    if (it.kind === 'row') members.push({ id: it.id, name: typeof it.row.name === 'string' ? it.row.name : undefined });
  }
  return { cursor, changes, members, key };
}
