"""API locale du contrôle de cohérence des consultations."""

import json
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import Body, Depends, FastAPI, HTTPException, Query
from fastapi.responses import HTMLResponse
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import BaseModel, Field, StringConstraints

from external_clients import (
    DECALAGES_FREQUENCE_DEMO,
    DECALAGE_INPE_EXPIRE_DEMO,
    INPE_SECOND_PRATICIEN_DEMO,
    INS_DEMO_SANS_ACCORD,
    PAYLOADS,
    ScenarioDPI,
    lire_json_externe,
    rechercher_consentements_distants,
    rechercher_consentement_dpi_simule,
    rechercher_consultations_distantes,
    rechercher_consultations_simulees,
    rechercher_validite_inpe_simulee,
    rechercher_validite_inpe_distante,
    utiliser_adaptateurs_simules,
)
from historique import ReferenceFSEReutilisee, enregistrer_controle
from supervision import bearer, router as supervision_router
from decisions import autoriser_agent, destination_decisions, orienter_fse, router as decisions_router
from evaluation import completer_score
from rules import comparer_consultation, verifier_consultation
from stockage import DestinationHistorique, historique_configure


EXEMPLE_FSE = json.loads(
    (PAYLOADS / "g1-ms-ia-fraude.json").read_text(encoding="utf-8")
)["request_body"]
# Tarifs fictifs du scénario fourni par le contrat de facturation G1.
LIQUIDATION_DEMO = json.loads(
    (PAYLOADS / "g1-ms-facturation-amo.json").read_text(encoding="utf-8")
)["request_body"]
TARIFS_DEMO = {
    acte["code_ngap"]: (Decimal(str(acte["montant_facture"])), Decimal(str(acte["tnr"])))
    for acte in LIQUIDATION_DEMO["actes"]
}
HISTORIQUE_DEMO = Path(__file__).with_name(".demo-fraude.sqlite3")
FSE_DEMO = [
    EXEMPLE_FSE,
    {
        **EXEMPLE_FSE,
        "fse_id": f"{EXEMPLE_FSE['fse_id']}-B",
        "date_soin": (
            date.fromisoformat(EXEMPLE_FSE["date_soin"]) + timedelta(days=1)
        ).isoformat(),
    },
    {**EXEMPLE_FSE, "fse_id": f"{EXEMPLE_FSE['fse_id']}-C"},
    {
        **EXEMPLE_FSE,
        "fse_id": f"{EXEMPLE_FSE['fse_id']}-D",
        "montant_total_facture": EXEMPLE_FSE["montant_total_facture"] + 100,
    },
]
FSE_DEMO.extend(
    {
        **EXEMPLE_FSE,
        "fse_id": f"{EXEMPLE_FSE['fse_id']}-{lettre}",
        "date_soin": (
            date.fromisoformat(EXEMPLE_FSE["date_soin"]) + timedelta(days=decalage)
        ).isoformat(),
    }
    for lettre, decalage in zip(
        ("E", "F", "G"),
        (*DECALAGES_FREQUENCE_DEMO, DECALAGE_INPE_EXPIRE_DEMO),
    )
)
FSE_DEMO.append({
    **EXEMPLE_FSE,
    "fse_id": f"{EXEMPLE_FSE['fse_id']}-H",
    "ins": INS_DEMO_SANS_ACCORD,
})
FSE_DEMO.append({
    **EXEMPLE_FSE,
    "fse_id": f"{EXEMPLE_FSE['fse_id']}-I",
    "inpe_praticien": INPE_SECOND_PRATICIEN_DEMO,
})
PAGE_DEMO = Path(__file__).with_name("demo.html")
TexteNonVide = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]


class FSE(BaseModel):
    fse_id: TexteNonVide
    ins: TexteNonVide
    inpe_praticien: TexteNonVide
    date_soin: date
    montant_total_facture: float = Field(ge=0, allow_inf_nan=False)
    base_tnr: float = Field(ge=0, allow_inf_nan=False)
    actes_ngap: list[TexteNonVide] = Field(min_length=1)


class ConsultationSimulee(BaseModel):
    reference: str
    debut: str
    actes_ngap: list[str]


class MesureFrequence(BaseModel):
    acte: str
    nombre: int
    seuil: int
    jours: int
    debut: date
    fin: date
    fse_comptees: list[str]


class ReponseAnalyse(BaseModel):
    fse_id: str
    statut: Literal["OK", "ALERTE", "CONTROLE_NON_EFFECTUE"]
    motif: str
    consultations_dpi: list[ConsultationSimulee] | None = None
    controles: dict[str, bool | None] = Field(default_factory=dict)
    inpe_valide_du: date | None = None
    inpe_valide_jusqu_au: date | None = None
    montant_attendu: Decimal | None = None
    base_tnr_attendue: Decimal | None = None
    fse_precedentes: list[str] = Field(default_factory=list)
    frequences: list[MesureFrequence] = Field(default_factory=list)
    rejouee: bool = False
    scoring: dict | None = None
    dpi_statut: str = "INDISPONIBLE"
    encounter_id: str | None = None

    @classmethod
    def avec_score(cls, donnees: dict, fse: dict | None, contexte: dict) -> dict:
        reponse = cls.model_validate(donnees)
        completer_score(reponse, fse, contexte)
        return reponse.model_dump(mode="json", exclude_unset=True)


