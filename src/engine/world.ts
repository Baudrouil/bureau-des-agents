// Le monde du bureau : les robots, ce qu'ils font, où ils vont. Chaque événement venu de Claude Code
// devient une petite mise en scène : un membre de l'équipe arrive par la porte, va à son bureau, tape
// ou lit selon ce qu'il fait vraiment, se lève pour rendre son rapport au chef, puis repart.
import type { ActKind, OfficeEvent, PlanItem, Role } from '../../shared/protocol.ts';
import { Cat } from './cat.ts';
import { Fx } from './fx.ts';
import { iconFor } from './icons.ts';
import { CHEF_SEAT, SEATS, SPOTS, T, WINDOWS, tileFeet, walkGrid, type Seat } from './layout.ts';
import { findPath, type Tile } from './path.ts';
import type { Dir, Eyes, Pose } from './robots.ts';

type Pt = { x: number; y: number };

/** g : la tâche fait partie d'un rassemblement (on l'annule si l'agent doit partir). */
type Task = (
  | { t: 'walk'; tile: Tile; face?: Dir; then?: Pt }
  | { t: 'slide'; to: Pt; face?: Dir; speed?: number }
  | { t: 'sit'; seat: Seat }
  | { t: 'stand' }
  | { t: 'wait'; ms: number; pose?: Pose; dir?: Dir; eyes?: Eyes }
  | { t: 'call'; fn: () => void }
  | { t: 'fade'; to: number; ms: number }
  /** il reste à sa place de réunion tant que le rassemblement dure */
  | { t: 'hold'; key: number; dir: Dir }
) & { g?: true };

/** Les rassemblements : la réunion au tableau, la pause café, le point d'équipe en cercle. */
export type GatherKind = 'reunion' | 'cafe' | 'cercle';

export interface Gathering {
  kind: GatherKind;
  key: number;
  /** qui y participe (Max compris) */
  ids: string[];
  /** l'ordre de parole (réunion et cercle : chacun son tour, Max ouvre et ferme) */
  turns: string[];
  turn: number;
  speaker: string | null;
  line: string;
  /** la suite de ce que dit celui qui a la parole (une phrase par bulle) */
  pending: string[];
  nextTurn: number;
  /** la fin prévue (le café), ou celle qui suit le mot de la fin */
  until: number;
  /** les invités venus pour l'occasion (bureau vide) : ils repartent après */
  guests: string[];
}

export const GATHER_LABEL: Record<GatherKind, string> = { reunion: 'Réunion au tableau', cafe: 'Pause café', cercle: 'Point d’équipe' };

/** le temps de lire une bulle */
const LINE_S = 3.2;
const CAFE_S = 24;
const MAX_GATHER_S = 150;

/**
 * Ce que dit chacun en réunion, d'après le vrai état de la mission (fourni par l'interface, qui le connaît).
 * Renvoie une phrase par bulle, ou null pour la phrase par défaut.
 */
export type Speech = (kind: GatherKind, id: string, last: boolean) => string[] | null;

const CAFE_LINES = [
  'Un café, et ça repart !', 'Quelqu’un a vu le chat ?', 'Ce jukebox, quelle pépite.', 'Encore un petit noir ?',
  'Max, on a droit aux croissants ?', 'Mon rapport sera prêt avant ce café.', 'J’ai lu 40 pages ce matin.',
  'Qui a laissé la plante sans eau ?', 'Je reprends un sucre.', 'On fait une soirée vendredi ?',
];
const ROLE_LINES: Record<Role, string> = {
  chef: 'Je garde le plan à jour.', recherche: 'Je fouille internet pour toi.', code: 'Le code tourne, promis.',
  design: 'J’ai trois idées de couleurs.', redaction: 'Le texte est presque prêt.', analyse: 'Les chiffres parlent.', renfort: 'Je donne un coup de main.',
};
const GUESTS: [string, Role, string][] = [['guest-1', 'recherche', 'Iris'], ['guest-2', 'code', 'Ada'], ['guest-3', 'design', 'Frida'], ['guest-4', 'redaction', 'Colette'], ['guest-5', 'analyse', 'Marie']];

const cutLine = (s: string, n = 60) => (s.length > n ? s.slice(0, n - 1).replace(/\s+\S*$/, '') + '…' : s);

/** La direction pour regarder un point. */
function faceTo(from: Tile, to: Pt | Tile): Dir {
  const tx = Array.isArray(to) ? to[0] : to.x, ty = Array.isArray(to) ? to[1] : to.y;
  const dx = tx - from[0], dy = ty - from[1];
  if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) return 'down';
  return Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up';
}

const WALK_SPEED = 58; // pixels par seconde

