"""Score de risque commun aux analyses HTTP et Kafka."""

from app.main import engine


def completer_score(analyse, fse: dict | None, contexte: dict | None = None) -> None:
    raisons = []
    score = None
    if fse and analyse.controles.get("aiTrainingAllowed") is True:
        modele = engine.analyze(
            fse["fse_id"], float(fse["montant_total_facture"]), float(fse["base_tnr"]),
            fse["actes_ngap"], contributions=True, **(contexte or {}),
        )
        score = modele["fraud_score"]
        raisons = modele["top_reasons"]
    elif analyse.controles.get("aiTrainingAllowed") is not True:
        raisons.append({"feature": "consentement_ia", "libelle": "Consentement IA non confirmé",
                        "valeur": analyse.controles.get("aiTrainingAllowed"), "impact": None, "source": "REGLE"})

    if analyse.statut != "OK":
        seuil = 0.70 if analyse.statut == "ALERTE" else 0.40
        impact = max(0.0, seuil - (score or 0.0))
        score = max(score or 0.0, seuil)
        raisons.insert(0, {"feature": "controle", "libelle": analyse.motif, "valeur": analyse.statut,
                           "impact": round(impact, 4), "source": "REGLE"})
    if score is not None:
        niveau = "LOW" if score < 0.40 else "MEDIUM" if score < 0.70 else "HIGH"
        analyse.scoring = {"risk_score": score, "fraud_score": score, "risk_level": niveau,
                           "top_reasons": raisons}
    else:
        analyse.scoring = {"risk_score": None, "fraud_score": None, "top_reasons": raisons}
