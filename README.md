# Météo neige

Page web qui compare plus de 20 sources météo gratuites : 17 modèles via Open-Meteo (Environnement Canada GEM/HRDPS, NOAA GFS/HRRR/NBM/NAM, ECMWF IFS/AIFS, GraphCast, ICON, ARPEGE, UKMO, JMA, KMA…), 4 prévisions d’ensemble, MET Norway et la prévision officielle d’Environnement Canada, et calcule un consensus pour décider quand sortir l'équipe de déneigement :

- neige : médiane des sources et part des sources au-dessus du seuil (3 cm par défaut) ;
- glace : pluie verglaçante, pluie puis gel, fonte puis gel (-1 °C) ;
- plusieurs secteurs côte à côte.

Tout est dans `index.html`, sans serveur ni clé d'API.

## Alertes sur le cellulaire

`.github/workflows/alerte.yml` lance `alerte/alerte.mjs` :

- à 17 h : résumé de la nuit (17 h → 8 h) pour chaque secteur, toujours envoyé ;
- à 21 h, 1 h, 5 h, 9 h et 13 h : revérification des 16 prochaines heures ; notification seulement si la neige ou la glace d'un secteur monte d'un niveau par rapport à ce qui a déjà été annoncé.

Les messages arrivent par [ntfy](https://ntfy.sh) (application gratuite). Le nom du canal est gardé secret dans le secret `NTFY_TOPIC` du dépôt. Les réglages (seuil, secteurs) sont dans `alerte/config.json`.
