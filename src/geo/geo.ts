// Datos geográficos de «Pareja» (mapa): carga de public/geo/ y utilidades espaciales. Contrato en src/geo/types.ts.
import { geoArea, geoBounds, geoContains, type GeoPath, type GeoPermissibleObjects } from 'd3-geo';
import { feature as topoFeature, merge as topoMerge } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import type { Feature, MultiPolygon, Polygon } from 'geojson';
import type {
  AdmFeature,
  AdmProps,
  City,
  CountryDetail,
  CountryFeature,
  CountryProps,
  RegionFeature,
  World,
} from './types';

const BASE = import.meta.env.BASE_URL + 'geo/';

async function getJson<T>(path: string): Promise<T> {
  const r = await fetch(BASE + path);
  if (!r.ok) throw new Error(`geo: ${r.status} ${path}`);
  return (await r.json()) as T;
}

/** Cachea la promesa; si falla, la olvida para poder reintentar. */
function cached<T>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
  let p = cache.get(key);
  if (!p) {
    p = load();
    cache.set(key, p);
    p.catch(() => {
      if (cache.get(key) === p) cache.delete(key);
    });
  }
  return p;
}

// ---------------------------------------------------------------------------------------------
//  Nombres
// ---------------------------------------------------------------------------------------------

/** Exónimos en español de ciudades conocidas (GeoNames trae el nombre en inglés o local). */
const ES: Record<string, string> = {
  Rome: 'Roma', Lisbon: 'Lisboa', Florence: 'Florencia', London: 'Londres', Seville: 'Sevilla', Naples: 'Nápoles',
  Venice: 'Venecia', Milan: 'Milán', Moscow: 'Moscú', Kyoto: 'Kioto', Tokyo: 'Tokio', Marrakesh: 'Marrakech',
  Athens: 'Atenas', Prague: 'Praga', Vienna: 'Viena', Munich: 'Múnich', Brussels: 'Bruselas', Geneva: 'Ginebra',
  'New York': 'Nueva York', 'New York City': 'Nueva York', Copenhagen: 'Copenhague', Stockholm: 'Estocolmo',
  Warsaw: 'Varsovia', Cairo: 'El Cairo', Beijing: 'Pekín', Edinburgh: 'Edimburgo', Strasbourg: 'Estrasburgo',
  Marseille: 'Marsella', Porto: 'Oporto', Istanbul: 'Estambul', 'Mexico City': 'Ciudad de México', Havana: 'La Habana',
  Berlin: 'Berlín', Dublin: 'Dublín', 'Reykjavík': 'Reikiavik', Reykjavik: 'Reikiavik',
  'Saint Petersburg': 'San Petersburgo', Bangkok: 'Bangkok', Seoul: 'Seúl', 'Cape Town': 'Ciudad del Cabo',
  Budapest: 'Budapest', Bucharest: 'Bucarest', Krakow: 'Cracovia', 'Kraków': 'Cracovia', Bruges: 'Brujas',
  Antwerp: 'Amberes', Zurich: 'Zúrich', 'Zürich': 'Zúrich', Turin: 'Turín', Genoa: 'Génova', Nice: 'Niza',
  Osaka: 'Osaka', Hanoi: 'Hanói', Jerusalem: 'Jerusalén', Lyon: 'Lyon', Bern: 'Berna', Oslo: 'Oslo',
  Helsinki: 'Helsinki', 'Rio de Janeiro': 'Río de Janeiro', 'Sao Paulo': 'São Paulo', Philadelphia: 'Filadelfia',
  'New Orleans': 'Nueva Orleans', Montreal: 'Montreal', Sydney: 'Sídney', Marrakech: 'Marrakech',
  'Donostia / San Sebastián': 'Donostia-San Sebastián', 'Estella-Lizarra': 'Estella-Lizarra', 'Iruña': 'Pamplona',
};

/** Nombre en español para las ciudades conocidas (Rome → Roma…); si no, el original. */
export function cityName(name: string): string {
  return ES[name] ?? name;
}

