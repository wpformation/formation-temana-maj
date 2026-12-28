// Mise à jour du poste par un paquet que seul Fabrice peut créer (signé) et que seul ce poste peut lire (chiffré).
// « auto » : lancé par Claude Code lui-même (crochets SessionStart et UserPromptSubmit), au plus une fois par minute ;
//   le correctif publié s'installe au message suivant du stagiaire, sans rien à coller. Muet si rien n'a changé.
// « appliquer » : la même installation, à la main (node .claude/maj.mjs appliquer) ; « verifier » : contrôle du canal.
// « revenir » : annule la dernière pose. « depannage » : relevé local sans les données de la personne.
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
export const PUBLIQUES = [
  '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEATn3CeccE7+mRzCGS1dodLhZWhgjNnNzMmavDyZaHb6M=\n-----END PUBLIC KEY-----\n',
  '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAQquKokIgLiNhyIQ4uk1sC8Pf0fbqpRlS3V5EGT7hwF0=\n-----END PUBLIC KEY-----\n',
];
export const sansGarde = poste => poste === 'LANA' || poste === 'PRESCILLIA';
let racine, config, fichierEtat, fichierAuto, verrou, fichierRetour, fichierRetourEtat;
function ouvrirProjet(dossier) {
  racine = dossier;
  config = path.join(racine, 'config');
  fichierEtat = path.join(config, 'maj-etat.json');
  fichierAuto = path.join(config, 'maj-auto.json');
  verrou = path.join(config, 'maj.verrou');
  fichierRetour = path.join(config, 'maj-retour.json');
  fichierRetourEtat = path.join(config, 'maj-retour-etat.json');
}
const nomPermis = /^[\p{L}\p{N}_@+ .-]+(\/[\p{L}\p{N}_@+ .-]+)*$/u;
const CROCHET_MAJ = '${CLAUDE_PROJECT_DIR}/.claude/maj.mjs';
class Refus extends Error {}
const exiger = (condition, message) => { if (!condition) throw new Refus(message); };
function lireJson(fichier, nom) {
  try { return JSON.parse(fs.readFileSync(fichier, 'utf8')); } catch { throw new Refus(nom + ' illisible.'); }
}
const lireOuVide = fichier => { try { return JSON.parse(fs.readFileSync(fichier, 'utf8').replace(/^\uFEFF/, '')); } catch { return {}; } };
function ecrire(fichier, texte, mode = 0o600) {
  sansLien(fichier);
  fs.mkdirSync(path.dirname(fichier), {recursive: true, mode: 0o700});
  const provisoire = fichier + '.maj-' + crypto.randomUUID();
  const secret = fichier === path.join(config, 'maj-secret.json');
  const fd = fs.openSync(provisoire, 'wx', mode);
  try {
    try {
      if (secret) limiterAcces(provisoire);
      fs.writeFileSync(fd, texte);
    } finally { fs.closeSync(fd); }
    fs.renameSync(provisoire, fichier);
  } finally { fs.rmSync(provisoire, {force: true}); }
}
export function limiterAcces(fichier) {
  if (process.platform !== 'win32') return fs.chmodSync(fichier, 0o600);
  // Sous Windows, le mode 0600 de Node ne suffit pas. Le SID évite les noms de compte localisés.
  const outil = (nom, args) => spawnSync(path.join(process.env.SystemRoot, 'System32', nom + '.exe'), args,
    {encoding: 'utf8', windowsHide: true, timeout: 10000});
  const sid = outil('whoami', ['/user', '/fo', 'csv', '/nh']).stdout?.match(/S-1-[\d-]+/)?.[0];
  exiger(sid && outil('icacls', [fichier, '/inheritance:r', '/grant:r', '*' + sid + ':F']).status === 0,
    'Impossible de réserver le fichier au compte Windows.');
}
function etat() {
  sansLien(fichierEtat);
  if (!fs.existsSync(fichierEtat)) return {version: 0, titre: 'aucune'};
  const e = lireJson(fichierEtat, 'État de mise à jour');
  exiger(Number.isSafeInteger(e?.version) && e.version >= 0, 'État de mise à jour invalide.');
  return e;
}
function journal(texte) {
  try {
    const cible = path.join(config, 'maj-journal.log');
    sansLien(cible);
    fs.mkdirSync(config, {recursive: true});
    fs.appendFileSync(cible, new Date().toISOString() + ' ' + texte + '\n', {mode: 0o600});
  } catch {}
}

// Ni lien ni jonction entre le projet et le fichier écrit.
function sansLien(cible) {
  for (let p = cible; p !== racine && path.dirname(p) !== p; p = path.dirname(p))
    exiger(!fs.lstatSync(p, {throwIfNoEntry: false})?.isSymbolicLink(), 'Lien refusé : ' + path.relative(racine, p));
}
export function verifierChemin(rel, poste) {
  exiger(typeof rel === 'string' && nomPermis.test(rel) && !rel.split('/').some(n => /[. ]$|^\.git$/i.test(n))
    && !/^(travaux|config|\.mcp\.json|\.poste\.json)(\/|$)/i.test(rel), 'Chemin refusé dans le paquet : ' + rel);
  if (sansGarde(poste)) exiger(!/^(\.claude\/(settings\.json|garde\.mjs)|\.gitignore)(\/|$)/i.test(rel),
    'Fichier réservé au poste, paquet refusé : ' + rel);
}
function cheminProjet(rel, poste) {
  verifierChemin(rel, poste);
  const cible = path.join(racine, ...rel.split('/'));
  sansLien(cible);
  return cible;
}

