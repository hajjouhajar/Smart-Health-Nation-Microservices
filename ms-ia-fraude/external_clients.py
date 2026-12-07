"""Adaptateurs du consentement et du DPI, avec données de démonstration locales."""

import json
import os
from datetime import date, datetime, timedelta
from http.client import HTTPException
from pathlib import Path
from typing import Literal
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


ScenarioDPI = Literal["consultation_trouvee", "consultation_absente", "dpi_indisponible"]
DECALAGES_FREQUENCE_DEMO = (2, 4)
DECALAGE_INPE_EXPIRE_DEMO = 6
INPE_SECOND_PRATICIEN_DEMO = "INPE-DEMO-SECOND"
PERIODES_INPE_DEMO = {
    "INPE-0451298": (date(2026, 1, 1), date(2026, 11, 23)),
    INPE_SECOND_PRATICIEN_DEMO: (date(2026, 1, 1), date(2026, 12, 31)),
}
INS_DEMO_SANS_ACCORD = "INS-DEMO-SANS-ACCORD"
CONSENTEMENTS_DPI_DEMO = {
    "INS-MA-2026-88492014": True,
    INS_DEMO_SANS_ACCORD: False,
}
PAYLOADS = Path(__file__).resolve().parents[1] / "doc" / "payloads"
DELAI_ADAPTATEUR = 4


def utiliser_adaptateurs_simules() -> bool:
    mode = os.getenv("USE_MOCK_EXTERNAL", "true").strip().lower()
    if mode not in ("true", "false"):
        raise ValueError("USE_MOCK_EXTERNAL doit valoir true ou false.")
    return mode == "true"


