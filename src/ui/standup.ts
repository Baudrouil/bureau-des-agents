// Le point d'équipe, pour de vrai : en réunion, chacun dit où il en est d'après ce qu'il a réellement fait
// (ses recherches, les pages lues, les fichiers écrits, son action du moment, son rapport). Rien n'est
// demandé aux agents : tout vient de ce que le bureau a déjà vu passer, donc ça ne coûte rien.
import { world } from '../engine/instance.ts';
import type { GatherKind } from '../engine/world.ts';
import { useOffice, type AgentView } from '../state/store.ts';
import { tidy } from './tidy.ts';

/** Une bulle se lit d'un coup d'œil. */
const MAX = 64;
const clip = (s: string, n = MAX) => {
  const t = s.replace(/[#*_`>|]/g, '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1).replace(/\s+\S*$/, '') + '…' : t;
};
const lower = (s: string) => (s ? s[0].toLowerCase() + s.slice(1) : s);
const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;

/** La première phrase utile d'un rapport (sans les titres). */
export function firstSentence(text: string) {
  const t = tidy(text).replace(/^\s*#+.*$/gm, '').replace(/[#*_`>|]/g, '').replace(/\s+/g, ' ').trim();
  const m = t.match(/^(.{12,}?[.!?])(\s|$)/);
  return m ? m[1] : t;
}

/** Une action « fraîche » : ce qu'il fait en ce moment (au-delà, il réfléchit ou attend). */
const NOW_MS = 90_000;

export interface Point {
  id: string;
  name: string;
  role: AgentView['role'];
  task: string;
  status: 'working' | 'reporting' | 'done' | 'failed' | 'asking';
  /** « 4 recherches, 6 pages lues, 1 fichier écrit » */
  done: string;
  /** ce qu'il fait en ce moment */
  now: string;
  /** ce qu'il a rendu (première phrase de son rapport) */
  report: string;
  files: string[];
}

/** Où en est un agent, d'après tout ce qu'il a fait depuis son arrivée. */
export function pointOf(a: AgentView): Point {
  const st = useOffice.getState();
  const count = (kinds: string[]) => a.acts.filter((x) => kinds.includes(x.kind)).length;
  const files = st.files.filter((f) => f.by === a.id).map((f) => f.name);
  const parts = [
    [count(['search']), 'recherche', 'recherches'],
    [count(['web']), 'page lue', 'pages lues'],
    [count(['read']), 'fichier lu', 'fichiers lus'],
    [files.length, 'fichier écrit', 'fichiers écrits'],
    [count(['bash']), 'commande', 'commandes'],
  ].filter(([n]) => (n as number) > 0).map(([n, one, many]) => plural(n as number, one as string, many as string));
  const asking = Object.values(st.asks).some((q) => q.who === a.id);
  const lastAt = a.act?.at ?? 0;
  const fresh = a.act && (st.replaying || Date.now() - lastAt < NOW_MS);
  return {
    id: a.id, name: a.name, role: a.role, task: a.task,
    status: asking ? 'asking' : a.status,
    done: parts.slice(0, 3).join(', '),
    now: fresh && a.act ? tidy(a.act.label) : '',
    report: a.report ? firstSentence(a.report) : '',
    files,
  };
}

/** Ce que dit l'agent quand c'est son tour (une phrase par bulle). */
function agentLines(p: Point, kind: GatherKind): string[] {
  const out: string[] = [];
  switch (p.status) {
    case 'done':
      out.push(clip(p.report ? `C’est rendu : ${lower(p.report)}` : `C’est rendu : ${p.task}`));
      if (p.files.length) out.push(clip(`J’ai livré ${p.files.slice(0, 2).join(' et ')}${p.files.length > 2 ? '…' : '.'}`));
      break;
    case 'failed':
      out.push(clip(`J’ai bloqué sur : ${p.task}`));
      if (p.done) out.push(clip(`J’avais fait : ${p.done}.`));
      break;
    case 'reporting':
      out.push(clip(`J’ai fini ${lower(p.task)}.`), 'Je rends mon rapport à Max.');
      break;
    case 'asking':
      out.push(clip(p.done ? `${p.task} : ${p.done}.` : `Je m’occupe de : ${p.task}`));
      out.push('Je suis bloqué : j’attends ta réponse.');
      break;
    default:
      out.push(clip(p.done ? `${p.task} : ${p.done}.` : `Je démarre : ${p.task}`));
      if (p.now) out.push(clip(`Là, ${lower(p.now)}`));
  }
  // à la machine à café, une seule phrase
  return kind === 'cafe' ? out.slice(0, 1) : out;
}

/** Ce que dit Max : l'avancée du plan en ouverture, la suite en conclusion. */
function chefLines(last: boolean, kind: GatherKind): string[] {
  const st = useOffice.getState();
  const plan = st.plan;
  const doneSteps = plan.filter((p) => p.status === 'completed').length;
  const current = plan.find((p) => p.status === 'in_progress');
  const next = plan.find((p) => p.status === 'pending');
  const team = st.order.map((id) => st.agents[id]).filter(Boolean);
  const working = team.filter((a) => a.status === 'working' || a.status === 'reporting').length;
  const delivered = team.filter((a) => a.status === 'done').length;
  const asks = Object.keys(st.asks).length;
  if (kind === 'cafe') return [clip(plan.length ? `Le plan avance : ${doneSteps} étape${doneSteps > 1 ? 's' : ''} sur ${plan.length}.` : `${plural(working, 'agent', 'agents')} au travail.`)];
  if (last) {
    if (asks) return [clip(`${plural(asks, 'demande t’attend', 'demandes t’attendent')} : réponds-leur !`), 'Merci à tous !'];
    if (team.length && !working) return ['Tout est rendu : je prépare la synthèse.'];
    if (current) return [clip(`On continue : ${lower(current.text)}`), 'Merci à tous !'];
    if (next) return [clip(`Ensuite : ${lower(next.text)}`), 'Merci à tous !'];
    return ['Merci à tous, au travail !'];
  }
  const out = [plan.length ? `Le plan : ${doneSteps} étape${doneSteps > 1 ? 's' : ''} faite${doneSteps > 1 ? 's' : ''} sur ${plan.length}.` : 'On fait le point.'];
  if (team.length) {
    const back = delivered ? plural(delivered, 'rapport rendu', 'rapports rendus') : 'Aucun rapport rendu';
    out.push(working ? `${back}, ${plural(working, 'agent', 'agents')} au travail.` : `${back}.`);
  }
  if (current) out.push(clip(`En ce moment : ${lower(current.text)}`));
  return out.map((l) => clip(l));
}

/** Branché sur le moteur : sans mission (les invités de passage), il garde ses phrases à lui. */
world.speech = (kind, id, last) => {
  const st = useOffice.getState();
  if (!st.mission) return null;
  if (id === 'chef') return chefLines(last, kind);
  const a = st.agents[id];
  return a ? agentLines(pointOf(a), kind) : null;
};