const objet = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const chaine = s => typeof s === 'string' && s.trim() && !/[\0\r\n]/.test(s);
const chaines = a => Array.isArray(a) && a.every(chaine);
export function verifierOrigines(origines, poste, fichiers) {
  exiger(sansGarde(poste) && objet(origines), 'Champ origines invalide.');
  for (const [rel, valeurs] of Object.entries(origines)) {
    verifierChemin(rel, poste);
    exiger((!fichiers || Object.hasOwn(fichiers, rel)) && Array.isArray(valeurs)
      && valeurs.every(h => typeof h === 'string' && /^[a-f0-9]{64}$/.test(h)), 'Champ origines invalide.');
  }
}
export function verifierAjouts(ajouts, poste) {
  exiger(sansGarde(poste) && objet(ajouts), 'Champ ajoutsReglages invalide.');
  for (const [cle, v] of Object.entries(ajouts)) {
    const valide = cle === 'autoCompactWindow' ? Number.isSafeInteger(v) && v > 0
      : cle === 'enabledPlugins' ? objet(v) && Object.entries(v).every(([nom, actif]) => chaine(nom) && typeof actif === 'boolean')
      : cle === 'enabledMcpjsonServers' ? chaines(v)
      : cle === 'permissions' && objet(v) && Object.keys(v).every(k => k === 'allow' && chaines(v.allow));
    exiger(valide, 'Clé interdite ou valeur invalide dans ajoutsReglages.');
  }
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

// Une entrée par choix indépendant. Les listes sont comparées par valeur, jamais par position.
function entreesReglages(a) {
  const entrees = [];
  if ('autoCompactWindow' in a) entrees.push({cle: 'autoCompactWindow', valeur: a.autoCompactWindow});
  for (const [nom, valeur] of Object.entries(a.enabledPlugins ?? {})) entrees.push({cle: 'enabledPlugins', nom, valeur});
  for (const cle of ['enabledMcpjsonServers', 'allow'])
    for (const valeur of new Set(cle === 'allow' ? a.permissions?.allow : a[cle])) entrees.push({cle, valeur});
  return entrees;
}

function ajusterReglages(r, suivi, retrait) {
  const apres = {...r};
  if (objet(r.permissions)) apres.permissions = {...r.permissions};
  if (objet(r.enabledPlugins)) apres.enabledPlugins = {...r.enabledPlugins};
  if (Array.isArray(r.enabledMcpjsonServers)) apres.enabledMcpjsonServers = [...r.enabledMcpjsonServers];
  if (Array.isArray(r.permissions?.allow)) apres.permissions.allow = [...r.permissions.allow];
  const anciens = suivi.avant?.entrees ?? [], poses = [], crees = new Set(suivi.avant?.crees);
  const demandes = retrait ? suivi.precedent?.entrees ?? [] : entreesReglages(suivi.demande);
  const meme = (e, f) => e.cle === f.cle && e.nom === f.nom && e.valeur === f.valeur;
  const listeDe = (v, e) => e.cle === 'allow' ? v.permissions?.allow : v.enabledMcpjsonServers;
  const contient = (v, e) => e.cle === 'autoCompactWindow' ? v.autoCompactWindow === e.valeur
    : e.cle === 'enabledPlugins' ? objet(v.enabledPlugins) && Object.hasOwn(v.enabledPlugins, e.nom) && v.enabledPlugins[e.nom] === e.valeur
    : Array.isArray(listeDe(v, e)) && listeDe(v, e).includes(e.valeur);
  const refuse = e => e.cle === 'allow' && ['deny', 'ask'].some(k => {
    const liste = r.permissions?.[k];
    return liste !== undefined && (!Array.isArray(liste) || liste.includes(e.valeur));
  });
  // Ne retirer qu'une valeur restée intacte. Une préférence modifiée cesse de nous appartenir.
  for (const e of anciens) {
    if (!contient(r, e)) continue;
    if (demandes.some(f => meme(e, f)) && (retrait || !refuse(e))) { poses.push(e); continue; }
    if (retrait && contient(retrait.avant, e)) continue;
    if (e.cle === 'autoCompactWindow') delete apres.autoCompactWindow;
    else if (e.cle === 'enabledPlugins') delete apres.enabledPlugins[e.nom];
    else {
      const liste = listeDe(apres, e);
      liste.splice(liste.indexOf(e.valeur), 1);
    }
  }
  function creer(parent, cle, defaut) {
    if (!Object.hasOwn(parent, cle)) { parent[cle] = defaut; crees.add(cle); }
    return parent[cle];
  }
  for (const e of demandes) {
    // Au retour, rétablir les retraits de cette version uniquement.
    if (retrait && (!contient(retrait.avant, e) || anciens.some(f => meme(e, f)))) continue;
    if (refuse(e)) continue;
    if (e.cle === 'autoCompactWindow') {
      if (Object.hasOwn(apres, e.cle)) continue;
      apres.autoCompactWindow = e.valeur;
    } else if (e.cle === 'enabledPlugins') {
      const plugins = creer(apres, e.cle, {});
      if (!objet(plugins) || Object.hasOwn(plugins, e.nom)) continue;
      Object.defineProperty(plugins, e.nom, {value: e.valeur, enumerable: true, configurable: true});
    } else {
      const parent = e.cle === 'allow' ? creer(apres, 'permissions', {}) : apres;
      if (!objet(parent)) continue;
      const liste = creer(parent, e.cle, []);
      if (!Array.isArray(liste) || liste.includes(e.valeur)) continue;
      // Au retour, retrouver la position parmi les entrées encore présentes, sans déplacer les choix personnels.
      const initiale = retrait && listeDe(retrait.avant, e);
      const suivante = initiale?.slice(initiale.indexOf(e.valeur) + 1).find(x => liste.includes(x));
      if (suivante === undefined) liste.push(e.valeur);
      else liste.splice(liste.indexOf(suivante), 0, e.valeur);
    }
    poses.push(e);
  }
  // Les objets et listes vides qui existaient avant la pose appartiennent à la personne.
  for (const cle of ['allow', 'permissions', 'enabledPlugins', 'enabledMcpjsonServers']) {
    if (!crees.has(cle)) continue;
    if (retrait && Object.hasOwn((cle === 'allow' ? retrait.avant.permissions : retrait.avant) ?? {}, cle)) continue;
    const parent = cle === 'allow' ? apres.permissions : apres;
    const v = parent?.[cle];
    if (cle === 'permissions' || cle === 'enabledPlugins' ? !objet(v) : !Array.isArray(v)) crees.delete(cle);
    else if (!Object.keys(v).length) { delete parent[cle]; crees.delete(cle); }
  }
  suivi.apres = {entrees: poses, crees: [...crees]};
  return apres;
}

// JSON.parse valide le document. On repère ensuite ses délimiteurs en ignorant les chaînes,
// pour insérer les crochets et les ajouts sans réécrire le reste du document.
const evenements = ['SessionStart', 'UserPromptSubmit'];
// Homebrew range chaque version de Node dans son propre dossier et l'efface à la mise à niveau : écrire le lien, qui reste.
// Une version choisie (node@22) n'a son lien durable que dans le dossier opt.
function nodeDurable() {
  const liens = ['/opt/homebrew', '/usr/local'].flatMap(base => {
    let opt = [];
    try { opt = fs.readdirSync(base + '/opt').filter(n => /^node(@\d+)?$/.test(n)); } catch {}
    return [base + '/bin/node', ...opt.map(n => base + '/opt/' + n + '/bin/node')];
  });
  for (const lien of liens)
    try { if (fs.realpathSync(lien) === fs.realpathSync(process.execPath)) return lien; } catch {}
  return process.execPath;
}
const automatique = h => h?.args?.[0] === CROCHET_MAJ && h.args[1] === 'auto';
function avecCrochets(ancien, retrait, suivi) {
  const texte = ancien?.toString('utf8') ?? '{}\n';
  let r;
  try { r = JSON.parse(texte.replace(/^\uFEFF/, '')); } catch { throw new Refus('Réglages du projet illisibles.'); }
  exiger(objet(r) && (!Object.hasOwn(r, 'hooks') || objet(r.hooks)), 'Réglages du projet inattendus.');
  const jetons = texte.matchAll(/"(?:\\.|[^"\\])*"|[{}\[\],:]|[^\s{}\[\],:"]+/gu);
  const lire = () => jetons.next().value;
  const positions = new Map();
  function parcourir(v, debut) {
    if (!v || typeof v !== 'object') return;
    const champs = new Map();
    positions.set(v, champs);
    let t = lire(), i = 0;
    while (t[0] !== '}' && t[0] !== ']') {
      const virgule = t[0] === ',' ? t.index : null;
      if (virgule !== null) t = lire();
      const debutCle = t.index;
      let cle = i++;
      if (debut[0] === '{') {
        cle = JSON.parse(t[0]);
        exiger(!champs.has(cle), 'Clé en double dans les réglages du projet.');
        lire();
        t = lire();
      }
      parcourir(v[cle], t);
      const fin = positions.has(v[cle]) ? positions.get(v[cle]).fin + 1 : t.index + t[0].length;
      champs.set(cle, {valeur: t, debutCle, fin, virgule});
      t = lire();
    }
    champs.fin = t.index;
  }
  parcourir(r, lire());
  const edits = [], ajouts = new Map(), retraits = new Map();
  function ajouter(parent, fragment) {
    if (!ajouts.has(parent)) ajouts.set(parent, []);
    ajouts.get(parent).push(fragment);
  }
  function retirer(parent, cles) {
    if (!retraits.has(parent)) retraits.set(parent, new Set());
    for (const cle of cles) retraits.get(parent).add(cle);
  }
  function appliquerRetraits(parent, cles) {
    const champs = [...positions.get(parent)];
    let precedent = false;
    for (const [i, [cle, champ]] of champs.entries()) {
      if (!cles.has(cle)) { precedent = true; continue; }
      const debut = precedent ? champ.virgule : champ.debutCle;
      const fin = !precedent && champs[i + 1] ? champs[i + 1][1].virgule + 1 : champ.fin;
      edits.push([debut, fin - debut, '']);
    }
  }
  const nouveaux = {};
  const aRetirer = [];
  for (const ev of evenements) {
    const liste = r.hooks?.[ev];
    exiger(liste === undefined || Array.isArray(liste), 'Crochets illisibles pour ' + ev + '.');
    const existant = liste?.flatMap(g => g?.hooks ?? []).find(automatique);
    const node = retrait?.node ?? nodeDurable();
    const groupe = {hooks: [{type: 'command', command: node, args: [CROCHET_MAJ, 'auto'], timeout: 60}]};
    const initial = retrait?.avant.hooks?.[ev];
    const ancienCrochet = initial?.flatMap(g => g?.hooks ?? []).find(automatique);
    if (retrait && !ancienCrochet) {
      // Si la personne a modifié ses réglages, retirer uniquement le groupe resté intact.
      const i = liste?.findIndex(g => JSON.stringify(g) === JSON.stringify(groupe));
      if (i >= 0 && !initial && liste.length === 1) aRetirer.push(ev);
      else if (i >= 0) retirer(liste, [i]);
      continue;
    }
    if (retrait && existant?.command !== node) continue;
    if (existant) {
      const commande = ancienCrochet?.command ?? node;
      if (existant.command !== commande) {
        exiger(typeof existant.command === 'string', 'Commande de mise à jour illisible.');
        const t = positions.get(existant).get('command').valeur;
        edits.push([t.index, t[0].length, JSON.stringify(commande)]);
      }
      continue;
    }
    if (liste) ajouter(liste, JSON.stringify(groupe));
    else nouveaux[ev] = [groupe];
  }
  if (aRetirer.length) {
    if (!retrait.avant.hooks && aRetirer.length === Object.keys(r.hooks).length) retirer(r, ['hooks']);
    else retirer(r.hooks, aRetirer);
  }
  if (Object.keys(nouveaux).length) {
    if (r.hooks) ajouter(r.hooks, JSON.stringify(nouveaux).slice(1, -1));
    else ajouter(r, '"hooks":' + JSON.stringify(nouveaux));
  }
  function differences(parent, apres, cles) {
    for (const cle of cles) {
      const v = parent[cle], cible = apres[cle];
      if (v === cible) continue;
      if (!Object.hasOwn(apres, cle)) retirer(parent, [cle]);
      else if (!Object.hasOwn(parent, cle)) ajouter(parent, JSON.stringify(cle) + ':' + JSON.stringify(cible));
      else if (Array.isArray(v)) {
        const indices = cible.map(() => -1);
        for (const [i, x] of v.entries()) {
          const j = cible.findIndex((y, j) => x === y && indices[j] === -1);
          if (j === -1) retirer(v, [i]);
          else indices[j] = i;
        }
        let fragments = [];
        for (const [j, i] of indices.entries()) {
          if (i === -1) fragments.push(JSON.stringify(cible[j]));
          else if (fragments.length) {
            edits.push([positions.get(v).get(i).debutCle, 0, fragments.join(',') + ',']);
            fragments = [];
          }
        }
        if (fragments.length) ajouter(v, fragments.join(','));
      } else if (objet(v)) differences(v, cible, new Set([...Object.keys(v), ...Object.keys(cible)]));
      else {
        const t = positions.get(parent).get(cle).valeur;
        edits.push([t.index, t[0].length, JSON.stringify(cible)]);
      }
    }
  }
  if (suivi) differences(r, ajusterReglages(r, suivi, retrait),
    ['autoCompactWindow', 'enabledPlugins', 'enabledMcpjsonServers', 'permissions']);
  for (const [parent, cles] of retraits) appliquerRetraits(parent, cles);
  for (const [parent, fragments] of ajouts) {
    const pos = positions.get(parent);
    const reste = pos.size - (retraits.get(parent)?.size ?? 0);
    edits.push([pos.fin, 0, (reste ? ',' : '') + fragments.join(',')]);
  }
  let resultat = texte;
  for (const [i, n, ajout] of edits.sort((a, b) => b[0] - a[0]))
    resultat = resultat.slice(0, i) + ajout + resultat.slice(i + n);
  JSON.parse(resultat.replace(/^\uFEFF/, ''));
  return Buffer.from(resultat);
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
  let erreur = '', absents = 0;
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
      if (reponse.status === 404) absents++;
    } catch (e) { erreur = e.cause?.code ?? e.name; }
  }
  // Le dépôt répond, sans fichier pour ce poste : aucune mise à jour n'a encore été publiée.
  if (absents > 1) throw Object.assign(new Refus('Aucune mise à jour publiée pour ce poste.'), {absente: true});
  throw new Refus('Téléchargement impossible (' + erreur + '). Vérifiez la connexion Internet, puis recollez la phrase du mail.');
}

