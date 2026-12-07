// Motor imperativo del mapa (d3): proyección, zoom, capas de países / comunidades / provincias, etiquetas con
// colisión, pines y ciudades principales. React le pasa el estado con setState() y recibe los toques por callbacks.
import { geoCentroid, geoGraticule10, geoNaturalEarth1, geoPath, type GeoPath, type GeoPermissibleObjects, type GeoProjection } from 'd3-geo';
import { pointer, select, type Selection } from 'd3-selection';
import { zoom, zoomIdentity, type ZoomBehavior, type ZoomTransform } from 'd3-zoom';
import { easeCubicInOut } from 'd3-ease';
import 'd3-transition';
import type { Feature } from 'geojson';
import { boundsMain, citiesIn } from '../../../geo/geo';
import type { AdmFeature, City, CountryDetail, CountryFeature, RegionFeature, World } from '../../../geo/types';
import type { Place, PlaceStatus } from '../../../couple/types';
import { countryId, provinceId, reducedMotion, regionId, type Filter, type Level, type PlaceRef } from './mapLogic';

/** Ancho del mundo a zoom 1 en el prototipo (375 × 2.05): los umbrales de zoom se expresan respecto a él. */
const REF_W = 769;

export interface Insets { top: number; right: number; bottom: number; left: number }

export interface EngineCallbacks {
  onSelect(id: string, city?: City): void;
  onEnterRegion(r: string): void;
  onDropPin(lon: number, lat: number): void;
}

export interface EngineState {
  level: Level;
  country: string | null;
  region: string | null;
  detail: CountryDetail | null;
  filter: Filter;
  sel: string | null;
  places: Place[];
  status: Map<string, PlaceStatus>;
  /** ids de sitios con cosas que hacer (para mostrar su pin aunque no tengan estado) */
  withTodos: Set<string>;
  temp: PlaceRef | null;
  pinMode: boolean;
}

interface AdminItem {
  f: AdmFeature | RegionFeature;
  pid: string;
  kind: 'r' | 'p';
  r?: string;
  name: string;
  centroid?: [number, number];
  area?: number;
}

interface LabelItem { x: number; y: number; t: string; fs: number; cls: string; pr: number; op: number }
interface BaseCity { c: City; x: number; y: number; t: string }
interface PinItem { r: PlaceRef & { status?: PlaceStatus | null }; tmp: boolean; x: number; y: number }

type Rect = [number, number, number, number];
type Svg = Selection<SVGSVGElement, unknown, null, undefined>;
type G = Selection<SVGGElement, unknown, null, undefined>;

const SPHERE = { type: 'Sphere' } as const;
let hatchSeq = 0;

export class MapEngine {
  private svg: Svg;
  private zg: G;
  private cg: G;
  private ag: G;
  private lg: G;
  private pg: G;
  private sphere: Selection<SVGPathElement, unknown, null, undefined>;
  private grat: Selection<SVGPathElement, unknown, null, undefined>;
  private cPaths: Selection<SVGPathElement, CountryFeature, SVGGElement, unknown>;
  private hatch: SVGPatternElement;
  private hatchId: string;
  private zoomB: ZoomBehavior<SVGSVGElement, unknown>;
  private admin: AdminItem[] = [];
  private placed: Rect[] = [];
  private raf = 0;
  private sized = false;

  proj: GeoProjection = geoNaturalEarth1();
  path: GeoPath<unknown, GeoPermissibleObjects> = geoPath(this.proj);
  W = 375;
  H = 792;
  /** borde inferior de la barra superior (px dentro del mapa): ni etiquetas ni pines por encima */
  chromeTop = 100;
  /** relación entre el ancho del mundo a zoom 1 y el del prototipo */
  ref = 1;
  T: ZoomTransform = zoomIdentity;
  /** zoom al entrar en el país / comunidad (las ciudades principales aparecen al acercar más) */
  k0 = 0;
  s: EngineState;

