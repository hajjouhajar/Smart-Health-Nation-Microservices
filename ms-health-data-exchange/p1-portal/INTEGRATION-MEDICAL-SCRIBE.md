# Intégration Medical Scribe dans Health Data Exchange

L'espace médecin existant, servi par **Health Data Exchange sur 8013**, contient l'accès à Medical Scribe. Le backend Scribe reste un microservice distinct sur **8015**. Aucun serveur de démonstration supplémentaire n'est nécessaire.

## Architecture

```text
Navigateur : espace médecin HDE (8013)
  ├─ dossier patient et partage : API HDE existantes
  └─ assistant IA : même composant React MedicalScribe
       └─ /api/v1/scribe/** sur HDE
            └─ HTTP vers Medical Scribe (8015), jeton et établissement transmis
                 ├─ /api/v1/auth/me sur HDE : identité professionnelle vérifiée
                 └─ /api/v1/patients/{INS}/scribe-context sur HDE : consultations autorisées
```

Le portail sert les fichiers compilés de Scribe ; le cadre de même origine isole ses styles et conserve son microphone et ses protections contre les modifications non enregistrées. Le bouton utilise l'événement `g5:patient-context` déjà fourni par le dossier HDE.

## Construire l'interface une fois

Depuis la racine :

```powershell
.\ms-medical-scribe\frontend-integration\build-portal.ps1
```

Ce script compile **les composants Scribe existants** dans `ms-health-data-exchange/p1-portal/target/generated-resources/static/medical-scribe`. Maven les inclut dans le service HDE au prochain lancement/packaging. Node est nécessaire à la compilation, pas à l'exécution des deux services. Aucune nouvelle application ni copie de composants métier n'est créée.

Si vous faites `mvn clean`, exécutez cette compilation **après le nettoyage et avant `package` ou `spring-boot:run`** : le nettoyage supprime les ressources générées. Exemple de packaging depuis `ms-medical-scribe` :

```powershell
.\mvnw.cmd -f ../ms-health-data-exchange/p1-portal/pom.xml clean
.\frontend-integration\build-portal.ps1
.\mvnw.cmd -f ../ms-health-data-exchange/p1-portal/pom.xml package
```

## Lancer les deux services

Conservez les bases `exchange_db` et `scribe_db` ainsi que les procédures de démarrage existantes. Aucun schéma supplémentaire n'est ajouté et aucun service ne lit la base de l'autre.

**Terminal HDE**, depuis la racine du dépôt :

```powershell
$env:DATABASE_URL = 'jdbc:mysql://localhost:3306/exchange_db?useUnicode=true&serverTimezone=UTC'
$env:DATABASE_USERNAME = 'root'
$env:DATABASE_PASSWORD = '' # Adapter à votre installation
$env:SCRIBE_BASE_URL = 'http://localhost:8015'
cd ms-medical-scribe
.\mvnw.cmd -f ../ms-health-data-exchange/p1-portal/pom.xml spring-boot:run
```

**Terminal Scribe**, depuis la racine du dépôt :

```powershell
cd ms-medical-scribe
$env:SCRIBE_EXCHANGE_ENABLED = 'true'
$env:HEALTH_DATA_EXCHANGE_URL = 'http://localhost:8013'
.\docs\start-local.ps1 -AiMode real
# Ou -AiMode mock pour utiliser les réponses IA simulées existantes.
```

Dans IntelliJ, utilisez les mêmes variables dans les configurations de lancement existantes. Le profil `local` concerne le lancement local Scribe ; le connecteur HDE lui-même ne dépend pas de ce profil et ne fabrique aucune identité locale. Pour des services sur d'autres machines/conteneurs, adaptez les deux URL serveur. Elles doivent être de confiance et accessibles depuis chaque backend. Utilisez HTTPS sur un réseau non local, car les appels transmettent le jeton utilisateur.