export class Actor {
  id: string;
  role: Role;
  name: string;
  x: number;
  y: number;
  dir: Dir = 'down';
  pose: Pose = 'stand';
  frame = 0;
  eyes: Eyes = 'open';
  seat: Seat | null = null;
  seated = false;
  standSpot: Tile | null = null;
  tasks: Task[] = [];
  cur: Task | null = null;
  curT = 0;
  path: Pt[] = [];
  moving = false;
  alpha = 1;
  act: ActKind | null = null;
  actAt = -99;
  thinkAt = -99;
  carrying = false;
  asks = 0;
  cheerUntil = 0;
  happyUntil = 0;
  sadUntil = 0;
  reported = false;
  delivered = false;
  left = false;
  gone = false;
  animT = 0;
  nextBlink = 1 + Math.random() * 3;
  blinkUntil = 0;
  nextLook = 2 + Math.random() * 3;
  look: Eyes = 'open';
  lookUntil = 0;
  deliverSpot = -1;

  constructor(id: string, role: Role, name: string, x: number, y: number) {
    this.id = id;
    this.role = role;
    this.name = name;
    this.x = x;
    this.y = y;
  }

  get tile(): Tile {
    if (this.seated && this.seat) return this.seat.tile;
    return [Math.max(0, Math.floor(this.x / T)), Math.max(0, Math.min(15, Math.floor((this.y - 2) / T)))];
  }

  /** Le haut de la tête (pour accrocher les bulles). */
  get head(): Pt { return { x: this.x, y: this.y - 22 }; }

  get busy() { return !!this.cur || this.tasks.length > 0; }
}

export class World {
  actors = new Map<string, Actor>();
  fx = new Fx();
  grid = walkGrid();
  private seatOf = new Map<string, string>();
  private deliverTaken = new Set<number>();
  time = 0;
  speed = 1;
  /** les rapports posés sur le bureau du chef */
  inbox = 0;
  printUntil = 0;
  boardUntil = 0;
  missionActive = false;
  plan: PlanItem[] = [];
  /** qui fait quoi : écrit au tableau, coché quand l'agent a rendu son travail */
  assignments: { id: string; role: Role; name: string; task: string; status: 'working' | 'done' | 'failed' }[] = [];
  private planSize = -1;
  // ── la vie du bureau (et ses œufs de Pâques) ──
  cat = new Cat();
  /** la couleur du néon (clique dessus pour en changer) */
  neonIndex = 0;
  /** les meubles qui frémissent (plantes…) : identifiant → jusqu'à quand */
  wiggles = new Map<string, number>();
  /** les lampes éteintes */
  lampsOff = new Set<string>();
  /** le mode soirée (boule à facettes, tout le monde danse) */
  discoUntil = 0;
  /** la musique du jukebox : est-ce qu'elle joue, et l'énergie des basses (0 à 1) */
  musicOn = false;
  musicLevel = 0;
  bobUntil = 0;
  private noteAt = 0;
  private steamAt = 0;
  private waveAt = 6;
  /** le rassemblement en cours (null = chacun à son poste) */
  gathering: Gathering | null = null;
  speech: Speech | null = null;
  private gatherKey = 0;
  rosterVersion = 0;
  private rosterListeners = new Set<() => void>();

  constructor() {
    this.resetAll();
  }

  get chef() { return this.actors.get('chef')!; }

  onRoster(fn: () => void) { this.rosterListeners.add(fn); return () => this.rosterListeners.delete(fn); }
  private rosterChanged() {
    this.rosterVersion++;
    for (const fn of this.rosterListeners) fn();
  }

  /** Le bureau vide, Max à l'accueil (début, nouvelle mission, rediffusion). */
  resetAll() {
    this.actors.clear();
    this.seatOf.clear();
    this.deliverTaken.clear();
    this.fx = new Fx();
    this.inbox = 0;
    this.printUntil = 0;
    this.boardUntil = 0;
    this.missionActive = false;
    this.plan = [];
    this.assignments = [];
    this.planSize = -1;
    this.gathering = null;
    const p = SPOTS.receptionPx;
    this.actors.set('chef', new Actor('chef', 'chef', 'Max', p.x, p.y));
    this.rosterChanged();
  }

  // ── Les tâches ──
  private queue(a: Actor, ...tasks: Task[]) { a.tasks.push(...tasks); }

  private startTask(a: Actor, task: Task) {
    a.curT = 0;
    switch (task.t) {
      case 'walk': {
        if (a.seated) { a.seated = false; this.standUp(a); }
        const tiles = findPath(this.grid, a.tile, task.tile);
        a.path = (tiles ?? [task.tile]).map(tileFeet);
        if (task.then) a.path.push(task.then);
        break;
      }
      case 'slide':
        a.path = [task.to];
        break;
      case 'sit':
        a.path = [{ x: task.seat.x, y: task.seat.y }];
        break;
      case 'stand':
        if (a.seated) { a.seated = false; this.standUp(a); }
        break;
    }
  }

  private standUp(a: Actor) {
    if (!a.seat) return;
    const f = tileFeet(a.seat.tile);
    a.x = f.x + (a.seat.x - f.x > 4 ? 6 : 0);
    a.y = f.y;
  }

