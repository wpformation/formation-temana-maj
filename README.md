# Mises à jour des postes de la formation Temana

Ce dépôt ne contient que des paquets de mise à jour chiffrés, un par poste (`<POSTE>.json`).

Chaque paquet est chiffré pour un seul poste et signé par le formateur. Un poste refuse tout paquet dont la signature ne correspond pas à la clé publique inscrite dans son programme de mise à jour (`.claude/maj.mjs`), et il ne sait lire que le sien.

Le stagiaire installe une mise à jour en collant dans Claude Code la phrase reçue par mail. Rien à faire ici.

Le dossier `amorce/` contient le programme de mise à jour (`maj.mjs`) et sa signature (`maj.mjs.sig`). Le réglage d'équipe Claude de la formation s'en sert pour remettre la mise à jour automatique sur un poste qui l'aurait perdue. Le poste refuse ce programme si la signature ne correspond pas.
