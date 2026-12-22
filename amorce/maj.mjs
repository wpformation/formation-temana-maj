// Mise à jour du poste par un paquet que seul Fabrice peut créer (signé) et que seul ce poste peut lire (chiffré).
// « auto » : lancé par Claude Code lui-même (crochets SessionStart et UserPromptSubmit), au plus une fois par minute ;
//   le correctif publié s'installe au message suivant du stagiaire, sans rien à coller. Muet si rien n'a changé.
// « appliquer » : la même installation, à la main (node .claude/maj.mjs appliquer) ; « verifier » : contrôle du canal.
// « retour » : relevé d'état envoyé à Fabrice (dépôt privé des retours, après chaque installation et deux fois par jour),
//   ou copié dans un dossier (--dossier, passage de la clé) ; jamais travaux/, config/ ni une valeur secrète.
// Le paquet vient du dépôt public wpformation/formation-temana-maj, lu au dernier commit (protocole Git, sans cache).
// L'installation depuis la clé USB lui donne le paquet par --fichier (option refusée par le garde-fou).
// Un paquet qui casse le garde-fou ou dont l'étape échoue est défait : le poste revient à l'état d'avant.
// Rien n'est écrit dans travaux/ ni dans config/, sauf les sauvegardes, l'état et le journal de la mise à jour.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {spawn, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const DEPOT = 'wpformation/formation-temana-maj';
const PUBLIQUE = '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEATn3CeccE7+mRzCGS1dodLhZWhgjNnNzMmavDyZaHb6M=\n-----END PUBLIC KEY-----\n';
const racine = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const config = path.join(racine, 'config');
const fichierEtat = path.join(config, 'maj-etat.json');
const fichierAuto = path.join(config, 'maj-auto.json');
const verrou = path.join(config, 'maj.verrou');
// Retour d'état vers Fabrice (22/12/2026) : jeton du dépôt privé des retours, livré par un paquet chiffré.
const fichierRetour = path.join(config, 'maj-retour.json');
const fichierRetourEtat = path.join(config, 'maj-retour-etat.json');
const nomPermis = /^[\p{L}\p{N}_@+ .-]+(\/[\p{L}\p{N}_@+ .-]+)*$/u;
const CROCHET_MAJ = '${CLAUDE_PROJECT_DIR}/.claude/maj.mjs';
class Refus extends Error {}
const exiger = (condition, message) => { if (!condition) throw new Refus(message); };
function lireJson(fichier, nom) {
  try { return JSON.parse(fs.readFileSync(fichier, 'utf8')); } catch { throw new Refus(nom + ' illisible.'); }
}
const lireOuVide = fichier => { try { return JSON.parse(fs.readFileSync(fichier, 'utf8')); } catch { return {}; } };
function ecrire(fichier, texte) {
  fs.mkdirSync(path.dirname(fichier), {recursive: true});
  const provisoire = fichier + '.maj-' + process.pid;
  fs.writeFileSync(provisoire, texte, {mode: 0o600});
  fs.renameSync(provisoire, fichier);
}
const etat = () => ({version: 0, titre: 'aucune', ...lireOuVide(fichierEtat)});
function journal(texte) {
  try { fs.mkdirSync(config, {recursive: true}); fs.appendFileSync(path.join(config, 'maj-journal.log'), new Date().toISOString() + ' ' + texte + '\n', {mode: 0o600}); } catch {}
}

// Ni lien ni jonction entre le projet et le fichier écrit.
function sansLien(cible) {
  for (let p = cible; p !== racine && path.dirname(p) !== p; p = path.dirname(p))
    exiger(!fs.lstatSync(p, {throwIfNoEntry: false})?.isSymbolicLink(), 'Lien refusé : ' + path.relative(racine, p));
}
function cheminProjet(rel) {
  exiger(typeof rel === 'string' && nomPermis.test(rel) && !rel.split('/').some(n => n === '.' || n === '..')
    && !/^(travaux|config)(\/|$)|^\.mcp\.json$|^\.poste\.json$/.test(rel), 'Chemin refusé dans le paquet : ' + rel);
  const cible = path.join(racine, ...rel.split('/'));
  sansLien(cible);
  return cible;
}

