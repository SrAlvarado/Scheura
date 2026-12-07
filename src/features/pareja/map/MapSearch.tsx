// Búsqueda de países y ciudades. Dentro de un país busca en todas sus ciudades (con la provincia como subtítulo).
import { useEffect, useMemo, useRef, useState } from 'react';
import { flag, loadWorldCities, locate } from '../../../geo/geo';
import type { City, CountryDetail, CountryFeature, World } from '../../../geo/types';
import { norm } from './mapLogic';

interface Props {
  world: World;
  /** país al que se limita la búsqueda (null = todo el mundo) */
  a3: string | null;
  /** detalle del país (para buscar en todas sus ciudades y poner la provincia) */
  detail: CountryDetail | null | undefined;
  /** detalles ya cargados, para poner la provincia también en la búsqueda mundial */
  detailOf(a3: string): CountryDetail | null | undefined;
  onCountry(a3: string): void;
  onCity(c: City): void;
  onClose(): void;
}

const MAX = 12;

export default function MapSearch({ world, a3, detail, detailOf, onCountry, onCity, onClose }: Props) {
  const [q, setQ] = useState('');
  const [worldCities, setWorldCities] = useState<City[] | null>(null);
  const [failed, setFailed] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const provCache = useRef(new Map<string, string>());
  const cn = a3 ? world.byId.get(a3)?.properties.n ?? '' : '';
  const needWorld = !a3 || !detail || detail.cities.length === 0;

  useEffect(() => {
    const t = setTimeout(() => inputRef.current?.focus(), 50);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    if (!needWorld) return;
    let alive = true;
    loadWorldCities().then((c) => { if (alive) setWorldCities(c); }, () => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [needWorld]);

  const qq = norm(q.trim());
  const countries: CountryFeature[] = useMemo(
    () => (!a3 && qq ? world.countries.filter((f) => norm(f.properties.n).includes(qq)).slice(0, 6) : []),
    [a3, qq, world],
  );
  const cities: City[] = useMemo(() => {
    const pool = !needWorld && detail ? detail.cities : worldCities ?? [];
    const out: City[] = [];
    for (const c of pool) {
      if (out.length >= MAX) break;
      if (a3 && c.a3 !== a3) continue;
      if (qq && !norm(c.name).includes(qq)) continue;
      out.push(c);
    }
    return out;
  }, [needWorld, detail, worldCities, a3, qq]);

  const provOf = (c: City): string => {
    const hit = provCache.current.get(c.id);
    if (hit !== undefined) return hit;
    const d = c.a3 === detail?.a3 ? detail : detailOf(c.a3);
    if (!d) return '';
    const { p } = locate(d, c.lon, c.lat);
    const n = p ? d.provinces.find((f) => f.properties.id === p)?.properties.n ?? '' : '';
    provCache.current.set(c.id, n);
    return n;
  };

  const loading = needWorld && !worldCities && !failed;

  return (
    <div className="pm-search" role="dialog" aria-modal="true" aria-label={a3 ? `Buscar una ciudad de ${cn}` : 'Buscar país o ciudad'}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
      <div className="pm-search__bar">
        <input ref={inputRef} type="search" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" enterKeyHint="search"
          placeholder={a3 ? `Ciudad de ${cn}` : 'País o ciudad'} aria-label="Buscar" />
        <button type="button" onClick={onClose}>Cancelar</button>
      </div>
      <div className="pm-results">
        {countries.length > 0 && (
          <>
            <h4>Países</h4>
            {countries.map((f) => (
              <button type="button" key={f.properties.id} className="pm-res" onClick={() => onCountry(f.properties.id)}>
                <span className="fl" aria-hidden="true">{flag(f.properties.iso)}</span>
                <span>{f.properties.n}</span>
              </button>
            ))}
          </>
        )}
        {cities.length > 0 && (
          <>
            <h4>{qq ? 'Ciudades' : `Ciudades más grandes${cn ? ' de ' + cn : ''}`}</h4>
            {cities.map((c) => {
              const prov = provOf(c);
              const country = world.byId.get(c.a3)?.properties.n ?? '';
              return (
                <button type="button" key={c.id} className="pm-res" onClick={() => onCity(c)}>
                  <span className="fl" aria-hidden="true">📍</span>
                  <span>{c.name}<small>{[prov, country].filter(Boolean).join(' · ')}</small></span>
                </button>
              );
            })}
          </>
        )}
        {loading && <p className="pm-foot" role="status">Cargando ciudades…</p>}
        {!loading && !countries.length && !cities.length && (
          <p className="pm-foot">
            {failed && !q ? 'No se pudieron cargar las ciudades. Revisa la conexión.' : `No encontramos «${q}». Prueba con otro nombre o pon un pin a mano con el botón del mapa.`}
          </p>
        )}
      </div>
    </div>
  );
}
