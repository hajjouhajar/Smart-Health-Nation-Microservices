# Integration du module Medical Scribe

Le portail médecin Health Data Exchange est maintenant raccordé au composant existant : [procédure d'intégration directe](../../ms-health-data-exchange/p1-portal/INTEGRATION-MEDICAL-SCRIBE.md). `build-portal.ps1` compile ce composant dans les ressources Maven HDE ; `PortalMedicalScribe.jsx` transmet sa session et le contexte sélectionné. Les indications d'absence de frontend commun ci-dessous décrivent le mode autonome historique, qui reste disponible.

Le frontend commun, ses routes et sa sidebar ne sont pas presents dans les fichiers accessibles. Aucun nouveau frontend autonome ni framework n'est cree. preview.cjs monte le meme composant sur 5173 pour la demonstration locale ; ses dependances et bundles sont uniquement dans target.

Fichiers a integrer dans la route Medecin : MedicalScribe.jsx, useMedicalRecorder.js, RecorderPanel.jsx, ClinicalDocument.jsx, ReformulationPanel.jsx, Modal.jsx et medical-scribe.css. React et react-dom suffisent ; aucune bibliotheque UI supplementaire ajoutee.

```jsx
import MedicalScribe from './medical-scribe/MedicalScribe';
<MedicalScribe
 key={consultation?.id || 'scribe'}
 consultation={consultation && {patientIns:consultation.patientIns,encounterId:consultation.id}}
 sourceWorkflow="SCRIBE"
 request={authenticatedFetch}
/>
```

Ajouter l'entree Medical Scribe uniquement a la sidebar Medecin du frontend commun quand il sera disponible. Le composant ne remplace pas ce shell. authenticatedFetch garde l'interface fetch/Response et utilise le contrat G1 confirme ; aucun token improvise ni stockage de donnees cliniques dans localStorage. Le backend controle aussi role, proprietaire et consultation.

Proxy de developpement /api/v1/scribe -> http://127.0.0.1:8015. Origine actuelle autorisee : 127.0.0.1:5173 ou localhost:5173 ; adapter a l'origine officielle lors de l'integration, sans wildcard.

Trois etapes : dictee/transcription ; redaction/correction ; verification/finalisation. L'editeur a priorite, la source est repliable et le modele Consultation/SOAP est persiste cote serveur. Le vrai PDF provient de la version sauvegardee. Les corrections sont protegees par beforeunload, confirmation interne, sauvegarde manuelle et If-Match. Les erreurs de reformulation restent dans le panneau avec retry.

Microphone : localhost/HTTPS, permission, MIME negocie. Le hook verifie Blob et duree ; RecorderPanel etablit aussi la duree du lecteur visible quand un WebM l'annonce comme Infinity. Les commandes ne sont affichees que dans l'etat reel approprie. Audio temporaire ; pas de reprise d'un Blob apres fermeture, la transcription/brouillon se retrouvent via ?scribeJob=UUID et la liste backend.

Le flux IA reel exige l'attestation de donnees fictives. Il ne permet pas d'utiliser des donnees cliniques reelles tant que les autorisations institutionnelles et contrats ne sont pas confirmes.

Hospital Discharge : sourceWorkflow="HOSPITAL_DISCHARGE" et onReturnToDischarge={payload=>...}. Le payload valide contient la cle d'idempotence et les references necessaires ; le bouton Scribe ne publie pas directement. Sans callback, le JSON est exporte explicitement comme retour manuel, jamais presente comme un transfert effectif.

Apercu : .\docs\start-preview.ps1. Tests : .\docs\test-frontend.ps1. Dans le frontend commun, utiliser ses scripts/bundler/tests existants. Aucun Playwright configure trouve ; les verifications Chrome utilisent les outils deja disponibles, sans installation de dependance lourde.