app = FastAPI(
    title="ms-ia-fraude",
    description="Prototype local du contrôle de cohérence avec un DPI simulé.",
)


app.include_router(supervision_router)


@decisions_router.post("/demo")
def soumettre_demo(
    scenario: Literal["VALIDE", "FANTOME"], agent: Annotated[str, Depends(autoriser_agent)],
    credentials: Annotated[HTTPAuthorizationCredentials, Depends(bearer)],
):
    if not utiliser_adaptateurs_simules():
        raise HTTPException(404, "Démonstration indisponible.")
    identifiant = str(uuid4())
    fse = FSE.model_validate({**EXEMPLE_FSE, "fse_id": f"DEMO-{identifiant}"})
    liquidation = lire_json_externe(
        "AMO", "/api/v1/fse/liquidate", corps={**LIQUIDATION_DEMO, "fse_id": fse.fse_id},
        jeton=credentials.credentials,
    ) or {}
    try:
        part = Decimal(str(liquidation["part_amo_remboursee"]))
        tnr = Decimal(str(liquidation["base_tnr"]))
        if liquidation["fse_id"] != fse.fse_id or not all(m.is_finite() and m >= 0 for m in (part, tnr)):
            raise ValueError
    except (KeyError, ValueError, InvalidOperation) as erreur:
        raise HTTPException(503, "La liquidation AMO est indisponible pour la démonstration.") from erreur
    fse.base_tnr = float(tnr)
    destination = destination_decisions()
    resultat = executer_controle_fse(
        fse, historique=destination, session=f"demo-{identifiant}",
        scenario_dpi="consultation_absente" if scenario == "FANTOME" else "consultation_trouvee",
    )
    return orienter_fse(destination, fse.fse_id, resultat.model_dump(mode="json"), part,
                        fse.model_dump(mode="json"), demonstration=True)


app.include_router(decisions_router)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/demo", response_class=HTMLResponse, include_in_schema=False)
def afficher_demo() -> HTMLResponse:
    if not utiliser_adaptateurs_simules():
        raise HTTPException(404, "La démo requiert les adaptateurs simulés.")
    page = PAGE_DEMO.read_text(encoding="utf-8")
    exemple = json.dumps(FSE_DEMO).replace("<", r"\u003c")
    return HTMLResponse(page.replace("__FSE_DEMO_JSON__", exemple))


@app.post("/api/v1/fraud/analyze", response_model_exclude_unset=True)
@app.post("/api/v1/fraude/analyze", response_model_exclude_unset=True)
def analyser_fse(
    fse: Annotated[FSE, Body(examples=[EXEMPLE_FSE])],
    scenario_dpi: Annotated[
        ScenarioDPI, Query(description="Réponse du dossier patient simulé")
    ] = "consultation_trouvee",
    inclure_trace: Annotated[
        bool, Query(description="Inclut les consultations fictives consultées pour la démo")
    ] = False,
    session_demo: UUID | None = None,
) -> ReponseAnalyse:
    if (
        not utiliser_adaptateurs_simules()
        and (session_demo or inclure_trace or scenario_dpi != "consultation_trouvee")
    ):
        raise HTTPException(422, "Les options de démonstration requièrent les adaptateurs simulés.")
    if session_demo and scenario_dpi != "consultation_trouvee":
        raise HTTPException(422, "Une soumission de démo utilise le dossier fixe.")

    try:
        return executer_controle_fse(
            fse,
            scenario_dpi=scenario_dpi,
            inclure_trace=inclure_trace,
            session=str(session_demo) if session_demo else None,
            historique=historique_configure(HISTORIQUE_DEMO),
        )
    except ReferenceFSEReutilisee as erreur:
        raise HTTPException(
            409, "Cette référence FSE correspond déjà à un autre contenu."
        ) from erreur