  /** Avance une tâche. Renvoie vrai quand elle est finie. */
  private runTask(a: Actor, task: Task, dt: number): boolean {
    switch (task.t) {
      case 'walk':
      case 'slide':
      case 'sit': {
        const speed = (task.t === 'slide' && task.speed) || (task.t === 'sit' ? 30 : WALK_SPEED);
        let budget = speed * dt;
        while (budget > 0 && a.path.length) {
          const p = a.path[0];
          const dx = p.x - a.x, dy = p.y - a.y;
          const d = Math.hypot(dx, dy);
          if (d > 0.01 && task.t !== 'sit') a.dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up';
          if (d <= budget) { a.x = p.x; a.y = p.y; a.path.shift(); budget -= d; }
          else { a.x += (dx / d) * budget; a.y += (dy / d) * budget; budget = 0; }
        }
        a.moving = a.path.length > 0 && task.t !== 'sit';
        if (a.path.length) return false;
        a.moving = false;
        if (task.t === 'sit') { a.seated = true; a.seat = task.seat; a.dir = 'down'; }
        else if (task.face) a.dir = task.face;
        return true;
      }
      case 'stand':
        return true;
      case 'hold':
        a.dir = task.dir;
        return !this.gathering || this.gathering.key !== task.key || a.left;
      case 'wait':
        if (task.dir) a.dir = task.dir;
        return a.curT * 1000 >= task.ms;
      case 'call':
        task.fn();
        return true;
      case 'fade': {
        const step = dt / Math.max(0.05, task.ms / 1000);
        a.alpha = task.to > a.alpha ? Math.min(task.to, a.alpha + step) : Math.max(task.to, a.alpha - step);
        return a.alpha === task.to;
      }
    }
  }

  // ── Les places ──
  private assignSeat(role: Role): Seat | null {
    const free = (r: Role | null) => SEATS.find((s) => (r === null || s.role === r) && !this.seatOf.has(s.id)) ?? null;
    return free(role) ?? (role === 'renfort' ? free(null) : null);
  }

  private overflowSpot(): Tile {
    const used = new Set([...this.actors.values()].map((a) => a.standSpot?.join(',')).filter(Boolean));
    return SPOTS.overflow.find((t) => !used.has(t.join(','))) ?? SPOTS.overflow[0];
  }

  private nearestWindow(a: Actor): Pt {
    const w = a.x < 176 ? WINDOWS[0] : WINDOWS[1];
    return { x: w.x + w.w / 2, y: w.y + w.h - 4 };
  }

  /** Les rapports se posent ici, dans la corbeille du bureau du chef. */
  get inboxPt(): Pt { return { x: 9 * T + 52, y: 7 * T - 2 }; }
  get printerPt(): Pt { return { x: 12 * T + 8, y: 4 * T - 4 }; }

