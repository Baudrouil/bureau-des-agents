// Le compte rendu du point d'équipe : pendant la réunion (et après, tant que tu ne le fermes pas),
// ce que chacun a fait, ce qu'il fait en ce moment, ce qu'il a rendu, et qui attend ta réponse.
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { ROLES } from '../../shared/activity.ts';
import { world } from '../engine/instance.ts';
import { useOffice } from '../state/store.ts';
import { pointOf, type Point } from './standup.ts';

const STATUS: Record<Point['status'], [string, string]> = {
  working: ['Au travail', 'working'],
  reporting: ['Rend son rapport', 'working'],
  done: ['Rendu', 'done'],
  failed: ['Bloqué', 'failed'],
  asking: ['Attend ta réponse', 'asking'],
};

const useGathering = () => useSyncExternalStore((cb) => world.onRoster(cb), () => world.gathering?.kind ?? null);

export function MeetingNotes() {
  const kind = useGathering();
  const hasMission = useOffice((s) => !!s.mission);
  const [open, setOpen] = useState(false);
  // il s'ouvre au début d'une réunion ou d'un point d'équipe (pas à la pause café)
  useEffect(() => { if ((kind === 'reunion' || kind === 'cercle') && hasMission) setOpen(true); }, [kind, hasMission]);
  useEffect(() => { if (!hasMission) setOpen(false); }, [hasMission]);
  // qui a la parole change sans prévenir React : on regarde deux fois par seconde
  const [, tick] = useState(0);
  useEffect(() => {
    if (!open) return;
    const t = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(t);
  }, [open]);
  const plan = useOffice((s) => s.plan);
  const agents = useOffice(useShallow((s) => s.order.map((id) => s.agents[id]).filter(Boolean)));
  useOffice((s) => s.asks);
  useOffice((s) => s.files);
  if (!open || !hasMission) return null;

  const points = agents.map(pointOf);
  const speaker = world.gathering?.speaker ?? null;
  const done = plan.filter((p) => p.status === 'completed').length;
  const current = plan.find((p) => p.status === 'in_progress');
  const waiting = points.filter((p) => p.status === 'asking').length;

  return (
    <div className="notes" role="dialog" aria-label="Compte rendu du point d’équipe">
      <button className="close" onClick={() => setOpen(false)} aria-label="Fermer">×</button>
      <div className="notes-head">
        <b>📋 Point d’équipe</b>
        <span>{world.gathering ? 'en cours' : 'terminé'} · {new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</span>
      </div>
      {plan.length > 0 && (
        <div className={`notes-plan ${speaker === 'chef' ? 'speaking' : ''}`}>
          <div className="notes-bar"><i style={{ width: `${(done / plan.length) * 100}%` }} /></div>
          <span>Plan : {done}/{plan.length} étapes{current ? ` · en cours : ${current.text}` : ''}</span>
        </div>
      )}
      {waiting > 0 && <div className="notes-alert">🙋 {waiting > 1 ? `${waiting} agents attendent` : 'Un agent attend'} ta réponse.</div>}
      {points.length === 0 && <p className="notes-empty">L’équipe n’est pas encore arrivée.</p>}
      <ul>
        {points.map((p) => {
          const role = ROLES[p.role];
          const [label, cls] = STATUS[p.status];
          return (
            <li key={p.id} className={speaker === p.id ? 'speaking' : ''} style={{ ['--c' as string]: role.color }}>
              <div className="notes-who">
                <span className="notes-name">{role.icon} {p.name}</span>
                <span className={`notes-status ${cls}`}>{label}</span>
              </div>
              <div className="notes-task">{p.task}</div>
              {p.done && <div className="notes-line">✔ {p.done}</div>}
              {p.status === 'done' && p.report && <div className="notes-line">📄 {p.report}</div>}
              {p.status !== 'done' && p.now && <div className="notes-line">▶ {p.now}</div>}
              {p.files.length > 0 && <div className="notes-files">{p.files.join(' · ')}</div>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
