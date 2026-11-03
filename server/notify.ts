// Les notifications sur ton téléphone, via ntfy.sh. Elles partent d'ici (le serveur du bureau), jamais de l'équipe :
// les agents restent en mode restreint et n'ont pas accès au réseau pour ça.
//
// Réglage : NTFY_TOPIC dans le fichier .env (à la racine du bureau). Sans lui, rien n'est envoyé.
// Option : NTFY_SERVER (par défaut https://ntfy.sh) si tu as ton propre serveur ntfy.
//
// Au plus une notification toutes les 10 secondes : ce qui arrive entre-temps est regroupé dans la suivante.
// Rien de sensible ne part : ni chemin, ni clé, ni contenu de fichier (voir clean()).
import path from 'node:path';
import { mcpName, ROLES } from '../shared/activity.ts';
import type { MissionInfo, OfficeEvent, Role } from '../shared/protocol.ts';

const MIN_GAP_MS = 10_000;
const MAX_BODY = 3500;
const MAX_FILES = 12;

/** 3 = normale, 4 = haute (le téléphone sonne même en mode discret selon tes réglages ntfy). */
type Priority = 3 | 4;

interface Note { title: string; body: string; priority: Priority; tag: string }

/**
 * Retire d'un texte ce qui ne doit pas sortir de ton ordinateur : chemins, adresses avec paramètres,
 * clés et jetons, blocs de code. Garde une seule ligne courte.
 */
