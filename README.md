# MillMaker

Logiciel de FAO pour fraiseuse CNC 3 axes, qui tourne dans le navigateur. Il fonctionne comme FoamMaker et en reprend le style.

1. **Préparation** : import des pièces (STEP, IGES, STL, OBJ), orientation, brut (bloc ou cylindre, autour de la pièce ou aux cotes saisies), zéro pièce (G54) et fixations (étau, brides, cales, gabarits importés). On place ensuite l'ensemble sur la table.
2. **Usinage** : opérations de surfaçage, ébauche 3D, finition parallèle, finition Z constant, contournage (avec attaches) et perçage, avec le choix de l'outil et des conditions de coupe.
3. **Simulation & G-code** : brut avant et après, lecture pas à pas synchronisée avec le G-code, carte d'écart avec la pièce (matière restante, pièce entamée) et détection des collisions. Le G-code se télécharge ensuite.
4. **Commande** : pilotage d'une machine GRBL par USB (Web Serial, Edge ou Chrome) ou FluidNC en WiFi : déplacements, zéros, broche et envoi du programme.
5. **Outils** : bibliothèque de fraises, calcul des conditions de coupe selon la matière, programmes rapides (surfaçage d'un rectangle, perçage en grille).
6. **Machine** : courses, table, broche, changement d'outil, moteurs et modèle 3D (remplaçable par tes propres fichiers STL).

Les projets s'enregistrent en `.mill`. Les outils et les machines restent dans le navigateur.

## Lancer en local

Les modules ES demandent un serveur HTTP, par exemple :

```
npx serve .
```

Après une modification d'un fichier JS, lance `node tools/stamp.mjs` pour mettre à jour les numéros de version dans `index.html`.

## Licence

Voir `LICENSE`.