  // ── Les événements ──
  apply(ev: OfficeEvent, live: boolean) {
    const chef = this.chef;
    switch (ev.k) {
      case 'start':
        this.missionActive = true;
        chef.thinkAt = this.time;
        if (live) {
          if (!chef.seated && !chef.busy) this.queue(chef, { t: 'wait', ms: 500, pose: 'wave', dir: 'down' }, { t: 'walk', tile: CHEF_SEAT.tile }, { t: 'sit', seat: CHEF_SEAT });
          else if (!chef.seated) this.queue(chef, { t: 'walk', tile: CHEF_SEAT.tile }, { t: 'sit', seat: CHEF_SEAT });
        } else this.snapSeat(chef, CHEF_SEAT);
        break;
      case 'think': {
        const a = this.actors.get(ev.who);
        if (a) a.thinkAt = this.time;
        break;
      }
      case 'plan': {
        this.plan = ev.items;
        const n = ev.items.length;
        const fresh = n !== this.planSize;
        this.planSize = n;
        if (live && fresh) {
          // Max va écrire le plan au tableau
          chef.tasks = chef.tasks.filter((t) => t.t !== 'sit');
          this.queue(chef,
            { t: 'walk', tile: SPOTS.board, face: 'up', then: SPOTS.boardPx },
            { t: 'call', fn: () => { this.boardUntil = this.time + 1.6; } },
            { t: 'wait', ms: 1600, pose: 'write', dir: 'up' },
            { t: 'call', fn: () => { this.fx.sparkle(SPOTS.boardPx.x, 24, 10, '#ffffff'); } },
            { t: 'walk', tile: CHEF_SEAT.tile },
            { t: 'sit', seat: CHEF_SEAT },
          );
        } else if (live) {
          this.fx.sparkle(SPOTS.boardPx.x + (Math.random() - 0.5) * 60, 22, 5, '#3ddc97');
        }
        break;
      }
      case 'hire': {
        if (this.actors.has(ev.id)) break;
        const seat = this.assignSeat(ev.role);
        const a = new Actor(ev.id, ev.role, ev.name, SPOTS.doorOut.x - 8 + Math.random() * 16, SPOTS.doorOut.y);
        if (!this.assignments.some((x) => x.id === ev.id)) this.assignments.push({ id: ev.id, role: ev.role, name: ev.name, task: ev.task, status: 'working' });
        if (seat) { this.seatOf.set(seat.id, a.id); a.seat = seat; }
        else a.standSpot = this.overflowSpot();
        this.actors.set(a.id, a);
        this.rosterChanged();
        if (live) {
          a.alpha = 0;
          a.dir = 'up';
          this.fx.beam(SPOTS.doorOut.x, 15 * T + 10);
          this.queue(a,
            { t: 'fade', to: 1, ms: 250 },
            { t: 'slide', to: tileFeet(SPOTS.door), speed: 40 },
          );
          if (seat) this.queue(a, { t: 'walk', tile: seat.tile }, { t: 'sit', seat });
          else this.queue(a, { t: 'walk', tile: a.standSpot!, face: 'down' });
          // Max se tourne vers celui qu'il appelle
          chef.happyUntil = this.time + 0.8;
        } else if (seat) this.snapSeat(a, seat);
        else { const f = tileFeet(a.standSpot!); a.x = f.x; a.y = f.y; }
        break;
      }
      case 'act': {
        const a = this.actors.get(ev.who);
        if (!a) break;
        a.act = ev.kind;
        a.actAt = this.time;
        if (!live) break;
        this.fx.floatIcon(a.x + (a.seated ? 0 : 1), a.y - 24, iconFor(ev.kind));
        if (ev.kind === 'search' || ev.kind === 'web') this.fx.data(this.nearestWindow(a), { x: a.x, y: a.y - 8 }, ev.kind === 'web' ? '#3ddc97' : '#7fd6ff');
        break;
      }
      case 'report': {
        const a = this.actors.get(ev.who);
        if (!a || a.reported) break;
        a.reported = true;
        if (live) this.deliver(a);
        else this.inbox++;
        break;
      }
      case 'leave': {
        const asg = this.assignments.find((x) => x.id === ev.who);
        if (asg) asg.status = ev.ok ? 'done' : 'failed';
        const a = this.actors.get(ev.who);
        if (!a || a.left) break;
        a.left = true;
        if (!live) { this.remove(a); break; }
        if (ev.ok && !a.reported) { a.reported = true; this.deliver(a); }
        if (!ev.ok) a.sadUntil = this.time + 2;
        this.exit(a);
        break;
      }
      case 'file':
        if (live) {
          this.printUntil = this.time + 1.8;
          this.fx.floatIcon(this.printerPt.x, this.printerPt.y - 6, 'paper');
        }
        break;
      case 'ask': {
        const a = this.actors.get(ev.who) ?? chef;
        a.asks++;
        if (live) this.fx.floatIcon(a.x, a.y - 26, 'alert');
        break;
      }
      case 'ask_done':
        for (const a of this.actors.values()) if (a.asks > 0) { a.asks = Math.max(0, a.asks - 1); break; }
        break;
      case 'end':
        this.missionActive = false;
        if (this.gathering) this.dismiss();
        for (const a of this.actors.values()) if (a !== chef && !a.left) { a.left = true; if (live) this.exit(a); else this.remove(a); }
        if (live) {
          if (ev.ok) { this.fx.rain(22 * T); chef.happyUntil = this.time + 3; }
          chef.tasks = [];
          this.queue(chef,
            { t: 'walk', tile: SPOTS.reception, then: SPOTS.receptionPx },
            { t: 'wait', ms: 100, dir: 'down' },
            { t: 'call', fn: () => {
              if (ev.ok) {
                chef.cheerUntil = this.time + 2.6;
                this.fx.confetti(chef.x, chef.y - 20, 60);
              } else chef.sadUntil = this.time + 2.5;
            } },
          );
        } else {
          chef.tasks = [];
          chef.cur = null;
          chef.seated = false;
          chef.x = SPOTS.receptionPx.x;
          chef.y = SPOTS.receptionPx.y;
          chef.dir = 'down';
        }
        break;
      case 'error':
        chef.sadUntil = this.time + 2;
        break;
    }
  }

  private snapSeat(a: Actor, seat: Seat) {
    a.tasks = [];
    a.cur = null;
    a.seat = seat;
    a.seated = true;
    a.x = seat.x;
    a.y = seat.y;
    a.dir = 'down';
    a.alpha = 1;
  }

  /** Il se lève, prend son rapport et va le poser sur le bureau du chef. */
  private deliver(a: Actor) {
    let spot = SPOTS.deliver.findIndex((_, i) => !this.deliverTaken.has(i));
    if (spot < 0) spot = Math.floor(Math.random() * SPOTS.deliver.length);
    this.deliverTaken.add(spot);
    a.deliverSpot = spot;
    this.queue(a,
      { t: 'stand' },
      { t: 'call', fn: () => { a.carrying = true; } },
      { t: 'walk', tile: SPOTS.deliver[spot], face: 'up' },
      { t: 'call', fn: () => {
        a.carrying = false;
        this.fx.paper({ x: a.x, y: a.y - 12 }, this.inboxPt, () => { this.inbox++; this.fx.sparkle(this.inboxPt.x, this.inboxPt.y, 6, '#ffd2a8'); });
        a.happyUntil = this.time + 1.2;
        this.chef.happyUntil = this.time + 1.2;
      } },
      { t: 'wait', ms: 700, dir: 'up' },
      { t: 'call', fn: () => { this.deliverTaken.delete(spot); a.delivered = true; } },
    );
  }

