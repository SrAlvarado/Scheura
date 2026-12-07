// «Pareja»: datos compartidos + sincronización (contrato en docs/pareja-contracts.md).
// El código de pareja es un código de sincronización normal (20 caracteres): de él salen el espacio y la clave,
// independientes de la sincronización personal. La pertenencia se guarda también en los ajustes personales
// (settings.couple) para que los otros dispositivos de la misma persona se unan solos.
import { useEffect, useState, useSyncExternalStore } from 'react';
import { liveQuery } from 'dexie';
import { useLiveQuery } from 'dexie-react-hooks';
import { db as personalDb, getSettings, updateSettings } from '../db/db';
import type { Settings } from '../db/types';
import { serverEnabled } from '../lib/config';
import { uid } from '../lib/id';
import { formatCode, generateSyncCode, normalizeCode } from '../sync/crypto';
import { cdb, clearCoupleDb, flushTombstones, getMeta, setMeta } from './db';
import {
  acquireLive, applyIncoming, CK, configureCouple, coupleKeys, coupleSyncNow, isCoupleSyncing, isLive,
  nudgeCoupleSync, onCoupleSyncing, onRemoteActivity, probeSpace, resetEngine, startEngineLoop,
} from './engine';
import type { Activity, CoupleState, Member, Place, PlaceTodo, Presence } from './types';

export type PlaceBase = Pick<Place, 'id' | 'kind' | 'name'> & Partial<Pick<Place, 'a3' | 'r' | 'p' | 'lon' | 'lat'>>;

/** Nombre propio en este dispositivo (respaldo mientras llega la fila de miembro). */
const NAME_KEY = 'couple.name';
const PRESENCE_FRESH = 90_000;
const PRESENCE_THROTTLE = 1500;
const TYPING_CLEAR = 3000;
const HEARTBEAT = 45_000;
const ACTIVITY_KEEP = 200;
const ACTIVITY_PRUNE_AT = 220;
/** La actividad más antigua que esto no salta como aviso (p. ej. al abrir la app al día siguiente). */
const TOAST_MAX_AGE = 30 * 60_000;

const ERR = {
  noServer: 'Pareja necesita el servidor de sincronización, y esta versión de la app no tiene ninguno configurado.',
  badCode: 'Ese código no es válido. Revísalo con tu pareja.',
  notFound: 'No encontramos ese espacio. Pide a tu pareja que te enseñe el código otra vez.',
  full: 'Ese espacio ya tiene dos personas. Pide a tu pareja que revise el código.',
  already: 'Ya estás en un espacio de pareja. Sal de él antes de unirte a otro.',
  noName: 'Escribe tu nombre.',
  notLinked: 'No estás en ningún espacio de pareja.',
};

// ---------- Estado en memoria ----------

let myIdCache: string | undefined;

/** Id de miembro de esta persona (síncrono; disponible tras cargar el estado). */
export const myMemberId = (): string | undefined => myIdCache;

async function loadMyId(): Promise<string | undefined> {
  const code = await getMeta<string>(CK.code);
  myIdCache = code ? await getMeta<string>(CK.memberId) : undefined;
  return myIdCache;
}

async function requireMe(): Promise<string> {
  const id = myIdCache ?? (await loadMyId());
  if (!id) throw new Error(ERR.notLinked);
  return id;
}

/** Las operaciones de pertenencia (crear, unirse, salir, conciliar con los ajustes) nunca se solapan. */
let lock: Promise<unknown> = Promise.resolve();
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = lock.then(fn, fn);
  lock = run.catch(() => undefined);
  return run;
}

function requireServer() {
  if (!serverEnabled()) throw new Error(ERR.noServer);
}

function cleanName(name: string): string {
  const n = name.trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!n) throw new Error(ERR.noName);
  return n;
}

function pickPartner(members: Member[], me: string | undefined): Member | undefined {
  return members.filter((m) => m.id !== me).sort((a, b) => a.joinedAt - b.joinedAt)[0];
}

/** Deja este dispositivo sin pareja (base local vacía y estado en memoria olvidado). */
async function clearLocal() {
  resetEngine();
  resetPresence();
  myIdCache = undefined;
  await clearCoupleDb();
}

