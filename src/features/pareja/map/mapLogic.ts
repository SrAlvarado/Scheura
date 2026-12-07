// Utilidades puras del mapa de «Pareja»: estados derivados, hijos de un sitio, ids y textos.
import type { Place, PlaceKind, PlaceStatus } from '../../../couple/types';
import type { AdmFeature, City, CountryDetail, CountryFeature, RegionFeature, World } from '../../../geo/types';

export type Level = 'world' | 'country' | 'region';
export type Filter = 'all' | 'visited' | 'wish';

/** Lo mínimo para mostrar / guardar un sitio (coincide con PlaceBase de couple/repo). */
export interface PlaceRef {
  id: string;
  kind: PlaceKind;
  name: string;
  a3?: string;
  r?: string;
  p?: string;
  lon?: number;
  lat?: number;
}

export const countryId = (a3: string) => 'c:' + a3;
export const regionId = (a3: string, r: string) => `r:${a3}:${r}`;
export const provinceId = (adm: string) => 'p:' + adm;

/**
 * Estado de cada sitio, incluido el que «sube» desde los sitios de dentro: una ciudad visitada pinta su provincia,
 * su comunidad y su país. «Hemos estado» gana a «Queremos ir».
 */
export function computeStatus(places: readonly Place[]): Map<string, PlaceStatus> {
  const st = new Map<string, PlaceStatus>();
  const bump = (id: string, s: PlaceStatus) => {
    const cur = st.get(id);
    if (cur === 'visited') return;
    if (s === 'visited' || !cur) st.set(id, s);
  };
  for (const r of places) {
    if (!r.status) continue;
    bump(r.id, r.status);
    if (r.a3 && r.kind !== 'country') bump(countryId(r.a3), r.status);
    if (r.r && r.kind !== 'region' && r.a3) bump(regionId(r.a3, r.r), r.status);
    if (r.p && (r.kind === 'city' || r.kind === 'pin')) bump(provinceId(r.p), r.status);
  }
  return st;
}

/** Sitios marcados dentro de un país, comunidad o provincia (visitados primero, luego por nombre). */
export function childrenOf(places: readonly Place[], id: string): Place[] {
  const kind = id.split(':')[0];
  return places
    .filter((r) => {
      if (!r.status || r.id === id) return false;
      if (kind === 'c') return r.a3 === id.slice(2);
      if (kind === 'r') {
        const a = id.split(':')[1];
        return r.a3 === a && !!r.r && regionId(a, r.r) === id && r.kind !== 'region';
      }
      if (kind === 'p') return !!r.p && provinceId(r.p) === id && (r.kind === 'city' || r.kind === 'pin');
      return false;
    })
    .sort((a, b) => (a.status === b.status ? a.name.localeCompare(b.name, 'es') : a.status === 'visited' ? -1 : 1));
}

/** Polígono de un sitio (país, comunidad o provincia). Las comunidades y provincias necesitan el detalle del país. */
export function featureOf(
  id: string,
  world: World | null,
  detail: CountryDetail | null | undefined,
): CountryFeature | RegionFeature | AdmFeature | null {
  if (id.startsWith('c:')) return world?.byId.get(id.slice(2)) ?? null;
  if (!detail) return null;
  if (id.startsWith('r:')) return detail.regions.find((f) => f.properties.id === id) ?? null;
  if (id.startsWith('p:')) {
    const adm = id.slice(2);
    return detail.provinces.find((f) => f.properties.id === adm) ?? null;
  }
  return null;
}

/** País (ADM0_A3) al que pertenece un id, si se puede saber solo con el id. */
export function a3OfId(id: string): string | undefined {
  if (id.startsWith('c:')) return id.slice(2);
  if (id.startsWith('r:')) return id.split(':')[1];
  if (id.startsWith('p:')) return id.slice(2).split('-')[0] || undefined;
  return undefined;
}

export function cityRef(c: City, name: string): PlaceRef {
  return { id: c.id, kind: 'city', name, a3: c.a3, lon: c.lon, lat: c.lat };
}

/** Quita acentos y pasa a minúsculas para buscar. */
export const norm = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export const uid = () => Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);

export function ago(t: number, now = Date.now()): string {
  const s = Math.round((now - t) / 1000);
  if (s < 45) return 'ahora mismo';
  const m = Math.round(s / 60);
  if (m < 60) return `hace ${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `hace ${h} h`;
  const d = Math.round(h / 24);
  return d === 1 ? 'ayer' : `hace ${d} días`;
}

export const statusLabel = (s: PlaceStatus) => (s === 'visited' ? '«Hemos estado»' : '«Queremos ir»');

export const reducedMotion = () =>
  typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