  /** Il repart par la porte (et libère son bureau). */
  private exit(a: Actor) {
    // s'il était en réunion, il n'y retourne pas : il part directement
    a.tasks = a.tasks.filter((t) => !t.g);
    if (a.cur?.g) { a.cur = null; a.moving = false; a.path = []; }
    this.queue(a,
      { t: 'call', fn: () => { if (a.seat) this.seatOf.delete(a.seat.id); } },
      { t: 'walk', tile: SPOTS.door },
      { t: 'call', fn: () => this.fx.beam(SPOTS.doorOut.x, 15 * T + 10) },
      { t: 'slide', to: { x: a.x, y: SPOTS.doorOut.y }, speed: 40 },
      { t: 'fade', to: 0, ms: 200 },
      { t: 'call', fn: () => this.remove(a) },
    );
  }

  private remove(a: Actor) {
    if (a.seat && this.seatOf.get(a.seat.id) === a.id) this.seatOf.delete(a.seat.id);
    if (a.deliverSpot >= 0) this.deliverTaken.delete(a.deliverSpot);
    a.gone = true;
    this.actors.delete(a.id);
    this.rosterChanged();
  }

  // ── Une image ──
  /** Fait avancer le monde. Renvoie vrai si quelque chose bouge (pour savoir à quel rythme redessiner). */
  update(dtReal: number): boolean {
    const dt = Math.min(0.1, dtReal) * this.speed;
    this.time += dt;
    this.fx.update(dt);
    let moving = this.fx.busy || this.time < this.printUntil || this.time < this.boardUntil;
    const chef = this.chef;
    // la vapeur du café
    if (this.time > this.steamAt) { this.steamAt = this.time + 0.35; this.fx.steam(16 * T + 11, 13 * T + 4); }
    // le chat
    if (this.cat.update(dt, this.time, this.grid, (x, y) => this.fx.floatIcon(x, y, 'zzz'))) moving = true;
    // le jukebox : des notes qui s'envolent quand il joue
    if (this.musicOn && this.time > this.noteAt) {
      this.noteAt = this.time + 0.7 + Math.random() * 0.5;
      this.fx.floatIcon(14 * T + 10 + Math.random() * 12, 13 * T + 2, Math.random() < 0.5 ? 'note' : 'note2');
    }
    if (this.musicOn) moving = true;
    // le mode soirée : des étincelles, et tout le monde danse
    if (this.time < this.discoUntil) {
      moving = true;
      if (Math.random() < 0.25) this.fx.sparkle(32 + Math.random() * 288, 60 + Math.random() * 160, 2, ['#ff6fa8', '#4fb3ff', '#ffd166', '#3ddc97', '#ff8a3d'][Math.floor(Math.random() * 5)]);
    }
    for (const until of this.wiggles.values()) if (until > this.time) moving = true;
    for (const a of this.actors.values()) {
      if (a.id.startsWith('demo-') && this.time - a.actAt > 2 + Math.random() * 3) {
        const kinds: ActKind[] = a.role === 'recherche' ? ['search', 'web'] : a.role === 'code' ? ['write', 'bash'] : a.role === 'analyse' ? ['read', 'write'] : ['write', 'edit'];
        a.act = kinds[Math.floor(Math.random() * kinds.length)];
        a.actAt = this.time;
        this.fx.floatIcon(a.x, a.y - 24, iconFor(a.act));
      }
    }
    // Max salue de temps en temps quand il attend à l'accueil
    if (!this.missionActive && !chef.busy && !chef.seated && this.time > this.waveAt) {
      this.waveAt = this.time + 9 + Math.random() * 6;
      this.queue(chef, { t: 'wait', ms: 1200, pose: 'wave', dir: 'down' });
    }
    if (this.gathering) { this.runGathering(this.gathering); moving = true; }
    for (const a of [...this.actors.values()]) {
      if (!a.cur && a.tasks.length) { a.cur = a.tasks.shift()!; this.startTask(a, a.cur); }
      if (a.cur) {
        const task = a.cur;
        a.curT += dt;
        if (this.runTask(a, task, dt) && a.cur === task) a.cur = null;
      }
      this.animate(a, dt);
      if (a.moving || a.cur || a.seated || a.cheerUntil > this.time) moving = true;
    }
    return moving;
  }

