// Pareja: espacio compartido con tu pareja. Ruta: /pareja (?codigo=… para unirse desde un enlace).
// Sin vincular → presentación (crear / unirse). Esperando → invitación con código y QR. Vinculados → inicio.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { geoNaturalEarth1, geoPath } from 'd3-geo';
import { getMeta } from '../../db/db';
import { ConfirmSheet, NavBar, useToast } from '../../components/ui';
import { Icon } from '../../components/Icon';
import { encodeQr, qrPath } from '../../sync/qr';
import { serverEnabled } from '../../lib/config';
import { createCouple, joinCouple, leaveCouple, myMemberId, useActivity, useCouple, useCoupleLive, useMembers, usePlaces, useTodos } from '../../couple/repo';
import type { Activity, Member, Place } from '../../couple/types';
import { loadWorld } from '../../geo/geo';
import type { World } from '../../geo/types';
import './pareja.css';

const joinUrl = (code: string) => `${location.origin}${location.pathname}#/pareja?codigo=${encodeURIComponent(code)}`;

function ago(t: number) {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 45) return 'ahora mismo';
  const m = Math.round(s / 60);
  if (m < 60) return `hace ${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `hace ${h} h`;
  const d = Math.round(h / 24);
  return d === 1 ? 'ayer' : `hace ${d} días`;
}

export function Avatar({ member, me, size = 'md' }: { member?: Member; me?: boolean; size?: 'sm' | 'md' | 'lg' }) {
  return (
    <span className={`pa-av pa-av--${size} ${me ? 'pa-av--me' : 'pa-av--partner'}`} aria-label={member?.name}>
      {(member?.name ?? '?').trim().charAt(0).toUpperCase() || '?'}
    </span>
  );
}

function Qr({ text }: { text: string }) {
  const qr = useMemo(() => encodeQr(text), [text]);
  const n = qr.size + 8;
  return (
    <svg className="pa-qr" viewBox={`0 0 ${n} ${n}`} shapeRendering="crispEdges" role="img" aria-label="Código QR para que tu pareja se una">
      <rect width={n} height={n} fill="#fff" />
      <path d={qrPath(qr)} fill="#111" transform="translate(4 4)" />
    </svg>
  );
}

export default function Pareja() {
  const couple = useCouple();
  useCoupleLive();
  const [params] = useSearchParams();
  const linkCode = params.get('codigo') ?? '';
  const [mode, setMode] = useState<'intro' | 'create' | 'join'>(linkCode ? 'join' : 'intro');
  // Solo la primera carga muestra la pantalla vacía: después, no desmontar el formulario mientras se crea/une.
  const loadedOnce = useRef(false);
  if (couple.status !== 'loading') loadedOnce.current = true;

  if (couple.status === 'loading' && !loadedOnce.current) return <main className="page page--pushed pa-page"><NavBar back="Ajustes" backTo="/ajustes" /></main>;
  if (couple.status === 'linked' && !couple.partner) return <Invite code={couple.code ?? ''} me={couple.me} />;
  if (couple.status === 'linked') return <Home />;
  if (mode === 'create') return <NameStep kind="create" onBack={() => setMode('intro')} />;
  if (mode === 'join') return <NameStep kind="join" initialCode={linkCode} onBack={() => setMode('intro')} />;
  return <Intro onCreate={() => setMode('create')} onJoin={() => setMode('join')} />;
}

// ---------- Presentación ----------
function Intro({ onCreate, onJoin }: { onCreate: () => void; onJoin: () => void }) {
  const noServer = !serverEnabled();
  return (
    <main className="page page--pushed pa-page">
      <NavBar back="Ajustes" backTo="/ajustes" />
      <div className="pa-hero" aria-hidden="true">
        <span className="pa-av pa-av--lg pa-av--me"><Icon name="heart" size={30} /></span>
      </div>
      <h1 className="pa-title pa-center">Pareja</h1>
      <p className="pa-lead pa-center">Un espacio solo para los dos. Lo que uno añade, el otro lo ve al momento en su móvil.</p>
      <ul className="pa-ticks">
        <li><span className="pa-ticks__i"><Icon name="map" size={16} /></span><span><b>Vuestro mapa del mundo</b>Países, comunidades y ciudades donde habéis estado o queréis ir.</span></li>
        <li><span className="pa-ticks__i"><Icon name="check" size={16} /></span><span><b>Planes en cada sitio</b>Notas y una lista de cosas que hacer allí.</span></li>
        <li><span className="pa-ticks__i"><Icon name="lock" size={16} /></span><span><b>Privado</b>Cifrado de extremo a extremo, como el resto de Scheura. Tus tareas siguen siendo solo tuyas.</span></li>
      </ul>
      {noServer ? (
        <p className="pa-note">Esta versión de Scheura no tiene servidor de sincronización, así que Pareja no está disponible.</p>
      ) : (
        <div className="stack">
          <button type="button" className="btn btn--primary btn--block pa-pink" onClick={onCreate}>Crear nuestro espacio</button>
          <button type="button" className="btn btn--block" onClick={onJoin}>Tengo un código de mi pareja</button>
        </div>
      )}
    </main>
  );
}

// ---------- Nombre (+ código al unirse) ----------
function NameStep({ kind, initialCode = '', onBack }: { kind: 'create' | 'join'; initialCode?: string; onBack: () => void }) {
  const [name, setName] = useState('');
  const [code, setCode] = useState(initialCode);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    getMeta<string>('sync.user').then((u) => { if (u) setName((n) => n || u.charAt(0).toUpperCase() + u.slice(1)); });
  }, []);

  const ok = name.trim().length > 0 && (kind === 'create' || code.trim().length >= 16) && !busy;
  const submit = async () => {
    if (!ok) return;
    setBusy(true);
    setError('');
    try {
      if (kind === 'create') await createCouple(name.trim());
      else await joinCouple(code, name.trim());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo completar. Inténtalo de nuevo.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="page page--pushed pa-page">
      <div className="navbar">
        <div className="navbar__left"><button type="button" className="navbtn" onClick={onBack}><Icon name="back" size={20} stroke={2.4} />Atrás</button></div>
        <div className="navbar__title">{kind === 'create' ? 'Crear espacio' : 'Unirme'}</div>
        <div className="navbar__right" />
      </div>
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }} className="stack" style={{ gap: 14 }}>
        <h1 className="pa-title pa-title--sm">{kind === 'create' ? 'Vuestro espacio' : 'Únete a tu pareja'}</h1>
        <p className="pa-lead">{kind === 'create'
          ? 'Después te daremos un código para que tu pareja se una desde su móvil.'
          : 'Escribe el código que ve tu pareja en Ajustes, Pareja, o abre el enlace que te ha enviado.'}</p>
        <label className="stack" style={{ gap: 6 }}>
          <span className="pa-label">Tu nombre</span>
          <input className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder="Cómo te verá tu pareja" autoComplete="given-name" maxLength={30} />
        </label>
        {kind === 'join' && (
          <label className="stack" style={{ gap: 6 }}>
            <span className="pa-label">Código de tu pareja</span>
            <input className="field pa-codefield" value={code} onChange={(e) => setCode(e.target.value)} placeholder="XXXXX-XXXXX-XXXXX-XXXXX"
              autoCapitalize="characters" autoComplete="off" autoCorrect="off" spellCheck={false} />
          </label>
        )}
        {error && <p className="pa-error" role="alert">{error}</p>}
        <button type="submit" className="btn btn--primary btn--block pa-pink" disabled={!ok}>
          {busy ? (kind === 'create' ? 'Creando…' : 'Uniéndome…') : kind === 'create' ? 'Crear y obtener el código' : 'Unirme'}
        </button>
      </form>
    </main>
  );
}

// ---------- Invitación (esperando a la pareja) ----------
function Invite({ code, me }: { code: string; me?: Member }) {
  const toast = useToast();
  const [leaveOpen, setLeaveOpen] = useState(false);
  const canShare = typeof navigator !== 'undefined' && 'share' in navigator;
  const copy = async () => {
    try { await navigator.clipboard.writeText(code); toast.show({ text: 'Código copiado' }); } catch { toast.show({ text: 'No se pudo copiar. Selecciónalo y cópialo a mano.' }); }
  };
  const share = async () => {
    try { await navigator.share({ title: 'Únete a mi espacio en Scheura', text: `Únete a nuestro espacio de pareja en Scheura con este código: ${code}`, url: joinUrl(code) }); } catch { /* cancelado */ }
  };
  return (
    <main className="page page--pushed pa-page">
      <NavBar back="Ajustes" backTo="/ajustes" title="Invitar" />
      <h1 className="pa-title pa-title--sm">Invita a tu pareja</h1>
      <p className="pa-lead">Que abra Scheura en su móvil, vaya a Ajustes, Pareja, «Tengo un código» y escriba este código. También puede escanear el QR o abrir el enlace que le envíes.</p>
      <div className="pa-code" aria-label="Código de invitación">{code}</div>
      <Qr text={joinUrl(code)} />
      <div className="pa-wait"><span className="pa-dots" aria-hidden="true"><i /><i /><i /></span>Esperando a tu pareja</div>
      <div className="stack">
        {canShare && <button type="button" className="btn btn--primary btn--block pa-pink" onClick={share}><Icon name="share" size={18} />Enviar enlace</button>}
        <button type="button" className="btn btn--block" onClick={copy}>Copiar código</button>
        <button type="button" className="btn btn--block btn--ghost" onClick={() => setLeaveOpen(true)}>Cancelar el espacio</button>
      </div>
      <p className="pa-foot">Guárdalo en privado: quien tenga este código puede ver y editar vuestro espacio.{me ? ` Entrarás como ${me.name}.` : ''}</p>
      <ConfirmSheet open={leaveOpen} onClose={() => setLeaveOpen(false)} title="¿Cancelar el espacio?" message="Se borrará este espacio de este dispositivo. Podrás crear otro cuando quieras."
        confirmLabel="Cancelar el espacio" onConfirm={() => leaveCouple()} />
      {toast.node}
    </main>
  );
}

// ---------- Inicio ----------
function Home() {
  const nav = useNavigate();
  const toast = useToast();
  const couple = useCouple();
  const places = usePlaces() ?? [];
  const todos = useTodos() ?? [];
  const activity = useActivity(8) ?? [];
  const members = useMembers() ?? [];
  const [world, setWorld] = useState<World | null>(null);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const meId = myMemberId();

  useEffect(() => { loadWorld().then(setWorld).catch(() => undefined); }, []);

  const { visited, wish } = useMemo(() => countryStatus(places), [places]);
  const spots = places.filter((p) => (p.kind === 'city' || p.kind === 'pin') && p.status).length;
  const open = todos.filter((t) => !t.done).length;
  const pct = Math.round((visited.size / 195) * 100);
  const memberOf = (id: string) => members.find((m) => m.id === id);
  const me = couple.me, partner = couple.partner;

  return (
    <div className="pa-bg">
      <main className="page page--pushed pa-page">
        <NavBar back="Ajustes" backTo="/ajustes" />
        <h1 className="pa-title">Pareja</h1>

        <div className="pa-couple">
          <span className="pa-duo"><Avatar member={me} me size="lg" /><Avatar member={partner} size="lg" /></span>
          <div>
            <b>{me?.name} y {partner?.name}</b>
            <span className="pa-live">{couple.lastError ? 'Sin conexión, se guardará al volver' : 'En directo'}</span>
          </div>
        </div>

        <h2 className="group__label">Apartados</h2>
        <Link to="/pareja/mapa" className="pa-mapcard">
          <MiniMap world={world} visited={visited} wish={wish} />
          <span className="pa-mapcard__body">
            <span className="pa-mapcard__text">
              <span className="pa-mapcard__title">Nuestro mapa</span>
              <span className="pa-mapcard__sub">{visited.size} {visited.size === 1 ? 'país visitado' : 'países visitados'} · {wish.size} pendientes · {spots} {spots === 1 ? 'ciudad o sitio' : 'ciudades y sitios'} · {open} {open === 1 ? 'plan por hacer' : 'planes por hacer'}</span>
            </span>
            <span className="pa-big">{pct}%<small>del mundo</small></span>
          </span>
        </Link>
        <div className="pa-soon"><div><b>Planes juntos</b>Próximamente</div><div><b>Fechas especiales</b>Próximamente</div></div>

        <h2 className="group__label">Actividad reciente</h2>
        <div className="group pa-feed">
          {activity.length === 0 ? (
            <p className="pa-feed__empty">Aún no hay actividad. Empezad marcando un país en el mapa.</p>
          ) : activity.map((a: Activity) => {
            const who = memberOf(a.by);
            return (
              <button key={a.id} type="button" className="pa-feed__row" onClick={() => nav(a.placeId ? `/pareja/mapa?lugar=${encodeURIComponent(a.placeId)}` : '/pareja/mapa')}>
                <Avatar member={who} me={a.by === meId} size="sm" />
                <span><b>{who?.name ?? (a.by === meId ? 'Tú' : 'Tu pareja')}</b> {a.text}<time>{ago(a.at)}</time></span>
              </button>
            );
          })}
        </div>

        <h2 className="group__label">Ajustes de pareja</h2>
        <div className="group">
          <button type="button" className="cell" onClick={() => setShowCode((v) => !v)}>
            <span className="cell__label">Código del espacio</span>
            <span className="cell__value">{showCode ? 'Ocultar' : 'Mostrar'}</span>
          </button>
          {showCode && (
            <div className="cell cell--stack">
              <div className="pa-code pa-code--sm">{couple.code}</div>
              <span className="xsmall muted">Úsalo para entrar desde otro dispositivo tuyo. Si has iniciado sesión, tus otros dispositivos se unen solos.</span>
            </div>
          )}
          <div className="cell"><span className="cell__label">Sincronización</span><span className="cell__value">{couple.syncing ? 'Sincronizando…' : couple.lastSyncAt ? `Al día · ${ago(couple.lastSyncAt)}` : 'Pendiente'}</span></div>
          <button type="button" className="cell cell--danger" onClick={() => setLeaveOpen(true)}><span className="cell__label">Salir del espacio</span></button>
        </div>
        <p className="group__foot">Si sales, dejarás de ver el mapa compartido. {partner?.name ?? 'Tu pareja'} conserva todo lo que habéis guardado.</p>
      </main>
      <ConfirmSheet open={leaveOpen} onClose={() => setLeaveOpen(false)} title="¿Salir del espacio de pareja?"
        message={`Dejarás de ver vuestro mapa en este dispositivo y en los demás con tu cuenta. ${partner?.name ?? 'Tu pareja'} lo conserva.`}
        confirmLabel="Salir del espacio" onConfirm={async () => { await leaveCouple(); toast.show({ text: 'Has salido del espacio' }); }} />
      {toast.node}
    </div>
  );
}

/** Países con algo visitado / pendiente (un país cuenta como visitado si lo está él o algo de dentro). */
export function countryStatus(places: Place[]) {
  const visited = new Set<string>(), wish = new Set<string>();
  for (const p of places) {
    if (!p.a3 || !p.status) continue;
    if (p.status === 'visited') visited.add(p.a3); else wish.add(p.a3);
  }
  for (const a of visited) wish.delete(a);
  return { visited, wish };
}

function MiniMap({ world, visited, wish }: { world: World | null; visited: Set<string>; wish: Set<string> }) {
  const W = 340, H = 150;
  const { sphere, paths } = useMemo(() => {
    if (!world) return { sphere: '', paths: [] as { id: string; d: string }[] };
    const proj = geoNaturalEarth1().fitExtent([[4, 6], [W - 4, H - 4]], { type: 'Sphere' });
    const path = geoPath(proj);
    return { sphere: path({ type: 'Sphere' }) ?? '', paths: world.countries.map((f) => ({ id: f.properties.id, d: path(f) ?? '' })) };
  }, [world]);
  return (
    <svg className="pa-mini" viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
      <path d={sphere} fill="#fbf1f4" />
      {paths.map((p) => {
        const v = visited.has(p.id), w = wish.has(p.id);
        return <path key={p.id} d={p.d} fill={v ? '#d81b60' : w ? '#f2b8c9' : '#fff'} stroke={v ? '#fff' : '#e6c3cd'} strokeWidth={0.4} />;
      })}
    </svg>
  );
}