// ---------- Pertenencia ----------

/** Crea un espacio nuevo. Devuelve el código formateado XXXXX-XXXXX-XXXXX-XXXXX. */
export async function createCouple(myName: string): Promise<string> {
  requireServer();
  const name = cleanName(myName);
  return exclusive(async () => {
    if (await getMeta<string>(CK.code)) throw new Error(ERR.already);
    const code = normalizeCode(generateSyncCode())!;
    const memberId = uid();
    await coupleKeys(code); // deriva ya (falla aquí si Web Crypto no está disponible)
    await clearLocal();
    await configureCouple(code, memberId);
    await setMeta(NAME_KEY, name);
    myIdCache = memberId;
    await cdb.members.put({ id: memberId, name, joinedAt: Date.now() });
    // Subir ya: si no, la pareja no encontraría el espacio al escribir el código
    const res = await coupleSyncNow();
    if (!res.ok) {
      await clearLocal();
      throw new Error(`No se pudo crear el espacio (${res.error ?? 'error'}). Comprueba tu conexión e inténtalo de nuevo.`);
    }
    await updateSettings({ couple: { code, memberId, name } });
    return formatCode(code);
  });
}

/** Se une al espacio de `code`. Lanza Error con mensaje en español si el código no vale o el espacio no existe. */
export async function joinCouple(code: string, myName: string): Promise<void> {
  requireServer();
  const norm = normalizeCode(code);
  if (!norm) throw new Error(ERR.badCode);
  const name = cleanName(myName);
  return exclusive(async () => {
    const local = await getMeta<string>(CK.code);
    if (local === norm) return;
    if (local) throw new Error(ERR.already);
    const s = await getSettings();
    const reuse = s.couple && normalizeCode(s.couple.code) === norm ? s.couple.memberId : undefined;

    // Primero solo bajar: si el espacio no existe o está lleno, no queda rastro
    const probe = await probeSpace(norm);
    if (probe.members.length === 0) throw new Error(ERR.notFound);
    if (probe.members.filter((m) => m.id !== reuse).length >= 2) throw new Error(ERR.full);

    const memberId = reuse ?? uid();
    await clearLocal();
    await configureCouple(norm, memberId, probe.cursor);
    await applyIncoming(probe.key, probe.changes, norm);
    await setMeta(NAME_KEY, name);
    myIdCache = memberId;
    if (!(await cdb.members.get(memberId))) {
      const now = Date.now();
      await cdb.transaction('rw', [cdb.members, cdb.activity], async () => {
        await cdb.members.put({ id: memberId, name, joinedAt: now });
        await cdb.activity.add({ id: uid(), by: memberId, text: 'se ha unido a vuestro espacio', at: now });
      });
    }
    await updateSettings({ couple: { code: norm, memberId, name } });
    nudgeCoupleSync();
  });
}

/** Sale del espacio (en todos los dispositivos de esta persona): borra su miembro, sincroniza y vacía la base local. */
export function leaveCouple(): Promise<void> {
  return exclusive(async () => {
    const code = await getMeta<string>(CK.code);
    const memberId = await getMeta<string>(CK.memberId);
    if (code && serverEnabled()) {
      // Comprobar la conexión antes de tocar nada: si no, la pareja seguiría viéndonos dentro
      const pre = await coupleSyncNow();
      if (!pre.ok) throw new Error(`No se pudo salir del espacio (${pre.error ?? 'error'}). Comprueba tu conexión e inténtalo de nuevo.`);
      if (memberId) {
        await cdb.members.delete(memberId);
        await cdb.presence.delete(memberId);
        await flushTombstones();
        await coupleSyncNow();
      }
    }
    await clearLocal();
    const s = await getSettings();
    if (s.couple) await updateSettings({ couple: undefined });
  });
}