export function clean(text: string, max = 140): string {
  let s = String(text ?? '')
    .replace(/```[\s\S]*?(```|$)/g, ' ')                                    // blocs de code
    .replace(/`[^`]*`/g, ' ')                                               // code en ligne
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')                              // liens markdown : on garde le texte
    .replace(/\b(https?:\/\/[^\s/?#]+)[^\s]*/gi, '$1')                       // adresses : seulement le site
    .replace(/(?:[A-Za-z]:)?(?:~|\.{1,2})?(?:[\\/][^\s\\/'"«»()]*[^\s\\/'"«»().,;:!?]){2,}[\\/]?/g, '…') // chemins
    .replace(/\b(sk|pk|rk|ghp|gho|ghs|xox[abprs]|AKIA|AIza|eyJ)[-_A-Za-z0-9.]{8,}/g, '•••') // clés connues
    .replace(/\b[A-Za-z0-9+/_=-]{32,}\b/g, '•••')                           // longues suites qui ressemblent à des jetons
    .replace(/\b(password|passwd|mot de passe|secret|token|api[_-]?key|apikey|authorization)\b\s*[:=]\s*\S+/gi, '$1 •••')
    .replace(/^#+\s*|[*_>#|]+/gm, ' ')                                      // décor markdown
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length > max) s = s.slice(0, max - 1).replace(/\s+\S*$/, '') + '…';
  return s;
}

/** La première phrase utile d'un rapport. */
function firstSentence(text: string) {
  const one = clean(String(text ?? '').replace(/^\s*#+.*$/gm, ''), 400); // sans les titres
  const m = one.match(/^.{12,}?[.!?](?=\s|$)/);
  return clean(m ? m[0] : one, 140);
}

/** Ce que l'agent demande, sans montrer la commande ni le chemin. */
function askWhat(tool: string) {
  if (tool === 'Bash') return 'lancer une commande';
  if (tool === 'Write') return 'écrire un fichier';
  if (tool === 'Edit' || tool === 'MultiEdit' || tool === 'NotebookEdit') return 'modifier un fichier';
  if (tool === 'WebFetch') return 'ouvrir une page web';
  if (tool.startsWith('mcp__')) return `passer par ${clean(mcpName(tool).server, 30)}`;
  return `utiliser ${clean(tool, 30)}`;
}

interface Agent { name: string; role: Role; report: string }

export class Notifier {
  private url: string | null;
  private topic = '';
  private queue: Note[] = [];
  private lastSent = 0;
  private timer: NodeJS.Timeout | null = null;
  private agents = new Map<string, Agent>();
  private lastError = '';
  private starts = 0;
  private warned = false;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    const topic = (env.NTFY_TOPIC ?? '').trim();
    if (!topic) { this.url = null; return; }
    if (!/^[-_A-Za-z0-9]{1,64}$/.test(topic)) {
      console.warn('  ⚠  NTFY_TOPIC n’est pas valide (lettres, chiffres, - et _, 64 au plus) : notifications désactivées.');
      this.url = null;
      return;
    }
    this.topic = topic;
    this.url = (env.NTFY_SERVER ?? '').trim().replace(/\/+$/, '') || 'https://ntfy.sh';
  }

  get enabled() { return this.url !== null; }

  /** À appeler pour chaque événement de la mission en cours. */
  onEvent(mission: MissionInfo, ev: OfficeEvent) {
    if (!this.enabled) return;
    switch (ev.k) {
      case 'start': {
        // la première demande lance la mission ; les suivantes sont des retouches
        const first = this.starts++ === 0;
        if (first) this.agents.clear();
        this.lastError = '';
        this.push({ title: first ? 'Mission lancée' : 'Retouche demandée', body: clean(ev.text, 200) || mission.title, priority: 3, tag: 'rocket' });
        break;
      }
      case 'hire':
        this.agents.set(ev.id, { name: ev.name, role: ev.role, report: '' });
        break;
      case 'report': {
        const a = this.agents.get(ev.who);
        if (a) a.report = ev.text;
        break;
      }
      case 'leave': {
        const a = this.agents.get(ev.who);
        if (!a || !ev.ok) break;
        const job = ROLES[a.role]?.label ?? 'Équipe';
        const said = a.report ? firstSentence(a.report) : '';
        this.push({ title: `${a.name} (${job}) a fini`, body: said || 'Son travail est rendu à Max.', priority: 3, tag: 'white_check_mark' });
        break;
      }
      case 'ask': {
        const a = this.agents.get(ev.who);
        const who = ev.who === 'chef' ? 'Max' : a ? `${a.name} (${ROLES[a.role]?.label ?? 'Équipe'})` : 'Un agent';
        this.push({ title: `${who} lève la main`, body: `Il veut ${askWhat(ev.tool)}. Il attend ta réponse dans le bureau.`, priority: 4, tag: 'raising_hand' });
        break;
      }
      case 'error':
        this.lastError = ev.message;
        break;
      case 'end': {
        if (ev.ok) {
          const names = [...new Set(mission.files.map((f) => path.basename(f.path)))];
          const list = names.slice(0, MAX_FILES).map((n) => '• ' + clean(n, 60)).join('\n');
          const more = names.length > MAX_FILES ? `\n… et ${names.length - MAX_FILES} autres` : '';
          const body = names.length ? `${names.length} fichier${names.length > 1 ? 's' : ''} livré${names.length > 1 ? 's' : ''} :\n${list}${more}` : 'Aucun fichier livré.';
          this.push({ title: `Mission terminée : ${clean(mission.title, 60)}`, body, priority: 3, tag: 'tada' });
        } else if (!ev.stopped) {
          const why = clean(this.lastError, 160);
          this.push({ title: 'La mission s’est arrêtée sur une erreur', body: why || 'Regarde le bureau pour en savoir plus.', priority: 4, tag: 'warning' });
        }
        break;
      }
    }
  }

  /** Une nouvelle mission commence (ou une ancienne est rouverte) : on oublie l'équipe de la précédente. */
  reset(resumed = false) {
    this.agents.clear();
    // une mission rouverte a déjà démarré : ce que tu dis ensuite, ce sont des retouches
    this.starts = resumed ? 1 : 0;
    this.lastError = '';
  }

  private push(n: Note) {
    this.queue.push(n);
    if (this.timer) return;
    const wait = Math.max(0, this.lastSent + MIN_GAP_MS - Date.now());
    this.timer = setTimeout(() => { this.timer = null; void this.flush(); }, wait);
  }

  /** Envoie ce qui attend, en une seule notification. Renvoie false si ntfy n'a pas répondu. */
  private async flush(): Promise<boolean> {
    const notes = this.queue.splice(0);
    if (!notes.length || !this.url) return true;
    this.lastSent = Date.now();
    const priority = Math.max(...notes.map((n) => n.priority)) as Priority;
    const one = notes.length === 1;
    // en groupe : les plus urgentes d'abord
    const sorted = one ? notes : [...notes].sort((a, b) => b.priority - a.priority);
    let message = one ? notes[0].body : sorted.map((n) => `▸ ${n.title}\n${n.body}`).join('\n\n');
    if (message.length > MAX_BODY) message = message.slice(0, MAX_BODY - 1) + '…';
    const title = one ? notes[0].title : `Bureau des agents : ${notes.length} nouvelles`;
    try {
      // en JSON (et pas en en-têtes HTTP) pour garder les accents et les émojis
      const res = await fetch(this.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topic: this.topic, title, message, priority, tags: [sorted[0].tag] }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.warned = false;
      return true;
    } catch (e) {
      // le bureau continue sans notification : on prévient une fois dans le terminal
      if (!this.warned) console.warn('  ⚠  Notification ntfy non envoyée :', e instanceof Error ? e.message : e);
      this.warned = true;
      return false;
    }
  }

  /** Envoie une notification d'essai (npm run notify:test). */
  test() {
    this.push({ title: 'Le Bureau des agents', body: 'Ça marche ! Tu recevras ici les nouvelles de ton équipe.', priority: 3, tag: 'wave' });
  }

  /** Attend que tout soit parti (pour l'essai et l'arrêt). */
  async drain() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    return this.flush();
  }
}
