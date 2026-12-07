// Base local de «Pareja» (Dexie 'scheura-pareja'), separada de la personal.
// Mismo patrón que src/db/db.ts: toda escritura local pone updatedAt y los borrados dejan lápida;
// las escrituras que vienen del servidor van dentro de `applyRemote()` y no se marcan (si no, rebotarían).
import Dexie, { type EntityTable, type Transaction } from 'dexie';
import type { Activity, Member, Place, PlaceTodo, Presence } from './types';

export interface CoupleTombstone {
  /** `${table}:${id}` */
  key: string;
  table: string;
  id: string;
  deletedAt: number;
}

export interface CoupleMeta {
  key: string;
  value: unknown;
}

export const cdb = new Dexie('scheura-pareja') as Dexie & {
  members: EntityTable<Member, 'id'>;
  places: EntityTable<Place, 'id'>;
  todos: EntityTable<PlaceTodo, 'id'>;
  activity: EntityTable<Activity, 'id'>;
  presence: EntityTable<Presence, 'id'>;
  tombstones: EntityTable<CoupleTombstone, 'key'>;
  meta: EntityTable<CoupleMeta, 'key'>;
};

cdb.version(1).stores({
  members: 'id, updatedAt',
  places: 'id, updatedAt',
  todos: 'id, placeId, updatedAt',
  activity: 'id, at, updatedAt',
  presence: 'id, updatedAt',
  tombstones: 'key, deletedAt',
  meta: 'key',
});

export const COUPLE_TABLES = ['members', 'places', 'todos', 'activity', 'presence'] as const;
export type CoupleTable = (typeof COUPLE_TABLES)[number];
export const ALL_COUPLE_TABLES = [...COUPLE_TABLES, 'tombstones', 'meta'];

// ---------- Aviso de cambios locales (lo escucha el motor) ----------

const localListeners = new Set<() => void>();
export const onCoupleLocalChange = (fn: () => void) => {
  localListeners.add(fn);
  return () => { localListeners.delete(fn); };
};
const emitLocal = () => localListeners.forEach((fn) => fn());

// ---------- Seguimiento de cambios ----------

const REMOTE = Symbol('remote');
type Tx = Transaction & { [REMOTE]?: boolean; parent?: Tx };
const isRemote = (tx?: Tx): boolean => !!tx && (!!tx[REMOTE] || isRemote(tx.parent));

/** Ejecuta escrituras procedentes del servidor (o limpiezas) sin marcarlas como cambios locales. */
export function applyRemote<T>(tables: string[], fn: () => Promise<T>): Promise<T> {
  return cdb.transaction('rw', tables, async (tx) => {
    (tx as Tx)[REMOTE] = true;
    return fn();
  });
}

let pendingTombstones: CoupleTombstone[] = [];
let flushTimer: ReturnType<typeof setTimeout> | undefined;
let flushing: Promise<void> = Promise.resolve();

function doFlush(): Promise<void> {
  clearTimeout(flushTimer);
  flushTimer = undefined;
  const batch = pendingTombstones;
  pendingTombstones = [];
  if (batch.length === 0) return flushing;
  flushing = flushing
    .then(() => cdb.tombstones.bulkPut(batch))
    .then(emitLocal)
    .catch(() => undefined);
  return flushing;
}

function queueTombstone(t: CoupleTombstone) {
  pendingTombstones.push(t);
  clearTimeout(flushTimer);
  flushTimer = setTimeout(() => void doFlush(), 0);
}

/** Escribe ya las lápidas pendientes (antes de sincronizar o de vaciar la base). */
export const flushTombstones = (): Promise<void> => doFlush();

/** Descarta las lápidas pendientes sin escribirlas (al vaciar la base). */
export function dropPendingTombstones() {
  clearTimeout(flushTimer);
  flushTimer = undefined;
  pendingTombstones = [];
}

for (const name of COUPLE_TABLES) {
  const table = cdb.table(name);
  table.hook('creating', function (_pk, obj: { updatedAt?: number }, tx) {
    if (isRemote(tx as Tx)) return;
    obj.updatedAt = Date.now();
    this.onsuccess = () => emitLocal();
  });
  table.hook('updating', function (mods, _pk, _obj, tx) {
    if (isRemote(tx as Tx) || 'updatedAt' in (mods as object)) return undefined;
    this.onsuccess = () => emitLocal();
    return { updatedAt: Date.now() };
  });
  table.hook('deleting', function (pk, _obj, tx) {
    if (isRemote(tx as Tx)) return;
    const id = String(pk);
    queueTombstone({ key: `${name}:${id}`, table: name, id, deletedAt: Date.now() });
  });
}

// ---------- Meta ----------

export async function getMeta<T>(key: string): Promise<T | undefined> {
  return (await cdb.meta.get(key))?.value as T | undefined;
}
export const setMeta = (key: string, value: unknown) => cdb.meta.put({ key, value });

/** Vacía toda la base de «Pareja» de este dispositivo (sin dejar lápidas). */
export async function clearCoupleDb(): Promise<void> {
  dropPendingTombstones();
  await flushing;
  await applyRemote(ALL_COUPLE_TABLES, async () => {
    for (const name of ALL_COUPLE_TABLES) await cdb.table(name).clear();
  });
}