def executer_controle_fse(
    fse: FSE,
    *,
    historique: DestinationHistorique,
    scenario_dpi: ScenarioDPI = "consultation_trouvee",
    inclure_trace: bool = False,
    session: str | None = None,
    event_id: str | None = None,
) -> ReponseAnalyse:
    donnees = fse.model_dump(mode="json")
    mode_simule = utiliser_adaptateurs_simules()
    if mode_simule:
        consentement = accord_ia = rechercher_consentement_dpi_simule(fse.ins)
    else:
        consentement, accord_ia = rechercher_consentements_distants(fse.ins)
    recherche_dpi = None
    if consentement is True:
        recherche_dpi = (
            rechercher_consultations_simulees(scenario_dpi) if mode_simule
            else rechercher_consultations_distantes(fse.ins)
        )
        resultat = verifier_consultation(donnees, recherche_dpi)
        reponse = ReponseAnalyse(fse_id=fse.fse_id, **resultat)
    else:
        motif = (
            "Accès refusé par le patient. Contrôle clinique non effectué."
            if consentement is False
            else "Autorisation d’accès indisponible. Contrôle clinique non effectué."
        )
        reponse = ReponseAnalyse(
            fse_id=fse.fse_id, statut="CONTROLE_NON_EFFECTUE", motif=motif
        )

    consultations = [
        entree["resource"]
        for entree in (recherche_dpi or {}).get("entry", [])
        if entree.get("resource", {}).get("resourceType") == "Encounter"
    ]
    controles_cliniques = [
        (consultation, comparer_consultation(donnees, consultation))
        for consultation in consultations
    ]
    candidate, controles = max(
        controles_cliniques,
        key=lambda candidat: (
            all(candidat[1][champ] is True for champ in ("patient", "praticien", "date")),
            sum(valeur is True for valeur in candidat[1].values()),
        ),
        default=(None, dict.fromkeys(("patient", "praticien", "date", "actes"))),
    )
    reponse.controles = {
        "consentement_dpi": consentement,
        "aiTrainingAllowed": accord_ia,
        **controles,
        "validite_inpe": None,
        "montant": None,
        "base_tnr": None,
        "double_facturation": None,
        "frequence": None,
    }
    if consentement is False:
        reponse.dpi_statut = "ACCES_REFUSE"
    elif all(controles.get(champ) is True for champ in ("patient", "praticien", "date")):
        reponse.dpi_statut = "ACTE_ABSENT" if controles["actes"] is False else "VERIFIE"
        reponse.encounter_id = candidate.get("id")
    elif reponse.statut == "ALERTE":
        reponse.dpi_statut = "ABSENT"
    periode_inpe = (
        rechercher_validite_inpe_simulee(fse.inpe_praticien)
        if mode_simule else rechercher_validite_inpe_distante(fse.inpe_praticien)
    )
    if periode_inpe:
        debut, fin = periode_inpe
        reponse.inpe_valide_du = debut
        reponse.inpe_valide_jusqu_au = fin
        reponse.controles["validite_inpe"] = debut <= fse.date_soin <= fin
        if reponse.statut != "ALERTE" and not reponse.controles["validite_inpe"]:
            reponse.statut = "ALERTE"
            reponse.motif = (
                "L’INPE du praticien avait expiré à la date des soins."
                if fse.date_soin > fin
                else "La période de validité de l’INPE commençait après la date des soins."
            )

    if mode_simule and all(code in TARIFS_DEMO for code in fse.actes_ngap):
        tarifs = [TARIFS_DEMO[code] for code in fse.actes_ngap]
        reponse.montant_attendu = sum((tarif[0] for tarif in tarifs), Decimal("0"))
        reponse.base_tnr_attendue = sum((tarif[1] for tarif in tarifs), Decimal("0"))
        reponse.controles["montant"] = Decimal(str(fse.montant_total_facture)) == reponse.montant_attendu
        reponse.controles["base_tnr"] = Decimal(str(fse.base_tnr)) == reponse.base_tnr_attendue

    if reponse.statut == "OK":
        if not mode_simule and periode_inpe is None:
            reponse.statut = "CONTROLE_NON_EFFECTUE"
            reponse.motif = "Consultation confirmée. Validité INPE non vérifiable."
        elif False in (reponse.controles["montant"], reponse.controles["base_tnr"]):
            reponse.statut = "ALERTE"
            reponse.motif = "Le montant facturé ou la base TNR diffère du tarif de démonstration."
        elif mode_simule and reponse.montant_attendu is None:
            reponse.statut = "CONTROLE_NON_EFFECTUE"
            reponse.motif = "Tarif de démonstration introuvable pour un acte facturé."
        elif periode_inpe is None:
            reponse.statut = "CONTROLE_NON_EFFECTUE"
            reponse.motif = "INPE introuvable dans le référentiel fictif."

    if mode_simule and (inclure_trace or (session and event_id is None)):
        if recherche_dpi is not None:
            reponse.consultations_dpi = [
                ConsultationSimulee(
                    reference=consultation["id"],
                    debut=consultation["period"]["start"],
                    actes_ngap=consultation["actes_ngap_realises"],
                )
                for consultation in consultations
                if consultation.get("id") and consultation.get("period", {}).get("start")
                and consultation.get("actes_ngap_realises") is not None
            ]

    if session:
        reponse_enregistree = enregistrer_controle(
            historique,
            session,
            donnees,
            reponse.model_dump(mode="json", exclude_unset=True),
            reponse.encounter_id,
            event_id=event_id,
            finaliser=lambda analyse, contexte: ReponseAnalyse.avec_score(analyse, donnees, contexte),
        )
        return ReponseAnalyse.model_validate(reponse_enregistree)
    completer_score(reponse, donnees)
    return reponse
