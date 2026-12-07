import json
import os
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import Mock, patch
from uuid import uuid4

import jwt
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient

from decisions import SESSION_DECISIONS, orienter_fse, publier_evenement_suivant
from kafka_worker import consommer_message
from main import EXEMPLE_FSE, app
from external_clients import PAYLOADS
from stockage import transaction_historique


class TestRoutageEtDecision(unittest.TestCase):
    def setUp(self):
        dossier = self.enterContext(TemporaryDirectory())
        self.base = Path(dossier) / "decisions.sqlite"
        self.enterContext(patch.dict(os.environ, {"FRAUDE_DATABASE_URL": "", "FRAUDE_KAFKA_DB": str(self.base)}))
        self.cle = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        jwks = self.enterContext(patch("supervision.client_jwks"))
        jwks.return_value.get_signing_key_from_jwt.return_value = SimpleNamespace(key=self.cle.public_key())
        self.client = self.enterContext(TestClient(app))

    def jeton(self, role="AGENT_AMO", uid="42"):
        maintenant = datetime.now(timezone.utc)
        return {"Authorization": "Bearer " + jwt.encode({
            "sub": "test", "uid": uid, "roles": [role],
            "iss": os.getenv("IDENTITY_ISSUER", "http://localhost:8001"),
            "aud": os.getenv("JWT_AUDIENCE", "platform-api"),
            "exp": maintenant + timedelta(minutes=5),
        }, self.cle, algorithm="RS256")}

    def orienter(self, fse_id, score, montant=Decimal("105.00")):
        orienter_fse(self.base, fse_id, {
            "statut": "OK", "motif": "Contrôle de test", "scoring": {"fraud_score": score},
        }, montant)

    def messages(self):
        with transaction_historique(self.base, SESSION_DECISIONS) as base:
            return [json.loads(row[0]) for row in base.execute(
                "SELECT evenement FROM fraude_outbox ORDER BY cree_le, id", (),
            ).fetchall()]

    def test_seuil_et_rejeu(self):
        self.orienter("LOW", 0.39)
        self.orienter("LOW", 0.39)
        self.orienter("REVIEW", 0.4)
        paiement, alerte = self.messages()
        self.assertEqual((paiement["type"], paiement["status"], paiement["montant"]), ("paiement.ordonne", "PAID", 105))
        self.assertEqual((alerte["type"], alerte["status"]), ("fraude.alerte", "PENDING_REVIEW"))

    def test_autorisations_justification_et_rejeu_decision(self):
        self.orienter("HIGH", 0.81)
        route = "/api/v1/fraud/cases"
        self.assertEqual(self.client.get(route).status_code, 401)
        self.assertEqual(self.client.get(route, headers=self.jeton("PATIENT")).status_code, 403)
        headers = self.jeton()
        dossier, = self.client.get(route, headers=headers).json()
        decision_url = f"{route}/{dossier['id']}/decision"
        payload = {"decision": "REJECTED", "justification": "  "}
        self.assertEqual(self.client.post(decision_url, headers=headers, json=payload).status_code, 422)
        payload["justification"] = "Double facturation confirmée après revue."
        with ThreadPoolExecutor(2) as pool:
            reponses = list(pool.map(lambda _: self.client.post(decision_url, headers=headers, json=payload), range(2)))
        self.assertEqual([r.status_code for r in reponses], [200, 200])
        self.assertEqual(reponses[0].json()["decide_par"], "42")
        self.assertEqual(self.client.post(decision_url, headers=self.jeton(uid="43"), json=payload).status_code, 409)
        self.assertEqual([m["type"] for m in self.messages()], ["fraude.alerte", "paiement.ordonne"])
        self.assertEqual(self.messages()[-1]["status"], "REJECTED")

    def test_montant_manquant_met_en_revue_et_interdit_approbation(self):
        self.orienter("LEGACY", 0.2, None)
        headers = self.jeton()
        dossier, = self.client.get("/api/v1/fraud/cases", headers=headers).json()
        route = f"/api/v1/fraud/cases/{dossier['id']}/decision"
        self.assertEqual(self.client.post(route, headers=headers, json={
            "decision": "APPROVED", "justification": "Justification de test",
        }).status_code, 409)
        self.assertEqual(len(self.messages()), 1)

    def test_relais_reessaie_le_meme_evenement_apres_echec(self):
        self.orienter("LOW", 0.39)
        producer = Mock()
        producer.flush.return_value = 1
        with self.assertRaises(RuntimeError):
            publier_evenement_suivant(self.base, producer)
        premier = producer.produce.call_args.kwargs["value"]
        producer.produce.side_effect = lambda *args, **kwargs: kwargs["on_delivery"](None, None)
        producer.flush.return_value = 0
        self.assertTrue(publier_evenement_suivant(self.base, producer))
        self.assertEqual(producer.produce.call_args.kwargs["value"], premier)
        self.assertFalse(publier_evenement_suivant(self.base, producer))

    def test_demo_passe_par_les_controles_et_ne_declenche_pas_de_paiement(self):
        with patch.dict(os.environ, {"USE_MOCK_EXTERNAL": "true"}), patch(
            "main.lire_json_externe", side_effect=lambda service, chemin, *, corps, jeton: {
                "fse_id": corps["fse_id"], "part_amo_remboursee": 105, "base_tnr": 150,
            },
        ) as liquidation:
            self.assertEqual(self.client.post("/api/v1/fraud/cases/demo?scenario=FANTOME").status_code, 401)
            dossiers = []
            for scenario in ("VALIDE", "FANTOME"):
                reponse = self.client.post(f"/api/v1/fraud/cases/demo?scenario={scenario}", headers=self.jeton())
                self.assertEqual(reponse.status_code, 200, reponse.text)
                dossiers.append(reponse.json())
        self.assertEqual(liquidation.call_count, 2)
        valide, fantome = dossiers
        self.assertEqual(valide["statut"], "AUTO_APPROVED")
        self.assertEqual(valide["evaluation"]["dpi_statut"], "VERIFIE")
        self.assertEqual(fantome["statut"], "PENDING_REVIEW")
        self.assertEqual(fantome["evaluation"]["dpi_statut"], "ABSENT")
        self.assertEqual(fantome["evaluation"]["scoring"]["top_reasons"][0]["source"], "REGLE")
        decision = self.client.post(f"/api/v1/fraud/cases/{fantome['id']}/decision", headers=self.jeton(), json={
            "decision": "APPROVED", "justification": "Contrôle de démonstration.",
        })
        self.assertEqual(decision.status_code, 200)
        self.assertEqual([evenement["type"] for evenement in self.messages()], ["fraude.alerte"])

    def test_evenement_amo_jusqu_aux_ordres_de_paiement(self):
        contrat = json.loads((PAYLOADS / "EXPECTED-services-transversaux.json").read_text(encoding="utf-8"))
        rencontre = contrat["verification_rencontre_clinique"]["proposed_response_200"]

        def service_externe(service, chemin):
            if service == "G5":
                return {"fraudAuditAllowed": True, "aiTrainingAllowed": True}
            if service == "G4":
                return rencontre
            self.assertEqual(chemin, f"/validites/{EXEMPLE_FSE['inpe_praticien']}")
            return {"valid_from": "2026-01-01", "valid_until": "2026-12-31"}

        def consommer(fse_id, date):
            donnees = {
                "event_id": str(uuid4()), "type": "fse.validee", "version": 1,
                "occurred_at": "2026-12-05T09:00:00Z", "type_fse": "CONSULTATION",
                "fse_id": fse_id, "date_soins": date, "ins": EXEMPLE_FSE["ins"],
                "inpe": EXEMPLE_FSE["inpe_praticien"], "actes_ngap": EXEMPLE_FSE["actes_ngap"],
                "montant_total": 250, "base_tnr": 150, "part_amo_remboursee": 105,
            }
            consumer = Mock()
            consumer.commit.return_value = []
            consommer_message(consumer, SimpleNamespace(value=lambda: json.dumps(donnees)), self.base)
            consumer.commit.assert_called_once()

        with patch.dict(os.environ, {"USE_MOCK_EXTERNAL": "false", "FRAUDE_G4_NGAP_VERIFIE": "true",
                                      "FRAUDE_INPE_PATH": "/validites/{inpe}"}), \
                patch("external_clients.lire_json_externe", side_effect=service_externe):
            consommer("FSE-NORMALE", EXEMPLE_FSE["date_soin"])
            consommer("FSE-SANS-ENCOUNTER", "2026-12-05")

        route = "/api/v1/fraud/cases"
        dossier, = self.client.get(route, headers=self.jeton()).json()
        self.assertEqual(dossier["evaluation"]["dpi_statut"], "ABSENT")
        self.assertGreaterEqual(dossier["evaluation"]["scoring"]["risk_score"], 0.70)
        reponse = self.client.post(f"{route}/{dossier['id']}/decision", headers=self.jeton(), json={
            "decision": "APPROVED", "justification": "Justification de test de l’agent AMO.",
        })
        self.assertEqual(reponse.status_code, 200)
        evenements = self.messages()
        self.assertEqual([(e["type"], e["fse_id"], e.get("montant")) for e in evenements], [
            ("paiement.ordonne", "FSE-NORMALE", 105),
            ("fraude.alerte", "FSE-SANS-ENCOUNTER", None),
            ("paiement.ordonne", "FSE-SANS-ENCOUNTER", 105),
        ])