// Les crochets de la mise à jour automatique prennent le Node du garde-fou (chemin complet posé à l'installation).
function brancher(reglage, node) {
  for (const evenement of ['SessionStart', 'UserPromptSubmit']) {
    const liste = (reglage.hooks[evenement] ??= []);
    const existant = liste.flatMap(g => g.hooks ?? []).find(h => h.args?.[0] === CROCHET_MAJ);
    if (existant) existant.command = node;
    else liste.push({hooks: [{type: 'command', command: node, args: [CROCHET_MAJ, 'auto'], timeout: 60}]});
  }
  return reglage;
}
// Les réglages gardent le chemin de Node et le PATH posés à l'installation du poste.
function reglages(texte, cible) {
  const neuf = JSON.parse(texte), ancien = lireJson(cible, 'Réglages du poste');
  const crochet = r => r?.hooks?.PreToolUse?.[0]?.hooks?.[0];
  exiger(crochet(neuf)?.onFailure === 'block' && crochet(ancien)?.command, 'Réglages du paquet inattendus.');
  crochet(neuf).command = crochet(ancien).command;
  if (ancien.env?.PATH) neuf.env = {...neuf.env, PATH: ancien.env.PATH};
  return JSON.stringify(brancher(neuf, crochet(ancien).command), null, 2) + '\n';
}
function branche() {
  const r = lireOuVide(path.join(racine, '.claude', 'settings.json'));
  return ['SessionStart', 'UserPromptSubmit'].every(e => r.hooks?.[e]?.some(g => g.hooks?.some(h => h.args?.[0] === CROCHET_MAJ)));
}

// Dernier commit de la branche main, lu par le protocole Git : jamais de copie en cache.
async function dernierCommit(delai) {
  const r = await fetch('https://github.com/' + DEPOT + '.git/info/refs?service=git-upload-pack',
    {headers: {'User-Agent': 'git/2.45.0 formation-temana-maj'}, signal: AbortSignal.timeout(delai)});
  exiger(r.ok, 'HTTP ' + r.status);
  const m = /([0-9a-f]{40}) refs\/heads\/main\n/.exec(await r.text());
  exiger(m, 'branche main introuvable');
  return m[1];
}
async function telecharger(poste, delai, sha) {
  const entetes = {'User-Agent': 'formation-temana-maj'};
  let erreur = '';
  if (!sha) try { sha = await dernierCommit(delai); } catch (e) { erreur = e.message ?? e.name; }
  const sources = [
    ...(sha ? [['https://raw.githubusercontent.com/' + DEPOT + '/' + sha + '/' + poste + '.json', entetes]] : []),
    ['https://api.github.com/repos/' + DEPOT + '/contents/' + poste + '.json?ref=main', {...entetes, Accept: 'application/vnd.github.raw+json'}],
    ['https://raw.githubusercontent.com/' + DEPOT + '/main/' + poste + '.json', entetes]];
  for (const [adresse, headers] of sources) {
    try {
      const reponse = await fetch(adresse, {headers, signal: AbortSignal.timeout(delai)});
      if (reponse.ok) return await reponse.text();
      erreur = 'HTTP ' + reponse.status;
    } catch (e) { erreur = e.cause?.code ?? e.name; }
  }
  throw new Refus('Téléchargement impossible (' + erreur + '). Vérifiez la connexion Internet, puis recollez la phrase du mail.');
}

async function paquet(fichier, delai = 60000, sha) {
  const secret = lireJson(path.join(config, 'maj-secret.json'), 'Clé de mise à jour du poste');
  const texte = fichier ? fs.readFileSync(fichier, 'utf8') : await telecharger(secret.poste, delai, sha);
  let e;
  try { e = JSON.parse(texte); } catch { throw new Refus('Paquet illisible.'); }
  exiger(e?.format === 1 && e.poste === secret.poste && Number.isSafeInteger(e.version) && e.version > 0, 'Paquet destiné à un autre poste, ou mal formé.');
  const signe = ['formation-temana-maj', e.format, e.poste, e.version, e.iv, e.donnees, e.tag].join('\n');
  exiger(typeof e.signature === 'string' && crypto.verify(null, Buffer.from(signe), PUBLIQUE, Buffer.from(e.signature, 'base64')),
    'Signature invalide : paquet refusé.');
  let contenu;
  try {
    const dechiffre = crypto.createDecipheriv('aes-256-gcm', Buffer.from(secret.cle, 'base64'), Buffer.from(e.iv, 'base64'));
    dechiffre.setAAD(Buffer.from(e.poste + '\n' + e.version));
    dechiffre.setAuthTag(Buffer.from(e.tag, 'base64'));
    contenu = JSON.parse(zlib.gunzipSync(Buffer.concat([dechiffre.update(Buffer.from(e.donnees, 'base64')), dechiffre.final()])));
  } catch { throw new Refus('Paquet illisible avec la clé de ce poste.'); }
  exiger(contenu?.poste === e.poste && contenu.version === e.version && typeof contenu.titre === 'string', 'Paquet incohérent.');
  return contenu;
}

