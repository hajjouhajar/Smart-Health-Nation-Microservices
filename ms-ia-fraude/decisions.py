"""Orientation des FSE et décisions AMO avec publication Kafka différée."""

import json
import os
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import BaseModel, StringConstraints

from stockage import DestinationHistorique, historique_configure, transaction_historique
from supervision import HISTORIQUE_KAFKA, bearer, contient, verifier_jeton

router = APIRouter(prefix="/api/v1/fraud/cases")
SESSION_DECISIONS = "fraude.decisions"
SEUIL_REVUE = Decimal("0.4")
TOPIC_ALERTE = "fraude.alerte"
TOPIC_PAIEMENT = "paiement.ordonne"
CHAMPS_DOSSIER = (
    "id", "fse_id", "statut", "evaluation", "montant", "cree_le",
    "decide_le", "decide_par", "justification",
)
COLONNES_DOSSIER = ", ".join(CHAMPS_DOSSIER)


class DecisionAMO(BaseModel):
    decision: Literal["APPROVED", "REJECTED"]
    justification: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]


def horodatage() -> str:
    return datetime.now(timezone.utc).isoformat()


def destination_decisions() -> DestinationHistorique:
    return historique_configure(Path(os.getenv("FRAUDE_KAFKA_DB", str(HISTORIQUE_KAFKA))))


def autoriser_agent(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
) -> str:
    claims = verifier_jeton(credentials)
    uid = claims.get("uid")
    if not contient(claims.get("roles"), {"AGENT_AMO", "ROLE_AGENT_AMO"}) or not isinstance(uid, str) or not uid.strip():
        raise HTTPException(403, "Un compte AGENT_AMO identifié est requis.")
    return uid


def enfile_evenement(base, topic: str, fse_id: str, date: str, details: dict) -> None:
    identifiant = str(uuid4())
    evenement = {
        "event_id": identifiant, "type": topic, "version": 1,
        "occurred_at": date, "fse_id": fse_id, **details,
    }
    base.execute(
        "INSERT INTO fraude_outbox (id, fse_id, topic, evenement, cree_le) VALUES (?, ?, ?, ?, ?)",
        (identifiant, fse_id, topic, json.dumps(evenement), date),
    )


def enfile_paiement(base, dossier_id: str, fse_id: str, date: str,
                    montant: str | None, accepte: bool, justification: str | None) -> None:
    enfile_evenement(base, TOPIC_PAIEMENT, fse_id, date, {
        "payment_reference": f"FRAUDE-{dossier_id}",
        "status": "PAID" if accepte else "REJECTED",
        "montant": float(montant) if accepte else None,
        "motif": justification,
    })


def orienter_fse(destination: DestinationHistorique, fse_id: str, analyse: dict,
                 montant: Decimal | None, fse: dict | None = None, *,
                 demonstration: bool = False, autoriser_auto: bool = True) -> dict:
    scoring = analyse.get("scoring") or {}
    score_brut = scoring.get("risk_score", scoring.get("fraud_score"))
    try:
        score = Decimal(str(score_brut)) if score_brut is not None else None
    except InvalidOperation:
        score = None
    montant_enregistre = str(montant) if montant is not None and montant.is_finite() and montant >= 0 else None
    auto = (autoriser_auto and analyse["statut"] == "OK" and score is not None
            and score.is_finite() and 0 <= score < SEUIL_REVUE
            and montant_enregistre is not None)
    date = horodatage()
    dossier_id = str(uuid4())
    statut = "AUTO_APPROVED" if auto else "PENDING_REVIEW"
    evaluation = {
        "statut_controle": analyse["statut"], "motif": analyse["motif"],
        "controles": analyse.get("controles", {}), "scoring": scoring,
        "dpi_statut": analyse.get("dpi_statut"), "encounter_id": analyse.get("encounter_id"),
        "demonstration": demonstration,
        **{champ: (fse or {}).get(champ) for champ in
           ("ins", "inpe_praticien", "montant_total_facture", "base_tnr")},
    }

    with transaction_historique(destination, SESSION_DECISIONS) as base:
        insertion = base.execute(
            f"""INSERT INTO dossier_fraude (id, fse_id, statut, evaluation, montant, cree_le)
               VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (fse_id) DO NOTHING RETURNING {COLONNES_DOSSIER}""",
            (dossier_id, fse_id, statut, json.dumps(evaluation), montant_enregistre, date),
        ).fetchone()
        if not insertion:
            return dossier_json(base.execute(
                f"SELECT {COLONNES_DOSSIER} FROM dossier_fraude WHERE fse_id=?", (fse_id,),
            ).fetchone())
        if auto and not demonstration:
            enfile_paiement(base, dossier_id, fse_id, date, montant_enregistre, True, None)
        elif not auto:
            enfile_evenement(base, TOPIC_ALERTE, fse_id, date, {
                "case_id": dossier_id, "status": statut, "fraud_score": score_brut,
                "statut_controle": analyse["statut"], "demonstration": demonstration,
            })
        return dossier_json(insertion)


