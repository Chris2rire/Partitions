# Partitions : application Android hors ligne

Partitions lit un fichier audio enregistré sur la tablette, sépare les instruments et écrit la partition de chacun.

- **Choix du fichier** : on choisit un dossier de la tablette, on le parcourt (sous-dossiers compris), puis on touche le fichier audio voulu (MP3, WAV, FLAC, OGG, M4A/AAC, Opus).
- **Séparation par IA** (Demucs, 6 pistes) : chant, piano, guitare, basse, batterie et autres instruments.
- **Transcription** (Basic Pitch) : notes, rythme quantifié, tempo, armure, premier temps de la mesure.
- **Lecture sur tablette** : une partition par instrument et un conducteur avec toutes les parties.
  - On tourne les pages en touchant le bord droit ou gauche, ou avec une pédale Bluetooth.
  - Le mode plein écran s'active en touchant le centre ; on règle aussi le zoom.
  - L'écoute de la piste isolée permet de vérifier la partition.
- **Transposition par pupitre** : Si♭ (trompette, clarinette, saxophone ténor), Mi♭ (saxophone alto, baryton), Fa (cor), octaves.
- **Réglages après coup, sans refaire l'analyse** : mesure (4/4, 3/4, 2/4, 6/8, 12/8), tempo ×2 ou ÷2, décalage du premier temps, précision rythmique.
- **Modification graphique des partitions** (bouton *Modifier* du lecteur) : voir plus bas.
- **Export MusicXML** dans le sous-dossier `Partitions` du dossier choisi. Le fichier s'ouvre dans MuseScore, Finale, Sibelius, etc. pour corriger la partition.
- **Bibliothèque** : les morceaux traités sont conservés dans l'application.

L'application ne se connecte à aucun serveur : tout le calcul se fait sur la tablette.

## Modifier une partition

Dans le lecteur, choisissez un instrument puis touchez **Modifier**. Une palette d'outils apparaît en bas de l'écran.

- **Sélection** : touchez une note, elle passe en rouge.
  - Changez sa hauteur (▲ ▼ d'un demi-ton ou d'une octave) ou sa durée (double croche → ronde, avec le bouton • pour une note pointée).
  - Avancez-la ou retardez-la d'un pas de la grille rythmique (◀ ▶), ou supprimez-la (✕).
- **+ Ajouter** : choisissez une durée, puis touchez la portée à l'endroit voulu. La hauteur dépend de la ligne ou de l'interligne touché, en tenant compte de l'armure. Touchez plusieurs hauteurs au même endroit pour former un accord.
- **Batterie** : ▲ ▼ change l'élément joué (grosse caisse, caisse claire, tom, charleston, cymbale). En mode ajout, la position sur la portée choisit l'élément.
- **Armure** : change la tonalité de toutes les parties.
- **Annuler / Rétablir** : jusqu'à 100 étapes.
- **Clavier Bluetooth** : flèches haut et bas pour la hauteur (avec Maj pour l'octave), gauche et droite pour déplacer, Suppr pour effacer, Ctrl+Z et Ctrl+Y pour annuler et rétablir.

Les modifications sont enregistrées au fur et à mesure. Elles apparaissent dans le conducteur et dans l'export MusicXML.

Le conducteur ne se modifie pas directement : on modifie chaque instrument. Pendant la modification, la partition s'affiche en son réel (pupitre en Ut).

Les **Réglages** (mesure, tempo, premier temps) réécrivent toutes les partitions à partir de l'analyse : les modifications manuelles sont alors perdues, et l'application le signale avant.

## Obtenir l'APK (compilation sur GitHub)

1. Créez un dépôt sur github.com. Il peut être privé.
2. Envoyez-y **tout le contenu de ce dossier**, y compris le dossier caché `.github`. Le plus simple est d'utiliser GitHub Desktop, ou en ligne de commande :
   ```
   git init && git add . && git commit -m "Partitions"
   git branch -M main
   git remote add origin https://github.com/<vous>/<depot>.git
   git push -u origin main
   ```
3. La compilation démarre automatiquement : suivez-la dans l'onglet **Actions**. La première fois, elle prend 15 à 25 minutes, car le modèle Demucs est téléchargé puis converti. Les fois suivantes, elle prend environ 5 minutes.
4. Une fois la compilation terminée, l'APK se trouve à deux endroits :
   - dans l'onglet **Releases** du dépôt, sous le nom `Partitions.apk` (pratique pour le télécharger directement depuis la tablette) ;
   - dans **Actions** → la dernière exécution → section *Artifacts* (fichier zip).
5. Sur la tablette, ouvrez `Partitions.apk`. Android demande d'autoriser l'installation d'applications provenant de cette source : acceptez.

L'APK pèse environ 180 Mo, car il contient les modèles d'IA et le moteur de calcul.

Pour compiler sans GitHub, ouvrez le dossier dans **Android Studio**. Lancez d'abord `outils/exporter_demucs.py`, voir l'en-tête du script (Python 3.11 avec `torch`, `demucs`, `onnx` et `onnxruntime`), puis *Build → Build APK*. Sans le modèle Demucs, l'application fonctionne quand même, mais elle produit une seule partition de réduction.

## Configuration conseillée

- Android 8 ou plus récent. Pour la séparation par IA, une tablette récente avec **6 Go de mémoire vive ou plus** est conseillée.
- **Durée du traitement** : la séparation est l’étape la plus longue. À titre indicatif, comptez 2 à 4 minutes de calcul par minute de musique sur une tablette récente, davantage sur un modèle d’entrée de gamme. L'écran reste allumé pendant le calcul.
- Si la séparation est décochée, on obtient une seule partition (réduction piano) en quelques dizaines de secondes.

## Ce qu'il faut savoir sur le résultat

La transcription automatique fournit une **base de travail**, pas une édition prête à imprimer. Elle fonctionne le mieux sur des enregistrements clairs et des parties peu chargées (mélodie, basse). Les accords denses, les effets (distorsion, réverbération) et les tempos très libres produisent davantage d'erreurs.

Si les mesures semblent décalées ou si le tempo paraît doublé, utilisez **Réglages** : tempo ÷2 ou ×2, puis premier temps.

La batterie est notée sur une portée de percussion simplifiée : grosse caisse, caisse claire et charleston.

## Organisation du projet

```
app/src/main/java/fr/partitions/app/
    MainActivity.java   WebView, accès aux dossiers (Storage Access Framework), pont JavaScript
    Moteur.java         calcul natif : Demucs (STFT/iSTFT + ONNX Runtime) et Basic Pitch
app/src/main/assets/web/
    index.html, css/, js/app.js    interface
    js/travail.js                  worker de calcul (relais vers le natif, sinon WebAssembly)
    js/demucs.js, js/dsp.js        séparation (version WebAssembly de secours)
    js/basicpitch.js               décodage des notes (portage de basic-pitch)
    js/tempo.js, js/batterie.js    tempo, temps, batterie
    js/musicxml.js, js/moteur.js   quantification, tonalité, modèle de partition, écriture MusicXML
    js/editeur.js                  édition graphique (sélection, ajout, outils, annulation)
    lib/                           OpenSheetMusicDisplay, onnxruntime-web
    models/nmp.onnx                modèle Basic Pitch (le modèle Demucs est ajouté par le workflow)
outils/exporter_demucs.py          conversion Demucs → ONNX, avec vérification numérique
.github/workflows/construire-apk.yml
```

## Licences des composants

- Demucs (Meta) : MIT.
- Basic Pitch (Spotify) : Apache 2.0.
- OpenSheetMusicDisplay : BSD-3.
- ONNX Runtime : MIT.