// Étape signée lancée après la copie des fichiers (installation d'un programme, réglage d'un connecteur).
function lancerEtape(etape, sortie) {
  exiger(etape.programme === 'node' || etape.programme === 'bash' && process.platform === 'darwin', 'Étape non prévue sur ce poste.');
  const dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'formation-maj-'));
  try {
    for (const [rel, b64] of Object.entries(etape.fichiers ?? {})) {
      exiger(nomPermis.test(rel) && !rel.split('/').some(n => n === '.' || n === '..'), 'Chemin refusé dans l\'étape : ' + rel);
      const cible = path.join(dossier, ...rel.split('/'));
      fs.mkdirSync(path.dirname(cible), {recursive: true});
      fs.writeFileSync(cible, Buffer.from(b64, 'base64'), {mode: 0o700});
    }
    const programme = etape.programme === 'node' ? process.execPath : '/bin/bash';
    const r = spawnSync(programme, [path.join(dossier, ...etape.fichier.split('/')), ...(etape.args ?? [])],
      {cwd: racine, stdio: ['ignore', sortie, sortie], env: {...process.env, MAJ_PROJET: racine}, timeout: 900000, windowsHide: true});
    exiger(r.status === 0, 'étape « ' + etape.titre + ' » en échec');
  } finally { fs.rmSync(dossier, {recursive: true, force: true}); }
}

// Le garde-fou doit répondre au moins aussi bien qu'avant la mise à jour à une lecture ordinaire.
// Code 0 sans rien écrire, ou sans décision de refus : Claude Code applique ses propres règles, c'est un accord
// (garde sans interdit des postes de Nathan et Patrice depuis le 21/12/2026). Un garde qui plante reste une panne.
function essaiGarde() {
  const garde = path.join(racine, '.claude', 'garde.mjs');
  if (!fs.existsSync(garde)) return 'absent';
  const appel = {hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: {file_path: path.join(racine, 'CLAUDE.md')}, cwd: racine};
  const r = spawnSync(process.execPath, [garde], {cwd: racine, input: JSON.stringify(appel), encoding: 'utf8', timeout: 20000, windowsHide: true});
  if (r.status === 0) {
    if (!r.stdout.trim()) return 'accord';
    try {
      const o = JSON.parse(r.stdout);
      if (o && typeof o === 'object')
        return o.hookSpecificOutput?.permissionDecision === 'deny' || o.decision === 'block' || o.continue === false ? 'refus' : 'accord';
    } catch {}
  }
  return r.status === 2 ? 'refus' : 'panne';
}