/** Concilia este dispositivo con settings.couple (que llega por la sincronización personal). */
async function reconcile(sc: Settings['couple']): Promise<boolean> {
  const localCode = await getMeta<string>(CK.code);
  if (sc) {
    const norm = normalizeCode(sc.code);
    if (!norm) return true;
    if (localCode === norm) return true;
    // Unido (o cambiado de espacio) en otro dispositivo
    await clearLocal();
    await configureCouple(norm, sc.memberId);
    await setMeta(NAME_KEY, sc.name);
    myIdCache = sc.memberId;
    nudgeCoupleSync();
    return true;
  }
  if (!localCode) return true;
  // Los ajustes ya no tienen pareja pero este dispositivo sí: o salió en otro dispositivo (su miembro está borrado
  // en el espacio) o los ajustes se pisaron con una versión antigua (last-write-wins de la fila entera): se restauran.
  const res = await coupleSyncNow();
  if (!res.ok) return false;
  const memberId = await getMeta<string>(CK.memberId);
  const mine = memberId ? await cdb.members.get(memberId) : undefined;
  if (!memberId || !mine) {
    await clearLocal();
  } else {
    await updateSettings({ couple: { code: localCode, memberId, name: mine.name } });
  }
  return true;
}

// ---------- Bucle ----------

let loopStarted = false;

/** Arranca la sincronización de «Pareja» (una vez, al arrancar la app). Devuelve la función para pararla. */
export function startCoupleLoop(): () => void {
  if (!serverEnabled() || loopStarted) return () => undefined;
  loopStarted = true;
  void loadMyId();
  const stopEngine = startEngineLoop();

  let lastKey: string | undefined;
  let latest: Settings['couple'];
  let retry: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const check = () => {
    clearTimeout(retry);
    const sc = latest;
    void exclusive(() => reconcile(sc))
      .then((ok) => { if (!ok && !stopped) retry = setTimeout(check, 30_000); })
      .catch((e) => console.warn('[pareja]', e));
  };
  const sub = liveQuery(() => personalDb.settings.get('app')).subscribe({
    next: (s) => {
      const key = JSON.stringify(s?.couple ?? null);
      if (key === lastKey) return;
      lastKey = key;
      latest = s?.couple;
      check();
    },
    error: (e) => console.warn('[pareja]', e),
  });

  // Presencia: latido mientras hay una pantalla «en vivo» y se oculta al salir de la app
  const heartbeat = setInterval(() => {
    if (document.visibilityState === 'visible' && isLive()) schedulePresence(true);
  }, HEARTBEAT);
  const onVisible = () => schedulePresence(true);
  document.addEventListener('visibilitychange', onVisible);

  return () => {
    stopped = true;
    loopStarted = false;
    clearTimeout(retry);
    sub.unsubscribe();
    stopEngine();
    clearInterval(heartbeat);
    document.removeEventListener('visibilitychange', onVisible);
  };
}

/** Mientras está montado, sincroniza cada ~3 s (pantalla del mapa / inicio de Pareja). */
export function useCoupleLive(): void {
  useEffect(() => {
    const release = acquireLive();
    schedulePresence(true);
    return release;
  }, []);
}

// ---------- Hooks ----------

type PersistedState = Omit<CoupleState, 'syncing'>;

export function useCouple(): CoupleState {
  const persisted = useLiveQuery(async (): Promise<PersistedState> => {
    const [code, memberId, lastSyncAt, lastError, name, linkedAt] = await Promise.all([
      getMeta<string>(CK.code),
      getMeta<string>(CK.memberId),
      getMeta<number>(CK.lastSyncAt),
      getMeta<string>(CK.lastError),
      getMeta<string>(NAME_KEY),
      getMeta<number>(CK.linkedAt),
    ]);
    if (!code) {
      myIdCache = undefined;
      return { status: 'none', lastSyncAt: null, lastError: null };
    }
    myIdCache = memberId;
    const members = await cdb.members.toArray();
    const me = members.find((m) => m.id === memberId)
      ?? (memberId ? { id: memberId, name: name ?? '', joinedAt: linkedAt ?? 0 } : undefined);
    return {
      status: 'linked',
      me,
      partner: pickPartner(members, memberId),
      code: formatCode(code),
      lastSyncAt: lastSyncAt ?? null,
      lastError: lastError ?? null,
    };
  }, []);
  const syncing = useSyncExternalStore(onCoupleSyncing, isCoupleSyncing);
  if (!persisted) return { status: 'loading', syncing, lastError: null, lastSyncAt: null };
  return { ...persisted, syncing };
}

export const usePlaces = (): Place[] | undefined => useLiveQuery(() => cdb.places.toArray(), []);