def dossier_json(ligne: tuple) -> dict:
    dossier = dict(zip(CHAMPS_DOSSIER, ligne))
    dossier["evaluation"] = json.loads(dossier["evaluation"])
    return dossier


@router.get("")
def lister_dossiers(
    agent: Annotated[str, Depends(autoriser_agent)],
    statut: Literal["PENDING_REVIEW", "APPROVED", "REJECTED", "AUTO_APPROVED"] = "PENDING_REVIEW",
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> list[dict]:
    with transaction_historique(destination_decisions(), SESSION_DECISIONS) as base:
        lignes = base.execute(
            f"""SELECT {COLONNES_DOSSIER} FROM dossier_fraude WHERE statut=?
                ORDER BY cree_le, id LIMIT ? OFFSET ?""",
            (statut, limit, offset),
        ).fetchall()
    return [dossier_json(ligne) for ligne in lignes]


@router.post("/{id}/decision")
def rendre_decision(id: UUID, decision: DecisionAMO, agent: Annotated[str, Depends(autoriser_agent)]) -> dict:
    date = horodatage()
    identifiant = str(id)
    with transaction_historique(destination_decisions(), SESSION_DECISIONS) as base:
        ligne = base.execute(
            f"SELECT {COLONNES_DOSSIER} FROM dossier_fraude WHERE id=?", (identifiant,),
        ).fetchone()
        if ligne is None:
            raise HTTPException(404, "Dossier introuvable.")
        dossier = dossier_json(ligne)
        if dossier["statut"] != "PENDING_REVIEW":
            if (dossier["statut"], dossier["decide_par"], dossier["justification"]) == (
                decision.decision, agent, decision.justification,
            ):
                return dossier
            raise HTTPException(409, "Une décision est déjà enregistrée.")
        accepte = decision.decision == "APPROVED"
        if accepte and dossier["montant"] is None:
            raise HTTPException(409, "La part AMO liquidée est requise pour ordonner le paiement.")

        ligne = base.execute(
            f"""UPDATE dossier_fraude SET statut=?, decide_le=?, decide_par=?, justification=?
                WHERE id=? RETURNING {COLONNES_DOSSIER}""",
            (decision.decision, date, agent, decision.justification, identifiant),
        ).fetchone()
        if not dossier["evaluation"].get("demonstration"):
            enfile_paiement(base, identifiant, dossier["fse_id"], date, dossier["montant"], accepte, decision.justification)
        return dossier_json(ligne)


def publier_evenement_suivant(destination: DestinationHistorique, producer) -> bool:
    with transaction_historique(destination, "fraude.relais-outbox") as base:
        ligne = base.execute(
            """SELECT id, fse_id, topic, evenement FROM fraude_outbox
               WHERE publie_le IS NULL ORDER BY cree_le, id LIMIT 1""",
            (),
        ).fetchone()
        if ligne is None:
            return False
        identifiant, fse_id, topic, evenement = ligne
        erreurs = []
        producer.produce(topic, key=fse_id, value=evenement, on_delivery=lambda erreur, _: erreurs.append(erreur))
        if producer.flush(6) or erreurs != [None]:
            raise RuntimeError("Publication de l’outbox non confirmée par Kafka.")
        base.execute("UPDATE fraude_outbox SET publie_le=? WHERE id=?", (horodatage(), identifiant))
        return True