async function appliquer(p, sortie = 'inherit') {
  const dire = texte => { if (sortie === 'inherit') console.log(texte); };
  const avant = etat();
  if (p.version <= avant.version) {
    dire('OK     Déjà à jour : mise à jour n° ' + avant.version + ' installée (' + avant.titre + ').');
    return null;
  }
  // Tous les chemins sont contrôlés avant la première écriture.
  const ecritures = Object.entries(p.fichiers ?? {}).map(([rel, b64]) => {
    const cible = cheminProjet(rel);
    const texte = Buffer.from(b64, 'base64');
    return [rel, cible, rel === '.claude/settings.json' ? Buffer.from(reglages(texte.toString('utf8'), cible)) : texte];
  });
  const gardeAvant = essaiGarde();
  const sauvegarde = path.join(racine, 'travaux', 'sauvegardes', 'maj-' + p.version);
  const anciens = [], changes = [];
  try {
    for (const [rel, cible, texte] of ecritures) {
      const actuel = fs.existsSync(cible) ? fs.readFileSync(cible) : null;
      if (actuel?.equals(texte)) continue;
      if (actuel) {
        const copie = path.join(sauvegarde, ...rel.split('/'));
        fs.mkdirSync(path.dirname(copie), {recursive: true});
        if (!fs.existsSync(copie)) fs.writeFileSync(copie, actuel, {mode: 0o600});
      }
      anciens.push([cible, actuel]);
      ecrire(cible, texte);
      changes.push(rel);
    }
    dire('OK     ' + changes.length + ' fichier(s) changé(s) sur ' + ecritures.length + ' contrôlé(s)' + (changes.length ? ', anciennes versions dans travaux/sauvegardes/maj-' + p.version : '') + '.');
    if (p.etape) lancerEtape(p.etape, sortie);
    const gardeApres = essaiGarde();
    exiger(gardeApres === 'accord' || gardeApres === gardeAvant && gardeAvant !== 'panne', 'le garde-fou mis à jour ne répond plus comme avant (' + gardeApres + ')');
  } catch (e) {
    for (const [cible, actuel] of anciens.reverse()) {
      try { if (actuel) ecrire(cible, actuel); else fs.rmSync(cible, {force: true}); } catch {}
    }
    throw new Refus('mise à jour n° ' + p.version + ' annulée, poste remis comme avant : ' + (e instanceof Refus ? e.message : e.code ?? e.message));
  }
  ecrire(fichierEtat, JSON.stringify({version: p.version, titre: p.titre, date: new Date().toISOString()}) + '\n');
  dire('OK     Mise à jour n° ' + p.version + ' installée : ' + p.titre + '.');
  journal('installée n° ' + p.version + ' (' + changes.length + ' fichier(s)) : ' + p.titre);
  return changes;
}

// Un seul passage à la fois (crochets lancés ensemble, installation en arrière-plan).
function prendreVerrou() {
  try {
    fs.mkdirSync(config, {recursive: true});
    fs.writeFileSync(verrou, String(process.pid), {flag: 'wx', mode: 0o600});
    return true;
  } catch {
    try { if (Date.now() - fs.statSync(verrou).mtimeMs > 15 * 60000) { fs.rmSync(verrou, {force: true}); return prendreVerrou(); } } catch {}
    return false;
  }
}
const rendreVerrou = () => { try { fs.rmSync(verrou, {force: true}); } catch {} };
// Une étape qui change les réglages ou le CLAUDE.md du poste (levée des interdits) demande aussi de relancer VS Code.
const relancer = (changes, etape) => Boolean(etape?.relancer) || changes.some(r => !/^\.claude\/[\w-]+\.mjs$/.test(r));
const installee = (p, changes) => 'Mise à jour n° ' + p.version + ' de Fabrice installée : ' + p.titre + '.'
  + (relancer(changes, p.etape) ? ' Pour finir, fermez VS Code puis rouvrez-le.' : '');
const annulee = version => 'Mise à jour n° ' + version + ' de Fabrice refusée par le poste, rien n\'a changé. Prévenez Fabrice.';

