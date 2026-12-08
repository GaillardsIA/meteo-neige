# Météo neige

Page web qui compare une douzaine de modèles météo gratuits (Open-Meteo : Environnement Canada GEM/HRDPS, NOAA GFS/HRRR/NBM, ECMWF, ICON, ARPEGE, UKMO, JMA…) et calcule un consensus pour décider quand sortir l'équipe de déneigement :

- neige : médiane des sources et part des sources au-dessus du seuil (3 cm par défaut) ;
- glace : pluie verglaçante, pluie puis gel, fonte puis gel (-1 °C) ;
- plusieurs secteurs côte à côte.

Tout est dans `index.html`, sans serveur ni clé d'API.
