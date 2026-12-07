package com.g1.msidentiteins.otp;

import com.g1.msidentiteins.config.OtpProperties;
import com.g1.msidentiteins.entity.OtpChallenge;
import com.g1.msidentiteins.entity.Role;
import com.g1.msidentiteins.entity.StatutCompte;
import com.g1.msidentiteins.entity.User;
import com.g1.msidentiteins.repository.OtpChallengeRepository;
import com.g1.msidentiteins.repository.UserRepository;
import com.g1.msidentiteins.service.compte.CompteSupport;
import com.g1.msidentiteins.web.dto.compte.CompteFormats;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.security.SecureRandom;
import java.time.Clock;
import java.time.Instant;
import java.util.Optional;
import java.util.regex.Pattern;

/**
 * CIN + one-time-password login for every account except SUPER_ADMIN.
 * <ul>
 *     <li>{@link #requestCode}: a random numeric code is generated, its hash stored (one pending code
 *     per account, replacing the previous one) and the code sent ({@link OtpSender}). Nothing tells
 *     the caller whether the CIN exists; a new code is not sent before the cooldown.</li>
 *     <li>{@link #verify}: the code must match, not be expired, and fewer than {@code maxAttempts}
 *     wrong codes may have been tried. A used or expired code is deleted; an exhausted one is kept but
 *     refused, so the resend cooldown still applies after a lockout.</li>
 * </ul>
 * Eligible accounts: ACTIF, with a CIN, not SUPER_ADMIN (administrators log in with a password).
 */
@Service
public class OtpService {

    private static final Logger log = LoggerFactory.getLogger(OtpService.class);
    private static final Pattern CIN = Pattern.compile(CompteFormats.CIN_REGEX);

    private final UserRepository users;
    private final OtpChallengeRepository challenges;
    private final PasswordEncoder passwordEncoder;
    private final OtpSender sender;
    private final OtpProperties properties;
    private final Clock clock;
    private final SecureRandom random = new SecureRandom();
    private final String dummyHash;

    @Autowired
    public OtpService(UserRepository users, OtpChallengeRepository challenges, PasswordEncoder passwordEncoder,
                      OtpSender sender, OtpProperties properties) {
        this(users, challenges, passwordEncoder, sender, properties, Clock.systemUTC());
    }

    OtpService(UserRepository users, OtpChallengeRepository challenges, PasswordEncoder passwordEncoder,
               OtpSender sender, OtpProperties properties, Clock clock) {
        this.users = users;
        this.challenges = challenges;
        this.passwordEncoder = passwordEncoder;
        this.sender = sender;
        this.properties = properties;
        this.clock = clock;
        this.dummyHash = passwordEncoder.encode("dummy-otp-for-timing");
    }

    /** True if the value looks like a CIN (the login form checks it before calling {@link #requestCode}). */
    public static boolean isValidCin(String rawCin) {
        return rawCin != null && CIN.matcher(rawCin.trim()).matches();
    }

    /** Sends a code to the account of this CIN if there is an eligible one; silent otherwise. */
    @Transactional
    public void requestCode(String rawCin) {
        Optional<User> account = eligibleAccount(rawCin);
        if (account.isEmpty()) {
            return;
        }
        User user = account.get();
        Instant now = clock.instant();
        Optional<OtpChallenge> previous = challenges.findForUpdate(user.getId());
        if (previous.isPresent() && previous.get().getSentAt().plus(properties.resendCooldown()).isAfter(now)) {
            log.info("One-time password for account {} not re-sent (cooldown).", user.getId());
            return;
        }
        String code = newCode();
        OtpChallenge challenge = previous.orElseGet(OtpChallenge::new);
        challenge.setUserId(user.getId());
        challenge.setCodeHash(passwordEncoder.encode(code));
        challenge.setSentAt(now);
        challenge.setExpiresAt(now.plus(properties.ttl()));
        challenge.setAttempts(0);
        challenges.save(challenge);
        sender.send(user, code, properties.ttl());    // throws -> transaction rolled back, no code kept
    }

    /** The account if {@code code} is the valid pending code of this CIN's account; empty otherwise. */
    @Transactional
    public Optional<User> verify(String rawCin, String code) {
        Optional<User> account = eligibleAccount(rawCin);
        Optional<OtpChallenge> pending = account.flatMap(user -> challenges.findForUpdate(user.getId()));
        if (pending.isEmpty() || code == null || code.isBlank()) {
            passwordEncoder.matches("0", dummyHash);   // same work whether or not the CIN exists
            return Optional.empty();
        }
        OtpChallenge challenge = pending.get();
        if (challenge.getAttempts() >= properties.maxAttempts()) {
            // Exhausted: the row stays (its sentAt keeps enforcing the resend cooldown) but no code works.
            passwordEncoder.matches("0", dummyHash);
            return Optional.empty();
        }
        if (!challenge.getExpiresAt().isAfter(clock.instant())) {
            challenges.delete(challenge);
            return Optional.empty();
        }
        if (passwordEncoder.matches(code.trim(), challenge.getCodeHash())) {
            challenges.delete(challenge);
            return account;
        }
        challenge.setAttempts(challenge.getAttempts() + 1);
        if (challenge.getAttempts() >= properties.maxAttempts()) {
            // Not deleted: deleting the row would also drop sentAt, so a new code could be requested at
            // once and the attempt limit would be bypassed. requestCode replaces it after the cooldown.
            log.info("One-time password of account {} discarded after {} wrong attempts.",
                    challenge.getUserId(), challenge.getAttempts());
        }
        return Optional.empty();
    }

    private Optional<User> eligibleAccount(String rawCin) {
        if (!isValidCin(rawCin)) {
            return Optional.empty();
        }
        return users.findByCin(CompteSupport.normaliseCin(rawCin))
                .filter(user -> user.getStatutCompte() == StatutCompte.ACTIF)
                .filter(user -> !user.hasRole(Role.SUPER_ADMIN))
                .filter(user -> !user.getRoles().isEmpty());
    }

    private String newCode() {
        StringBuilder code = new StringBuilder(properties.length());
        for (int i = 0; i < properties.length(); i++) {
            code.append(random.nextInt(10));
        }
        return code.toString();
    }
}