Ouvrez **http://localhost:8013**. Connectez-vous au portail, ouvrez un patient puis une consultation et cliquez sur **Assistant IA · Medical Scribe**. La consultation est présélectionnée à l'ouverture d'une nouvelle dictée. **Retour au dossier patient** retrouve le dossier sans le recharger. Le port 5173 et `start-preview.ps1` ne sont pas utilisés dans ce parcours intégré.

## Authentification et accès

- HDE conserve sa validation de jetons existante : comptes mock si `APP_AUTH_MODE=mock`, G1/JWKS si `APP_AUTH_MODE=oidc`.
- La façade Scribe est réservée au rôle médecin. Elle transmet le jeton validé, l'établissement contrôlé par `UserContextResolver` et l'INS sélectionné ; aucune clé Groq ne passe dans le navigateur.
- Scribe vérifie le jeton auprès de HDE et reprend l'INPE renvoyé par `/auth/me`. Ce champ `professionalId` est un ajout au contrat existant. Aucun compte, INS ou établissement n'est codé en dur dans l'intégration.
- Le nouvel endpoint HDE `GET /api/v1/patients/{INS}/scribe-context` utilise les méthodes existantes de `PatientRecordService` et son connecteur G4. Il renvoie uniquement les rencontres autorisées de l'établissement actif.
- Les lectures et actions Scribe vérifient la consultation. Les listes et compteurs sont aussi limités au patient sélectionné et aux rencontres autorisées : changer le filtre de recherche ne peut pas élargir les droits.
- Une panne, un jeton expiré, un INPE absent ou un accès G4 refusé provoque une erreur explicite. Aucun repli sur le catalogue fictif Scribe n'est effectué lorsque le connecteur est activé.

Pour conserver Scribe en usage autonome, laissez `SCRIBE_EXCHANGE_ENABLED=false` (valeur par défaut). Les fonctionnalités standalone restent disponibles avec leur configuration habituelle.

## Ce qui est préservé

Les traitements de dictée, transcription, génération, reformulation, validation, PDF et partage P2 conservent leur logique. L'adaptation de la liste Scribe ajoute uniquement le périmètre d'accès patient/établissement lors de l'utilisation intégrée. Aucune migration de base, duplication du DPI, nouvelle table ou publication automatique n'est introduite.

L'intégration HTTP fonctionne avec les modes HDE existants. Elle ne rend pas disponibles les routes G4 encore absentes et ne supprime pas la politique Scribe existante qui bloque l'envoi de données cliniques réelles au fournisseur IA. En mode G4 mock, HDE marque les consultations fictives ; en mode FHIR, elles restent réelles. Les autorisations institutionnelles et les limites de publication existantes restent applicables.

## Vérifications

Depuis `ms-medical-scribe` :

```powershell
.\mvnw.cmd test
.\mvnw.cmd -f ../ms-health-data-exchange/p1-portal/pom.xml test
```

Depuis la racine :

```powershell
node --test ms-health-data-exchange/p1-portal/src/test/frontend/medical-scribe.test.cjs
```

Les tests Java utilisent H2 et des serveurs HTTP sur ports temporaires. Ils couvrent les contrats de contexte, l'identité vérifiée, le refus réceptionniste, les accès croisés patient/établissement, le relais JSON/multipart/PDF et le parcours Scribe jusqu'au PDF. Les tests des contrôles d'interface utilisent un DOM simulé ; une recette navigateur et matérielle du microphone complète ces vérifications.

Vérification effectuée : 83 tests Scribe, 23 tests HDE et 2 tests du bouton/retour passent. Les deux applications Spring Boot ont également été lancées ensemble sur les ports temporaires 18013/18015, avec H2 uniquement. Le parcours HTTP complet via le portail HDE a vérifié l'identité et la consultation, transféré un multipart audio fictif, transcrit et rédigé en mode IA mock, validé le document, téléchargé un vrai PDF de 15 758 octets et refusé le compte réceptionniste (403). Les fichiers du composant intégré sont servis par HDE. Les processus temporaires ont été arrêtés après le test. Ce test n'atteste pas un appel Groq réel ni une recette visuelle ou matérielle du microphone.
