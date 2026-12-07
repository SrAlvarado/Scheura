// «Nuestro mapa» (Pareja): mapa compartido mundo → país → comunidad, con estados, pines, búsqueda, hoja del sitio,
// presencia y avisos de la pareja. Ruta: /pareja/mapa (?lugar=<placeId> abre enfocado en un sitio).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Icon } from '../../../components/Icon';
import {
  admTypeEs, citiesIn, countryAt, flag, loadCountry, loadWorld, locate, regionWord, regionWordPlural,
} from '../../../geo/geo';
import type { AdmFeature, City, CountryDetail, RegionFeature, World } from '../../../geo/types';
import {
  addTodo, deleteTodo, myMemberId, onPartnerActivity, removePlace, savePlace, setPresence, toggleTodo,
  useCoupleLive, useMembers, usePartnerPresence, usePlaces, useTodos, type PlaceBase,
} from '../../../couple/repo';
import type { Activity, Member, Place, PlaceStatus } from '../../../couple/types';
import { MapEngine, type EngineCallbacks, type Insets } from './mapEngine';
import {
  a3OfId, childrenOf, cityRef, computeStatus, countryId, featureOf, regionId, statusLabel, uid,
  type Filter, type Level, type PlaceRef,
} from './mapLogic';
import PlaceSheet, { Avatar, type SheetModel } from './PlaceSheet';
import MapSearch from './MapSearch';
import './mapa.css';

interface LevelState { level: Level; country: string | null; region: string | null }
const WORLD: LevelState = { level: 'world', country: null, region: null };
const EMPTY_PLACES: Place[] = [];

