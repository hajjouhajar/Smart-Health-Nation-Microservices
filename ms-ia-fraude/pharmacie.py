"""Contrôles du lot 5 sur les FSE pharmacie publiées par la facturation AMO."""

import json
from datetime import date, datetime
from decimal import Decimal
from typing import Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, Field

from app.main import FraudAnalyzeRequest
from external_clients import (
    PAYLOADS,
    rechercher_consentements_distants,
    rechercher_dossier_fhir,
    rechercher_validite_inpe_distante,
    rechercher_validite_inpe_simulee,
    utiliser_adaptateurs_simules,
)
from historique import enregistrer_controle
from main import ReponseAnalyse, TexteNonVide
from stockage import DestinationHistorique


class EvenementFacturation(BaseModel):
    event_id: UUID
    type: Literal["fse.validee"]
    version: Literal[1]
    occurred_at: AwareDatetime
    fse_id: TexteNonVide
    type_fse: TexteNonVide
    ins: TexteNonVide | None = None
    dispensation_id: TexteNonVide | None = None
    inpe: TexteNonVide | None = None
    date_soins: date | None = None
    montant_total: Decimal | None = Field(default=None, ge=0, allow_inf_nan=False)
    correlation_id: str | None = None
    part_amo_remboursee: Decimal | None = Field(default=None, ge=0, allow_inf_nan=False)
    base_tnr: Decimal | None = Field(default=None, ge=0, allow_inf_nan=False)
    code_ngap: TexteNonVide | None = None
    actes_ngap: list[TexteNonVide] | None = None

    def requete_scoring(self) -> FraudAnalyzeRequest | None:
        if any(champ is None for champ in (
            self.ins, self.inpe, self.date_soins, self.montant_total, self.base_tnr, self.actes_ngap,
        )):
            return None
        return FraudAnalyzeRequest(
            fse_id=self.fse_id,
            ins=self.ins,
            inpe_praticien=self.inpe,
            date_soin=self.date_soins.isoformat(),
            montant_total_facture=self.montant_total,
            base_tnr=self.base_tnr,
            actes_ngap=self.actes_ngap,
        )


def ressources_fhir(dossier: dict | None) -> list[dict]:
    if not dossier or dossier.get("resourceType") != "Bundle" or dossier.get("type") not in ("collection", "searchset"):
        return []
    entrees = dossier.get("entry", [])
    if not isinstance(entrees, list):
        return []
    return [
        entree["resource"] for entree in entrees
        if isinstance(entree, dict) and isinstance(entree.get("resource"), dict)
    ]


def objets(valeur) -> list[dict]:
    return [element for element in valeur if isinstance(element, dict)] if isinstance(valeur, list) else []


def reference(ressource, cle: str) -> str | None:
    valeur = ressource.get(cle)
    return valeur.get("reference") if isinstance(valeur, dict) else None


def controler_dispensation(
    evenement: EvenementFacturation, dossier: dict | None, resultat: ReponseAnalyse,
) -> str | None:
    ressources = ressources_fhir(dossier)
    patients = [
        r["id"] for r in ressources
        if r.get("resourceType") == "Patient" and isinstance(r.get("id"), str)
        and any(i.get("value") == evenement.ins for i in objets(r.get("identifier")))
    ]
    dispensations = [
        r for r in ressources
        if r.get("resourceType") == "MedicationDispense" and r.get("id") == evenement.dispensation_id
    ]
    if len(patients) != 1 or len(dispensations) != 1:
        resultat.motif = "Patient ou dispensation introuvable ou ambigu dans le dossier DPI."
        return None

    dispensation = dispensations[0]
    sujet = reference(dispensation, "subject")
    statut = dispensation.get("status")
    remise = dispensation.get("whenHandedOver")
    try:
        date_remise = datetime.fromisoformat(remise).date() if isinstance(remise, str) else None
    except ValueError:
        date_remise = None

    controles = resultat.controles
    controles["patient"] = sujet == f"Patient/{patients[0]}" if isinstance(sujet, str) and sujet.startswith("Patient/") else None
    if controles["patient"] is not True:
        resultat.motif = "La dispensation est rattachée à un autre patient." if controles["patient"] is False else "Patient de la dispensation non vérifiable."
        if controles["patient"] is False:
            resultat.statut = "ALERTE"
        return None

    controles["dispensation_effective"] = (
        statut == "completed" if statut in ("completed", "preparation", "in-progress", "on-hold", "cancelled", "stopped", "declined", "entered-in-error") else None
    )
    controles["date"] = date_remise == evenement.date_soins if date_remise and evenement.date_soins else None
    praticiens = {
        ref.removeprefix("Practitioner/")
        for acteur in objets(dispensation.get("performer"))
        if isinstance(ref := reference(acteur, "actor"), str) and ref.startswith("Practitioner/INPE-")
    }
    # L’exemple S4 renvoie seulement l’organisation. L’INPE du pharmacien reste alors inconnu.
    controles["praticien"] = evenement.inpe in praticiens if evenement.inpe and praticiens else None

    for controle, motif in (
        ("dispensation_effective", "La dispensation facturée n’est pas terminée dans le DPI."),
        ("date", "La date facturée diffère de la date de remise du médicament."),
        ("praticien", "L’INPE facturé diffère de celui de la dispensation."),
    ):
        if controles[controle] is False:
            resultat.statut = "ALERTE"
            resultat.motif = motif
            return None

    if controles["dispensation_effective"] is True:
        resultat.motif = "Dispensation confirmée. Les contrôles sans données de référence restent à effectuer."
        return evenement.dispensation_id
    resultat.motif = "Le statut de la dispensation n’a pas pu être confirmé."
    return None