class SansRedirection(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # Le jeton de service est réservé à l’hôte configuré.
        return None


def lire_json_externe(service: str, chemin: str, *, corps: dict | None = None, jeton: str | None = None) -> dict | None:
    base = os.getenv(f"FRAUDE_{service}_BASE_URL", "")
    try:
        adresse = urlsplit(base)
        if (
            adresse.scheme not in ("http", "https") or not adresse.hostname
            or adresse.username or adresse.password or adresse.query or adresse.fragment
        ):
            return None
        jeton = jeton or os.getenv(f"FRAUDE_{service}_TOKEN")
        headers = {"Accept": "application/fhir+json, application/json"}
        if jeton:
            headers["Authorization"] = f"Bearer {jeton}"
        donnees_brutes = None
        if corps is not None:
            headers["Content-Type"] = "application/json"
            donnees_brutes = json.dumps(corps).encode()
        requete = Request(base.rstrip("/") + chemin, data=donnees_brutes, headers=headers)
        with build_opener(SansRedirection()).open(requete, timeout=DELAI_ADAPTATEUR) as reponse:
            donnees = json.load(reponse)
    except (OSError, ValueError, HTTPException):
        return None
    return donnees if isinstance(donnees, dict) else None


def rechercher_consentement_dpi_distant(ins: str) -> bool | None:
    return rechercher_consentements_distants(ins)[0]


def rechercher_consentements_distants(ins: str) -> tuple[bool | None, bool | None]:
    donnees = lire_json_externe("G5", f"/fhir/v1/exchange/consent/{quote(ins, safe='')}") or {}
    audit, ia = donnees.get("fraudAuditAllowed"), donnees.get("aiTrainingAllowed")
    return (audit if isinstance(audit, bool) else None, ia if isinstance(ia, bool) else None)


def rechercher_consultations_distantes(ins: str) -> dict | None:
    requete = urlencode({"patient": ins})
    dossier = lire_json_externe("G4", f"/fhir/Encounter?{requete}")
    if not dossier or dossier.get("resourceType") != "Bundle" or dossier.get("type") != "searchset":
        return None
    entrees = dossier.get("entry", [])
    liens = dossier.get("link", [])
    if (
        not isinstance(entrees, list) or not isinstance(liens, list)
        or any(not isinstance(entree, dict) or not isinstance(entree.get("resource"), dict) for entree in entrees)
        or any(not isinstance(lien, dict) for lien in liens)
    ):
        return None
    total = dossier.get("total")
    if total is not None and (type(total) is not int or total < 0):
        return None
    if not entrees and total != 0:
        return None
    if total is not None and total > len(entrees) and not any(lien.get("relation") == "next" for lien in liens):
        return None
    reference_patient = None
    for entree in entrees:
        consultation = entree["resource"]
        if consultation.get("resourceType") != "Encounter":
            return None
        try:
            patient = consultation.get("subject", {}).get("reference")
            debut = consultation.get("period", {}).get("start")
            inpes = [
                participant.get("individual", {}).get("identifier", {}).get("value")
                for participant in consultation.get("participant", [])
            ]
        except (AttributeError, TypeError):
            return None
        if any(valeur is not None and not isinstance(valeur, str) for valeur in (patient, debut, *inpes)):
            return None
        if patient != f"Patient/{ins}":
            if reference_patient is None:
                patient_fhir = lire_json_externe("G4", f"/fhir/Patient/{quote(ins, safe='')}") or {}
                identifiant = patient_fhir.get("id")
                if patient_fhir.get("resourceType") != "Patient" or not isinstance(identifiant, str) or not identifiant:
                    return None
                reference_patient = f"Patient/{identifiant}"
            if patient != reference_patient:
                return None
            consultation["subject"] = {"reference": f"Patient/{ins}"}
        # Les codes NGAP ne sont exploitables que si le contrat G4 les fournit explicitement.
        actes = consultation.get("actes_ngap_realises")
        if (os.getenv("FRAUDE_G4_NGAP_VERIFIE", "false").lower() != "true"
                or not isinstance(actes, list) or not all(isinstance(acte, str) for acte in actes)):
            consultation.pop("actes_ngap_realises", None)
    return dossier


def rechercher_dossier_fhir(ins: str) -> dict | None:
    return lire_json_externe("G4", f"/fhir/Patient/{quote(ins, safe='')}/$everything")


def rechercher_consentement_dpi_simule(ins: str) -> bool | None:
    """Vérifie l’accord fictif pour l’accès au DPI dans le cadre de l’audit FSE."""
    return CONSENTEMENTS_DPI_DEMO.get(ins)


def rechercher_validite_inpe_simulee(inpe: str) -> tuple[date, date] | None:
    """Retourne les dates de début et de fin inclusives dans le référentiel fictif."""
    return PERIODES_INPE_DEMO.get(inpe)


def rechercher_validite_inpe_distante(inpe: str) -> tuple[date, date] | None:
    chemin = os.getenv("FRAUDE_INPE_PATH", "")
    if not chemin.startswith("/") or "{inpe}" not in chemin:
        return None
    validite = lire_json_externe("INPE", chemin.replace("{inpe}", quote(inpe, safe=""))) or {}
    try:
        debut, fin = date.fromisoformat(validite["valid_from"]), date.fromisoformat(validite["valid_until"])
    except (KeyError, TypeError, ValueError):
        return None
    return (debut, fin) if debut <= fin else None


def rechercher_consultations_simulees(scenario: ScenarioDPI) -> dict | None:
    if scenario == "dpi_indisponible":
        return None
    if scenario == "consultation_absente":
        return {"resourceType": "Bundle", "type": "searchset", "total": 0}

    contrats = json.loads(
        (PAYLOADS / "EXPECTED-services-transversaux.json").read_text(encoding="utf-8")
    )
    dossier = contrats["verification_rencontre_clinique"]["proposed_response_200"]
    consultation_initiale = dossier["entry"][0]["resource"]
    for decalage in (*DECALAGES_FREQUENCE_DEMO, DECALAGE_INPE_EXPIRE_DEMO):
        consultation = {
            **consultation_initiale,
            "id": f"{consultation_initiale['id']}-J{decalage}",
            "period": {
                champ: (datetime.fromisoformat(valeur) + timedelta(days=decalage)).isoformat()
                for champ, valeur in consultation_initiale["period"].items()
            },
        }
        dossier["entry"].append({"resource": consultation})
    # Seule la consultation initiale a deux participants dans la démo.
    consultation_initiale["participant"] = [
        *consultation_initiale["participant"],
        {"individual": {"identifier": {"value": INPE_SECOND_PRATICIEN_DEMO}}},
    ]
    dossier["total"] = len(dossier["entry"])
    return dossier