  // ── Les rassemblements (tu les lances depuis la barre du haut, ou avec R, P et O) ──
  /** Rassemble l'équipe. Relancer le même rassemblement renvoie tout le monde au travail. */
  gather(kind: GatherKind) {
    const prev = this.gathering;
    if (prev?.kind === kind) { this.dismiss(); return; }
    // on enchaîne : tout le monde va directement au nouveau rassemblement (les invités restent)
    if (prev) this.cancel(prev);
    const key = ++this.gatherKey;
    const chef = this.chef;
    let team = [...this.actors.values()].filter((a) => a !== chef && !a.left && !a.gone);
    const guests = prev ? prev.guests.filter((id) => this.actors.has(id)) : [];
    if (!team.length && !this.missionActive) {
      // le bureau est vide : quelques collègues passent pour l'occasion, puis repartent
      GUESTS.forEach(([id, role, name], i) => {
        if (this.actors.has(id)) return;
        const a = new Actor(id, role, name, SPOTS.doorOut.x - 8 + Math.random() * 16, SPOTS.doorOut.y);
        a.alpha = 0;
        a.dir = 'up';
        this.actors.set(id, a);
        this.queue(a,
          { t: 'wait', ms: i * 450 },
          { t: 'call', fn: () => this.fx.beam(SPOTS.doorOut.x, 15 * T + 10) },
          { t: 'fade', to: 1, ms: 250 },
          { t: 'slide', to: tileFeet(SPOTS.door), speed: 40 },
        );
        guests.push(id);
      });
      team = guests.map((id) => this.actors.get(id)!);
    }
    const g: Gathering = {
      kind, key, ids: [], turns: [], turn: 0, speaker: null, line: '', pending: [], nextTurn: this.time + 1,
      until: this.time + (kind === 'cafe' ? CAFE_S + 8 : MAX_GATHER_S), guests,
    };
    this.gathering = g;
    if (!team.length) {
      // en pleine mission, mais personne n'est encore arrivé
      g.speaker = chef.id;
      g.line = 'Personne à réunir : l’équipe n’est pas encore arrivée.';
      g.until = this.time + 3.5;
      this.rosterChanged();
      return;
    }

    // les places : Max au tableau pour la réunion, tout le monde en rond pour le reste
    const taken = new Set<string>();
    const place = (a: Actor, tile: Tile, face: Dir, then?: Pt) => {
      taken.add(tile.join(','));
      g.ids.push(a.id);
      this.queue(a,
        { t: 'walk', tile, face, then, g: true },
        { t: 'hold', key, dir: face, g: true },
        { t: 'call', fn: () => this.goBack(a, guests.includes(a.id)), g: true },
      );
    };
    if (kind === 'reunion') {
      place(chef, SPOTS.board, 'down', SPOTS.boardPx);
      for (const [a, tile] of this.spotsAround([10, 5], team, taken)) place(a, tile, faceTo(tile, { x: 10.5, y: 3 }));
    } else {
      const center: Tile = kind === 'cafe' ? [17, 13] : [10, 10];
      const look: Pt = kind === 'cafe' ? { x: 17, y: 14 } : { x: center[0], y: center[1] };
      if (kind === 'cercle') taken.add(center.join(','));
      for (const [a, tile] of this.spotsAround(center, [chef, ...team], taken)) place(a, tile, faceTo(tile, look));
    }
    if (kind !== 'cafe') g.turns = [chef.id, ...team.map((a) => a.id), chef.id];
    this.rosterChanged();
  }

  /** Fin du rassemblement : chacun retourne à son poste (les invités repartent par la porte). */
  dismiss() {
    const g = this.gathering;
    if (!g) return;
    // ceux qui étaient encore en route font demi-tour : il ne reste que le retour au poste
    this.stopGathering(g, true);
    this.chef.happyUntil = this.time + 1;
    this.rosterChanged();
  }

  /** Arrête un rassemblement sans renvoyer personne à son poste (on en enchaîne un autre). */
  private cancel(g: Gathering) { this.stopGathering(g, false); }

  private stopGathering(g: Gathering, goBack: boolean) {
    this.gathering = null;
    for (const id of g.ids) {
      const a = this.actors.get(id);
      if (!a) continue;
      a.tasks = a.tasks.filter((t) => !t.g || (goBack && t.t === 'call'));
      if (a.cur?.g && a.cur.t !== 'call') { a.cur = null; a.moving = false; a.path = []; }
    }
  }

  private goBack(a: Actor, guest: boolean) {
    if (guest) { a.left = true; this.exit(a); return; }
    let back: Task[] = [];
    if (a === this.chef) {
      back = this.missionActive
        ? [{ t: 'walk', tile: CHEF_SEAT.tile }, { t: 'sit', seat: CHEF_SEAT }]
        : [{ t: 'walk', tile: SPOTS.reception, then: SPOTS.receptionPx }, { t: 'wait', ms: 100, dir: 'down' }];
    } else if (a.seat) back = [{ t: 'walk', tile: a.seat.tile }, { t: 'sit', seat: a.seat }];
    else if (a.standSpot) back = [{ t: 'walk', tile: a.standSpot, face: 'down' }];
    // avant ce qui l'attendait déjà (rendre un rapport…)
    a.tasks.unshift(...back);
  }

