// Hoja de un sitio (abajo en el móvil, panel a la derecha en el ordenador): estado, cuándo fuimos, sitios de dentro,
// ciudades principales, cosas que hacer, notas compartidas y acciones.
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Icon } from '../../../components/Icon';
import type { City } from '../../../geo/types';
import type { Member, Place, PlaceStatus, PlaceTodo } from '../../../couple/types';
import { ago, type PlaceRef } from './mapLogic';

export function Avatar({ member, mine, size = 'sm' }: { member?: Member; mine: boolean; size?: 'sm' | 'md' }) {
  const name = member?.name ?? (mine ? 'Tú' : 'Tu pareja');
  return (
    <span className={`pm-av pm-av--${size} ${mine ? 'pm-av--me' : 'pm-av--partner'}`} role="img" aria-label={name} title={name}>
      {name.trim().charAt(0).toUpperCase() || '?'}
    </span>
  );
}

export interface SheetModel {
  rec: PlaceRef;
  saved?: Place;
  derived?: PlaceStatus;
  kindLabel: string;
  sub: string;
  icon: string;
  kids: Place[];
  mains: { city: City; status?: PlaceStatus }[];
  todos: PlaceTodo[];
  enterLabel: string | null;
  addCityLabel: string | null;
  canRemovePin: boolean;
  /** pin aún sin guardar: el nombre se puede escribir */
  editableName: boolean;
  /** «Ella está escribiendo…» o '' */
  typingText: string;
}

export interface SheetActions {
  onClose(): void;
  onStatus(s: PlaceStatus | null): void;
  onWhen(v: string): void;
  onKid(id: string): void;
  onCity(c: City): void;
  onAddTodo(text: string): void;
  onToggleTodo(id: string): void;
  onDeleteTodo(id: string): void;
  onNote(text: string): void;
  onTyping(): void;
  onRename(name: string): void;
  onEnter(): void;
  onAddCity(): void;
  onRemovePin(): void;
}

interface Props extends SheetActions {
  m: SheetModel;
  meId?: string;
  memberOf(id: string): Member | undefined;
  tall: boolean;
  onToggleTall(): void;
  autoFocusName: boolean;
}