// Crochet de Claude Code : rien à l'écran si rien n'a changé, jamais de blocage du message.
async function auto() {
  let evenement = 'UserPromptSubmit';
  if (!process.stdin.isTTY) try { evenement = JSON.parse(fs.readFileSync(0, 'utf8')).hook_event_name || evenement; } catch {}
  let a = lireOuVide(fichierAuto);
  if (evenement !== 'SessionStart' && !a.resultat && Date.now() - (a.verifie ?? 0) < 60000) return;
  if (!prendreVerrou()) return;
  const messages = [];
  let motifRetour = null;
  const garder = () => { try { ecrire(fichierAuto, JSON.stringify(a) + '\n'); } catch {} };
  try {
    a = lireOuVide(fichierAuto);
    if (a.resultat) messages.push(a.resultat);
    delete a.resultat;
    a.verifie = Date.now();
    garder();
    const sha = await dernierCommit(8000);
    if (sha === a.sha || a.enCours === sha && Date.now() - a.depuis < 15 * 60000) return;
    const p = await paquet(null, 15000, sha);
    if (p.version <= etat().version) { a.sha = sha; return garder(); }
    if (p.etape && !p.etape.rapide) {
      // Étape longue (installation d'un programme) : en arrière-plan, le résultat s'affiche au message suivant.
      Object.assign(a, {enCours: sha, depuis: Date.now()});
      garder();
      spawn(process.execPath, [fileURLToPath(import.meta.url), 'fond', sha], {cwd: racine, detached: true, stdio: 'ignore', windowsHide: true}).unref();
      messages.push('Mise à jour n° ' + p.version + ' de Fabrice en cours d\'installation : ' + p.titre + '. Le résultat s\'affichera à votre prochain message.');
      return;
    }
    a.sha = sha;
    try { const changes = await appliquer(p, 'ignore'); if (changes) { messages.push(installee(p, changes)); motifRetour = 'installée n° ' + p.version; } }
    catch (e) { journal('refusée n° ' + p.version + ' : ' + e.message); messages.push(annulee(p.version)); motifRetour = 'refusée n° ' + p.version; }
    garder();
  } catch (e) { journal('vérification impossible : ' + (e.message ?? e.name)); }
  finally {
    rendreVerrou();
    lancerRetour(motifRetour);
    if (messages.length) {
      const texte = messages.join(' ');
      process.stdout.write(JSON.stringify({systemMessage: texte, hookSpecificOutput: {hookEventName: evenement,
        additionalContext: 'Information du poste : ' + texte + ' Si ce texte demande un geste à la personne (rouvrir VS Code, prévenir Fabrice), '
          + 'dites-le-lui en une phrase au début de votre réponse ; sinon, ne le commentez pas sauf question.'}}));
    }
  }
}
async function fond(sha) {
  exiger(/^[0-9a-f]{40}$/.test(sha ?? ''), 'commit attendu');
  let pris = false;
  for (let i = 0; i < 60 && !(pris = prendreVerrou()); i++) await new Promise(r => setTimeout(r, 500));
  if (!pris) return;
  let version = '?', resultat = null;
  try {
    const p = await paquet(null, 60000, sha);
    version = p.version;
    const changes = await appliquer(p, 'ignore');
    if (changes) resultat = installee(p, changes);
  } catch (e) { journal('refusée n° ' + version + ' : ' + e.message); resultat = annulee(version); }
  finally {
    const a = lireOuVide(fichierAuto);
    Object.assign(a, {sha}, resultat ? {resultat} : {});
    delete a.enCours;
    delete a.depuis;
    try { ecrire(fichierAuto, JSON.stringify(a) + '\n'); } catch {}
    rendreVerrou();
    lancerRetour((resultat ? (resultat.includes('refusée') ? 'refusée' : 'installée') : 'vérifiée') + ' n° ' + version + ' (arrière-plan)');
  }
}