export const useTodos = (): PlaceTodo[] | undefined =>
  useLiveQuery(async () => (await cdb.todos.toArray()).sort((a, b) => a.createdAt - b.createdAt), []);

/** Más reciente primero. */
export const useActivity = (limit = 50): Activity[] | undefined =>
  useLiveQuery(() => cdb.activity.orderBy('at').reverse().limit(limit).toArray(), [limit]);

export const useMembers = (): Member[] | undefined =>
  useLiveQuery(async () => (await cdb.members.toArray()).sort((a, b) => a.joinedAt - b.joinedAt), []);

/** Presencia de la pareja, solo si es reciente (< 90 s). */
export function usePartnerPresence(): Presence | undefined {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(t);
  }, []);
  const p = useLiveQuery(async () => {
    const memberId = await getMeta<string>(CK.memberId);
    if (!(await getMeta<string>(CK.code))) return null;
    const partner = pickPartner(await cdb.members.toArray(), memberId);
    return (partner && (await cdb.presence.get(partner.id))) ?? null;
  }, []);
  return p && now - p.at < PRESENCE_FRESH ? p : undefined;
}

// ---------- Escrituras ----------

/** Quita las claves undefined (para no borrar datos conocidos al mezclar). */
function defined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

function newActivity(by: string, text: string, placeId?: string): Activity {
  return { id: uid(), by, text, at: Date.now(), ...(placeId ? { placeId } : {}) };
}

/** Upsert de un sitio. `activity` = texto para el historial (sin el nombre de la persona). */
export async function savePlace(base: PlaceBase, patch: Partial<Place>, activity?: string): Promise<void> {
  const me = await requireMe();
  await cdb.transaction('rw', [cdb.places, cdb.activity], async () => {
    const prev = await cdb.places.get(base.id);
    const row = { ...(prev ?? { createdAt: Date.now() }), ...defined(base), ...patch, id: base.id, by: me } as Place;
    await cdb.places.put(row);
    if (activity) await cdb.activity.add(newActivity(me, activity, base.id));
  });
  if (activity) void pruneActivity(me);
}

/** Borra el sitio y sus cosas que hacer. */
export async function removePlace(id: string): Promise<void> {
  await requireMe();
  await cdb.transaction('rw', [cdb.places, cdb.todos], async () => {
    await cdb.todos.where('placeId').equals(id).delete();
    await cdb.places.delete(id);
  });
}

/** Añade una cosa que hacer (crea el sitio como «Queremos ir» si no existe) y lo registra en la actividad. */
export async function addTodo(base: PlaceBase, text: string): Promise<void> {
  const me = await requireMe();
  const t = text.trim();
  if (!t) return;
  await cdb.transaction('rw', [cdb.places, cdb.todos, cdb.activity], async () => {
    const now = Date.now();
    const prev = await cdb.places.get(base.id);
    if (!prev) {
      await cdb.places.put({ ...defined(base), id: base.id, kind: base.kind, name: base.name, status: 'wish', by: me, createdAt: now } as Place);
    } else if (prev.status == null) {
      await cdb.places.put({ ...prev, status: 'wish', by: me });
    }
    await cdb.todos.add({ id: uid(), placeId: base.id, text: t, done: false, by: me, createdAt: now });
    await cdb.activity.add(newActivity(me, `añadió «${t}» en ${prev?.name ?? base.name}`, base.id));
  });
  void pruneActivity(me);
}

/** Marca/desmarca una cosa que hacer; al completarla lo registra en la actividad. */
export async function toggleTodo(todoId: string): Promise<void> {
  const me = await requireMe();
  let logged = false;
  await cdb.transaction('rw', [cdb.places, cdb.todos, cdb.activity], async () => {
    const todo = await cdb.todos.get(todoId);
    if (!todo) return;
    const done = !todo.done;
    await cdb.todos.put({ ...todo, done, doneBy: done ? me : undefined });
    if (done) {
      const place = await cdb.places.get(todo.placeId);
      await cdb.activity.add(newActivity(me, `completó «${todo.text}» en ${place?.name ?? 'un sitio'}`, todo.placeId));
      logged = true;
    }
  });
  if (logged) void pruneActivity(me);
}

