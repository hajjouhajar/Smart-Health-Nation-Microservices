"""Consomme les FSE validées et enregistre leur contrôle."""

import logging
import os
from pathlib import Path
from typing import Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, TypeAdapter, ValidationError

from decisions import orienter_fse, publier_evenement_suivant
from external_clients import utiliser_adaptateurs_simules
from historique import IdentifiantEvenementReutilise, ReferenceFSEReutilisee
from main import FSE, ReponseAnalyse, executer_controle_fse
from pharmacie import EvenementFacturation, traiter_facturation
from stockage import DestinationHistorique, historique_configure


TOPIC_FSE = "fse.validee"
BROKERS_DEFAUT = "127.0.0.1:9092"
HISTORIQUE_KAFKA = Path(__file__).with_name(".kafka-fraude.sqlite3")
SESSION_KAFKA = "kafka.fse.validee"
SESSION_KAFKA_REELLE = "kafka.fse.validee.reel"
logger = logging.getLogger(__name__)


class EvenementFSE(BaseModel):
    event_id: UUID
    event_type: Literal["fse.validee"]
    schema_version: Literal[1]
    occurred_at: AwareDatetime
    payload: FSE


FORMAT_EVENEMENT = TypeAdapter(EvenementFSE | EvenementFacturation)


def traiter_evenement(
    evenement: EvenementFSE | EvenementFacturation, historique: DestinationHistorique,
) -> ReponseAnalyse:
    if isinstance(evenement, EvenementFacturation) and evenement.type_fse != "CONSULTATION":
        return traiter_facturation(evenement, historique)
    fse = donnees_fse(evenement)
    if fse is None:
        return traiter_facturation(evenement, historique)
    return executer_controle_fse(
        fse,
        historique=historique,
        session=SESSION_KAFKA if utiliser_adaptateurs_simules() else SESSION_KAFKA_REELLE,
        event_id=str(evenement.event_id),
    )


def donnees_fse(evenement: EvenementFSE | EvenementFacturation) -> FSE | None:
    if isinstance(evenement, EvenementFSE):
        return evenement.payload
    requete = evenement.requete_scoring()
    if requete and requete.actes_ngap:
        return FSE.model_validate(requete.model_dump())
    return None


def consommer_message(consumer, message, historique: DestinationHistorique) -> None:
    evenement = FORMAT_EVENEMENT.validate_json(message.value() or b"")
    resultat = traiter_evenement(evenement, historique)
    fse = donnees_fse(evenement)
    montant = evenement.part_amo_remboursee if isinstance(evenement, EvenementFacturation) else None
    if fse:
        details = fse.model_dump(mode="json")
    else:
        evenement_json = evenement.model_dump(mode="json")
        details = {"ins": evenement_json["ins"], "inpe_praticien": evenement_json["inpe"],
                   "montant_total_facture": evenement_json["montant_total"], "base_tnr": evenement_json["base_tnr"]}
    orienter_fse(
        historique, resultat.fse_id, resultat.model_dump(mode="json"), montant, details,
        autoriser_auto=not utiliser_adaptateurs_simules(),
    )
    partitions = consumer.commit(message=message, asynchronous=False)
    if any(partition.error is not None for partition in partitions):
        raise RuntimeError("Échec de la confirmation de l’offset Kafka.")
    logger.info(
        "%s %s : %s",
        evenement.event_id,
        "rejeu reconnu" if resultat.rejouee else "résultat enregistré",
        resultat.statut,
    )


def main() -> int:
    from confluent_kafka import Consumer, KafkaException, Producer

    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    mode_simule = utiliser_adaptateurs_simules()
    sqlite_local = Path(os.getenv("FRAUDE_KAFKA_DB", str(HISTORIQUE_KAFKA)))
    historique = historique_configure(sqlite_local)
    consumer = Consumer({
        "bootstrap.servers": os.getenv("KAFKA_BOOTSTRAP_SERVERS", BROKERS_DEFAUT),
        "group.id": os.getenv("KAFKA_GROUP_ID", "ms-ia-fraude-demo"),
        "enable.auto.commit": False,
        "enable.auto.offset.store": False,
        "auto.offset.reset": "earliest",
    })
    producer = Producer({
        "bootstrap.servers": os.getenv("KAFKA_BOOTSTRAP_SERVERS", BROKERS_DEFAUT),
        "enable.idempotence": True,
        "message.timeout.ms": 5000,
    })
    try:
        consumer.subscribe([TOPIC_FSE])
        logger.info("Écoute de %s. Adaptateurs externes simulés : %s.", TOPIC_FSE, mode_simule)
        while True:
            try:
                publier_evenement_suivant(historique, producer)
            except (RuntimeError, KafkaException, BufferError):
                logger.warning("Publication Kafka différée. L’événement reste dans l’outbox.")
            message = consumer.poll(1)
            if message is None:
                continue
            if message.error():
                raise KafkaException(message.error())
            try:
                consommer_message(consumer, message, historique)
            except (ValidationError, IdentifiantEvenementReutilise, ReferenceFSEReutilisee) as erreur:
                logger.error(
                    "Message refusé (%s) à %s[%d] offset %d. Offset non confirmé.",
                    type(erreur).__name__, message.topic(), message.partition(), message.offset(),
                )
                return 1
    except KeyboardInterrupt:
        return 0
    finally:
        consumer.close()


if __name__ == "__main__":
    raise SystemExit(main())