  constructor(svgEl: SVGSVGElement, private world: World, private cb: () => EngineCallbacks, initial: EngineState) {
    this.s = initial;
    this.svg = select(svgEl);
    this.svg.selectAll('*').remove();
    this.hatchId = `pm-hatch-${++hatchSeq}`;
    const pat = this.svg.append('defs').append('pattern')
      .attr('id', this.hatchId).attr('width', 5).attr('height', 5)
      .attr('patternUnits', 'userSpaceOnUse').attr('patternTransform', 'rotate(45)');
    pat.append('rect').attr('width', 5).attr('height', 5).attr('fill', '#fff');
    pat.append('rect').attr('width', 2.2).attr('height', 5).attr('fill', '#f2b8c9');
    this.hatch = pat.node()!;
    this.zg = this.svg.append('g').attr('class', 'pm-zg');
    this.sphere = this.zg.append('path').attr('class', 'pm-sphere');
    this.grat = this.zg.append('path').attr('class', 'pm-grat');
    this.cg = this.zg.append('g');
    this.ag = this.zg.append('g');
    this.lg = this.svg.append('g').attr('class', 'pm-lg');
    this.pg = this.svg.append('g');

    this.cPaths = this.cg.selectAll<SVGPathElement, CountryFeature>('path').data(world.countries).join('path')
      .attr('class', 'pm-c')
      .on('click', (ev: MouseEvent, f) => {
        ev.stopPropagation();
        if (this.s.pinMode) return this.drop(ev);
        this.cb().onSelect(countryId(f.properties.id));
      });

    this.zoomB = zoom<SVGSVGElement, unknown>().on('zoom', (ev: { transform: ZoomTransform }) => {
      this.T = ev.transform;
      this.zg.attr('transform', ev.transform.toString());
      this.hatch.setAttribute('patternTransform', `rotate(45) scale(${1 / this.T.k})`);
      this.schedule();
    });
    this.svg.call(this.zoomB).on('dblclick.zoom', null);
    this.svg.on('click', (ev: MouseEvent) => { if (this.s.pinMode) this.drop(ev); });
  }

  /** zoom «equivalente al prototipo» (para umbrales de etiquetas y pines) */
  private get kEff() { return this.T.k * this.ref; }
  private get kMax() { return Math.max(20, 140 / this.ref); }

  // ---------- Tamaño ----------
  resize(W: number, H: number, chromeTop: number) {
    if (W < 10 || H < 10) return;
    const prevCenter = this.sized ? this.proj.invert?.(this.T.invert([this.W / 2, this.H / 2])) : null;
    const prevK = this.kEff;
    this.W = W;
    this.H = H;
    this.chromeTop = chromeTop;
    // En vertical, el mundo es ~2 veces el ancho de la pantalla (como el prototipo); en horizontal, que llene el alto.
    const bw = Math.min(W * 2.05, Math.max(W * 1.02, H * 1.7));
    this.ref = bw / REF_W;
    this.proj.fitWidth(bw, SPHERE).translate([W / 2, H / 2]);
    this.path = geoPath(this.proj);
    this.svg.attr('width', W).attr('height', H).attr('viewBox', `0 0 ${W} ${H}`);
    this.sphere.attr('d', this.path(SPHERE) ?? '');
    this.grat.attr('d', this.path(geoGraticule10()) ?? '');
    this.cPaths.attr('d', (f) => this.path(f) ?? '');
    for (const a of this.admin) a.area = undefined;
    this.ag.selectAll<SVGPathElement, AdminItem>('path').attr('d', (d) => this.path(d.f) ?? '');
    const [[sx0, sy0], [sx1, sy1]] = this.path.bounds(SPHERE);
    this.zoomB.scaleExtent([1, this.kMax]).translateExtent([[sx0 - W * 0.25, sy0 - H * 0.3], [sx1 + W * 0.25, sy1 + H * 0.3]]);
    if (!this.sized || !prevCenter) {
      this.sized = true;
      this.home(0);
    } else {
      const [x, y] = this.proj(prevCenter) ?? [W / 2, H / 2];
      const k = prevK / this.ref;
      this.svg.call(this.zoomB.transform, zoomIdentity.translate(W / 2, H / 2).scale(k).translate(-x, -y));
    }
    this.paint();
  }

  // ---------- Movimientos de cámara ----------
  private go(t: ZoomTransform, dur: number) {
    const d = reducedMotion() ? 0 : dur;
    this.svg.interrupt();
    if (d <= 0) this.svg.call(this.zoomB.transform, t);
    else this.svg.transition().duration(d).ease(easeCubicInOut).call(this.zoomB.transform, t);
  }