// Retour d'état : ce qui est installé, le garde-fou, le journal, et une copie de la configuration du projet
// (CLAUDE.md, .claude, docs, .mcp.json et réglages du compte masqués), sans travaux/ ni config/ ni aucune valeur secrète.
const SENSIBLE = /key|token|secret|pass|bearer|auth|cookie|credential|jeton|cle$/i;
function masquer(v, nom = '') {
  if (Array.isArray(v)) return v.map(x => masquer(x, nom));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) =>
    [k, /^(env|headers)$/i.test(k) && x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).map(n => [n, n === 'PATH' ? x[n] : '(masqué)'])) : masquer(x, k)]));
  if (typeof v === 'string' && (SENSIBLE.test(nom) || SENSIBLE.test(v) && /[=:]/.test(v) || /github_pat_|ghp_|sk-|AIza/.test(v) || /^[A-Za-z0-9_\-+=.]{32,}$/.test(v))) return '(masqué)';
  return v;
}
function lireMasque(fichier) {
  try { return JSON.stringify(masquer(JSON.parse(fs.readFileSync(fichier, 'utf8'))), null, 2) + '\n'; } catch { return null; }
}
const reglagesCompte = path.join(os.homedir(), '.claude', 'settings.json');
function rapport(motif) {
  const fichiers = {};
  let total = 0;
  const prendre = (rel, absolu) => {
    if (/(^|\/)(\.DS_Store|\._[^/]*|node_modules|\.git)$/.test(rel)) return;
    const s = fs.lstatSync(absolu, {throwIfNoEntry: false});
    if (!s || s.isSymbolicLink()) return;
    if (s.isDirectory()) { for (const n of fs.readdirSync(absolu)) prendre(rel + '/' + n, path.join(absolu, n)); return; }
    if (!s.isFile()) return;
    if (/\.json$/.test(rel)) { const t = lireMasque(absolu); fichiers[rel] = t ?? '(JSON illisible)'; return; }
    if (s.size > 1000000 || total + s.size > 4000000) { fichiers[rel] = '(omis : ' + s.size + ' octets)'; return; }
    total += s.size;
    const b = fs.readFileSync(absolu);
    fichiers[rel] = b.includes(0) ? 'base64:' + b.toString('base64') : b.toString('utf8');
  };
  for (const rel of ['CLAUDE.md', '.poste.json', '.gitignore', '.claude', 'docs']) prendre(rel, path.join(racine, rel));
  const mcp = lireMasque(path.join(racine, '.mcp.json'));
  if (mcp) fichiers['.mcp.json'] = mcp;
  const compte = lireMasque(reglagesCompte);
  if (compte) fichiers['compte/.claude/settings.json'] = compte;
  let journalFin = [];
  try { journalFin = fs.readFileSync(path.join(config, 'maj-journal.log'), 'utf8').trim().split('\n').slice(-100); } catch {}
  const e = etat(), garde = essaiGarde(), crochets = branche(), canalCompte = (() => { try { return fs.readFileSync(reglagesCompte, 'utf8').includes('formation-temana-amorce'); } catch { return false; } })();
  const auto = lireOuVide(fichierAuto);
  return {format: 1, poste: lireOuVide(path.join(config, 'maj-secret.json')).poste ?? '?', date: new Date().toISOString(), motif,
    resume: 'Mise à jour n° ' + e.version + ' (' + e.titre + ') ; garde-fou : ' + garde + ' ; mise à jour automatique : ' + (crochets ? 'branchée' : 'NON branchée')
      + ' ; canal du compte : ' + (canalCompte ? 'posé' : 'absent') + ' ; dernière ligne du journal : ' + (journalFin.at(-1) ?? 'aucune'),
    systeme: {plateforme: process.platform, version: os.release(), processeur: process.arch, node: process.version, claudeCode: process.env.CLAUDE_CODE_ENTRYPOINT ?? null},
    projet: racine.replace(os.homedir(), '~'), etat: e, auto: {verifie: auto.verifie ?? null, sha: auto.sha ?? null, enCours: auto.enCours ?? null},
    garde, crochets, canalCompte, journal: journalFin, fichiers};
}
// Envoi au dépôt privé des retours (un fichier par poste, l'historique des commits garde chaque relevé).
async function envoyer(motif) {
  const j = lireOuVide(fichierRetour);
  exiger(typeof j.jeton === 'string' && j.jeton && /^[\w-]+\/[\w.-]+$/.test(j.depot ?? ''), 'Retour d\'état non installé sur ce poste.');
  ecrire(fichierRetourEtat, JSON.stringify({...lireOuVide(fichierRetourEtat), essai: Date.now()}) + '\n');
  const r = rapport(motif);
  const adresse = 'https://api.github.com/repos/' + j.depot + '/contents/' + encodeURIComponent(r.poste) + '/poste.json';
  const entetes = {Authorization: 'Bearer ' + j.jeton, Accept: 'application/vnd.github+json', 'User-Agent': 'formation-temana-maj', 'X-GitHub-Api-Version': '2022-11-28'};
  let sha;
  const avant = await fetch(adresse, {headers: entetes, signal: AbortSignal.timeout(30000)});
  if (avant.ok) sha = (await avant.json()).sha;
  else exiger(avant.status === 404, 'dépôt des retours : HTTP ' + avant.status);
  const corps = {message: r.poste + ' : ' + motif, content: Buffer.from(JSON.stringify(r, null, 1)).toString('base64'), ...(sha ? {sha} : {})};
  const envoi = await fetch(adresse, {method: 'PUT', headers: entetes, body: JSON.stringify(corps), signal: AbortSignal.timeout(60000)});
  exiger(envoi.ok, 'dépôt des retours : HTTP ' + envoi.status);
  ecrire(fichierRetourEtat, JSON.stringify({envoye: Date.now(), motif}) + '\n');
  journal('retour envoyé : ' + motif);
  return r;
}
// Copie du retour dans un dossier (passage de la clé) : etat.json, RESUME.txt et la configuration en clair.
function retourDossier(dossier, motif) {
  const r = rapport(motif);
  const {fichiers, ...etatSeul} = r;
  fs.mkdirSync(dossier, {recursive: true});
  fs.writeFileSync(path.join(dossier, 'etat.json'), JSON.stringify(etatSeul, null, 2) + '\n');
  fs.writeFileSync(path.join(dossier, 'RESUME.txt'), r.poste + ', ' + r.date + '\n' + r.resume + '\n');
  for (const [rel, contenu] of Object.entries(fichiers)) {
    if (!nomPermis.test(rel) || rel.split('/').some(n => n === '.' || n === '..')) continue;
    const cible = path.join(dossier, 'configuration', ...rel.split('/'));
    fs.mkdirSync(path.dirname(cible), {recursive: true});
    fs.writeFileSync(cible, contenu.startsWith('base64:') ? Buffer.from(contenu.slice(7), 'base64') : contenu);
  }
  return r;
}
// En arrière-plan, sans jamais retarder Claude Code : après une installation, puis au plus deux fois par jour.
function lancerRetour(motif) {
  try {
    if (!fs.existsSync(fichierRetour)) return;
    const r = lireOuVide(fichierRetourEtat);
    if (!motif && (Date.now() - (r.envoye ?? 0) < 12 * 3600000 || Date.now() - (r.essai ?? 0) < 15 * 60000)) return;
    spawn(process.execPath, [fileURLToPath(import.meta.url), 'retour-fond', motif || 'relevé périodique'],
      {cwd: racine, detached: true, stdio: 'ignore', windowsHide: true}).unref();
  } catch {}
}

