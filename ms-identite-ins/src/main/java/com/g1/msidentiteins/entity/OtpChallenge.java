package com.g1.msidentiteins.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;

/**
 * The pending one-time password of an account: at most one per account (a new code replaces the
 * previous one). Only the hash is stored; the row is deleted once the code is used or expired. An
 * exhausted code (max wrong attempts) keeps its row, refused, until a new code replaces it after the
 * resend cooldown.
 */
@Entity
@Table(name = "otp_challenge")
public class OtpChallenge {

    @Id
    @Column(name = "user_id")
    private Long userId;

    /** Bcrypt hash of the code; the code itself is never stored. */
    @Column(name = "code_hash", nullable = false, length = 255)
    private String codeHash;

    /** The code is refused from this instant on (UTC). */
    @Column(name = "expires_at", nullable = false)
    private Instant expiresAt;

    /** When the code was sent; no new code is sent before {@code sentAt + resend cooldown}. */
    @Column(name = "sent_at", nullable = false)
    private Instant sentAt;

    /** Wrong codes tried so far; the code is refused once it reaches the maximum. */
    @Column(nullable = false)
    private int attempts;

    public Long getUserId() {
        return userId;
    }

    public void setUserId(Long userId) {
        this.userId = userId;
    }

    public String getCodeHash() {
        return codeHash;
    }

    public void setCodeHash(String codeHash) {
        this.codeHash = codeHash;
    }

    public Instant getExpiresAt() {
        return expiresAt;
    }

    public void setExpiresAt(Instant expiresAt) {
        this.expiresAt = expiresAt;
    }

    public Instant getSentAt() {
        return sentAt;
    }

    public void setSentAt(Instant sentAt) {
        this.sentAt = sentAt;
    }

    public int getAttempts() {
        return attempts;
    }

    public void setAttempts(int attempts) {
        this.attempts = attempts;
    }
}