  /** Vista inicial: Europa y alrededores. */
  home(dur = 800) {
    const [x, y] = this.proj([14, 44]) ?? [this.W / 2, this.H / 2];
    const bw = this.ref * REF_W;
    const k = (4.72 * Math.min(this.W, this.H * 0.8)) / bw;
    this.go(zoomIdentity.translate(this.W / 2, this.H * 0.46).scale(k).translate(-x, -y), dur);
  }

  /** Encaja un polígono en la parte visible (sin la barra de arriba ni la hoja). Devuelve el zoom final. */
  fitTo(feature: Feature, ins: Insets, dur = 750): number {
    const [[x0, y0], [x1, y1]] = boundsMain(feature, this.path);
    const availW = Math.max(60, this.W - ins.left - ins.right);
    const availH = Math.max(60, this.H - ins.top - ins.bottom);
    const k = Math.min(this.kMax, 0.86 / Math.max((x1 - x0) / availW, (y1 - y0) / availH, 1e-6));
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    this.go(zoomIdentity.translate(ins.left + availW / 2, ins.top + availH / 2).scale(k).translate(-cx, -cy), dur);
    return k;
  }

  /** Vuela a un punto con un zoom mínimo (en unidades del prototipo). */
  flyToPoint(lon: number, lat: number, ins: Insets, minK = 30) {
    const p = this.proj([lon, lat]);
    if (!p) return;
    const k = Math.max(this.T.k, minK / this.ref);
    const availW = this.W - ins.left - ins.right;
    const availH = this.H - ins.top - ins.bottom;
    this.go(zoomIdentity.translate(ins.left + availW / 2, ins.top + availH / 2).scale(k).translate(-p[0], -p[1]), 800);
  }

  /** Que lo seleccionado quede a la vista (por encima de la hoja / a la izquierda del panel). */
  ensureVisible(target: { lon: number; lat: number } | Feature, ins: Insets) {
    const pt = 'type' in target ? this.path.centroid(target) : this.proj([target.lon, target.lat]);
    if (!pt || !Number.isFinite(pt[0])) return;
    const [sx, sy] = this.T.apply(pt as [number, number]);
    const x0 = ins.left + 30, x1 = this.W - ins.right - 30, y0 = ins.top + 15, y1 = this.H - ins.bottom;
    if (sx >= x0 && sx <= x1 && sy >= y0 && sy <= y1) return;
    const tx = (x0 + x1) / 2;
    const ty = ins.top + (this.H - ins.top - ins.bottom) * 0.45;
    const t = this.T.translate((tx - sx) / this.T.k, (ty - sy) / this.T.k);
    this.go(t, 500);
  }

  // ---------- Estado ----------
  setState(patch: Partial<EngineState>) {
    const prev = this.s;
    this.s = { ...prev, ...patch };
    if (prev.level !== this.s.level || prev.country !== this.s.country || prev.region !== this.s.region || prev.detail !== this.s.detail) {
      this.buildAdmin();
    }
    this.paint();
  }

  private buildAdmin() {
    const { level, detail } = this.s;
    let items: AdminItem[] = [];
    if (detail && level !== 'world') {
      const provs = (): AdminItem[] => detail.provinces.map((f) => ({ f, pid: provinceId(f.properties.id), kind: 'p', r: f.properties.r, name: f.properties.n }));
      if (level === 'country') {
        items = detail.regions.length
          ? detail.regions.map((f) => ({ f, pid: f.properties.id, kind: 'r' as const, name: f.properties.n }))
          : provs();
      } else items = provs();
    }
    this.admin = items;
    this.ag.selectAll<SVGPathElement, AdminItem>('path').data(items, (d) => d.pid).join('path')
      .attr('d', (d) => this.path(d.f) ?? '')
      .on('click', (ev: MouseEvent, d) => {
        ev.stopPropagation();
        if (this.s.pinMode) return this.drop(ev);
        if (this.s.level === 'region' && d.kind === 'p' && d.r && d.r !== this.s.region) return this.cb().onEnterRegion(d.r);
        this.cb().onSelect(d.pid);
      });
  }

