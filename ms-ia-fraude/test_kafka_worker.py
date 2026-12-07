import json
import sqlite3
import unittest
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch
from uuid import uuid4

from pydantic import ValidationError

from historique import IdentifiantEvenementReutilise
from kafka_worker import EvenementFSE, consommer_message, traiter_evenement
from main import FSE, FSE_DEMO
from pharmacie import EvenementFacturation


class TestKafkaWorker(unittest.TestCase):
    def setUp(self):
        dossier = self.enterContext(TemporaryDirectory())
        self.historique = Path(dossier) / "test.sqlite3"
        payloads = Path(__file__).resolve().parents[1] / "doc" / "payloads"
        contrat = json.loads((payloads / "g1-ms-facturation-amo.json").read_text())
        self.exemple = contrat["evenement_kafka"]["exemple"]

    def test_a_et_g_puis_rejeu(self):
        evenement_a = EvenementFSE.model_validate(self.exemple)
        evenement_g = evenement_a.model_copy(update={
            "event_id": uuid4(),
            "payload": FSE.model_validate(FSE_DEMO[6]),
        })

        self.assertEqual(traiter_evenement(evenement_a, self.historique).statut, "OK")
        resultat_g = traiter_evenement(evenement_g, self.historique)
        self.assertEqual(resultat_g.statut, "ALERTE")
        self.assertFalse(resultat_g.controles["validite_inpe"])
        self.assertTrue(traiter_evenement(evenement_a, self.historique).rejouee)

        with closing(sqlite3.connect(self.historique)) as base:
            self.assertEqual(base.execute("SELECT COUNT(*) FROM soumission").fetchone(), (2,))
            self.assertEqual(base.execute("SELECT COUNT(*) FROM evenement_fse").fetchone(), (2,))

        autre_fse_meme_evenement = evenement_g.model_copy(
            update={"event_id": evenement_a.event_id}
        )
        with self.assertRaises(IdentifiantEvenementReutilise):
            traiter_evenement(autre_fse_meme_evenement, self.historique)

    def test_evenement_sans_consentement_ne_consulte_pas_le_dpi(self):
        evenement = EvenementFSE.model_validate({
            **self.exemple,
            "payload": FSE_DEMO[7],
        })
        with patch("main.rechercher_consultations_simulees") as dpi:
            resultat = traiter_evenement(evenement, self.historique)

        dpi.assert_not_called()
        self.assertFalse(resultat.controles["consentement_dpi"])
        self.assertEqual(resultat.statut, "CONTROLE_NON_EFFECTUE")
        self.assertIsNone(resultat.consultations_dpi)

    def test_meme_acte_facture_par_deux_praticiens_de_la_consultation(self):
        evenement_a = EvenementFSE.model_validate(self.exemple)
        evenement_i = evenement_a.model_copy(update={
            "event_id": uuid4(),
            "payload": FSE.model_validate(FSE_DEMO[8]),
        })
        self.assertNotEqual(evenement_a.payload.inpe_praticien, evenement_i.payload.inpe_praticien)
        self.assertEqual(traiter_evenement(evenement_a, self.historique).statut, "OK")

        resultat = traiter_evenement(evenement_i, self.historique)

        self.assertEqual(resultat.statut, "ALERTE")
        self.assertTrue(resultat.controles["praticien"])
        self.assertTrue(resultat.controles["validite_inpe"])
        self.assertFalse(resultat.controles["double_facturation"])
        self.assertEqual(resultat.fse_precedentes, [evenement_a.payload.fse_id])

    def test_offset_confirme_apres_enregistrement(self):
        message = Mock()
        message.value.return_value = json.dumps(self.exemple).encode()

        def confirmer(**kwargs):
            with closing(sqlite3.connect(self.historique)) as base:
                self.assertEqual(
                    base.execute("SELECT COUNT(*) FROM soumission").fetchone(), (1,)
                )
            return []

        consumer = Mock()
        consumer.commit.side_effect = confirmer
        consommer_message(consumer, message, self.historique)
        consumer.commit.assert_called_once_with(message=message, asynchronous=False)

    def test_le_message_enrichi_utilise_le_scoreur_du_lot_6(self):
        message = Mock()
        consumer = Mock()
        consumer.commit.return_value = []
        contrat = Path(__file__).resolve().parents[1] / "doc/payloads/g1-fse-validee-event.json"
        message.value.return_value = contrat.read_bytes()

        consommer_message(consumer, message, self.historique)
        with closing(sqlite3.connect(self.historique)) as base:
            soumission, = base.execute("SELECT resultat FROM soumission").fetchone()
            statut, evaluation, montant = base.execute(
                "SELECT statut, evaluation, montant FROM dossier_fraude"
            ).fetchone()
        self.assertEqual(statut, "PENDING_REVIEW")
        self.assertEqual(json.loads(evaluation)["inpe_praticien"], "045123789")
        self.assertEqual(json.loads(evaluation)["base_tnr"], 150)
        self.assertEqual(json.loads(soumission)["scoring"]["risk_score"], 0.7)
        self.assertEqual(float(montant), 105)
        consumer.commit.assert_called_once_with(message=message, asynchronous=False)

    def test_format_fatima_et_dispensation_facturee_deux_fois(self):
        message = Mock()
        consumer = Mock()
        consumer.commit.return_value = []
        donnees = {
            "event_id": str(uuid4()), "type": "fse.validee", "version": 1,
            "occurred_at": "2026-11-29T19:00:00Z", "fse_id": "FSE-PH-1",
            "type_fse": "PHARMACY", "ins": "INS-0000000001",
            "dispensation_id": "disp-pres108-01", "date_soins": "2026-11-21",
            "inpe": "INPE-087654", "montant_total": 24.50,
        }
        message.value.return_value = json.dumps(donnees).encode()
        consommer_message(consumer, message, self.historique)
        evenement = EvenementFacturation.model_validate(donnees)

        rejeu = traiter_evenement(evenement, self.historique)
        self.assertTrue(rejeu.rejouee)
        self.assertTrue(rejeu.controles["dispensation_effective"])
        self.assertIsNone(rejeu.controles["praticien"])
        self.assertIsNone(rejeu.controles["base_tnr"])
        self.assertEqual(rejeu.statut, "CONTROLE_NON_EFFECTUE")

        seconde = evenement.model_copy(update={"event_id": uuid4(), "fse_id": "FSE-PH-2"})
        resultat = traiter_evenement(seconde, self.historique)
        self.assertEqual(resultat.statut, "ALERTE")
        self.assertEqual(resultat.fse_precedentes, ["FSE-PH-1"])
        with closing(sqlite3.connect(self.historique)) as base:
            self.assertEqual(base.execute("SELECT COUNT(*) FROM soumission").fetchone(), (2,))
        consumer.commit.assert_called_once_with(message=message, asynchronous=False)

    def test_pharmacie_donnees_manquantes_ou_date_incoherente(self):
        donnees = {
            "type": "fse.validee", "version": 1, "occurred_at": "2026-11-29T19:00:00Z",
            "type_fse": "PHARMACY", "inpe": "INPE-087654", "montant_total": 24.50,
        }
        for numero, champs, attendu in (
            (1, {}, "CONTROLE_NON_EFFECTUE"),
            (2, {"ins": "INS-0000000001", "dispensation_id": "inconnue"}, "CONTROLE_NON_EFFECTUE"),
            (3, {"ins": "INS-0000000001", "dispensation_id": "disp-pres108-01",
                 "date_soins": "2026-11-22"}, "ALERTE"),
        ):
            evenement = EvenementFacturation.model_validate({
                **donnees, **champs, "event_id": uuid4(), "fse_id": f"TEST-PH-{numero}",
            })
            with self.subTest(numero=numero):
                resultat = traiter_evenement(evenement, self.historique)
                self.assertEqual(resultat.statut, attendu)

    def test_message_invalide_sans_confirmation(self):
        message = Mock()
        message.value.return_value = json.dumps({**self.exemple, "schema_version": 2}).encode()
        consumer = Mock()
        with self.assertRaises(ValidationError):
            consommer_message(consumer, message, self.historique)
        consumer.commit.assert_not_called()
        self.assertFalse(self.historique.exists())
