# Polices embarquées

Fichiers WOFF2 (sous-ensemble latin) servis par `next/font/local` dans `app/layout.tsx`.
Ils sont versionnés pour que le build ne dépende pas du réseau (CI, Docker).

| Fichier                               | Police                    | Graisses  | Licence                   |
| ------------------------------------- | ------------------------- | --------- | ------------------------- |
| `barlow-condensed-700-latin.woff2`    | Barlow Condensed          | 700       | SIL Open Font License 1.1 |
| `manrope-variable-latin.woff2`        | Manrope (variable)        | 200 – 800 | SIL Open Font License 1.1 |
| `jetbrains-mono-variable-latin.woff2` | JetBrains Mono (variable) | 100 – 800 | SIL Open Font License 1.1 |
| `opendyslexic-400.woff2`              | OpenDyslexic              | 400       | SIL Open Font License 1.1 |
| `opendyslexic-700.woff2`              | OpenDyslexic              | 700       | SIL Open Font License 1.1 |

Sources : Google Fonts (fonts.gstatic.com) ; OpenDyslexic depuis
[github.com/antijingoist/opendyslexic](https://github.com/antijingoist/opendyslexic) (dossier
`compiled/`, non modifiée, licence complète dans `OFL-OpenDyslexic.txt`). Elle n'est chargée que
si l'utilisateur la choisit dans Paramètres.