export default function PlaceSheet({ m, meId, memberOf, tall, onToggleTall, autoFocusName, ...a }: Props) {
  const { rec, saved } = m;
  const s = saved?.status ?? null;
  const [draft, setDraft] = useState('');
  const [note, setNote] = useState(saved?.note ?? '');
  const noteFocused = useRef(false);
  const noteTimer = useRef<ReturnType<typeof setTimeout>>();
  const pendingNote = useRef<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const onNoteRef = useRef(a.onNote);
  onNoteRef.current = a.onNote;

  // Nuevo sitio: limpiar borradores y volver arriba
  useEffect(() => {
    setDraft('');
    scrollRef.current?.scrollTo({ top: 0 });
    return () => {
      // guardar la nota pendiente al cambiar de sitio / cerrar
      clearTimeout(noteTimer.current);
      if (pendingNote.current !== null) onNoteRef.current(pendingNote.current);
      pendingNote.current = null;
    };
  }, [rec.id]);

  // Notas compartidas: si cambian desde el otro móvil y no estoy escribiendo, se actualizan
  useEffect(() => {
    if (!noteFocused.current || pendingNote.current === null) setNote(saved?.note ?? '');
  }, [rec.id, saved?.note]);

  useEffect(() => {
    if (!autoFocusName) return;
    const t = setTimeout(() => { nameRef.current?.focus(); nameRef.current?.select(); }, 350);
    return () => clearTimeout(t);
  }, [autoFocusName, rec.id]);

  const changeNote = (v: string) => {
    setNote(v);
    a.onTyping();
    pendingNote.current = v;
    clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => {
      if (pendingNote.current !== null) a.onNote(pendingNote.current);
      pendingNote.current = null;
    }, 700);
  };

  const submitTodo = (e: FormEvent) => {
    e.preventDefault();
    const t = draft.trim();
    if (!t) return;
    setDraft('');
    a.onAddTodo(t);
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); a.onClose(); }
  };

  const doneCount = m.todos.filter((t) => t.done).length;
  const by = saved?.by;
  const byName = by ? (by === meId ? null : memberOf(by)?.name ?? 'tu pareja') : null;

  return (
    <aside className={`pm-sheet${tall ? ' tall' : ''}`} aria-label={rec.name} onKeyDown={onKey}>
      <button type="button" className="pm-sheet__grab" onClick={onToggleTall} aria-label={tall ? 'Reducir la hoja' : 'Ampliar la hoja'} aria-expanded={tall} />
      <div className="pm-sheet__scroll" ref={scrollRef}>
        <div className="pm-sh-head">
          <span className="pm-sh-flag" aria-hidden="true">{m.icon}</span>
          <div className="pm-sh-titles">
            <div className="pm-sh-kind">{m.kindLabel}{m.sub ? ` · ${m.sub}` : ''}</div>
            <h2 className="pm-sh-name">
              {m.editableName ? (
                <input ref={nameRef} value={rec.name} onChange={(e) => a.onRename(e.target.value)} aria-label="Nombre del sitio" maxLength={80} />
              ) : rec.name}
            </h2>
          </div>
          <button type="button" className="pm-close" onClick={a.onClose} aria-label="Cerrar">
            <Icon name="close" size={14} stroke={2.6} />
          </button>
        </div>

        <div className="pm-seg3" role="group" aria-label="Estado">
          <button type="button" data-s="visited" aria-pressed={s === 'visited'} onClick={() => a.onStatus('visited')}>
            <Icon name="check" size={14} stroke={3} />Hemos estado
          </button>
          <button type="button" data-s="wish" aria-pressed={s === 'wish'} onClick={() => a.onStatus('wish')}>
            <Icon name="star" size={14} stroke={2.2} />Queremos ir
          </button>
          <button type="button" data-s="" aria-pressed={!s} onClick={() => a.onStatus(null)}>Nada</button>
        </div>

        <div className="pm-meta">
          {saved && by ? (
            <>
              <Avatar member={memberOf(by)} mine={by === meId} />
              <span>{byName ? `Lo cambió ${byName}` : 'Lo cambiaste tú'} {ago(saved.updatedAt ?? saved.createdAt)}</span>
            </>
          ) : <span>Aún no lo habéis marcado</span>}
          {!s && m.derived && <span>· aparece como «{m.derived === 'visited' ? 'Hemos estado' : 'Queremos ir'}» por los sitios de dentro</span>}
        </div>

        {s === 'visited' && (
          <label className="pm-when">
            <span>Cuándo fuimos</span>
            <input type="month" value={saved?.visitedOn ?? ''} onChange={(e) => a.onWhen(e.target.value)} aria-label="Cuándo fuimos" />
          </label>
        )}

        {m.kids.length > 0 && (
          <section className="pm-sec">
            <h3 className="pm-sec__t">
              <span>Dentro de {rec.name}</span>
              <em>{m.kids.filter((k) => k.status === 'visited').length} visitados · {m.kids.filter((k) => k.status === 'wish').length} pendientes</em>
            </h3>
            <div className="pm-kids">
              {m.kids.slice(0, 14).map((k) => (
                <button type="button" key={k.id} className="pm-kid" onClick={() => a.onKid(k.id)}>
                  <i className={k.status === 'visited' ? 'v' : 'w'} aria-hidden="true" />{k.name}
                  <span className="sr-only">{k.status === 'visited' ? ', hemos estado' : ', queremos ir'}</span>
                </button>
              ))}
            </div>
          </section>
        )}

        {m.mains.length > 0 && (
          <section className="pm-sec">
            <h3 className="pm-sec__t"><span>Ciudades principales</span><em>toca una para marcarla</em></h3>
            <div className="pm-kids">
              {m.mains.map(({ city, status }) => (
                <button type="button" key={city.id} className="pm-kid" onClick={() => a.onCity(city)}>
                  <i className={status === 'visited' ? 'v' : status === 'wish' ? 'w' : 'n'} aria-hidden="true" />{city.name}
                  {status && <span className="sr-only">{status === 'visited' ? ', hemos estado' : ', queremos ir'}</span>}
                </button>
              ))}
            </div>
          </section>
        )}

        <section className="pm-sec">
          <h3 className="pm-sec__t"><span>Cosas que hacer</span><em>{doneCount}/{m.todos.length}</em></h3>
          <ul className="pm-todos">
            {m.todos.map((t) => (
              <li key={t.id} className={`pm-todo${t.done ? ' done' : ''}`}>
                <button type="button" className="pm-chk" aria-pressed={t.done} onClick={() => a.onToggleTodo(t.id)}
                  aria-label={t.done ? `Marcar «${t.text}» como pendiente` : `Marcar «${t.text}» como hecha`}>
                  <Icon name="check" size={14} stroke={3} />
                </button>
                <span className="t">{t.text}</span>
                <Avatar member={memberOf(t.by)} mine={t.by === meId} />
                <button type="button" className="pm-x" onClick={() => a.onDeleteTodo(t.id)} aria-label={`Quitar «${t.text}»`}>
                  <Icon name="close" size={14} stroke={2.6} />
                </button>
              </li>
            ))}
          </ul>
          <form className="pm-add" onSubmit={submitTodo}>
            <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Añadir algo que hacer allí" autoComplete="off"
              aria-label="Añadir algo que hacer" maxLength={200} />
            <button type="submit" disabled={!draft.trim()}>Añadir</button>
          </form>
        </section>

        <section className="pm-sec">
          <h3 className="pm-sec__t"><label htmlFor="pm-note">Notas</label></h3>
          <textarea id="pm-note" className="pm-notes" value={note} placeholder="Ideas, sitios para comer, cuándo ir…"
            onChange={(e) => changeNote(e.target.value)}
            onFocus={() => { noteFocused.current = true; }}
            onBlur={() => { noteFocused.current = false; }} />
          <div className="pm-typing" aria-live="polite">
            {m.typingText}
          </div>
        </section>

        <div className="pm-acts">
          {m.enterLabel && (
            <button type="button" className="pm-btn pm-btn--primary" onClick={a.onEnter}>{m.enterLabel}</button>
          )}
          {m.addCityLabel && (
            <button type="button" className="pm-btn" onClick={a.onAddCity}><Icon name="search" size={18} />{m.addCityLabel}</button>
          )}
          {m.canRemovePin && (
            <button type="button" className="pm-btn pm-btn--ghost pm-btn--danger" onClick={a.onRemovePin}>Quitar este pin</button>
          )}
        </div>
      </div>
    </aside>
  );
}