const REGION_WORD: Record<string, [string, string]> = {
  ESP: ['Comunidad', 'sus comunidades'],
  FRA: ['Región', 'sus regiones'],
  ITA: ['Región', 'sus regiones'],
  BEL: ['Región', 'sus regiones'],
};
export function regionWord(a3: string): string {
  return REGION_WORD[a3]?.[0] ?? 'Región';
}
export function regionWordPlural(a3: string): string {
  return REGION_WORD[a3]?.[1] ?? 'sus regiones';
}

const ADM_TYPE_ES: Record<string, string> = {
  Province: 'Provincia', State: 'Estado', Region: 'Región', Department: 'Departamento', County: 'Condado',
  Prefecture: 'Prefectura', 'Autonomous Community': 'Provincia', 'Autonomous City': 'Ciudad autónoma',
  District: 'Distrito', Municipality: 'Municipio', Metropolis: 'Metrópoli', Territory: 'Territorio', Canton: 'Cantón',
  Governorate: 'Gobernación', 'Metropolitan department': 'Departamento', 'Overseas department': 'Departamento de ultramar',
};
/** Tipo de provincia en español ('Province' → 'Provincia'…). Natural Earth a veces trae 'A|B': se usa el primero. */
export function admTypeEs(t: string): string {
  return ADM_TYPE_ES[t] ?? ADM_TYPE_ES[t.split('|')[0]?.trim() ?? ''] ?? 'Provincia';
}

/** Emoji de bandera a partir del ISO alfa-2 ('🌍' si no hay). */
export function flag(iso: string): string {
  if (!iso || !/^[A-Za-z]{2}$/.test(iso)) return '🌍';
  return String.fromCodePoint(...[...iso.toUpperCase()].map((ch) => 127397 + ch.charCodeAt(0)));
}

// ---------------------------------------------------------------------------------------------
//  Carga
// ---------------------------------------------------------------------------------------------

type CountriesTopo = Topology<{ countries: GeometryCollection<CountryProps> }>;
type AdmTopo = Topology<{ adm: GeometryCollection<AdmProps> }>;
type CityRow = [number, string, number, number, number];
type WorldCityRow = [number, string, string, number, number, number];

const worldCache = new Map<string, Promise<World>>();
const countryCache = new Map<string, Promise<CountryDetail | null>>();
const worldCitiesCache = new Map<string, Promise<City[]>>();

export function loadWorld(): Promise<World> {
  return cached(worldCache, 'world', async () => {
    const topo = await getJson<CountriesTopo>('countries.json');
    const countries = topoFeature(topo, topo.objects.countries).features as CountryFeature[];
    const byId = new Map<string, CountryFeature>();
    for (const f of countries) byId.set(f.properties.id, f);
    return { countries, byId };
  });
}

export function loadCountry(a3: string): Promise<CountryDetail | null> {
  return cached(countryCache, a3, async () => {
    const world = await loadWorld();
    const np = world.byId.get(a3)?.properties.np ?? 0;
    if (np === 0) return null;
    const [topo, rows] = await Promise.all([
      getJson<AdmTopo>(`adm/${a3}.json`),
      getJson<CityRow[]>(`cities/${a3}.json`).catch(() => [] as CityRow[]),
    ]);
    const obj = topo.objects.adm;
    const provinces = topoFeature(topo, obj).features as AdmFeature[];

    const groups = new Map<string, typeof obj.geometries>();
    for (const g of obj.geometries) {
      const r = (g.properties as AdmProps | undefined)?.r;
      if (!r) continue;
      const list = groups.get(r);
      if (list) list.push(g);
      else groups.set(r, [g]);
    }
    const regions: RegionFeature[] = [...groups.entries()]
      .map(([name, gs]): RegionFeature => ({
        type: 'Feature',
        properties: { id: `r:${a3}:${name}`, a: a3, n: name },
        // merge acepta Polygon/MultiPolygon de la topología; las provincias solo son de esos tipos
        geometry: topoMerge(topo, gs as Parameters<typeof topoMerge>[1]),
      }))
      .sort((x, y) => x.properties.n.localeCompare(y.properties.n, 'es'));

    const cities: City[] = rows.map(([gid, name, lon, lat, pop]) => ({
      id: `ci:${gid}`,
      name: cityName(name),
      a3,
      lon,
      lat,
      pop,
    }));
    return { a3, provinces, regions, cities };
  });
}

