"""Historique transactionnel des soumissions locales et Kafka."""

import hashlib
import json
from datetime import date, timedelta
from stockage import DestinationHistorique, RequetesHistorique, transaction_historique


JOURS_FREQUENCE_DEMO = 7
SEUIL_FREQUENCE_DEMO = 2


class ReferenceFSEReutilisee(ValueError):
    """La référence a déjà été soumise avec un autre contenu."""


class IdentifiantEvenementReutilise(ValueError):
    """Un identifiant d’événement a été réutilisé pour une autre FSE."""


def actualiser_frequence(
    base: RequetesHistorique,
    session: str,
    fse: dict,
    actes: set[str],
    reponse: dict,
) -> None:
    fin = date.fromisoformat(fse["date_soin"])
    debut = fin - timedelta(days=JOURS_FREQUENCE_DEMO - 1)
    debut_iso, fin_iso = debut.isoformat(), fin.isoformat()
    mesures = []

    for acte in sorted(actes):
        precedentes = base.execute(
            """SELECT fse_id FROM acte_frequence
               WHERE session=? AND ins=? AND praticien=? AND acte=?
                 AND date_soin BETWEEN ? AND ?
               ORDER BY date_soin, fse_id""",
            (session, fse["ins"], fse["inpe_praticien"], acte, debut_iso, fin_iso),
        )
        references = [ligne[0] for ligne in precedentes]
        mesures.append({
            "acte": acte,
            "nombre": len(references),
            "seuil": SEUIL_FREQUENCE_DEMO,
            "jours": JOURS_FREQUENCE_DEMO,
            "debut": debut_iso,
            "fin": fin_iso,
            "fse_comptees": references,
        })

    conforme = all(mesure["nombre"] <= mesure["seuil"] for mesure in mesures)
    reponse["frequences"] = mesures
    reponse["controles"]["frequence"] = conforme
    if not conforme:
        reponse["statut"] = "ALERTE"
        reponse["motif"] = "Fréquence des consultations à vérifier."


def enregistrer_controle(
    destination: DestinationHistorique, session: str, fse: dict, reponse: dict, consultation: str | None,
    *, event_id: str | None = None, dispensation: str | None = None, finaliser=None,
) -> dict:
    contenu = json.dumps(fse, sort_keys=True).encode("utf-8")
    empreinte = hashlib.sha256(contenu).hexdigest()
    fse_id = fse["fse_id"]
    actes = set(fse.get("actes_ngap", []))

    def avec_contexte(base, resultat: dict) -> dict:
        if not finaliser:
            return resultat
        contexte = {}
        if resultat["controles"].get("aiTrainingAllowed") is True and "date_soin" in fse:
            fin = date.fromisoformat(fse["date_soin"])
            lignes = base.execute(
                """SELECT a.praticien, a.consultation, s.resultat
                   FROM acte_frequence a JOIN soumission s ON s.session=a.session AND s.fse_id=a.fse_id
                   WHERE a.session=? AND a.ins=? AND a.date_soin BETWEEN ? AND ? AND a.fse_id<>?
                   GROUP BY a.praticien, a.consultation, s.resultat""",
                (session, fse["ins"], (fin - timedelta(days=29)).isoformat(), fin.isoformat(), fse_id),
            ).fetchall()
            visites = {(praticien, reference) for praticien, reference, analyse in lignes
                       if json.loads(analyse).get("controles", {}).get("aiTrainingAllowed") is True}
            if visites:
                contexte = {
                    "acts_last_30d": len(visites) + 1,
                    "provider_pair_density": sum(praticien == fse["inpe_praticien"] for praticien, _ in visites)
                    / len(visites),
                }
        return finaliser(resultat, contexte)

    def rejouer(base, resultat: dict) -> dict:
        if "aiTrainingAllowed" in reponse["controles"]:
            resultat["controles"]["aiTrainingAllowed"] = reponse["controles"]["aiTrainingAllowed"]
        return {**avec_contexte(base, resultat), "rejouee": True}

    with transaction_historique(destination, session) as base:
        if event_id is not None:
            deja_livre = base.execute(
                """SELECT s.empreinte, s.resultat
                   FROM evenement_fse AS e
                   JOIN soumission AS s ON s.session=e.session AND s.fse_id=e.fse_id
                   WHERE e.session=? AND e.event_id=?""",
                (session, event_id),
            ).fetchone()
            if deja_livre:
                if deja_livre[0] != empreinte:
                    raise IdentifiantEvenementReutilise(event_id)
                resultat = (
                    json.loads(deja_livre[1])
                    if reponse["controles"].get("consentement_dpi") is True
                    else reponse
                )
                return rejouer(base, resultat)
            base.execute(
                "INSERT INTO evenement_fse VALUES (?, ?, ?)",
                (session, event_id, fse_id),
            )

        precedent = base.execute(
            "SELECT empreinte, resultat FROM soumission WHERE session=? AND fse_id=?",
            (session, fse_id),
        ).fetchone()
        if precedent:
            if precedent[0] != empreinte:
                raise ReferenceFSEReutilisee(fse_id)
            if reponse["controles"].get("consentement_dpi") is not True:
                return rejouer(base, reponse)
            reponse_precedente = json.loads(precedent[1])
            if reponse_precedente["controles"].get("frequence") is not None:
                actualiser_frequence(base, session, fse, actes, reponse_precedente)
            return rejouer(base, reponse_precedente)

        if dispensation:
            precedente = base.execute(
                "SELECT fse_id FROM acte_facture WHERE session=? AND consultation=? AND acte=?",
                (session, dispensation, "MedicationDispense"),
            ).fetchone()
            reponse["controles"]["double_facturation"] = precedente is None
            if precedente:
                reponse["fse_precedentes"] = [precedente[0]]
                reponse["statut"] = "ALERTE"
                reponse["motif"] = "Cette dispensation a déjà été facturée."
            else:
                base.execute(
                    "INSERT INTO acte_facture VALUES (?, ?, ?, ?)",
                    (session, dispensation, "MedicationDispense", fse_id),
                )
        elif consultation and reponse["statut"] != "ALERTE":
            lignes = base.execute(
                "SELECT acte, fse_id FROM acte_facture WHERE session=? AND consultation=?",
                (session, consultation),
            )
            doublons = sorted({reference for acte, reference in lignes if acte in actes})
            reponse["controles"]["double_facturation"] = not doublons
            if doublons:
                reponse["fse_precedentes"] = doublons
                reponse["statut"] = "ALERTE"
                reponse["motif"] = "Acte déjà facturé pour cette consultation."
            else:
                base.executemany(
                    "INSERT INTO acte_facture VALUES (?, ?, ?, ?)",
                    ((session, consultation, acte, fse_id) for acte in actes),
                )
                base.executemany(
                    """INSERT INTO acte_frequence
                       (session, ins, praticien, acte, date_soin, consultation, fse_id)
                       VALUES (?, ?, ?, ?, ?, ?, ?)""",
                    (
                        (session, fse["ins"], fse["inpe_praticien"], acte,
                         fse["date_soin"], consultation, fse_id)
                        for acte in actes
                    ),
                )
                actualiser_frequence(base, session, fse, actes, reponse)

        reponse = avec_contexte(base, reponse)
        base.execute(
            "INSERT INTO soumission VALUES (?, ?, ?, ?)",
            (session, fse_id, empreinte, json.dumps(reponse)),
        )
        return reponse
