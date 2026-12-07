// Contrato de los datos geográficos de «Pareja» (mapa). Los implementa src/geo/geo.ts; los usa la pantalla del mapa.
// Ficheros estáticos en public/geo/ (Natural Earth, dominio público; ciudades de GeoNames, CC BY 4.0):
//   geo/countries.json        TopoJSON, objeto `countries`, props CountryProps (≈250 KB)
//   geo/adm/<A3>.json         TopoJSON por país, objeto `adm`, props AdmProps (provincias/estados, más detalle)
//   geo/cities/<A3>.json      [[geonameid, nombre, lon, lat, habitantes], …] ordenadas por habitantes (desc)
//   geo/cities-world.json     [[geonameid, nombre, a3, lon, lat, habitantes], …] ciudades ≥ 100.000 hab. (búsqueda mundial)
import type { Feature, Geometry, MultiPolygon, Polygon } from 'geojson';

export interface CountryProps {
  /** ADM0_A3 de Natural Earth, p. ej. 'ESP' */
  id: string;
  /** Nombre en español */
  n: string;
  /** ISO 3166-1 alfa-2 ('' si no tiene) — para la bandera */
  iso: string;
  /** Punto para la etiqueta (lon, lat) */
  lx: number;
  ly: number;
  /** labelrank de Natural Earth: menor = más importante (se ve antes al alejar) */
  lr: number;
  /** nº de provincias/estados en geo/adm/<A3>.json (0 = no hay fichero; no se puede «entrar») */
  np: number;
  /** nº de comunidades/regiones agrupadas (0 = sin agrupación) */
  nr: number;
}
export type CountryFeature = Feature<Polygon | MultiPolygon, CountryProps>;

export interface AdmProps {
  /** adm1_code de Natural Earth, p. ej. 'ESP-5807' */
  id: string;
  /** país (ADM0_A3) */
  a: string;
  /** nombre en español si existe */
  n: string;
  /** tipo en inglés ('Province', 'State', …) — usar admTypeEs() para mostrarlo */
  t: string;
  /** comunidad/región a la que pertenece (solo ESP, FRA, ITA, BEL), ya en español */
  r?: string;
}
export type AdmFeature = Feature<Polygon | MultiPolygon, AdmProps>;

export interface RegionProps {
  /** id de lugar: 'r:ESP:Navarra' */
  id: string;
  a: string;
  n: string;
}
/** Comunidad/región = unión de sus provincias (topojson.merge). */
export type RegionFeature = Feature<Polygon | MultiPolygon, RegionProps>;

export interface City {
  /** id de lugar estable: 'ci:<geonameid>' (el mismo en el fichero mundial y en el del país) */
  id: string;
  name: string;
  a3: string;
  lon: number;
  lat: number;
  pop: number;
}

export interface World {
  countries: CountryFeature[];
  byId: Map<string, CountryFeature>;
}

export interface CountryDetail {
  a3: string;
  provinces: AdmFeature[];
  /** vacío si el país no se agrupa en comunidades/regiones */
  regions: RegionFeature[];
  /** todas las ciudades del país (≥ 5.000 hab.), de más a menos habitantes */
  cities: City[];
}

export type AnyFeature = Feature<Geometry, unknown>;
