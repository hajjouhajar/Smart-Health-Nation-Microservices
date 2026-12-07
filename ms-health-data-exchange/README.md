# ms-health-data-exchange

Medical Scribe est intégré à l'espace médecin existant : voir [configuration, compilation et lancement](p1-portal/INTEGRATION-MEDICAL-SCRIBE.md). L'interface reste servie par ce service sur 8013 et les traitements IA sont exécutés par Medical Scribe sur 8015.

| Information | Valeur |
| :--- | :--- |
| Service Name | `ms-health-data-exchange` |
| Groupe | G5 — Interopérabilité & Parcours Hospitalier |
| Rôle fonctionnel | Plateforme d'interopérabilité interhospitalière FHIR R4, fédération des documents cliniques, consentements granulaires et traçabilité. |
| IP Proxmox | `192.168.1.15` |
| Port | `8013` |
| Route API Gateway | `/fhir/v1/exchange/**` |

Le module [`p1-portal/`](p1-portal/) contient P1 (espace patient) et P2 (demandes de partage persistées dans `exchange_db`), l'adaptateur mock G4 par défaut et l'adaptateur HTTP FHIR R4 configurable selon les routes documentées dans `DPI_Reference.md`. Il est lancé comme `ms-health-data-exchange` sur le port `8013`.

Les autorisations de partage et l'accès aux documents G4, les claims professionnels/établissements de G1 et l'authentification navigateur G1 restent à valider avec les groupes concernés. En attendant, le mode réel n'autorise aucun accès documentaire tant que ces contrats ne sont pas branchés.
