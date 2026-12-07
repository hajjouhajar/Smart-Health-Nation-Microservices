package com.g1.msidentiteins.otp;

import com.g1.msidentiteins.config.OtpProperties;
import com.g1.msidentiteins.entity.OtpChallenge;
import com.g1.msidentiteins.entity.Role;
import com.g1.msidentiteins.entity.StatutCompte;
import com.g1.msidentiteins.entity.User;
import com.g1.msidentiteins.repository.OtpChallengeRepository;
import com.g1.msidentiteins.repository.UserRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.security.crypto.factory.PasswordEncoderFactories;
import org.springframework.security.crypto.password.PasswordEncoder;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicReference;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class OtpServiceTest {

    private static final String CIN = "AB123456";

    private final UserRepository users = mock(UserRepository.class);
    private final OtpChallengeRepository challenges = mock(OtpChallengeRepository.class);
    private final PasswordEncoder encoder = PasswordEncoderFactories.createDelegatingPasswordEncoder();
    private final OtpSender sender = mock(OtpSender.class);
    private final OtpProperties properties = new OtpProperties(6, Duration.ofMinutes(5), 3, Duration.ofSeconds(60),
            "no-reply@example.ma", "Code", false, new OtpProperties.Smtp(null, 587, null, null, true));
    private final MutableClock clock = new MutableClock(Instant.parse("2026-12-01T10:00:00Z"));
    private final OtpService service = new OtpService(users, challenges, encoder, sender, properties, clock);

    private final AtomicReference<String> sentCode = new AtomicReference<>();
    private final AtomicReference<OtpChallenge> stored = new AtomicReference<>();
    private User account;

    @BeforeEach
    void setUp() {
        account = account(Role.MEDECIN, StatutCompte.ACTIF);
        when(users.findByCin(CIN)).thenReturn(Optional.of(account));
        doAnswer(i -> {
            sentCode.set(i.getArgument(1));
            return null;
        }).when(sender).send(any(), anyString(), any());
        when(challenges.save(any())).thenAnswer(i -> {
            stored.set(i.getArgument(0));
            return i.getArgument(0);
        });
        when(challenges.findForUpdate(1L)).thenAnswer(i -> Optional.ofNullable(stored.get()));
        doAnswer(i -> {
            stored.set(null);
            return null;
        }).when(challenges).delete(any());
    }

    @Test
    void codeIsSentStoredHashedAndAcceptedOnce() {
        service.requestCode(" ab123456 ");

        String code = sentCode.get();
        assertThat(code).matches("[0-9]{6}");
        assertThat(stored.get().getCodeHash()).startsWith("{bcrypt}").doesNotContain(code);
        assertThat(stored.get().getExpiresAt()).isEqualTo(clock.instant().plus(Duration.ofMinutes(5)));

        assertThat(service.verify(CIN, code)).contains(account);
        assertThat(stored.get()).as("single use").isNull();
        assertThat(service.verify(CIN, code)).isEmpty();
    }

    @Test
    void wrongCodesCountAndTheCodeIsDiscardedAfterMaxAttempts() {
        service.requestCode(CIN);
        String code = sentCode.get();
        String wrong = code.equals("000000") ? "111111" : "000000";

        assertThat(service.verify(CIN, wrong)).isEmpty();
        assertThat(service.verify(CIN, wrong)).isEmpty();
        assertThat(stored.get().getAttempts()).isEqualTo(2);
        assertThat(service.verify(CIN, wrong)).isEmpty();          // 3rd wrong attempt = max
        assertThat(stored.get()).as("kept, so the resend cooldown still applies").isNotNull();
        assertThat(stored.get().getAttempts()).isEqualTo(3);

        assertThat(service.verify(CIN, code)).as("even the right code is refused now").isEmpty();
        assertThat(stored.get().getAttempts()).as("no further counting once exhausted").isEqualTo(3);
    }

    @Test
    void lockoutDoesNotBypassTheResendCooldown() {
        service.requestCode(CIN);
        String wrong = sentCode.get().equals("000000") ? "111111" : "000000";
        for (int i = 0; i < 3; i++) {
            assertThat(service.verify(CIN, wrong)).isEmpty();
        }

        clock.advance(Duration.ofSeconds(5));
        service.requestCode(CIN);
        verify(sender, times(1)).send(eq(account), anyString(), any());   // still in the cooldown

        clock.advance(Duration.ofSeconds(56));                              // 61 s after the first code
        service.requestCode(CIN);
        verify(sender, times(2)).send(eq(account), anyString(), any());
        assertThat(stored.get().getAttempts()).as("fresh code, attempts reset").isZero();
        assertThat(service.verify(CIN, sentCode.get())).contains(account);
    }

    @Test
    void expiredCodeIsRefused() {
        service.requestCode(CIN);
        clock.advance(Duration.ofMinutes(5));

        assertThat(service.verify(CIN, sentCode.get())).isEmpty();
        assertThat(stored.get()).isNull();
    }

    @Test
    void noNewCodeDuringTheCooldownThenANewOneReplacesTheOld() {
        service.requestCode(CIN);
        String first = sentCode.get();

        clock.advance(Duration.ofSeconds(30));
        service.requestCode(CIN);
        verify(sender, times(1)).send(eq(account), anyString(), any());   // cooldown: nothing new

        clock.advance(Duration.ofSeconds(31));
        service.requestCode(CIN);
        verify(sender, times(2)).send(eq(account), anyString(), any());
        String second = sentCode.get();
        if (!first.equals(second)) {
            assertThat(service.verify(CIN, first)).as("old code replaced").isEmpty();
        }
        assertThat(service.verify(CIN, second)).contains(account);
    }

    @Test
    void nothingIsSentForUnknownInactiveOrAdminAccountsOrBadCin() {
        when(users.findByCin("ZZ999999")).thenReturn(Optional.empty());
        service.requestCode("ZZ999999");
        service.requestCode("not a cin");
        service.requestCode(null);

        account.setStatutCompte(StatutCompte.INACTIF);
        service.requestCode(CIN);

        User admin = account(Role.SUPER_ADMIN, StatutCompte.ACTIF);
        when(users.findByCin("CD654321")).thenReturn(Optional.of(admin));
        service.requestCode("CD654321");

        verify(sender, never()).send(any(), anyString(), any());
        verify(challenges, never()).save(any());
    }

    @Test
    void failedDeliveryPropagatesSoTheTransactionKeepsNoCode() {
        doThrow(new IllegalStateException("smtp down")).when(sender).send(any(), anyString(), any());

        assertThatThrownBy(() -> service.requestCode(CIN)).hasMessageContaining("smtp down");
    }

    @Test
    void verifyWithoutPendingCodeOrWithBlankCodeOrOtherCinIsEmpty() {
        assertThat(service.verify(CIN, "123456")).isEmpty();
        service.requestCode(CIN);
        assertThat(service.verify(CIN, " ")).isEmpty();
        assertThat(service.verify("XX", sentCode.get())).isEmpty();
        assertThat(service.verify(CIN, sentCode.get())).contains(account);
    }

    private static User account(Role role, StatutCompte statut) {
        User user = new User();
        user.setId(role == Role.SUPER_ADMIN ? 2L : 1L);
        user.setNom("Benali");
        user.setPrenom("Karim");
        user.setEmail("karim@example.ma");
        user.setCin(role == Role.SUPER_ADMIN ? "CD654321" : CIN);
        user.addRole(role);
        user.setStatutCompte(statut);
        return user;
    }

    /** Fixed clock that tests can move forward. */
    static final class MutableClock extends Clock {
        private Instant now;

        MutableClock(Instant start) {
            this.now = start;
        }

        void advance(Duration duration) {
            now = now.plus(duration);
        }

        @Override
        public ZoneOffset getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(java.time.ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    }
}
