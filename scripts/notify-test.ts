// Envoie une notification d'essai sur ton téléphone : npm run notify:test
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Notifier } from '../server/notify.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (existsSync(path.join(ROOT, '.env'))) process.loadEnvFile(path.join(ROOT, '.env'));

const n = new Notifier();
if (!n.enabled) {
  console.log('  📱  NTFY_TOPIC n’est pas réglé : ajoute-le dans le fichier .env (voir .env.example).');
  process.exit(1);
}
n.test();
if (await n.drain()) console.log('  📱  Notification d’essai envoyée. Regarde ton téléphone !');
else { console.log('  ✗  ntfy n’a pas répondu : vérifie ta connexion internet (et NTFY_SERVER si tu l’as réglé).'); process.exit(1); }
