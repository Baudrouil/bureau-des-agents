// Animer l'équipe : rassembler les agents pour une réunion, une pause café ou un point d'équipe,
// puis les renvoyer à leur poste. Ce n'est que de la mise en scène : l'équipe continue son vrai travail.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { sfx } from '../audio/sfx.ts';
import { world } from '../engine/instance.ts';
import { GATHER_LABEL, type GatherKind } from '../engine/world.ts';
import { party } from './interact.ts';

export const GATHER_KEYS: Record<GatherKind, string> = { reunion: 'r', cafe: 'p', cercle: 'o' };
const ICON: Record<GatherKind, string> = { reunion: '📋', cafe: '☕', cercle: '⭕' };
const HINT: Record<GatherKind, string> = {
  reunion: 'Max au tableau, chacun dit ce qu’il fait',
  cafe: 'Tout le monde à la machine à café',
  cercle: 'Un tour de table au milieu du bureau',
};

/** Lance un rassemblement (ou y met fin s'il est déjà en cours). */
export function gatherNow(kind: GatherKind) {
  const again = world.gathering?.kind === kind;
  world.gather(kind);
  sfx(again ? 'click' : 'open');
}

export function backToWork() {
  if (!world.gathering) return;
  world.dismiss();
  sfx('click');
}

const useGathering = () => useSyncExternalStore((cb) => world.onRoster(cb), () => world.gathering?.kind ?? null);

export function GatherMenu() {
  const [open, setOpen] = useState(false);
  const current = useGathering();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [open]);

  const pick = (fn: () => void) => { fn(); setOpen(false); };

  return (
    <div className="gather" ref={ref}>
      <button className={`icon-btn ${current ? 'on' : ''}`} title="Animer l’équipe : réunion, pause café, point d’équipe" onClick={() => { sfx('click'); setOpen(!open); }}>🗣️</button>
      {open && (
        <div className="gather-menu" role="menu">
          <div className="gather-title">Animer l’équipe</div>
          {(Object.keys(GATHER_LABEL) as GatherKind[]).map((k) => (
            <button key={k} role="menuitem" className={current === k ? 'on' : ''} onClick={() => pick(() => gatherNow(k))}>
              <span className="gather-icon">{ICON[k]}</span>
              <span className="gather-text"><b>{GATHER_LABEL[k]}</b><small>{HINT[k]}</small></span>
              <kbd>{GATHER_KEYS[k].toUpperCase()}</kbd>
            </button>
          ))}
          <button role="menuitem" onClick={() => pick(party)}>
            <span className="gather-icon">🪩</span>
            <span className="gather-text"><b>Fête</b><small>La boule à facettes, et tout le monde danse</small></span>
          </button>
          <button role="menuitem" className="gather-back" disabled={!current} onClick={() => pick(backToWork)}>
            <span className="gather-icon">💼</span>
            <span className="gather-text"><b>Au travail !</b><small>Chacun retourne à son poste</small></span>
            <kbd>{current ? GATHER_KEYS[current].toUpperCase() : '—'}</kbd>
          </button>
          <p className="gather-note">Juste de la mise en scène : l’équipe continue son vrai travail.</p>
        </div>
      )}
    </div>
  );
}