async function paquet(fichier, delai = 60000, sha) {
  const secret = lireJson(path.join(config, 'maj-secret.json'), 'Clé de mise à jour du poste');
  verifierPoste(secret.poste);
  const texte = fichier ? fs.readFileSync(fichier, 'utf8') : await telecharger(secret.poste, delai, sha);
  return ouvrirPaquet(texte, secret);
}
function verifierPoste(poste, pose = false) {
  const marque = path.join(racine, '.poste.json'), garde = path.join(racine, '.claude', 'garde.mjs');
  sansLien(marque);
  sansLien(garde);
  if (fs.existsSync(marque) || sansGarde(poste) && !pose)
    exiger(lireJson(marque, 'Marque du poste')?.poste === poste, 'Projet destiné à un autre poste.');
  if (sansGarde(poste)) exiger(!fs.existsSync(garde), 'Projet avec garde-fou, installation refusée.');
}
function ouvrirPaquet(texte, secret) {
  let e;
  try { e = JSON.parse(texte); } catch { throw new Refus('Paquet illisible.'); }
  exiger(e?.format === 1 && e.poste === secret.poste && Number.isSafeInteger(e.version) && e.version > 0, 'Paquet destiné à un autre poste, ou mal formé.');
  const signe = ['formation-temana-maj', e.format, e.poste, e.version, e.iv, e.donnees, e.tag].join('\n');
  exiger(typeof e.signature === 'string' && PUBLIQUES.some(cle => crypto.verify(null, Buffer.from(signe), cle, Buffer.from(e.signature, 'base64'))),
    'Signature invalide : paquet refusé.');
  let contenu;
  try {
    const dechiffre = crypto.createDecipheriv('aes-256-gcm', Buffer.from(secret.cle, 'base64'), Buffer.from(e.iv, 'base64'));
    dechiffre.setAAD(Buffer.from(e.poste + '\n' + e.version));
    dechiffre.setAuthTag(Buffer.from(e.tag, 'base64'));
    contenu = JSON.parse(zlib.gunzipSync(Buffer.concat([dechiffre.update(Buffer.from(e.donnees, 'base64')), dechiffre.final()])));
  } catch { throw new Refus('Paquet illisible avec la clé de ce poste.'); }
  exiger(contenu?.poste === e.poste && contenu.version === e.version && typeof contenu.titre === 'string', 'Paquet incohérent.');
  for (const rel of Object.keys(contenu.fichiers ?? {})) verifierChemin(rel, e.poste);
  if ('origines' in contenu) verifierOrigines(contenu.origines, e.poste, contenu.fichiers ?? {});
  if ('ajoutsReglages' in contenu) verifierAjouts(contenu.ajoutsReglages, e.poste);
  exiger(!sansGarde(e.poste) || !contenu.etape, 'Étape externe refusée sur un poste sans garde-fou.');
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

const empreinte = b => b === null ? null : crypto.createHash('sha256').update(b).digest('hex');
// latin1 conserve chaque octet, y compris dans les fichiers qui ne sont pas du texte UTF-8.
export const empreinteOrigine = b => empreinte(Buffer.from(b.toString('latin1').replaceAll('\r\n', '\n'), 'latin1'));
const programme = '.claude/maj.mjs', reglagesProjet = '.claude/settings.json';
const fichier = rel => path.join(racine, ...rel.split('/'));
function lireAvant(rel) {
  const cible = fichier(rel);
  sansLien(cible);
  const stat = fs.lstatSync(cible, {throwIfNoEntry: false});
  exiger(!stat || stat.isFile(), 'Destination incompatible : ' + rel);
  return {rel, cible, actuel: stat ? fs.readFileSync(cible) : null, mode: stat?.mode & 0o777};
}
function prevoir(plan, rel, calcul, permanent = false) {
  const ligne = lireAvant(rel);
  const texte = calcul(ligne.actuel);
  if (texte !== undefined && !ligne.actuel?.equals(texte)) plan.push({...ligne, texte, permanent});
}

// Le verrou est déjà pris. Toutes les copies sont terminées avant la première modification.
// Les fichiers absents sont eux aussi inventoriés, pour pouvoir retirer les ajouts.
function sauvegarder(plan, version) {
  const date = new Date().toISOString().replace(/[:.]/g, '-');
  const dossier = 'travaux/sauvegardes/maj-' + version + '-' + date + '-' + crypto.randomUUID();
  const fichiers = Object.create(null);
  for (const {rel, actuel, texte, mode, permanent} of plan) {
    if (actuel) ecrire(fichier(dossier + '/' + rel), actuel);
    if (!permanent) fichiers[rel] = {avant: empreinte(actuel), apres: empreinte(texte), mode};
  }
  const ajouts = plan.filter(l => l.actuel === null).map(l => l.rel);
  ecrire(fichier(dossier + '/config/maj-inventaire.json'), JSON.stringify({ajouts}) + '\n');
  return {dossier, fichiers};
}
// Après une longue veille ou une étape trop longue, un autre passage a pu prendre la suite : ne plus rien écrire ni restaurer.
function garderLaMain() {
  if (!verrouAMoi()) throw Object.assign(new Refus('Une autre installation a pris la suite.'), {releve: true});
}
function modifier(plan, apresCopie) {
  const faits = [], repertoires = new Set();
  try {
    for (const ligne of plan) {
      const {rel, cible, actuel, texte, mode} = ligne;
      garderLaMain();
      exiger(empreinte(lireAvant(rel).actuel) === empreinte(actuel), 'Le fichier vient de changer : ' + rel);
      for (let d = path.dirname(cible); !fs.existsSync(d); d = path.dirname(d)) repertoires.add(d);
      if (texte === null) fs.unlinkSync(cible);
      else ecrire(cible, texte, (mode || 0o600) | (/\.(?:command|sh)$/.test(rel) ? 0o100 : 0));
      faits.push(ligne);
    }
    garderLaMain();
    apresCopie?.(faits);
  } catch (e) {
    garderLaMain();
    const erreurs = [];
    for (const {rel, cible, actuel, mode} of faits.reverse()) {
      try {
        if (actuel) ecrire(cible, actuel, mode);
        else fs.rmSync(cible, {force: true});
      } catch { erreurs.push(rel); }
    }
    if (!erreurs.length) retirerNote();
    for (const d of repertoires) try { fs.rmdirSync(d); } catch {}
    const raison = e instanceof Refus ? e.message : e.code ?? 'erreur de copie';
    throw new Refus('Opération annulée. ' + (erreurs.length ? 'Restauration incomplète : ' + erreurs.join(', ') : 'Poste remis comme avant.') + ' ' + raison);
  }
}

// Une pose coupée pendant les copies (arrêt du poste) est défaite avant la suivante, qui repart ainsi de l'état d'avant.
// Sans cela, les fichiers déjà copiés échapperaient au retour arrière et passeraient ensuite pour personnels.
const notePose = 'config/maj-pose.json';
// Une note qui reste après une pose finie est sans effet : son numéro n'est plus supérieur à celui de l'état.
const retirerNote = () => { try { fs.rmSync(fichier(notePose), {force: true}); } catch {} };
const dossierSauvegarde = /^travaux\/sauvegardes\/maj-[\dT.Za-f-]+$/;
function defairePoseCoupee(poste) {
  const note = lireOuVide(fichier(notePose)) ?? {};
  const defaite = dossierSauvegarde.test(note.dossier) && note.version > etat().version ? note.version : 0;
  if (defaite)
    for (const [rel, {avant, apres, mode}] of Object.entries(note.fichiers ?? {})) {
      if (rel !== reglagesProjet) verifierChemin(rel, poste);
      const {cible, actuel} = lireAvant(rel);
      if (!actuel || empreinte(actuel) !== apres) continue;
      const texte = avant === null ? null : lireAvant(note.dossier + '/' + rel).actuel;
      if (empreinte(texte) !== avant) continue;
      if (texte) ecrire(cible, texte, mode);
      else fs.rmSync(cible);
    }
  retirerNote();
  return defaite;
}

function preparerCanal(plan, secret) {
  if (!fs.existsSync(fichier('.poste.json')))
    prevoir(plan, '.poste.json', () => Buffer.from(JSON.stringify({poste: secret.poste}) + '\n'), true);
  prevoir(plan, '.gitignore', actuel => {
    const texte = actuel?.toString('utf8') ?? '';
    const regles = texte.split(/\r?\n/).filter(l => /^!|^\/?config\/(?:maj-secret\.json|\*{0,2})$/.test(l));
    if (regles.length && !regles.at(-1).startsWith('!')) return;
    const fin = texte.includes('\r\n') ? '\r\n' : '\n';
    const ajout = (texte && !texte.endsWith('\n') ? fin : '') + 'config/maj-secret.json' + fin;
    return Buffer.concat([actuel ?? Buffer.alloc(0), Buffer.from(ajout)]);
  }, true);
  prevoir(plan, 'config/maj-secret.json', actuel => {
    if (actuel) {
      const s = lireJson(fichier('config/maj-secret.json'), 'Clé existante');
      exiger(s.poste === secret.poste && s.cle === secret.cle, 'Une autre clé est déjà installée, rien modifié.');
      return;
    }
    return Buffer.from(JSON.stringify(secret) + '\n');
  }, true);
}

function reparerCrochets() {
  const {poste, cle} = lireJson(0, 'Clé de l’amorce');
  exiger(sansGarde(poste) && typeof cle === 'string' && Buffer.from(cle, 'base64').length === 32, 'Poste ou clé inattendus.');
  verifierPoste(poste);
  const plan = [];
  preparerCanal(plan, {poste, cle});
  if (!etat().suspendue) prevoir(plan, reglagesProjet, avecCrochets);
  if (plan.length) {
    sauvegarder(plan, etat().version);
    modifier(plan);
  }
}

function verifierGarde(avant) {
  const apres = essaiGarde();
  exiger(apres === 'accord' || apres === 'refus' && avant === 'refus',
    'Le garde-fou ne répond plus comme avant (' + apres + ').');
}
const bilanConserves = liste => liste.length ? ' Fichiers personnels conservés : ' + liste.join(', ') + '.' : '';
async function appliquer(p, sortie = 'inherit', secret = null) {
  const dire = texte => { if (sortie === 'inherit') console.log(texte); };
  garderLaMain();
  defairePoseCoupee(p.poste);
  const libre = sansGarde(p.poste), avant = etat(), plan = [], conserves = [];
  const garde = libre ? null : essaiGarde();
  // Un garde-fou perdu ou cassé se répare à distance : le paquet doit alors le contenir, et l'essai final doit réussir.
  exiger(garde !== 'panne' && garde !== 'absent' || p.fichiers?.['.claude/garde.mjs'],
    'Garde-fou ' + (garde === 'absent' ? 'absent' : 'en panne') + ', mise à jour refusée.');
  const deja = p.version <= avant.version || Boolean(secret && p.version <= avant.suspendue);
  if (deja && !secret) {
    dire('OK     Déjà à jour : mise à jour n° ' + avant.version + ' installée (' + avant.titre + ').');
    return null;
  }
  if (secret) preparerCanal(plan, secret);
  const empreintes = Object.assign(Object.create(null), avant.empreintes);
  const vus = new Set();
  for (const [rel, b64] of Object.entries(p.fichiers ?? {})) {
    const cible = cheminProjet(rel, p.poste);
    const nom = rel.normalize('NFC').toLowerCase();
    exiger(!vus.has(nom), 'Destination en double : ' + rel);
    vus.add(nom);
    if (deja && (rel !== programme || fs.existsSync(cible))) continue;
    prevoir(plan, rel, actuel => {
      const texte = Buffer.from(b64, 'base64');
      // Un fichier déjà égal au paquet (pose coupée puis reprise) reste à nous, donc suivi aux versions suivantes.
      if (libre && rel !== programme && !actuel?.equals(texte) && (actuel || empreintes[rel]) && empreinte(actuel) !== empreintes[rel]
          && !(actuel && Object.hasOwn(p.origines ?? {}, rel) && p.origines[rel].includes(empreinteOrigine(actuel)))) {
        conserves.push(rel);
        return;
      }
      if (libre) empreintes[rel] = empreinte(texte);
      return rel === reglagesProjet ? Buffer.from(reglages(texte.toString('utf8'), cible)) : texte;
    }, Boolean(secret && rel === programme && !fs.existsSync(cible)));
  }
  const suivi = libre && !deja ? {avant: avant.ajoutsReglages, demande: p.ajoutsReglages ?? {}} : null;
  if (libre && !(deja && avant.suspendue))
    prevoir(plan, reglagesProjet, actuel => avecCrochets(actuel, null, suivi));
  if (deja && !plan.length) {
    dire('Le canal est déjà installé. Vos fichiers sont inchangés.'
      + (avant.suspendue ? ' La dernière mise à jour a été annulée sur ce poste : pour la remettre, lancez « node .claude/maj.mjs appliquer ».' : ''));
    return null;
  }
  const changes = plan.map(l => l.rel);
  const etatAvant = lireAvant('config/maj-etat.json');
  // Sur les postes historiques, brancher-auto peut aussi modifier ces deux fichiers
  // sans qu'ils figurent dans la liste du paquet (notamment chez Patrice).
  const indirects = p.etape ? [reglagesProjet, 'CLAUDE.md'].filter(rel => !changes.includes(rel)).map(lireAvant) : [];
  const retour = sauvegarder([...plan, ...indirects.map(l => ({...l, permanent: true})), {...etatAvant, permanent: true},
    {...lireAvant('config/maj-journal.log'), permanent: true}], p.version);
  retour.etat = empreinte(etatAvant.actuel);
  if (libre && retour.fichiers[reglagesProjet]) retour.node = nodeDurable();
  garderLaMain();
  if (!deja) ecrire(fichier(notePose), JSON.stringify({version: p.version, dossier: retour.dossier, fichiers: retour.fichiers}) + '\n');
  modifier(plan, faits => {
    if (p.etape) {
      try { lancerEtape(p.etape, sortie); }
      finally {
        for (const ligne of indirects) {
          const {rel, actuel, mode} = ligne;
          if (empreinte(actuel) === empreinte(lireAvant(rel).actuel)) continue;
          faits.push(ligne);
          changes.push(rel);
          retour.fichiers[rel] = {avant: empreinte(actuel), mode};
        }
      }
      for (const rel of [reglagesProjet, 'CLAUDE.md'])
        if (retour.fichiers[rel]) retour.fichiers[rel].apres = empreinte(lireAvant(rel).actuel);
    }
    if (!libre) verifierGarde(garde);
    garderLaMain();
    if (!deja) {
      const suivant = {version: p.version, titre: p.titre, date: new Date().toISOString(), retour,
        ...(libre ? {empreintes, conserves, ajoutsReglages: suivi.apres} : {})};
      exiger(empreinte(lireAvant(etatAvant.rel).actuel) === retour.etat, 'État modifié pendant la mise à jour.');
      ecrire(fichierEtat, JSON.stringify(suivant) + '\n');
    }
  });
  retirerNote();
  const bilan = bilanConserves(conserves);
  dire('OK     ' + changes.length + ' fichier(s) changé(s).' + bilan);
  dire('OK     Sauvegarde : ' + retour.dossier);
  dire(deja ? 'Canal remis en place.' : 'OK     Mise à jour n° ' + p.version + ' installée : ' + p.titre + '.');
  journal((deja ? 'canal réparé' : 'installée n° ' + p.version) + ' (' + changes.length + ' fichier(s)) : ' + p.titre + bilan);
  return {changes, conserves};
}

function revenir() {
  const {poste} = lireJson(path.join(config, 'maj-secret.json'), 'Clé du poste');
  verifierPoste(poste);
  const coupee = defairePoseCoupee(poste);
  if (coupee) {
    // La dernière mise à jour s'était arrêtée en route : la défaire suffit, la précédente reste en place.
    // Première installation coupée : rien n'est suspendu, pour que l'installateur relancé repose tout.
    if (etat().version) ecrire(fichierEtat, JSON.stringify({...etat(), suspendue: coupee}) + '\n');
    const texte = 'Mise à jour n° ' + coupee + ' annulée.';
    journal(texte + ' Elle avait été coupée pendant la pose.');
    console.log(texte + ' Pour la remettre, lancez « node .claude/maj.mjs appliquer ».');
    return;
  }
  const courant = etat(), retour = courant.retour;
  exiger(dossierSauvegarde.test(retour?.dossier), 'Aucune mise à jour à défaire.');
  const copie = rel => lireAvant(retour.dossier + '/' + rel).actuel;
  const ancien = copie('config/maj-etat.json');
  exiger(empreinte(ancien) === retour.etat, 'État précédent manquant ou altéré.');
  const precedent = ancien ? JSON.parse(ancien) : {version: 0, titre: 'aucune'};
  const plan = [], conserves = [];
  for (const [rel, note] of Object.entries(retour.fichiers)) {
    if (rel !== reglagesProjet) verifierChemin(rel, poste);
    const ligne = lireAvant(rel);
    const texte = note.avant === null ? null : copie(rel);
    exiger(empreinte(texte) === note.avant, 'Sauvegarde manquante ou altérée : ' + rel);
    if (empreinte(ligne.actuel) !== note.apres) {
      conserves.push(rel);
      if (rel === reglagesProjet && sansGarde(poste) && ligne.actuel) {
        const avant = texte ? JSON.parse(texte.toString('utf8').replace(/^\uFEFF/, '')) : {};
        const ajuste = avecCrochets(ligne.actuel, {avant, node: retour.node},
          {avant: courant.ajoutsReglages, precedent: precedent.ajoutsReglages});
        if (!ajuste.equals(ligne.actuel)) plan.push({...ligne, texte: ajuste});
      }
      continue;
    }
    plan.push({...ligne, texte, mode: note.mode || ligne.mode});
  }
  precedent.suspendue = Math.max(courant.version, courant.suspendue ?? 0);
  delete precedent.retour;
  prevoir(plan, 'config/maj-etat.json', () => Buffer.from(JSON.stringify(precedent) + '\n'));
  const garde = sansGarde(poste) ? null : essaiGarde();
  modifier(plan, () => { if (garde) verifierGarde(garde); });
  const texte = 'Mise à jour n° ' + courant.version + ' annulée.' + bilanConserves(conserves);
  journal(texte);
  console.log(texte + ' Pour la remettre, lancez « node .claude/maj.mjs appliquer ».');
}

export async function installer(projet, secret, texte) {
  ouvrirProjet(projet);
  exiger(sansGarde(secret.poste), 'Poste non prévu pour cette installation.');
  verifierPoste(secret.poste, true);
  const p = ouvrirPaquet(texte, secret);
  exiger(p.fichiers?.[programme], 'Programme de mise à jour absent du paquet.');
  const configExistait = fs.existsSync(config);
  exiger(prendreVerrou(), 'Une autre installation est en cours.');
  try {
    console.log('Projet de ' + p.poste + ' : ' + projet);
    const resultat = await appliquer(p, 'inherit', secret);
    if (resultat) console.log('Installation du projet terminée.');
  } finally {
    rendreVerrou();
    if (!configExistait) try { fs.rmdirSync(config); } catch {}
  }
}

// Un seul passage à la fois (crochets lancés ensemble, installation en arrière-plan).
function prendreVerrou() {
  sansLien(verrou);
  try {
    fs.mkdirSync(config, {recursive: true, mode: 0o700});
    fs.writeFileSync(verrou, String(process.pid), {flag: 'wx', mode: 0o600});
    return true;
  } catch {
    try { if (Math.abs(Date.now() - fs.statSync(verrou).mtimeMs) > 15 * 60000) { fs.rmSync(verrou, {force: true}); return prendreVerrou(); } } catch {}
    return false;
  }
}
// Sous Windows, un antivirus peut tenir le fichier un instant : la lecture se retente avant de croire le verrou perdu.
function verrouAMoi() {
  for (let i = 0; i < 10; i++) {
    try { return fs.readFileSync(verrou, 'utf8') === String(process.pid); }
    catch (e) { if (e.code === 'ENOENT') return false; }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
  return false;
}
const rendreVerrou = () => { if (verrouAMoi()) try { fs.rmSync(verrou, {force: true}); } catch {} };
// Une étape qui change les réglages ou le CLAUDE.md du poste (levée des interdits) demande aussi de relancer VS Code.
const relancer = (changes, etape) => Boolean(etape?.relancer) || changes.some(r => !/^\.claude\/[\w-]+\.mjs$/.test(r));
const installee = (p, {changes, conserves}) => 'Mise à jour n° ' + p.version + ' de Fabrice installée : ' + p.titre + '.' + bilanConserves(conserves)
  + (relancer(changes, p.etape) ? ' Pour finir, fermez VS Code puis rouvrez-le.' : '');
const annulee = (version, e) => 'Mise à jour n° ' + version + ' de Fabrice refusée par le poste, '
  + (/Restauration incomplète/.test(e?.message) ? 'et certains fichiers n\'ont pas pu être remis comme avant.' : 'rien n\'a changé.') + ' Prévenez Fabrice.';

// Crochet de Claude Code : rien à l'écran si rien n'a changé, jamais de blocage du message.
async function auto() {
  let evenement = 'UserPromptSubmit';
  if (!process.stdin.isTTY) try { evenement = JSON.parse(fs.readFileSync(0, 'utf8')).hook_event_name || evenement; } catch {}
  let a = lireOuVide(fichierAuto);
  if (evenement !== 'SessionStart' && !a.resultat && Date.now() - (a.verifie ?? 0) < 60000) return;
  if (!prendreVerrou()) return;
  const messages = [];
  let motifRetour = null, vu = null;
  const garder = () => { try { ecrire(fichierAuto, JSON.stringify(a) + '\n'); } catch {} };
  try {
    a = lireOuVide(fichierAuto);
    if (a.resultat) messages.push(a.resultat);
    delete a.resultat;
    a.verifie = Date.now();
    garder();
    const sha = vu = await dernierCommit(8000);
    if (sha === a.sha || a.enCours === sha && Date.now() - a.depuis < 15 * 60000) return;
    const p = await paquet(null, 15000, sha);
    const courant = etat();
    if (p.version <= Math.max(courant.version, courant.suspendue ?? 0)) { a.sha = sha; return garder(); }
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
    catch (e) {
      // Rien n'est noté comme lu : le message suivant reprend la mise à jour si l'autre passage ne l'a pas finie.
      if (e.releve) return journal('vérification impossible : ' + e.message);
      journal('refusée n° ' + p.version + ' : ' + e.message); messages.push(annulee(p.version, e)); motifRetour = 'refusée n° ' + p.version;
    }
    garder();
  } catch (e) {
    // Ce commit est noté comme lu : le poste ne redemande rien avant la prochaine publication.
    if (e.absente && vu) { a.sha = vu; garder(); }
    else journal('vérification impossible : ' + (e.message ?? e.name));
  }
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
  let version = '?', resultat = null, releve = false;
  try {
    const p = await paquet(null, 60000, sha);
    version = p.version;
    if (version <= etat().suspendue) return;
    const changes = await appliquer(p, 'ignore');
    if (changes) resultat = installee(p, changes);
  } catch (e) {
    releve = Boolean(e.releve);
    journal((releve ? 'vérification impossible' : 'refusée n° ' + version) + ' : ' + e.message);
    resultat = annulee(version, e);
  }
  finally {
    if (releve) return; // l'autre passage tient les notes et le verrou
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
// « article » finit par « cle » : reprendre-un-article reste lisible dans le relevé.
const SENSIBLE = /key|token|secret|pass|bearer|auth|cookie|credential|jeton|(?<!arti)cle$/i;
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
function finJournal() {
  try {
    const cible = path.join(config, 'maj-journal.log');
    sansLien(cible);
    return fs.readFileSync(cible, 'utf8').trim().split('\n').filter(Boolean).slice(-100);
  } catch { return []; }
}
const systeme = () => ({plateforme: process.platform, version: os.release(), processeur: process.arch, node: process.version});
const versionLocale = v => typeof v === 'string' ? /^(\d+\.\d+\.\d+)(?:[-+][\w.-]+)?$/.exec(v)?.[1] ?? null : null;
// Le relevé n'exécute aucun programme trouvé sur le poste.
function versionsLocales(maison) {
  let claude, vscode, extension;
  try {
    const nom = process.platform === 'win32' ? 'claude.exe' : 'claude';
    claude = versionLocale(path.basename(fs.realpathSync(path.join(maison, '.local/bin', nom)), '.exe'));
    // Sous Windows, claude.exe est une copie : la version se lit au nom du plus récent dossier téléchargé.
    if (!claude) claude = fs.readdirSync(path.join(maison, '.local/share/claude/versions')).map(versionLocale).filter(Boolean)
      .sort((x, y) => y.localeCompare(x, 'en', {numeric: true}))[0];
  } catch {}
  const dossiers = process.platform === 'win32'
    ? [path.join(maison, 'AppData/Local/Programs'), process.env.ProgramFiles,
        ...(process.env.LOCALAPPDATA ? [path.join(process.env.LOCALAPPDATA, 'Programs')] : [])]
    : ['/Applications', ...['Applications', 'Downloads', 'Desktop'].map(d => path.join(maison, d))];
  for (const d of dossiers) {
    if (!d || !path.isAbsolute(d)) continue;
    const base = path.join(d, process.platform === 'win32' ? 'Microsoft VS Code' : 'Visual Studio Code.app/Contents');
    // Les versions récentes de VS Code pour Windows rangent resources dans un sous-dossier au nom du commit.
    let racines = [base];
    if (process.platform === 'win32') try { racines.push(...fs.readdirSync(base).filter(n => /^[0-9a-f]{8,40}$/.test(n)).map(n => path.join(base, n))); } catch {}
    else racines = [path.join(base, 'Resources')];
    for (const r of racines)
      vscode ??= versionLocale(lireOuVide(path.join(r, process.platform === 'win32' ? 'resources/app' : 'app', 'package.json'))?.version);
    if (vscode) break;
  }
  const extensions = path.join(maison, '.vscode/extensions');
  const index = lireOuVide(path.join(extensions, 'extensions.json'));
  if (Array.isArray(index))
    extension = versionLocale(index.find(x => x?.identifier?.id === 'anthropic.claude-code')?.version);
  if (!extension) try {
    for (const d of fs.readdirSync(extensions, {withFileTypes: true})) {
      if (!d.isDirectory() || !/^anthropic\.claude-code-\d/i.test(d.name)) continue;
      const v = versionLocale(lireOuVide(path.join(extensions, d.name, 'package.json'))?.version);
      if (v && (!extension || v.localeCompare(extension, 'en', {numeric: true}) > 0)) extension = v;
    }
  } catch {}
  return {claude, vscode, extension};
}

// Relevé local par liste de champs autorisés. Ni les commandes, ni les arguments, ni les textes
// libres (titre, messages d'erreur, valeurs de configuration) ne sont recopiés dans le fichier.
function depannage() {
  const maison = os.homedir(), sys = systeme();
  const lire = rel => {
    try { sansLien(fichier(rel)); return lireOuVide(fichier(rel)) ?? {}; } catch { return {}; }
  };
  const id = lire('.poste.json').poste;
  const poste = /^(CLEA|JEAN-FRANCOIS|NATHAN|ORNELLA|PATRICE|LANA|PRESCILLIA)$/.test(id) ? id : 'inconnu';
  const e = lire('config/maj-etat.json'), a = lire('config/maj-auto.json');
  const hooks = lire(reglagesProjet).hooks ?? {};
  const nomSur = nom => /^[\p{L}\d_.@ -]{1,80}$/u.test(nom) && !SENSIBLE.test(nom)
    && !/(github_pat_|gh[pousr]_|sk-|AIza|xox[baprs]-|glpat-|eyJ|[a-z\d_-]{28,})/i.test(nom) ? nom : '(masqué)';
  const noms = liste => liste.map(nomSur).sort().join(', ') || 'aucun';
  const liste = rel => {
    try {
      sansLien(fichier(rel));
      return noms(fs.readdirSync(fichier(rel), {withFileTypes: true})
        .filter(d => !d.name.startsWith('.') && (d.isFile() || d.isDirectory())).map(d => d.name));
    } catch { return 'aucun'; }
  };
  const date = valeur => Number.isFinite(new Date(valeur).getTime()) ? new Date(valeur).toISOString() : 'inconnue';
  const numero = v => Number.isSafeInteger(v) && v >= 0 ? v : 0;
  const projet = '~/' + nomSur(path.basename(racine));
  const versions = versionsLocales(maison);
  const tableau = versionLocale(lire('.claude/skills/mon-tableau-de-bord/.claude-plugin/plugin.json').version);
  const cheminSur = rel => typeof rel === 'string' && nomPermis.test(rel) && !rel.includes('..')
    && rel.split('/').every(n => !/[. ]$/.test(n) && nomSur(n) === n);
  const conserves = Array.isArray(e.conserves) ? e.conserves : [];
  const lignes = [
    'Dépannage du poste ' + poste + ' du ' + date(Date.now()), 'Projet : ' + projet,
    'Claude Code : ' + (versions.claude ?? 'version inconnue'), 'Node : ' + sys.node,
    'VS Code : ' + (versions.vscode ?? 'version inconnue'), 'Extension Claude Code : ' + (versions.extension ?? 'version inconnue'),
    'Tableau de bord : ' + (tableau ?? 'version inconnue'),
    'Système : ' + sys.plateforme + ' ' + sys.version + ' ' + sys.processeur,
    'Mise à jour n° ' + numero(e.version) + ' du ' + date(e.date),
    'Version suspendue : ' + numero(e.suspendue), 'Dernière vérification : ' + date(a.verifie),
    'Fichiers personnels conservés : ' + conserves.length,
    ...conserves.map(rel => cheminSur(rel) ? rel : '(masqué)'),
    'Crochets du projet : ' + noms(Object.keys(hooks)),
  ];
  for (const ev of evenements) {
    const actif = Array.isArray(hooks[ev]) && hooks[ev].some(g => Array.isArray(g?.hooks) && g.hooks.some(automatique));
    lignes.push(ev + ' : mise à jour ' + (actif ? 'branchée' : 'absente'));
  }
  const serveurs = lire('.mcp.json').mcpServers;
  const nomsMcp = objet(serveurs) ? Object.keys(serveurs).map(n =>
    /[@:\/\\]|\.\w{2,}$|^(?:\d+\.){3}\d+$/.test(n) ? '(masqué)' : n) : [];
  lignes.push('Serveurs MCP : ' + noms(nomsMcp),
    'Skills : ' + liste('.claude/skills'), 'Commandes : ' + liste('.claude/commands'), '', 'Fichiers du projet');
  const presences = lire('.claude/tableau-projet.json').presences;
  const attendus = new Set(['CLAUDE.md', '.mcp.json', '.poste.json', programme, reglagesProjet, '.claude/tableau-projet.json',
    ...(Array.isArray(presences) ? presences.slice(0, 20) : [])]);
  for (const rel of attendus) {
    if (typeof rel !== 'string' || !cheminSur(rel.replace(/\/$/, ''))) continue;
    let present = false;
    try {
      const cible = fichier(rel.replace(/\/$/, ''));
      sansLien(cible);
      const stat = fs.lstatSync(cible);
      present = rel.endsWith('/') ? stat.isDirectory() : stat.isFile();
    } catch {}
    lignes.push(rel + ' : ' + (present ? 'oui' : 'non'));
  }
  lignes.push('', 'Journal de mise à jour');
  for (const ligne of finJournal().slice(-30)) {
    const m = /^(\d{4}-\d\d-\d\dT[\d:.]+Z) (installée|refusée|Mise à jour|vérification impossible|retour impossible|retour envoyé|amorce|canal réparé)( n° \d+)?( annulée)?/.exec(ligne);
    lignes.push(m ? m[0] + (ligne.includes('conservés :') ? ' (fichiers conservés)' : '') : '(texte libre masqué)');
  }
  const nom = 'depannage-' + poste + '-' + new Date().toISOString().slice(0, 10) + '.txt';
  const bureaux = ['Desktop', 'Bureau'];
  for (const d of fs.readdirSync(maison, {withFileTypes: true})) if (d.isDirectory() && /^OneDrive/i.test(d.name))
    bureaux.push(path.join(d.name, 'Desktop'), path.join(d.name, 'Bureau'));
  for (const dir of [...bureaux, '']) {
    const dossier = path.join(maison, dir), cible = path.join(dossier, nom);
    try {
      if (!fs.lstatSync(dossier).isDirectory()) continue;
      const tmp = cible + '.' + crypto.randomUUID();
      fs.writeFileSync(tmp, lignes.join('\n') + '\n', {mode: 0o600, flag: 'wx'});
      try { fs.renameSync(tmp, cible); } finally { fs.rmSync(tmp, {force: true}); }
      console.log('Relevé de dépannage enregistré.');
      console.log('FICHIER=' + cible);
      return;
    } catch {}
  }
  throw new Refus('Impossible d’écrire le relevé sur le Bureau ou dans le dossier personnel.');
}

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
  const journalFin = finJournal();
  const e = etat(), garde = essaiGarde(), crochets = branche(), canalCompte = (() => { try { return fs.readFileSync(reglagesCompte, 'utf8').includes('formation-temana-amorce'); } catch { return false; } })();
  const auto = lireOuVide(fichierAuto);
  return {format: 1, poste: lireOuVide(path.join(config, 'maj-secret.json')).poste ?? '?', date: new Date().toISOString(), motif,
    resume: 'Mise à jour n° ' + e.version + ' (' + e.titre + ') ; garde-fou : ' + garde + ' ; mise à jour automatique : ' + (crochets ? 'branchée' : 'NON branchée')
      + ' ; canal du compte : ' + (canalCompte ? 'posé' : 'absent') + ' ; dernière ligne du journal : ' + (journalFin.at(-1) ?? 'aucune'),
    systeme: {...systeme(), claudeCode: process.env.CLAUDE_CODE_ENTRYPOINT ?? null},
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

// Commandes du poste
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  ouvrirProjet(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
  const [action, option, fichier, ...reste] = process.argv.slice(2);
  const parCle = process.env.MAJ_PAR_CLE === '1'; // passage de la clé : le bilan vient de installer-maj.mjs
  if (action === 'auto' && option === undefined) {
    try { await auto(); } catch {}
    process.exitCode = 0;
  } else if (action === 'fond' && fichier === undefined) {
    try { await fond(option); } catch {}
  } else if (action === 'retour-fond' && fichier === undefined) {
    try { await envoyer(String(option ?? 'relevé').slice(0, 100)); } catch (e) { journal('retour impossible : ' + (e.message ?? e.name)); }
  } else if (['retour', 'revenir', 'depannage', 'brancher'].includes(action)) try {
    if (action === 'retour') {
      exiger(!reste.length && (option === undefined || option === '--dossier' && fichier), 'Commande attendue : node .claude/maj.mjs retour');
      const r = option ? retourDossier(fichier, 'passage de la clé') : await envoyer('demandé sur le poste');
      console.log('OK     Retour d\'état ' + (option ? 'copié dans ' + fichier : 'envoyé à Fabrice') + ' : ' + r.resume);
    } else {
      exiger(option === undefined, 'Argument inattendu.');
      if (action === 'depannage') depannage();
      else {
        exiger(prendreVerrou(), 'Une mise à jour est déjà en cours.');
        try { if (action === 'revenir') revenir(); else reparerCrochets(); } finally { rendreVerrou(); }
      }
    }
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
      const local = fichier ? await paquet(fichier) : null;
      if (!prendreVerrou()) throw new Refus('Une mise à jour est déjà en cours : attendez une minute, puis recommencez.');
      try {
        const p = local ?? await paquet(fichier);
        const resultat = await appliquer(p);
        if (resultat && !parCle) console.log(relancer(resultat.changes, p.etape) ? 'Fermez VS Code, puis rouvrez-le pour charger la mise à jour.' : 'La mise à jour est déjà active.');
      } finally { rendreVerrou(); }
      if (!fichier) lancerRetour('phrase du mail collée');
    }
    if (!parCle) console.log('Tout est bon.');
  } catch (e) {
    console.log('ÉCHEC  ' + (e instanceof Refus ? e.message : 'Erreur inattendue : ' + (e.code ?? e.message)));
    if (!parCle) console.log('Montrez cet écran à Fabrice.');
    process.exitCode = 1;
  }
}