  /** Des cases libres autour d'un point, de la plus proche à la plus lointaine (jamais une chaise). */
  private spotsAround(center: Tile, who: Actor[], taken: Set<string>): [Actor, Tile][] {
    const chairs = new Set([...SEATS.map((s) => s.tile.join(',')), CHEF_SEAT.tile.join(',')]);
    const seen = new Set([center.join(',')]);
    const queue: Tile[] = [center];
    const free: Tile[] = [];
    while (queue.length && free.length < who.length) {
      const [x, y] = queue.shift()!;
      const k = `${x},${y}`;
      if (!taken.has(k) && !chairs.has(k) && y <= 13) free.push([x, y]);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const n: Tile = [x + dx, y + dy];
        const nk = n.join(',');
        if (seen.has(nk) || !this.grid[n[1]]?.[n[0]]) continue;
        seen.add(nk);
        queue.push(n);
      }
    }
    return who.slice(0, free.length).map((a, i) => [a, free[i]]);
  }

  /** Les tours de parole, et la fin du rassemblement. */
  private runGathering(g: Gathering) {
    const t = this.time;
    if (t > g.until) { this.dismiss(); return; }
    if (t < g.nextTurn) return;
    // celui qui a la parole n'a pas fini : sa phrase suivante
    if (g.pending.length && g.speaker && this.actors.has(g.speaker)) { g.line = g.pending.shift()!; g.nextTurn = t + LINE_S; return; }
    g.pending = [];
    const arrived = (id: string) => { const a = this.actors.get(id); return !!a && a.cur?.t === 'hold' && a.cur.key === g.key; };
    if (g.kind === 'cafe') {
      const here = g.ids.filter(arrived);
      if (!here.length) { g.nextTurn = t + 0.5; return; }
      const others = here.filter((id) => id !== g.speaker);
      const pool = others.length ? others : here;
      const id = pool[Math.floor(Math.random() * pool.length)];
      g.speaker = id;
      // à la machine à café, chacun glisse où il en est (une phrase), ou papote s'il n'y a pas de mission
      g.line = this.speech?.('cafe', id, false)?.[0] ?? CAFE_LINES[Math.floor(Math.random() * CAFE_LINES.length)];
      g.nextTurn = t + LINE_S + 0.6;
      const a = this.actors.get(id)!;
      if (Math.random() < 0.5) this.fx.floatIcon(a.x, a.y - 24, 'coffee');
      return;
    }
    // réunion et point d'équipe : chacun son tour (on saute ceux qui sont partis)
    while (g.turn < g.turns.length && !g.ids.includes(g.turns[g.turn])) g.turn++;
    while (g.turn < g.turns.length && !this.actors.has(g.turns[g.turn])) g.turn++;
    if (g.turn >= g.turns.length) { g.speaker = null; g.until = Math.min(g.until, t + 0.8); return; }
    const id = g.turns[g.turn];
    if (!arrived(id)) { g.nextTurn = t + 0.4; return; }
    const last = g.turn === g.turns.length - 1;
    const lines = this.speech?.(g.kind, id, last) ?? [this.lineFor(g, id, last)];
    g.speaker = id;
    g.line = lines[0] ?? '…';
    g.pending = lines.slice(1);
    g.turn++;
    g.nextTurn = t + LINE_S;
  }

  /** La phrase par défaut (sans mission : les invités de passage). */
  private lineFor(g: Gathering, id: string, last: boolean): string {
    if (id === 'chef') {
      if (last) return 'Merci à tous, au travail !';
      const step = this.plan.find((p) => p.status === 'in_progress') ?? this.plan.find((p) => p.status === 'pending');
      if (step) return cutLine(`On en est à : ${step.text}`);
      return g.kind === 'reunion' ? 'Point d’équipe : chacun dit où il en est.' : 'Petit tour de table rapide !';
    }
    const asg = this.assignments.find((x) => x.id === id);
    if (asg) {
      if (asg.status === 'done') return cutLine(`C’est rendu : ${asg.task}`);
      if (asg.status === 'failed') return cutLine(`J’ai bloqué sur : ${asg.task}`);
      return cutLine(`Je m’occupe de : ${asg.task}`);
    }
    const a = this.actors.get(id);
    return ROLE_LINES[a?.role ?? 'renfort'];
  }

  // ── Les petits gestes du bureau (quand on clique sur les objets) ──
  neonNext() {
    this.neonIndex = (this.neonIndex + 1) % 5;
    this.fx.sparkle(97 + 12, 11 + 11, 10, '#ffffff');
  }

  wiggle(id: string, x: number, y: number) {
    this.wiggles.set(id, this.time + 1.1);
    this.fx.sparkle(x, y, 6, '#86cf7c');
  }

  coffee() {
    for (let i = 0; i < 12; i++) this.fx.steam(16 * T + 9 + Math.random() * 6, 13 * T + 4 - Math.random() * 4);
    this.fx.floatIcon(16 * T + 12, 13 * T - 2, 'coffee');
  }

  cooler() {
    for (let i = 0; i < 6; i++) this.fx.sparkle(9 * T + 8, 3 * T + 4 - i, 1, '#bfe3ff');
    this.fx.floatIcon(9 * T + 8, 3 * T - 4, 'drop');
  }

  toggleLamp(id: string) {
    if (this.lampsOff.has(id)) this.lampsOff.delete(id); else this.lampsOff.add(id);
  }

  /** Le mode soirée : la boule à facettes descend, et toute l'équipe danse. */
  disco(seconds = 16) {
    this.discoUntil = this.time + seconds;
    for (const a of this.actors.values()) a.cheerUntil = this.discoUntil;
    this.fx.rain(22 * T, 70);
  }

  /** Pour la visite guidée sans mission : un agent par coin, assis à son bureau, qui travaille. */
  demoTeam(on: boolean) {
    const demo: [string, Role, string][] = [['demo-1', 'recherche', 'Iris'], ['demo-2', 'recherche', 'Hugo'], ['demo-3', 'code', 'Ada'], ['demo-4', 'design', 'Frida'], ['demo-5', 'redaction', 'Colette'], ['demo-6', 'analyse', 'Marie']];
    if (on) {
      for (const [id, role, name] of demo) {
        if (this.actors.has(id)) continue;
        const seat = this.assignSeat(role);
        if (!seat) continue;
        const a = new Actor(id, role, name, seat.x, seat.y);
        this.seatOf.set(seat.id, id);
        this.snapSeat(a, seat);
        a.act = Math.random() < 0.5 ? 'search' : 'write';
        a.actAt = this.time;
        this.actors.set(id, a);
      }
    } else {
      for (const [id] of demo) { const a = this.actors.get(id); if (a) this.remove(a); }
    }
    this.rosterChanged();
  }

  petCat() {
    this.cat.pet(this.time);
    this.fx.floatIcon(this.cat.x, this.cat.y - 12, 'heart');
  }

  /** La musique : appelé à chaque image avec l'énergie des basses. */
  setMusic(on: boolean, level: number, beat: boolean) {
    this.musicOn = on;
    this.musicLevel = level;
    if (beat) this.bobUntil = this.time + 0.12;
  }

  private animate(a: Actor, dt: number) {
    a.animT += dt;
    const t = this.time;
    const recent = t - a.actAt < 9;
    let pose: Pose;
    const g = this.gathering;
    const holding = a.cur?.t === 'hold' && !!g;
    if (a.cur?.t === 'wait' && a.cur.pose) pose = a.cur.pose;
    else if (holding && g!.speaker === a.id) pose = 'talk';
    else if (holding && a.asks > 0) pose = 'raise';
    else if (holding && g!.kind === 'cafe') pose = 'carry';
    else if (a.moving) pose = a.carrying ? 'carry' : 'walk';
    else if (a.asks > 0) pose = 'raise';
    else if (a.cheerUntil > t) pose = 'cheer';
    else if (a.carrying) pose = 'carry';
    else if (a.seated) {
      if (recent && a.act && ['write', 'edit', 'bash', 'plan'].includes(a.act)) pose = 'type';
      else if (recent) pose = 'read';
      else pose = 'sit';
    } else pose = 'stand';
    if (pose !== a.pose) { a.pose = pose; a.animT = 0; }
    const ft = a.animT;
    switch (pose) {
      case 'walk': a.frame = Math.floor(ft * 8) % 4; break;
      case 'carry': a.frame = a.moving ? Math.floor(ft * 8) % 4 : 0; break;
      case 'type': a.frame = Math.floor(ft * 7) % 2; break;
      case 'cheer': case 'wave': a.frame = Math.floor(ft * 6) % 2; break;
      case 'raise': a.frame = Math.floor(ft * 3) % 2; break;
      case 'write': a.frame = Math.floor(ft * 5) % 2; break;
      case 'talk': a.frame = Math.floor(ft * 3.5) % 2; break;
      default: a.frame = 0;
    }
    if (pose === 'carry' && a.moving) {
      // en marchant avec sa feuille : on garde la pose « porter », jambes en mouvement
      a.frame = Math.floor(ft * 8) % 4;
    }
    // le regard
    if (t > a.nextBlink) { a.blinkUntil = t + 0.12; a.nextBlink = t + 2.2 + Math.random() * 3.5; }
    if (t > a.nextLook) {
      const opts: Eyes[] = ['left', 'right', 'open', 'open', 'up'];
      a.look = opts[Math.floor(Math.random() * opts.length)];
      a.lookUntil = t + 0.8 + Math.random() * 0.8;
      a.nextLook = t + 2.5 + Math.random() * 3;
    }
    let eyes: Eyes = 'open';
    if (a.happyUntil > t || pose === 'cheer') eyes = 'happy';
    else if (a.sadUntil > t) eyes = 'down';
    else if (pose === 'type') eyes = 'down';
    else if (pose === 'read') eyes = Math.floor(ft * 2.2) % 2 ? 'left' : 'right';
    else if (pose === 'write') eyes = 'up';
    else if (holding && g!.speaker && g!.speaker !== a.id) {
      // en réunion, on regarde celui qui parle
      const sp = this.actors.get(g!.speaker);
      eyes = sp ? (Math.abs(sp.x - a.x) < 6 ? (sp.y < a.y ? 'up' : 'open') : sp.x < a.x ? 'left' : 'right') : 'open';
    }
    else if (t - a.thinkAt < 2.5 && !a.moving) eyes = 'up';
    else if (a.lookUntil > t && !a.moving) eyes = a.look;
    if (a.blinkUntil > t && eyes !== 'happy') eyes = 'blink';
    a.eyes = eyes;
  }
}
