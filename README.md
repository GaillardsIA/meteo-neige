# Météo neige

Page web qui compare une douzaine de modèles météo gratuits (Open-Meteo : Environnement Canada GEM/HRDPS, NOAA GFS/HRRR/NBM, ECMWF, ICON, ARPEGE, UKMO, JMA…) et calcule un consensus pour décider quand sortir l'équipe de déneigement :

- neige : médiane des sources et part des sources au-dessus du seuil (3 cm par défaut) ;
- glace : pluie verglaçante, pluie puis gel, fonte puis gel (-1 °C) ;
- plusieurs secteurs côte à côte.

Tout est dans `index.html`, sans serveur ni clé d'API.

## Alertes sur le cellulaire

`.github/workflows/alerte.yml` lance `alerte/alerte.mjs` :

- tous les jours à 17 h : résumé de la nuit (17 h → 8 h) pour chaque secteur ;
- à 23 h et à 3 h : nouvelle alerte seulement si un secteur passe à « Réveillez l'équipe » et que ce n'était pas déjà annoncé à 17 h.

Les messages arrivent par [ntfy](https://ntfy.sh) (application gratuite). Le nom du canal est gardé secret dans le secret `NTFY_TOPIC` du dépôt. Les réglages (seuil, secteurs) sont dans `alerte/config.json`.
