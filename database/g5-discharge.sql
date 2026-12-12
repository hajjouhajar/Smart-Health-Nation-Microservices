USE discharge_db;
-- G5 Hospital Discharge persistence migration (MySQL 8+).
-- Apply once, after database/init/001-g5-schema.sql (or the equivalent
-- discharge_db baseline). This migration is additive and preserves all rows.
USE discharge_db;

-- Hibernate maps JsonNode through the native MySQL JSON JDBC type.
ALTER TABLE discharge_steps
    ADD COLUMN document_content JSON NULL AFTER completed_by;

-- Discharge-side invoice snapshot used by the existing G5 receptionist workflow.
-- discharge_id intentionally remains a scalar reference, matching the JPA entity;
-- invoice lines have the existing mandatory ManyToOne relation to their invoice.
CREATE TABLE IF NOT EXISTS discharge_invoices (
    id              BIGINT NOT NULL AUTO_INCREMENT,
    invoice_number  VARCHAR(60) NOT NULL,
    discharge_id    BIGINT NOT NULL,
    patient_ins     VARCHAR(64) NOT NULL,
    encounter_id    VARCHAR(100) NOT NULL,
    hospital_id     VARCHAR(64) NOT NULL,
    currency        VARCHAR(10) NOT NULL,
    total_amount    DECIMAL(12,2) NOT NULL,
    status          ENUM('GENERATED') NOT NULL,
    issued_at       DATETIME(3) NOT NULL,
    issued_by       VARCHAR(100) NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT uq_discharge_invoice_number UNIQUE (invoice_number),
    CONSTRAINT uq_discharge_invoice_workflow UNIQUE (discharge_id),
    INDEX idx_discharge_invoice_hospital_issued (hospital_id, issued_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS discharge_invoice_lines (
    id          BIGINT NOT NULL AUTO_INCREMENT,
    invoice_id  BIGINT NOT NULL,
    item_code   VARCHAR(64) NOT NULL,
    label       VARCHAR(200) NOT NULL,
    category    VARCHAR(50) NOT NULL,
    quantity    INT NOT NULL,
    unit_price  DECIMAL(12,2) NOT NULL,
    line_total  DECIMAL(12,2) NOT NULL,
    PRIMARY KEY (id),
    INDEX idx_discharge_invoice_line_invoice (invoice_id),
    CONSTRAINT fk_discharge_invoice_line_invoice
        FOREIGN KEY (invoice_id) REFERENCES discharge_invoices (id)
        ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Hospital Discharge owns the prepared final FHIR snapshot. Additive and preserves existing workflow rows.
USE discharge_db;

ALTER TABLE discharge_workflows
    ADD COLUMN final_bundle_json LONGTEXT NULL AFTER invoice_status;

-- G5 Discharge captures source data while the treating physician's G1 JWT is present.
-- This allows post-departure assembly without reusing a receptionist token or storing JWTs.
USE discharge_db;

ALTER TABLE discharge_workflows
    ADD COLUMN final_bundle_inputs_json LONGTEXT NULL AFTER final_bundle_json;

-- Durable G5 outbox: one stable event identity per immutable finalized Bundle.
-- At-least-once delivery is intentional; receivers deduplicate by event_id.
USE discharge_db;

CREATE TABLE discharge_final_bundle_outbox (
    id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    event_id    VARCHAR(100) NOT NULL,
    discharge_id BIGINT UNSIGNED NOT NULL,
    topic       VARCHAR(249) NOT NULL,
    payload_json LONGTEXT NOT NULL,
    attempts    INT NOT NULL DEFAULT 0,
    published_at DATETIME(3) NULL,
    last_error  VARCHAR(120) NULL,
    created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    CONSTRAINT uq_final_bundle_outbox_event UNIQUE (event_id),
    CONSTRAINT uq_final_bundle_outbox_discharge UNIQUE (discharge_id),
    CONSTRAINT fk_final_bundle_outbox_workflow FOREIGN KEY (discharge_id)
        REFERENCES discharge_workflows (id) ON DELETE RESTRICT ON UPDATE CASCADE,
    INDEX idx_final_bundle_outbox_pending (published_at, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Distinguish pending Kafka delivery from broker-acknowledged publication.
-- WAITING_G4_SYNC remains for existing rows and is upgraded by the outbox relay.
USE discharge_db;

ALTER TABLE discharge_workflows
    MODIFY COLUMN status ENUM(
        'PREPARING',
        'WAITING_MEDICAL_VALIDATION',
        'WAITING_DEPARTURE',
        'WAITING_PUBLICATION',
        'PUBLISHED',
        'WAITING_G4_SYNC',
        'COMPLETED',
        'CANCELLED'
    ) NOT NULL DEFAULT 'PREPARING';

