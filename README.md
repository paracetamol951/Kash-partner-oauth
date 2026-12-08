# Démo OAuth Kash.click

Ce client Node.js permet de connecter un compte Kash.click et de lire les commandes de démonstration d’un établissement fictif. Il utilise Node.js 24 et les API du frontal Kash.click de développement.

## Configuration

Enregistrez une application partenaire TEST auprès de votre frontal Kash.click local avec l’URL de retour `http://127.0.0.1:8786/oauth/callback`. Accordez au client le droit `orders.drafts.read`. Pour pouvoir créer la commande d’exemple, déclarez aussi `catalog.read` et `orders.drafts.create`.

Placez le `client_id` et le `client_secret` TEST dans un fichier JSON privé, hors du dossier partagé. Le chemin par défaut est `%LOCALAPPDATA%\Kash.click\oauth-demo.json` sous Windows et `~/.config/Kash.click/oauth-demo.json` sous Linux et macOS. La variable `KASH_OAUTH_DEMO_CREDENTIALS_FILE` permet de choisir un autre fichier.

Le frontal par défaut est `http://kash.test:8085`. La variable `KASH_OAUTH_DEMO_ISSUER` permet de renseigner la même origine locale que celle utilisée pour OAuth, par exemple `http://localhost:8085`.

## Lancement

Dans ce dossier, lancez le serveur.

```sh
node server.mjs
```

Ouvrez [la démo](http://127.0.0.1:8786/) et cliquez sur **Connecter mon compte Kash.click**. Connectez-vous avec un profil administrateur d’un établissement de test autonome, sélectionnez-le et accordez **Suivre les commandes de cette application**.

La liste affiche les commandes de cette application. Si elle est vide, accordez en plus **Consulter le catalogue** et **Créer des commandes à valider**, puis utilisez **Créer une commande de démonstration** avec un établissement doté d’un catalogue. Reconnectez-vous depuis la démo si le jeton expire.

Le serveur effectue l’échange du code d’autorisation avec PKCE S256, contrôle `state` et `iss` et conserve le jeton côté serveur en mémoire. Il écoute sur `127.0.0.1`.

Pour tester les notifications de commandes, utilisez une application TEST dédiée avec une URL de retour HTTPS publique et un récepteur sur le même hôte. Kash.click affiche les notifications TEST dans **Mode TEST — Messages simulés**.