/** Ciudades ≥ 100.000 habitantes de todo el mundo, de más a menos habitantes. */
export function loadWorldCities(): Promise<City[]> {
  return cached(worldCitiesCache, 'world', async () => {
    const rows = await getJson<WorldCityRow[]>('cities-world.json');
    return rows.map(([gid, name, a3, lon, lat, pop]) => ({ id: `ci:${gid}`, name: cityName(name), a3, lon, lat, pop }));
  });
}

// ---------------------------------------------------------------------------------------------
//  Consultas espaciales
// ---------------------------------------------------------------------------------------------

type AreaFeature = Feature<Polygon | MultiPolygon, unknown>;

/** Caja [[oeste, sur], [este, norte]] de cada feature (este < oeste si cruza el antimeridiano). */
const boundsCache = new WeakMap<object, [[number, number], [number, number]]>();
function inBounds(f: AreaFeature, lon: number, lat: number): boolean {
  let b = boundsCache.get(f);
  if (!b) {
    b = geoBounds(f as GeoPermissibleObjects);
    boundsCache.set(f, b);
  }
  const [[w, s], [e, n]] = b;
  if (lat < s - 1e-6 || lat > n + 1e-6) return false;
  return w <= e ? lon >= w - 1e-6 && lon <= e + 1e-6 : lon >= w - 1e-6 || lon <= e + 1e-6;
}
function contains(f: AreaFeature, lon: number, lat: number): boolean {
  return inBounds(f, lon, lat) && geoContains(f as GeoPermissibleObjects, [lon, lat]);
}

const citiesInCache = new WeakMap<CountryDetail, Map<string, City[]>>();

/**
 * Ciudades dentro del polígono (null = todo el país), de más a menos habitantes; como mucho `max` (80 por defecto).
 * Cacheado por país + id del polígono + max.
 */
export function citiesIn(detail: CountryDetail, feature: AdmFeature | RegionFeature | null, max = 80): City[] {
  if (!feature) return detail.cities.slice(0, max);
  let cache = citiesInCache.get(detail);
  if (!cache) {
    cache = new Map();
    citiesInCache.set(detail, cache);
  }
  const key = feature.properties.id + '|' + max;
  const hit = cache.get(key);
  if (hit) return hit;
  const out: City[] = [];
  for (const c of detail.cities) {
    if (out.length >= max) break;
    if (contains(feature, c.lon, c.lat)) out.push(c);
  }
  cache.set(key, out);
  return out;
}

/** Provincia (adm1_code) y comunidad/región (nombre, si el país se agrupa) que contienen el punto. */
export function locate(detail: CountryDetail, lon: number, lat: number): { p?: string; r?: string } {
  const prov = detail.provinces.find((f) => contains(f, lon, lat));
  if (!prov) return {};
  return prov.properties.r ? { p: prov.properties.id, r: prov.properties.r } : { p: prov.properties.id };
}

/** País (ADM0_A3) que contiene el punto. */
export function countryAt(world: World, lon: number, lat: number): string | undefined {
  return world.countries.find((f) => contains(f, lon, lat))?.properties.id;
}

/** Límites proyectados de la parte principal (ignora territorios lejanos pequeños: Guayana para Francia, etc.). */
export function boundsMain(f: Feature, path: GeoPath): [[number, number], [number, number]] {
  if (f.geometry?.type !== 'MultiPolygon') return path.bounds(f as GeoPermissibleObjects);
  const polys = f.geometry.coordinates.map((coordinates) => {
    const g: Polygon = { type: 'Polygon', coordinates };
    return { g, a: geoArea(g) };
  });
  const max = Math.max(...polys.map((p) => p.a));
  const keep: MultiPolygon = {
    type: 'MultiPolygon',
    coordinates: polys.filter((p) => p.a >= max * 0.25).map((p) => p.g.coordinates),
  };
  return path.bounds(keep);
}
