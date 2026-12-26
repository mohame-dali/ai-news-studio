#!/usr/bin/env node

/**
 * AI News Studio — Contrôle des fins de ligne des fichiers stagés.
 *
 * Règle : un fichier stagé ne doit pas changer de style de fin de ligne
 * par rapport à sa forme suivie (CRLF ou LF). Les nouveaux fichiers doivent
 * avoir des fins de ligne homogènes (pas de mélange CRLF/LF dans un même
 * fichier). Zéro dépendance (Node built-ins + git uniquement).
 *
 * Usage : node scripts/check-staged-line-endings.mjs [fichiers...]
 * Sans argument, contrôle tous les fichiers stagés (`git diff --cached`).
 * Code de sortie : 0 = OK, 1 = au moins un fichier en faute.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', windowsHide: true }).trim();
}

function styleOf(buffer) {
  const hasCrlf = buffer.includes('\r\n');
  // Un LF seul = un \n non précédé de \r.
  const hasLfOnly = /(^|[^\r])\n/.test(buffer.toString('latin1'));
  if (hasCrlf && hasLfOnly) return 'mixed';
  if (hasCrlf) return 'CRLF';
  if (hasLfOnly) return 'LF';
  return 'none';
}

function main() {
  let files = process.argv.slice(2).filter((f) => f && !f.startsWith('-'));
  if (files.length === 0) {
    const out = git(['diff', '--cached', '--name-only', '-z']);
    files = out.split('\0').filter(Boolean);
  }
  const failures = [];
  for (const file of files) {
    let workTree;
    try {
      workTree = fs.readFileSync(file);
    } catch {
      continue; // Fichier supprimé ou illisible : hors périmètre.
    }
    // Fichiers binaires : on ignore (détection heuristique simple).
    if (workTree.includes(0)) continue;
    const workStyle = styleOf(workTree);
    if (workStyle === 'mixed') {
      failures.push(`${file} : fins de ligne mélangées CRLF/LF dans le fichier stagé`);
      continue;
    }
    let committed;
    try {
      // HEAD, pas l'index : après `git add`, l'index contient déjà la version stagée.
      committed = execFileSync('git', ['show', `HEAD:${file}`], { windowsHide: true });
    } catch {
      continue; // Nouveau fichier (pas de HEAD) : homogénéité déjà vérifiée ci-dessus.
    }
    if (committed.includes(0)) continue;
    const committedStyle = styleOf(committed);
    if (
      (workStyle === 'CRLF' || workStyle === 'LF') &&
      (committedStyle === 'CRLF' || committedStyle === 'LF') &&
      workStyle !== committedStyle
    ) {
      failures.push(
        `${file} : fins de ligne ${workStyle} en stagé, ${committedStyle} en suivi — convertir sans changer le contenu, ou annuler la conversion`
      );
    }
  }
  if (failures.length > 0) {
    for (const failure of failures) process.stderr.write(`[lignes] ${failure}\n`);
    process.exit(1);
  }
}

main();