def traiter_facturation(
    evenement: EvenementFacturation, historique: DestinationHistorique,
) -> ReponseAnalyse:
    simule = utiliser_adaptateurs_simules()
    resultat = ReponseAnalyse(
        fse_id=evenement.fse_id, statut="CONTROLE_NON_EFFECTUE",
        motif="Le type de FSE ou ses identifiants ne permettent pas le contrôle de dispensation.",
        controles=dict.fromkeys((
            "consentement_dpi", "patient", "dispensation_effective", "date", "praticien",
            "double_facturation", "montant", "base_tnr", "validite_inpe",
        )),
    )
    dispensation = None
    if evenement.type_fse == "PHARMACY" and evenement.ins and evenement.dispensation_id:
        if simule:
            dossier = json.loads((PAYLOADS / "g1-dpi-v2-pharmacie-demo.json").read_text(encoding="utf-8"))
            accord = True if evenement.ins == "INS-0000000001" else None
            accord_ia = accord
        else:
            accord, accord_ia = rechercher_consentements_distants(evenement.ins)
            dossier = rechercher_dossier_fhir(evenement.ins) if accord is True else None
        resultat.controles["consentement_dpi"] = accord
        resultat.controles["aiTrainingAllowed"] = accord_ia
        if accord is True:
            dispensation = controler_dispensation(evenement, dossier, resultat)
            if dispensation:
                resultat.dpi_statut = "VERIFIE"
                resultat.encounter_id = dispensation
                if evenement.inpe and evenement.date_soins:
                    periode = (rechercher_validite_inpe_simulee(evenement.inpe) if simule
                               else rechercher_validite_inpe_distante(evenement.inpe))
                    if periode:
                        debut, fin = periode
                        resultat.controles["validite_inpe"] = debut <= evenement.date_soins <= fin
                        if not resultat.controles["validite_inpe"]:
                            resultat.statut = "ALERTE"
                            resultat.motif = "L’INPE est hors période de validité à la date des soins."
                        elif all(resultat.controles.get(cle) is True for cle in ("patient", "praticien", "date")):
                            resultat.statut = "OK"
                            resultat.motif = "Dispensation et validité INPE confirmées."
        else:
            resultat.motif = "Accès au DPI refusé." if accord is False else "Autorisation d’accès au DPI non confirmée."
            if accord is False:
                resultat.dpi_statut = "ACCES_REFUSE"

    requete = evenement.requete_scoring()
    donnees = evenement.model_dump(mode="json", exclude={"event_id", "occurred_at", "correlation_id", "part_amo_remboursee"})
    for champ in ("base_tnr", "code_ngap", "actes_ngap"):
        if donnees[champ] is None:
            del donnees[champ]
    return ReponseAnalyse.model_validate(enregistrer_controle(
        historique, "kafka.fse.validee.pharmacie" if simule else "kafka.fse.validee.pharmacie.reel",
        donnees, resultat.model_dump(mode="json", exclude_unset=True), None,
        event_id=str(evenement.event_id), dispensation=dispensation if resultat.statut != "ALERTE" else None,
        finaliser=lambda analyse, contexte: ReponseAnalyse.avec_score(
            analyse, requete.model_dump() if requete else None, contexte),
    ))