  paint() {
    const { status: st, filter, sel, level, country, region } = this.s;
    const el = this.svg.node()!;
    el.classList.toggle('f-out', filter === 'wish');
    el.classList.toggle('f-in', filter === 'visited');
    const cls = (id: string, base: string) => {
      const s = st.get(id);
      return base + (s === 'visited' ? ' v' : s === 'wish' ? ' w' : '');
    };
    const fill = (id: string) => (filter !== 'visited' && st.get(id) === 'wish' ? `url(#${this.hatchId})` : null);
    this.cPaths
      .attr('class', (f) => {
        const id = countryId(f.properties.id);
        let c = cls(id, 'pm-c');
        if (sel === id) c += ' sel';
        if (level !== 'world') c += f.properties.id === country ? ' hide' : ' dim';
        return c;
      })
      .style('fill', (f) => fill(countryId(f.properties.id)));
    this.ag.selectAll<SVGPathElement, AdminItem>('path')
      .attr('class', (d) => {
        let c = cls(d.pid, 'pm-a');
        if (sel === d.pid) c += ' sel';
        if (level === 'region' && d.kind === 'p' && d.r !== region) c += ' dim';
        return c;
      })
      .style('fill', (d) => fill(d.pid));
    this.drawLabels();
    this.drawPins();
  }