function useDesktop() {
  const q = '(min-width: 900px)';
  const [d, setD] = useState(() => typeof window !== 'undefined' && window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setD(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return d;
}

/** Alto de la cabecera de escritorio (.dheader) para que el mapa ocupe el resto. */
function useHeaderHeight(active: boolean) {
  const [h, setH] = useState(0);
  useLayoutEffect(() => {
    if (!active) { setH(0); return; }
    const el = document.querySelector<HTMLElement>('.dheader');
    if (!el) { setH(0); return; }
    const measure = () => setH(el.getBoundingClientRect().height);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [active]);
  return h;
}

const toBase = (r: PlaceRef): PlaceBase => {
  const b: PlaceBase = { id: r.id, kind: r.kind, name: r.name };
  if (r.a3) b.a3 = r.a3;
  if (r.r) b.r = r.r;
  if (r.p) b.p = r.p;
  if (r.lon != null) b.lon = r.lon;
  if (r.lat != null) b.lat = r.lat;
  return b;
};

export default function MapaPareja() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const desktop = useDesktop();
  const headerH = useHeaderHeight(desktop);
  useCoupleLive();

  const placesQ = usePlaces();
  const places = placesQ ?? EMPTY_PLACES;
  const todos = useTodos();
  const members = useMembers();
  const presence = usePartnerPresence();
  const meId = myMemberId();
  const me = members?.find((m) => m.id === meId);
  const partner = members?.find((m) => m.id !== meId);
  const memberOf = useCallback((id: string): Member | undefined => members?.find((m) => m.id === id), [members]);

  // ---------- Datos geográficos ----------
  const [world, setWorld] = useState<World | null>(null);
  const [worldError, setWorldError] = useState(false);
  const details = useRef(new Map<string, CountryDetail | null>());
  const [, setDetailVer] = useState(0);
  const cityIndex = useRef(new Map<string, City>());

  useEffect(() => {
    let alive = true;
    loadWorld().then((w) => alive && setWorld(w), () => alive && setWorldError(true));
    return () => { alive = false; };
  }, []);

  const getDetail = useCallback(async (a3: string): Promise<CountryDetail | null> => {
    if (details.current.has(a3)) return details.current.get(a3) ?? null;
    let d: CountryDetail | null = null;
    try { d = await loadCountry(a3); } catch { return null; } // error de red: se reintentará
    details.current.set(a3, d);
    if (d) for (const c of d.cities.slice(0, 200)) cityIndex.current.set(c.id, c);
    setDetailVer((v) => v + 1);
    return d;
  }, []);

  // ---------- Estado de la pantalla ----------
  const [lv, setLv] = useState<LevelState>(WORLD);
  const [filter, setFilter] = useState<Filter>('all');
  const [sel, setSel] = useState<string | null>(null);
  const [temp, setTemp] = useState<PlaceRef | null>(null);
  const [tall, setTall] = useState(false);
  const [pinMode, setPinMode] = useState(false);
  const [newPin, setNewPin] = useState<string | null>(null);
  const [search, setSearch] = useState<{ a3: string | null } | null>(null);
  const [loadingCountry, setLoadingCountry] = useState<string | null>(null);
  const [toast, setToast] = useState<{ a: Activity; who: Member } | null>(null);

  const placesById = useMemo(() => new Map(places.map((p) => [p.id, p])), [places]);
  const status = useMemo(() => computeStatus(places), [places]);
  const withTodos = useMemo(() => new Set((todos ?? []).map((t) => t.placeId)), [todos]);
  const curDetail = lv.country ? details.current.get(lv.country) ?? null : null;

  // ---------- Refs del DOM y motor ----------
  const rootRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const topRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<MapEngine | null>(null);
  const cbRef = useRef<EngineCallbacks>({ onSelect: () => {}, onEnterRegion: () => {}, onDropPin: () => {} });
  const [engineReady, setEngineReady] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  /** Zona del mapa que queda a la vista (sin barra superior ni hoja). */
  const insets = useCallback((sheetOpen: boolean): Insets => {
    const root = rootRef.current;
    const H = root?.clientHeight ?? 792;
    const top = topRef.current && root
      ? topRef.current.getBoundingClientRect().bottom - root.getBoundingClientRect().top + 56
      : 156;
    if (desktop) return { top, left: 16, right: sheetOpen ? 380 + 32 : 16, bottom: 24 };
    return { top, left: 0, right: 0, bottom: sheetOpen ? H * 0.54 : Math.max(H * 0.05, 64) };
  }, [desktop]);

  const chromeTop = () => {
    const root = rootRef.current;
    if (!root || !topRef.current) return 100;
    return topRef.current.getBoundingClientRect().bottom - root.getBoundingClientRect().top;
  };

  // Crear el motor cuando hay mundo y contenedor; redimensionar con el contenedor
  useEffect(() => {
    if (!world || !svgRef.current || !rootRef.current) return;
    const eng = new MapEngine(svgRef.current, world, () => cbRef.current, {
      level: 'world', country: null, region: null, detail: null, filter: 'all', sel: null,
      places: [], status: new Map(), withTodos: new Set(), temp: null, pinMode: false,
    });
    engineRef.current = eng;
    const root = rootRef.current;
    eng.resize(root.clientWidth, root.clientHeight, chromeTop());
    const ro = new ResizeObserver(() => eng.resize(root.clientWidth, root.clientHeight, chromeTop()));
    ro.observe(root);
    setEngineReady(true);
    return () => { ro.disconnect(); eng.destroy(); engineRef.current = null; setEngineReady(false); };
  }, [world]);

  // Pasar el estado al motor
  useEffect(() => {
    engineRef.current?.setState({
      level: lv.level, country: lv.country, region: lv.region, detail: curDetail,
      filter, sel, places, status, withTodos, temp, pinMode,
    });
  }, [engineReady, lv, curDetail, filter, sel, places, status, withTodos, temp, pinMode]);

  // Al salir: ya no estoy mirando nada
  useEffect(() => () => setPresence({ viewing: null, typing: null }), []);

  // ---------- Registros ----------
  const baseOf = (id: string): PlaceRef | null => {
    if (temp?.id === id) return temp;
    const [kind] = id.split(':');
    if (kind === 'c') {
      const f = world?.byId.get(id.slice(2));
      return f ? { id, kind: 'country', a3: f.properties.id, name: f.properties.n } : null;
    }
    if (kind === 'r') {
      const [, a3, ...rest] = id.split(':');
      const r = rest.join(':');
      return { id, kind: 'region', a3, r, name: r };
    }
    if (kind === 'p') {
      const adm = id.slice(2);
      for (const d of details.current.values()) {
        const f = d?.provinces.find((x) => x.properties.id === adm);
        if (f) return { id, kind: 'province', a3: f.properties.a, r: f.properties.r, p: f.properties.id, name: f.properties.n };
      }
      return null;
    }
    if (kind === 'ci') {
      const c = cityIndex.current.get(id);
      return c ? withLocate(cityRef(c, c.name)) : null;
    }
    return null;
  };
  const recOf = (id: string): PlaceRef | null => placesById.get(id) ?? baseOf(id);

  /** Completa provincia y comunidad de una ciudad o pin si el detalle del país ya está cargado. */
  function withLocate(r: PlaceRef): PlaceRef {
    if (!r.a3 || r.lon == null || r.lat == null || r.p) return r;
    const d = details.current.get(r.a3);
    if (!d) return r;
    const { p, r: reg } = locate(d, r.lon, r.lat);
    return { ...r, ...(p ? { p } : {}), ...(reg ? { r: reg } : {}) };
  }

  const featureFor = (id: string, rec?: PlaceRef | null) => {
    const a3 = rec?.a3 ?? a3OfId(id);
    return featureOf(id, world, a3 ? details.current.get(a3) : null);
  };

  // Cargar el detalle del país del sitio seleccionado (ciudades principales, «Entrar», provincia de la ciudad)
  const selA3 = sel ? recOf(sel)?.a3 ?? a3OfId(sel) : undefined;
  useEffect(() => {
    if (!selA3 || !world) return;
    if ((world.byId.get(selA3)?.properties.np ?? 0) > 0) void getDetail(selA3);
  }, [selA3, world, getDetail]);

  // Pines y ciudades sin guardar: completar provincia/comunidad cuando llega el detalle
  useEffect(() => {
    if (!temp || temp.p || !temp.a3 || temp.lon == null) return;
    if (!details.current.has(temp.a3)) {
      if ((world?.byId.get(temp.a3)?.properties.np ?? 0) > 0) void getDetail(temp.a3);
      return;
    }
    const next = withLocate(temp);
    if (next !== temp && next.p) setTemp(next);
  });

  // ---------- Selección ----------
  function selectPlace(id: string, opts: { fly?: boolean; city?: City } = {}): number | undefined {
    const eng = engineRef.current;
    if (opts.city) cityIndex.current.set(opts.city.id, opts.city);
    let t: PlaceRef | null = null;
    if (id.startsWith('ci:') && !placesById.has(id)) {
      const c = cityIndex.current.get(id);
      t = c ? withLocate(cityRef(c, c.name)) : null;
    } else if (id.startsWith('pin:') && temp?.id === id) t = temp;
    setTemp(t);
    setSel(id);
    setNewPin(null);
    const rec = placesById.get(id) ?? (t?.id === id ? t : baseOf(id));
    if (!rec) return;
    setPresence({ viewing: { id, name: rec.name } });
    if (!eng) return;
    const ins = insets(true);
    if (opts.fly) {
      if (rec.lon != null && rec.lat != null) { eng.flyToPoint(rec.lon, rec.lat, ins, 30); return; }
      const f = featureFor(id, rec);
      if (f) return eng.fitTo(f, ins);
      const a3 = rec.a3 ?? a3OfId(id);
      if (a3) void getDetail(a3).then((d) => {
        const f2 = featureOf(id, world, d);
        if (f2 && alive.current) engineRef.current?.fitTo(f2, insets(true));
      });
      return;
    }
    const target = rec.lon != null && rec.lat != null ? { lon: rec.lon, lat: rec.lat } : featureFor(id, rec);
    // En el móvil la hoja tapa algo más de la mitad: que quede bien por encima
    if (target) eng.ensureVisible(target, desktop ? ins : { ...ins, bottom: (rootRef.current?.clientHeight ?? 792) * 0.58 });
  }

  function closeSheet() {
    setSel(null);
    setTemp(null);
    setTall(false);
    setNewPin(null);
    const f = lv.country ? world?.byId.get(lv.country) : null;
    setPresence({ viewing: f ? { id: countryId(f.properties.id), name: f.properties.n } : null, typing: null });
  }

  // ---------- Niveles: mundo → país → comunidad ----------
  async function enterCountry(a3: string, opts: { fit?: boolean } = {}) {
    const f = world?.byId.get(a3);
    if (!f) return;
    setSel(null); setTemp(null); setTall(false);
    if (!details.current.has(a3)) setLoadingCountry(f.properties.n);
    const d = await getDetail(a3);
    if (!alive.current) return;
    setLoadingCountry(null);
    if (!d) return;
    const next: LevelState = { level: 'country', country: a3, region: null };
    setLv(next);
    const eng = engineRef.current;
    if (eng) {
      eng.setState({ ...next, detail: d, sel: null, temp: null });
      if (opts.fit !== false) eng.k0 = eng.fitTo(f, insets(false), 800);
    }
    setPresence({ viewing: { id: countryId(a3), name: f.properties.n } });
  }

  async function enterRegion(a3: string, r: string) {
    const d = await getDetail(a3);
    if (!alive.current || !d) return;
    const rf = d.regions.find((x) => x.properties.id === regionId(a3, r));
    if (!rf) return;
    setSel(null); setTemp(null); setTall(false);
    const next: LevelState = { level: 'region', country: a3, region: r };
    setLv(next);
    const eng = engineRef.current;
    if (eng) {
      eng.setState({ ...next, detail: d, sel: null, temp: null });
      eng.k0 = eng.fitTo(rf, insets(false), 800);
    }
    setPresence({ viewing: { id: rf.properties.id, name: r } });
  }

  function toWorld() {
    setSel(null); setTemp(null); setTall(false);
    setLv(WORLD);
    const eng = engineRef.current;
    if (eng) {
      eng.setState({ ...WORLD, detail: null, sel: null, temp: null });
      eng.k0 = 0;
      eng.home(800);
    }
    setPresence({ viewing: null });
  }

  function goBack() {
    if (search) return setSearch(null);
    if (lv.level === 'region' && lv.country) void enterCountry(lv.country);
    else if (lv.level === 'country') toWorld();
    else navigate('/pareja');
  }

  /** Abre el mapa enfocado en un sitio (aviso de la pareja, enlace ?lugar=, «está mirando…»). */
  async function focusPlace(id: string) {
    if (!world) return;
    setSearch(null);
    setPinMode(false);
    const rec = recOf(id);
    const a3 = rec?.a3 ?? a3OfId(id);
    if ((id.startsWith('r:') || id.startsWith('p:')) && a3) {
      const d = await getDetail(a3);
      if (!alive.current || !d) return;
      if (lv.country !== a3 || lv.level === 'world') {
        const next: LevelState = { level: 'country', country: a3, region: null };
        setLv(next);
        engineRef.current?.setState({ ...next, detail: d });
      }
      const k = selectPlace(id, { fly: true });
      if (k && engineRef.current && !engineRef.current.k0) engineRef.current.k0 = k;
      return;
    }
    if (a3 && (world.byId.get(a3)?.properties.np ?? 0) > 0) void getDetail(a3);
    selectPlace(id, { fly: true });
  }

  // ---------- Callbacks del motor (siempre con el estado más reciente) ----------
  cbRef.current = {
    onSelect: (id, city) => selectPlace(id, { city }),
    onEnterRegion: (r) => { if (lv.country) void enterRegion(lv.country, r); },
    onDropPin: (lon, lat) => {
      setPinMode(false);
      if (!world) return;
      const a3 = countryAt(world, lon, lat);
      const pin = withLocate({ id: 'pin:' + uid(), kind: 'pin', name: 'Nuevo sitio', lon, lat, ...(a3 ? { a3 } : {}) });
      setTemp(pin);
      setSel(pin.id);
      setNewPin(pin.id);
      setPresence({ viewing: { id: pin.id, name: pin.name } });
    },
  };

  // ---------- Deep link ?lugar= ----------
  const lugar = params.get('lugar');
  const linked = useRef<string | null>(null);
  useEffect(() => {
    if (!lugar || !engineReady || !world || placesQ === undefined || linked.current === lugar) return;
    linked.current = lugar;
    void focusPlace(lugar);
  });

  // ---------- Avisos de la pareja ----------
  useEffect(() => onPartnerActivity((a, who) => setToast({ a, who })), []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4200);
    return () => clearTimeout(t);
  }, [toast]);

  // ---------- Teclado ----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (search) setSearch(null);
      else if (pinMode) setPinMode(false);
      else if (sel) closeSheet();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // ---------- Modelo de la hoja ----------
  const lastNoteFeed = useRef(new Map<string, number>());
  const rec = sel ? recOf(sel) : null;
  let model: SheetModel | null = null;
  if (sel && rec && world) {
    const saved = placesById.get(sel);
    const countryF = rec.a3 ? world.byId.get(rec.a3) : undefined;
    const detail = rec.a3 ? details.current.get(rec.a3) : undefined;
    const kind = rec.kind;
    let kindLabel = 'Sitio';
    if (kind === 'country') kindLabel = 'País';
    else if (kind === 'region') kindLabel = regionWord(rec.a3 ?? '');
    else if (kind === 'province') {
      const f = featureFor(sel, rec) as AdmFeature | null;
      kindLabel = f ? admTypeEs(f.properties.t) : 'Provincia';
    } else if (kind === 'city') kindLabel = 'Ciudad';
    const icon = kind === 'city' || kind === 'pin' ? '📍' : flag(countryF?.properties.iso ?? '');
    const sub = kind === 'country' ? '' : [countryF?.properties.n, kind !== 'region' ? rec.r : undefined].filter(Boolean).join(' · ');
    let mains: SheetModel['mains'] = [];
    if (detail && (kind === 'country' || kind === 'region' || kind === 'province')) {
      const f = kind === 'country' ? null : (featureFor(sel, rec) as AdmFeature | RegionFeature | null);
      if (kind === 'country' || f) {
        mains = citiesIn(detail, f, kind === 'country' ? 12 : 10).map((city) => ({ city, status: status.get(city.id) }));
      }
    }
    const inIt = (kind === 'country' && lv.level !== 'world' && lv.country === rec.a3)
      || (kind === 'region' && lv.level === 'region' && lv.region === rec.r);
    const canEnter = !inIt && (
      (kind === 'country' && (countryF?.properties.np ?? 0) > 1 && detail !== null)
      || (kind === 'region' && !!rec.a3 && !!rec.r));
    const enterWhat = kind === 'country' && (countryF?.properties.nr ?? 0) > 0 ? regionWordPlural(rec.a3 ?? '') : 'sus provincias';
    const addCityOf = kind === 'country' ? rec.name : countryF?.properties.n;
    const partnerName = partner?.name ?? 'Tu pareja';
    model = {
      rec: saved ?? rec,
      saved,
      derived: status.get(sel),
      kindLabel,
      sub,
      icon,
      kids: childrenOf(places, sel),
      mains,
      todos: (todos ?? []).filter((t) => t.placeId === sel).sort((x, y) => x.createdAt - y.createdAt),
      enterLabel: canEnter ? `Entrar en ${rec.name} y ver ${enterWhat}` : null,
      addCityLabel: (kind === 'country' || kind === 'region' || kind === 'province') && addCityOf ? `Añadir una ciudad de ${addCityOf}` : null,
      canRemovePin: kind === 'pin' && !!saved,
      editableName: kind === 'pin' && !saved,
      typingText: presence?.typing && presence.typing === sel ? `${partnerName} está escribiendo…` : '',
    };
  }

  const sheetActions = sel && rec ? {
    onClose: closeSheet,
    onStatus: (s: PlaceStatus | null) => {
      const cur = placesById.get(sel)?.status ?? null;
      if (cur === s) return;
      const r = recOf(sel) ?? rec;
      const text = s ? `marcó ${r.name} como ${statusLabel(s)}` : `desmarcó ${r.name}`;
      void savePlace(toBase(r), { status: s }, text);
    },
    onWhen: (v: string) => { void savePlace(toBase(recOf(sel) ?? rec), { visitedOn: v || undefined }); },
    onKid: (id: string) => selectPlace(id, { fly: true }),
    onCity: (c: City) => selectPlace(c.id, { fly: true, city: c }),
    onAddTodo: (text: string) => { void addTodo(toBase(recOf(sel) ?? rec), text); },
    onToggleTodo: (id: string) => { void toggleTodo(id); },
    onDeleteTodo: (id: string) => { void deleteTodo(id); },
    onNote: (text: string) => {
      const r = recOf(sel) ?? rec;
      if ((placesById.get(sel)?.note ?? '') === text) return;
      const last = lastNoteFeed.current.get(sel) ?? 0;
      const feed = Date.now() - last > 15000 ? `editó las notas de ${r.name}` : undefined;
      if (feed) lastNoteFeed.current.set(sel, Date.now());
      void savePlace(toBase(r), { note: text }, feed);
    },
    onTyping: () => setPresence({ typing: sel }),
    onRename: (name: string) => { if (temp?.id === sel) setTemp({ ...temp, name }); },
    onEnter: () => {
      const r = recOf(sel) ?? rec;
      if (r.kind === 'country' && r.a3) void enterCountry(r.a3);
      else if (r.kind === 'region' && r.a3 && r.r) void enterRegion(r.a3, r.r);
    },
    onAddCity: () => setSearch({ a3: (recOf(sel) ?? rec).a3 ?? null }),
    onRemovePin: () => { void removePlace(sel); closeSheet(); },
  } : null;

  // ---------- Barra superior ----------
  const countryName = lv.country ? world?.byId.get(lv.country)?.properties.n ?? '' : '';
  const title = lv.level === 'world' ? 'Nuestro mapa' : lv.level === 'country' ? countryName : lv.region ?? '';
  const backLabel = lv.level === 'world' ? 'Pareja' : lv.level === 'country' ? 'Mundo' : countryName;
  const visitedCountries = world ? world.countries.filter((f) => status.get(countryId(f.properties.id)) === 'visited').length : 0;
  const viewing = presence?.viewing;

  const rootClass = ['pm', desktop ? 'pm--desk' : '', model ? 'pm--sheet' : ''].filter(Boolean).join(' ');

  return (
    <div className={rootClass} ref={rootRef} style={desktop && headerH ? { height: `calc(100dvh - ${headerH}px)` } : undefined}>
      <svg ref={svgRef} className={`pm-map${pinMode ? ' pm-map--pin' : ''}`} role="img"
        aria-label={lv.level === 'world' ? 'Mapa del mundo' : `Mapa de ${title}`} />
      {!world && (
        <div className="pm-loading" role="status">
          {worldError ? 'No se pudo cargar el mapa. Revisa la conexión y vuelve a entrar.' : 'Cargando el mapa…'}
        </div>
      )}

      <div className="pm-chrome">
        <div className="pm-top pm-glass" ref={topRef}>
          <button type="button" className="pm-back" onClick={goBack} aria-label={`Volver a ${backLabel}`}>
            <Icon name="back" size={20} stroke={2.4} /><span>{backLabel}</span>
          </button>
          <h1 className="pm-title">{title}</h1>
          <button type="button" className="pm-ibtn" aria-pressed={pinMode} aria-label="Poner un pin"
            onClick={() => setPinMode((v) => !v)}>
            <Icon name="pin" size={20} stroke={2.1} />
          </button>
          <button type="button" className="pm-ibtn" aria-label="Buscar país o ciudad"
            onClick={() => { setPinMode(false); setSearch({ a3: lv.level !== 'world' ? lv.country : null }); }}>
            <Icon name="search" size={20} stroke={2.2} />
          </button>
        </div>

        {pinMode ? (
          <div className="pm-hint" role="status">
            <Icon name="pin" size={18} stroke={2.2} />
            <span>Toca el mapa donde quieras poner el pin</span>
            <button type="button" onClick={() => setPinMode(false)}>Cancelar</button>
          </div>
        ) : (
          <div className="pm-filter pm-glass" role="group" aria-label="Mostrar">
            {([['all', 'Todo'], ['visited', 'Hemos estado'], ['wish', 'Queremos ir']] as const).map(([f, l]) => (
              <button type="button" key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>{l}</button>
            ))}
          </div>
        )}

        {lv.level !== 'world' && (
          <nav className="pm-crumbs" aria-label="Dónde estás">
            <button type="button" onClick={toWorld}>Mundo</button>
            <span aria-hidden="true">›</span>
            {lv.level === 'region' ? (
              <>
                <button type="button" onClick={() => lv.country && void enterCountry(lv.country)}>{countryName}</button>
                <span aria-hidden="true">›</span>
                <button type="button" aria-current="location"
                  onClick={() => lv.country && lv.region && selectPlace(regionId(lv.country, lv.region))}>{lv.region}</button>
              </>
            ) : (
              <button type="button" aria-current="location" onClick={() => lv.country && selectPlace(countryId(lv.country))}>{countryName}</button>
            )}
          </nav>
        )}

        {loadingCountry && <div className="pm-busy pm-glass" role="status">Cargando {loadingCountry}…</div>}
      </div>

      <div className="pm-legend pm-glass" aria-label="Leyenda">
        <span><i className="lv" aria-hidden="true" />Hemos estado</span>
        <span><i className="lw" aria-hidden="true" />Queremos ir</span>
      </div>
      <div className="pm-stats pm-glass" aria-label={`${visitedCountries} países juntos`}>
        <b>{visitedCountries}</b><span>países juntos</span>
      </div>

      {viewing && (
        <button type="button" className="pm-presence pm-glass" onClick={() => void focusPlace(viewing.id)}
          aria-label={`${partner?.name ?? 'Tu pareja'} está mirando ${viewing.name}. Ir allí`}>
          <Avatar member={partner} mine={false} />
          <span>{partner?.name ?? 'Tu pareja'} está mirando {viewing.name}</span>
        </button>
      )}

      {toast && (
        <button type="button" className="pm-toast pm-glass" role="status"
          onClick={() => { const id = toast.a.placeId; setToast(null); if (id) void focusPlace(id); }}>
          <Avatar member={toast.who} mine={false} />
          <span><b>{toast.who.name}</b> {toast.a.text}{toast.a.placeId && <small>Toca para verlo en el mapa</small>}</span>
        </button>
      )}

      {model && sheetActions && (
        <PlaceSheet m={model} meId={meId ?? me?.id} memberOf={memberOf} tall={tall} onToggleTall={() => setTall((v) => !v)}
          autoFocusName={newPin === sel} {...sheetActions} />
      )}

      {search && world && (
        <MapSearch
          world={world}
          a3={search.a3}
          detail={search.a3 ? details.current.get(search.a3) : undefined}
          detailOf={(a3) => details.current.get(a3)}
          onClose={() => setSearch(null)}
          onCountry={(a3) => { setSearch(null); selectPlace(countryId(a3), { fly: true }); }}
          onCity={(c) => { setSearch(null); selectPlace(c.id, { fly: true, city: c }); }}
        />
      )}
    </div>
  );
}