const [action, option, fichier, ...reste] = process.argv.slice(2);
const parCle = process.env.MAJ_PAR_CLE === '1'; // passage de la clé : le bilan vient de installer-maj.mjs
if (action === 'auto' && option === undefined) {
  try { await auto(); } catch {}
  process.exitCode = 0;
} else if (action === 'fond' && fichier === undefined) {
  try { await fond(option); } catch {}
} else if (action === 'retour-fond' && fichier === undefined) {
  try { await envoyer(String(option ?? 'relevé').slice(0, 100)); } catch (e) { journal('retour impossible : ' + (e.message ?? e.name)); }
} else if (action === 'retour') try {
  exiger(!reste.length && (option === undefined || option === '--dossier' && fichier), 'Commande attendue : node .claude/maj.mjs retour');
  const r = option ? retourDossier(fichier, 'passage de la clé') : await envoyer('demandé sur le poste');
  console.log('OK     Retour d\'état ' + (option ? 'copié dans ' + fichier : 'envoyé à Fabrice') + ' : ' + r.resume);
} catch (e) {
  console.log('ÉCHEC  ' + (e instanceof Refus ? e.message : 'Erreur inattendue : ' + (e.code ?? e.message)));
  process.exitCode = 1;
} else try {
  exiger(['appliquer', 'verifier'].includes(action) && !reste.length && (option === undefined || option === '--fichier' && fichier),
    'Commande attendue : node .claude/maj.mjs appliquer');
  if (action === 'verifier') {
    const p = await paquet(fichier);
    console.log('OK     Canal de mise à jour : paquet n° ' + p.version + ' signé par Fabrice et lisible par ce poste (installé : n° ' + etat().version + ').');
    if (!fichier) exiger(branche(), 'Mise à jour automatique non branchée dans Claude Code.');
    if (!fichier) console.log('OK     Mise à jour automatique branchée dans Claude Code.');
  } else {
    if (!prendreVerrou()) throw new Refus('Une mise à jour est déjà en cours : attendez une minute, puis recommencez.');
    try {
      const p = await paquet(fichier);
      const changes = await appliquer(p);
      if (changes && !parCle) console.log(relancer(changes, p.etape) ? 'Fermez VS Code, puis rouvrez-le pour charger la mise à jour.' : 'La mise à jour est déjà active.');
    } finally { rendreVerrou(); }
    if (!fichier) lancerRetour('phrase du mail collée');
  }
  if (!parCle) console.log('Tout est bon.');
} catch (e) {
  console.log('ÉCHEC  ' + (e instanceof Refus ? e.message : 'Erreur inattendue : ' + (e.code ?? e.message)));
  if (!parCle) console.log('Montrez cet écran à Fabrice.');
  process.exitCode = 1;
}