  private schedule() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.drawLabels();
      this.drawPins();
    });
  }

  // ---------- Etiquetas (con colisión) ----------
  private drawLabels() {
    const { W, H, T } = this;
    const { level, country, region, status: st, filter } = this.s;
    const placed: Rect[] = [];
    const top = this.chromeTop + 20;
    const free = (x: number, y: number, w: number, h: number) => {
      if (x < 0 || x + w > W || y < top || y + h > H - 10) return false;
      for (const p of placed) if (x < p[0] + p[2] && x + w > p[0] && y < p[1] + p[3] && y + h > p[1]) return false;
      placed.push([x, y, w, h]);
      return true;
    };
    const items: LabelItem[] = [];
    const lk = Math.log2(Math.max(this.kEff, 0.01));
    for (const f of this.world.countries) {
      const p = f.properties;
      if (level !== 'world' && p.id === country) continue;
      if (p.lr > 1.2 + lk * 1.55) continue;
      const pr = this.proj([p.lx, p.ly]);
      if (!pr) continue;
      const [x, y] = T.apply(pr);
      if (x < -200 || x > W + 200 || y < -50 || y > H + 50) continue;
      const fs = Math.min(12, 7.2 + lk * 0.9) + (p.lr <= 2 ? 1 : 0);
      const onV = st.get(countryId(p.id)) === 'visited' && filter !== 'wish';
      items.push({ x, y, t: p.n, fs, cls: 'pm-lbl' + (onV ? ' on-v' : ''), pr: p.lr, op: level !== 'world' ? 0.45 : 1 });
    }
    if (level !== 'world') {
      for (const d of this.admin) {
        if (level === 'region' && d.kind === 'p' && d.r !== region) continue;
        if (level === 'region' && d.name === region) continue; // provincia única con el mismo nombre (Navarra, Madrid…)
        d.centroid ??= geoCentroid(d.f) as [number, number];
        d.area ??= this.path.area(d.f);
        const area = d.area * T.k * T.k;
        if (area < 260) continue;
        const pr = this.proj(d.centroid);
        if (!pr) continue;
        const [x, y] = T.apply(pr);
        const onV = st.get(d.pid) === 'visited' && filter !== 'wish';
        items.push({ x, y, t: d.name, fs: 9.5, cls: 'pm-lbl reg' + (onV ? ' on-v' : ''), pr: -1 - Math.log10(area), op: 1 });
      }
    }
    items.sort((a, b) => a.pr - b.pr);
    const keep = items.filter((it) => {
      const w = it.t.length * it.fs * 0.56;
      const h = it.fs + 2;
      return free(it.x - w / 2, it.y - h / 2, w, h);
    });
    this.placed = placed;
    this.lg.selectAll<SVGTextElement, LabelItem>('text').data(keep, (d) => d.t).join('text')
      .attr('class', (d) => d.cls).attr('x', (d) => d.x).attr('y', (d) => d.y)
      .attr('text-anchor', 'middle').attr('dominant-baseline', 'middle')
      .attr('font-size', (d) => d.fs).attr('opacity', (d) => d.op).text((d) => d.t);
  }

  // ---------- Pines: ciudades principales y sitios con estado ----------
  private drawPins() {
    const { W, H, T } = this;
    const { level, country, region, detail, places, temp, sel, filter, withTodos } = this.s;
    const byId = new Map(places.map((p) => [p.id, p]));
    const base: BaseCity[] = [];
    if (level !== 'world' && detail && this.k0 && detail.a3 === country) {
      const scope = level === 'region' && region ? detail.regions.find((f) => f.properties.id === regionId(detail.a3, region)) ?? null : null;
      const n = Math.round(Math.min(80, 12 * Math.pow(T.k / this.k0, 1.6)));
      const placed = this.placed.slice();
      const hit = (x: number, y: number, w: number, h: number) => placed.some((p) => x < p[0] + p[2] && x + w > p[0] && y < p[1] + p[3] && y + h > p[1]);
      for (const c of citiesIn(detail, scope, 80).slice(0, n)) {
        if (byId.get(c.id)?.status || temp?.id === c.id) continue;
        const pr = this.proj([c.lon, c.lat]);
        if (!pr) continue;
        const [x, y] = T.apply(pr);
        if (x < 0 || x > W || y < this.chromeTop + 40 || y > H - 20) continue;
        const t = c.name;
        const w = t.length * 5.4 + 8;
        const h = 12;
        if (hit(x - 3, y - h / 2, w, h)) continue;
        placed.push([x - 3, y - h / 2, w, h]);
        base.push({ c, x, y, t });
      }
    }
    const bg = this.pg.selectAll<SVGGElement, BaseCity>('g.pm-bc').data(base, (d) => d.c.id).join((en) => {
      const gg = en.append('g').attr('class', 'pm-bc');
      gg.append('circle').attr('r', 2.8);
      gg.append('text').attr('x', 5).attr('dy', '.35em');
      return gg;
    });
    bg.attr('transform', (d) => `translate(${d.x},${d.y})`)
      .on('click', (ev: MouseEvent, d) => { ev.stopPropagation(); if (this.s.pinMode) return this.drop(ev); this.cb().onSelect(d.c.id, d.c); });
    bg.select('text').text((d) => d.t);
    bg.lower();

    const k = this.kEff;
    const list: { r: PinItem['r']; tmp: boolean }[] = places
      .filter((r) => (r.kind === 'city' || r.kind === 'pin') && r.lon != null && r.lat != null && (r.status || withTodos.has(r.id) || r.note))
      .map((r) => ({ r, tmp: false }));
    if (temp && temp.lon != null && !byId.has(temp.id)) list.push({ r: temp, tmp: true });
    const vis: PinItem[] = [];
    for (const { r, tmp } of list) {
      if (filter !== 'all' && r.status !== filter && !tmp) continue;
      if (!(k >= 3 || tmp || sel === r.id)) continue;
      const pr = this.proj([r.lon!, r.lat!]);
      if (!pr) continue;
      const [x, y] = T.apply(pr);
      if (x > -20 && x < W + 20 && y > this.chromeTop && y < H) vis.push({ r, tmp, x, y });
    }
    const g = this.pg.selectAll<SVGGElement, PinItem>('g.pm-pin').data(vis, (d) => d.r.id).join((en) => {
      const gg = en.append('g');
      gg.append('circle').attr('class', 'hit').attr('r', 14).attr('fill', 'transparent');
      gg.append('circle').attr('class', 'dot');
      gg.append('text').attr('x', 9).attr('dy', '.35em');
      return gg;
    });
    g.attr('class', (d) => 'pm-pin ' + (d.tmp ? 'tmp' : d.r.status === 'visited' ? 'v' : 'w'))
      .attr('transform', (d) => `translate(${d.x},${d.y})`)
      .on('click', (ev: MouseEvent, d) => { ev.stopPropagation(); if (this.s.pinMode) return this.drop(ev); this.cb().onSelect(d.r.id); });
    g.select('circle.dot').attr('r', (d) => (sel === d.r.id ? 7.5 : 5.5));
    g.select('text').text((d) => (k >= 7 || sel === d.r.id || d.tmp ? d.r.name : ''));
  }

  private drop(ev: MouseEvent) {
    const [mx, my] = pointer(ev, this.svg.node());
    const ll = this.proj.invert?.(this.T.invert([mx, my]));
    if (!ll || !Number.isFinite(ll[0]) || !Number.isFinite(ll[1])) return;
    this.cb().onDropPin(ll[0], ll[1]);
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.svg.interrupt();
    this.svg.on('.zoom', null).on('click', null);
  }
}
