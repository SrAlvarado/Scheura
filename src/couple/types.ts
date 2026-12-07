// Contrato de datos de «Pareja»: un espacio compartido por dos personas, sincronizado y cifrado de extremo a extremo
// (mismo servidor y mismo protocolo que la sincronización personal, pero con su propio código/espacio y su propia base local).
// Base local: Dexie 'scheura-pareja'. Tablas sincronizadas: members, places, todos, activity, presence.

export type PlaceKind = 'country' | 'region' | 'province' | 'city' | 'pin';
export type PlaceStatus = 'visited' | 'wish';

/**
 * Un sitio con algo guardado (estado, nota o cosas que hacer).
 * ids: 'c:ESP' (país) · 'r:ESP:Navarra' (comunidad/región) · 'p:<adm1_code>' (provincia) · 'ci:<geonameid>' (ciudad) · 'pin:<uid>' (pin libre)
 */
export interface Place {
  id: string;
  kind: PlaceKind;
  name: string;
  /** país (ADM0_A3) */
  a3?: string;
  /** comunidad/región (nombre) si se conoce */
  r?: string;
  /** provincia (adm1_code) para ciudades y pines */
  p?: string;
  /** ciudades y pines */
  lon?: number;
  lat?: number;
  status?: PlaceStatus | null;
  /** 'yyyy-MM' — cuándo fuisteis */
  visitedOn?: string;
  note?: string;
  /** memberId de quien hizo el último cambio */
  by: string;
  createdAt: number;
  updatedAt?: number;
}

/** Cosa que hacer en un sitio (fila propia para que dos personas puedan añadir a la vez sin pisarse). */
export interface PlaceTodo {
  id: string;
  placeId: string;
  text: string;
  done: boolean;
  /** quien la añadió */
  by: string;
  /** quien la marcó como hecha */
  doneBy?: string;
  createdAt: number;
  updatedAt?: number;
}

export interface Member {
  /** memberId (aleatorio, se genera al crear/unirse) */
  id: string;
  name: string;
  joinedAt: number;
  updatedAt?: number;
}

/** Entrada del historial «Actividad reciente». `text` va sin el nombre: «marcó Italia como «Queremos ir»». */
export interface Activity {
  id: string;
  by: string;
  text: string;
  placeId?: string;
  at: number;
  updatedAt?: number;
}

/** Qué está mirando / escribiendo cada persona (una fila por miembro, id = memberId). */
export interface Presence {
  id: string;
  viewing?: { id: string; name: string } | null;
  /** placeId cuyas notas está escribiendo */
  typing?: string | null;
  at: number;
  updatedAt?: number;
}

export interface CoupleState {
  status: 'loading' | 'none' | 'linked';
  me?: Member;
  partner?: Member;
  /** código del espacio (XXXXX-XXXXX-XXXXX-XXXXX) para invitar / otros dispositivos */
  code?: string;
  syncing: boolean;
  lastError: string | null;
  lastSyncAt: number | null;
}
