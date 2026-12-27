# Trading Intelligence — guide

## Architecture (phase 1)
- PWA en HTML/JavaScript, sans serveur, sans abonnement, sans clé API. Hébergement : GitHub Pages (gratuit).
- Données : flux public WebSocket de Deriv (cours en direct + bougies historiques). W1 est reconstruit à partir de D1.
- Moteur (engine.js) : règles de price action et indicateurs, statistiques sur l'historique. Ce n'est PAS un réseau de neurones : aucune IA entraînée ne prédit le prix ici.
- Graphique dessiné par l'application (aucune bibliothèque externe).
- Calendrier et actualités : widgets TradingView.
- Stockage : sur votre téléphone uniquement. Sauvegarde par Exporter / Importer.

## Mise en ligne depuis l'iPhone
1. Dans Fichiers, touchez le zip pour le décompresser.
2. Sur github.com (Safari) : New repository, nom "TradingIA", Public.
3. "uploading an existing file" : ajoutez tous les fichiers du dossier (pas le zip), puis Commit changes. Le dossier "tests" n'est pas nécessaire.
4. Settings > Pages > Branch : main, dossier / (root) > Save.
5. Attendez 1 à 2 minutes, ouvrez https://VOTRE-NOM.github.io/TradingIA/ dans Safari.
6. Partager > Sur l'écran d'accueil.

## Premiers contrôles (obligatoires)
- En haut : "Temps réel Deriv" et un prix proche de celui de MT5. Sinon, ne vous fiez à rien et envoyez-moi une capture.
- Paramètres : vérifiez taille du contrat, lot minimum et spread avec la "Spécification" du symbole dans MT5.
- Risque : saisissez votre vrai solde.

## Ce qui n'est pas fait
- Analyse de captures d'écran (nécessite une IA de vision payante). Alternative : envoyez la capture à Claude.
- Connexion MT5 / Exness et envoi d'ordres (nécessite un programme sur un PC ou un serveur). Aucun ordre n'est passé.
- Notifications quand l'application est fermée (nécessite un serveur).
- Volume, VWAP, Volume Profile, spread réel MT5, DXY, rendements US : non fournis par cette source.
- Blocage automatique autour des annonces : vous saisissez l'heure dans "Calendrier".
- Zones : Order Blocks, FVG, pivots ; les canaux sont une simple régression sur 100 bougies, pas des lignes de tendance tracées à la main.

## Lire les statistiques
Le backtest porte sur l'historique chargé, avec un spread estimé. Il ne garantit rien. Testez au moins 100 trades, puis suivez les signaux sur compte démo pendant plusieurs semaines avant tout argent réel.

## Version 2.2
- Position figée : entrée, SL et objectif ne changent plus jusqu'au SL, au TP ou à l'expiration (96 bougies).
- Filtre strict : ADX d'au moins 20, unité d'entrée non contraire, prix du bon côté de l'EMA200.
- Publication seulement si la stratégie a au moins 30 trades passés et un gain moyen positif sur les deux moitiés de l'historique chargé. NO TRADE sera fréquent.
- Aucun taux de réussite n'est garanti. Le taux affiché est mesuré sur le passé.
- Testez d'abord plusieurs semaines sur compte démo.