export async function deleteTodo(todoId: string): Promise<void> {
  await requireMe();
  await cdb.todos.delete(todoId);
}

/** Mantiene el historial en ~200 filas (borra las más antiguas creadas por esta persona). */
async function pruneActivity(me: string) {
  try {
    const n = await cdb.activity.count();
    if (n <= ACTIVITY_PRUNE_AT) return;
    const old = await cdb.activity.orderBy('at').filter((a) => a.by === me).limit(n - ACTIVITY_KEEP).primaryKeys();
    if (old.length) await cdb.activity.bulkDelete(old);
  } catch (e) {
    console.warn('[pareja]', e);
  }
}

// ---------- Presencia ----------

const desired: { viewing: Presence['viewing']; typing: string | null } = { viewing: null, typing: null };
let lastWriteAt = 0;
let lastWrittenKey = '';
let writeTimer: ReturnType<typeof setTimeout> | undefined;
let typingTimer: ReturnType<typeof setTimeout> | undefined;
let forceNext = false;

function resetPresence() {
  clearTimeout(writeTimer);
  clearTimeout(typingTimer);
  writeTimer = undefined;
  desired.viewing = null;
  desired.typing = null;
  lastWrittenKey = '';
  forceNext = false;
}

/** Qué está mirando / escribiendo esta persona. Con throttle (≤ 1 escritura cada 1,5 s); «escribiendo» se apaga solo a los 3 s. */
export function setPresence(p: { viewing?: { id: string; name: string } | null; typing?: string | null }): void {
  if (p.viewing !== undefined) desired.viewing = p.viewing ? { id: p.viewing.id, name: p.viewing.name } : null;
  if (p.typing !== undefined) {
    desired.typing = p.typing;
    clearTimeout(typingTimer);
    if (p.typing) {
      typingTimer = setTimeout(() => {
        desired.typing = null;
        schedulePresence();
      }, TYPING_CLEAR);
    }
  }
  schedulePresence();
}

function schedulePresence(force = false) {
  if (force) forceNext = true;
  if (writeTimer) return; // ya hay una escritura pendiente: se agrupa
  writeTimer = setTimeout(() => {
    writeTimer = undefined;
    void writePresence();
  }, Math.max(0, lastWriteAt + PRESENCE_THROTTLE - Date.now()));
}

async function writePresence() {
  const force = forceNext;
  forceNext = false;
  try {
    const id = myIdCache ?? (await loadMyId());
    if (!id) return;
    const hidden = document.visibilityState !== 'visible';
    const viewing = hidden ? null : desired.viewing;
    const typing = hidden ? null : desired.typing;
    const key = JSON.stringify([viewing, typing, hidden]);
    if (!force && key === lastWrittenKey) return;
    lastWriteAt = Date.now();
    lastWrittenKey = key;
    // Al ocultar la app, at = 0: deja de contar como presente al momento
    await cdb.presence.put({ id, viewing, typing, at: hidden ? 0 : Date.now() });
  } catch (e) {
    console.warn('[pareja]', e);
  }
}

// ---------- Avisos de actividad de la pareja ----------

type PartnerCb = (a: Activity, who: Member) => void;
const partnerCbs = new Set<PartnerCb>();
let activityWired = false;

function wireActivity() {
  if (activityWired) return;
  activityWired = true;
  onRemoteActivity(async ({ rows, initial }) => {
    if (initial || partnerCbs.size === 0) return;
    const me = myIdCache ?? (await loadMyId());
    const linkedAt = (await getMeta<number>(CK.linkedAt)) ?? 0;
    const now = Date.now();
    const fresh = rows
      .filter((a) => a.by !== me && a.at > linkedAt && a.at > now - TOAST_MAX_AGE)
      .sort((a, b) => a.at - b.at)
      .slice(-3);
    for (const a of fresh) {
      const who = await cdb.members.get(a.by);
      if (who) partnerCbs.forEach((cb) => cb(a, who));
    }
  });
}

/** Actividad nueva de la pareja llegada por sync (no salta con la descarga inicial). */
export function onPartnerActivity(cb: PartnerCb): () => void {
  wireActivity();
  partnerCbs.add(cb);
  return () => { partnerCbs.delete(cb); };
}
