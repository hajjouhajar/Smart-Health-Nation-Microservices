import { useEffect, useRef, useState } from "react";
import { clearToken, decodeToken, getToken } from "./auth/token";
import { ROLE_TO_SPACE } from "./auth/roleSpaces";
import {
  getRecentActivities,
  MOCK_WORKSPACE_CONTENT,
} from "./data/mockWorkspace";
import type { AccessibleSpace } from "./types/auth";
import brandLogo from "./assets/smart-health-nation-logo.png";

const LAST_SPACE_KEY = "shn-last-space";
const THEME_KEY = "shn-theme";
type Theme = "light" | "dark";
type Popover = "account" | "notifications" | null;

type UserProfile = {
  name: string | null;
  email: string | null;
  salutation: string | null;
};

type PageState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "unauthorized"; profile: UserProfile }
  | { status: "ready"; spaces: AccessibleSpace[]; profile: UserProfile };

function getAccessibleSpaces(roles: string[]): AccessibleSpace[] {
  const spacesByPath = new Map<string, AccessibleSpace>();

  for (const role of roles) {
    const space = ROLE_TO_SPACE[role];
    if (space) {
      spacesByPath.set(space.path, space);
    }
  }

  return [...spacesByPath.values()];
}

function getInitialTheme(): Theme {
  const savedTheme = window.localStorage.getItem(THEME_KEY);
  if (savedTheme === "light" || savedTheme === "dark") {
    return savedTheme;
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

function getLastUsedSpace(): string | null {
  const storedPath = window.localStorage.getItem(LAST_SPACE_KEY);
  return Object.values(ROLE_TO_SPACE).some((space) => space.path === storedPath)
    ? storedPath
    : null;
}

function normalizeSalutation(value: string | null): string | null {
  if (!value) {
    return null;
  }

  const normalized = value.trim().toLowerCase().replace(/\./g, "");
  if (["dr", "doctor"].includes(normalized)) {
    return "Dr.";
  }
  if (["pr", "prof", "professeur"].includes(normalized)) {
    return "Pr.";
  }
  if (["m", "mr", "monsieur"].includes(normalized)) {
    return "M.";
  }
  if (["mme", "madame", "mrs", "ms"].includes(normalized)) {
    return "Mme";
  }
  return null;
}

function getGreeting(name: string | null, salutation: string | null): string {
  const nameSalutation =
    name?.match(/^(Dr\.?|Pr\.?|M\.?|Mr\.?|Monsieur|Mme\.?|Madame)\s+/i)?.[1] ??
    null;
  const greetingSalutation =
    normalizeSalutation(salutation) ?? normalizeSalutation(nameSalutation);
  const cleanName = name
    ?.replace(/^(Dr\.?|Pr\.?|M\.?|Mr\.?|Monsieur|Mme\.?|Madame)\s+/i, "")
    .trim();
  const nameParts = cleanName?.split(/\s+/).filter(Boolean) ?? [];
  const surname = nameParts.slice(-2).join(" ");
  return surname
    ? `Bonjour ${greetingSalutation ? `${greetingSalutation} ` : ""}${surname}, où travaillez-vous aujourd’hui ?`
    : "Bonjour, où travaillez-vous aujourd’hui ?";
}

function SpaceIcon({ path }: { path: string }) {
  return path === "/chercheur" ? (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M9 3h4m-2 0v5l5 5a4 4 0 0 1-3 7H7a3 3 0 0 1-2-5l5-5V8" />
      <path d="M8 16h8M15 5l3 3m-2-5 3 3" />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="9" cy="8" r="3" />
      <path d="M3 20v-1a6 6 0 0 1 12 0v1M16 5a3 3 0 0 1 0 6m2 3a5 5 0 0 1 3 5v1" />
    </svg>
  );
}

function destinationEspace(path: string) {
  return path === "/inspecteur-amo"
    ? new URL(path, import.meta.env.VITE_G1_PORTAL_URL ||
        (import.meta.env.DEV ? `${location.protocol}//${location.hostname}:5173` : location.origin))
    : new URL(path, location.origin);
}

function ouvrirInspecteur(destination: URL) {
  if (destination.origin === location.origin) {
    location.assign(destination.href);
    return;
  }
  const portail = window.open(destination.href, "_blank");
  if (!portail) return;
  const recevoir = (event: MessageEvent) => {
    if (event.source !== portail || event.origin !== destination.origin || event.data !== "amo:session-demandee") return;
    const jeton = getToken();
    if (jeton) portail.postMessage({ type: "amo:session", jeton }, destination.origin);
    window.removeEventListener("message", recevoir);
  };
  window.addEventListener("message", recevoir);
  window.setTimeout(() => window.removeEventListener("message", recevoir), 15000);
}

export default function App() {
  const [pageState, setPageState] = useState<PageState>({ status: "loading" });
  const [activePopover, setActivePopover] = useState<Popover>(null);
  const [accountMessage, setAccountMessage] = useState<string | null>(null);
  const [theme, setTheme] = useState<Theme>(getInitialTheme);
  const [lastUsedPath, setLastUsedPath] = useState<string | null>(
    getLastUsedSpace,
  );
  const [unreadNotifications, setUnreadNotifications] = useState(2);
  const headerControlsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      const token = getToken();
      if (!token) {
        setPageState({ status: "error" });
        return;
      }

      const { claims, roles } = decodeToken(token);
      const profile: UserProfile = {
        name: typeof claims.name === "string" ? claims.name : null,
        email: typeof claims.email === "string" ? claims.email : null,
        salutation:
          typeof claims.title === "string"
            ? claims.title
            : typeof claims.civility === "string"
              ? claims.civility
              : null,
      };
      const spaces = getAccessibleSpaces(roles);
      setPageState(
        spaces.length > 0
          ? { status: "ready", spaces, profile }
          : { status: "unauthorized", profile },
      );
    } catch {
      setPageState({ status: "error" });
    }
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    window.localStorage.setItem(THEME_KEY, theme);
  }, [theme]);

  useEffect(() => {
    if (!activePopover) {
      return;
    }

    function handlePointerDown(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !headerControlsRef.current?.contains(event.target)
      ) {
        setActivePopover(null);
        setAccountMessage(null);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setActivePopover(null);
        setAccountMessage(null);
      }
    }

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [activePopover]);

  useEffect(() => {
    if (pageState.status !== "ready") {
      return;
    }
    const accessibleSpaces = pageState.spaces;

    function handleShortcut(event: KeyboardEvent) {
      if (
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        (event.target instanceof HTMLElement &&
          (event.target.isContentEditable ||
            event.target.closest("input, textarea, select")))
      ) {
        return;
      }

      const targetPath =
        event.key === "1"
          ? "/chercheur"
          : event.key === "2"
            ? "/comite"
            : event.key === "3" ? "/inspecteur-amo" : null;
      const destination = accessibleSpaces.find(
        (space) => space.path === targetPath,
      );
      if (destination) {
        event.preventDefault();
        rememberSpace(destination.path);
        if (destination.path === "/inspecteur-amo") ouvrirInspecteur(destinationEspace(destination.path));
        else window.location.assign(destination.path);
      }
    }

    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, [pageState]);

  const profile =
    pageState.status === "ready" || pageState.status === "unauthorized"
      ? pageState.profile
      : null;
  const displayName =
    profile?.name ?? profile?.email ?? "Utilisateur connecté";
  const initials = profile?.name
    ? profile.name
        .replace(/^(dr\.?|pr\.?)\s+/i, "")
        .split(/\s+/)
        .slice(0, 2)
        .map((part) => part.charAt(0))
        .join("")
        .toUpperCase()
    : profile?.email?.charAt(0).toUpperCase() ?? "U";
  const recentActivities =
    pageState.status === "ready"
      ? getRecentActivities(pageState.spaces)
      : [];

  function rememberSpace(path: string) {
    window.localStorage.setItem(LAST_SPACE_KEY, path);
    setLastUsedPath(path);
  }

  function togglePopover(popover: Exclude<Popover, null>) {
    setAccountMessage(null);
    setActivePopover((current) => (current === popover ? null : popover));
  }

  function handleLogout() {
    clearToken();
    setActivePopover(null);
    setPageState({ status: "error" });
  }

  return (
    <main className="portal-page">
      <header className="topbar">
        <div className="topbar-content">
          <div className="header-brand">
            <img
              className="brand-logo"
              src={brandLogo}
              alt="Maroc Smart Health Nation"
            />
            <div className="brand-copy">
              <span>Plateforme hospitalière nationale · Maroc 2030</span>
            </div>
          </div>

          <div className="header-controls" ref={headerControlsRef}>
            <button
              className="icon-button"
              type="button"
              aria-label={`Passer au thème ${theme === "light" ? "sombre" : "clair"}`}
              title={`Thème ${theme === "light" ? "sombre" : "clair"}`}
              onClick={() =>
                setTheme((current) => (current === "light" ? "dark" : "light"))
              }
            >
              {theme === "light" ? (
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M20.2 15.1A8.3 8.3 0 0 1 8.9 3.8 8.5 8.5 0 1 0 20.2 15.1Z" />
                </svg>
              ) : (
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <circle cx="12" cy="12" r="4" />
                  <path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42" />
                </svg>
              )}
            </button>

            <div className="popover-anchor">
              <button
                className="icon-button notification-trigger"
                type="button"
                aria-label={`Notifications : ${unreadNotifications} non lues`}
                aria-expanded={activePopover === "notifications"}
                aria-controls="notifications-panel"
                onClick={() => togglePopover("notifications")}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12h4" />
                </svg>
                {unreadNotifications > 0 && (
                  <span className="notification-count" aria-hidden="true">
                    {unreadNotifications}
                  </span>
                )}
              </button>
              {activePopover === "notifications" && (
                <section
                  className="popover-panel notification-panel"
                  id="notifications-panel"
                  aria-label="Notifications"
                >
                  <div className="popover-heading">
                    <h2>Notifications</h2>
                    <span>{unreadNotifications} non lues</span>
                  </div>
                  <ul className="notification-list">
                    <li>
                      <strong>Un dossier attend votre évaluation</strong>
                      <span>Comité de recherche · Aujourd’hui</span>
                    </li>
                    <li>
                      <strong>Votre étude a été mise à jour</strong>
                      <span>Espace Chercheur · Hier</span>
                    </li>
                  </ul>
                  <button
                    className="popover-action"
                    type="button"
                    disabled={unreadNotifications === 0}
                    onClick={() => setUnreadNotifications(0)}
                  >
                    Tout marquer comme lu
                  </button>
                </section>
              )}
            </div>

            <div className="popover-anchor">
              <button
                className="profile-trigger"
                type="button"
                aria-label={`Menu du compte : ${displayName}`}
                aria-expanded={activePopover === "account"}
                aria-controls="account-panel"
                onClick={() => togglePopover("account")}
              >
                <span className="profile-avatar" aria-hidden="true">
                  {initials}
                </span>
                <span className="profile-copy">
                  <span className="profile-name">{displayName}</span>
                  {profile?.email && (
                    <span className="profile-caption">{profile.email}</span>
                  )}
                </span>
                <svg
                  className="profile-chevron"
                  viewBox="0 0 20 20"
                  aria-hidden="true"
                >
                  <path d="m5 7.5 5 5 5-5" />
                </svg>
              </button>
              {activePopover === "account" && (
                <div
                  className="popover-panel account-panel"
                  id="account-panel"
                  role="region"
                  aria-label="Menu du compte"
                >
                  <div className="account-summary">
                    <span className="profile-avatar" aria-hidden="true">
                      {initials}
                    </span>
                    <span>
                      <strong>{displayName}</strong>
                      {profile?.email && <small>{profile.email}</small>}
                    </span>
                  </div>
                  <div className="account-actions" aria-label="Options du compte">
                    <button
                      type="button"
                      onClick={() =>
                        setAccountMessage(
                          "Les informations du profil sont associées à votre compte.",
                        )
                      }
                    >
                      Profil
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setAccountMessage(
                          "Les coordonnées d’aide restent à configurer.",
                        )
                      }
                    >
                      Aide
                    </button>
                    {accountMessage && (
                      <p className="account-message" role="status">
                        {accountMessage}
                      </p>
                    )}
                    <button
                      className="logout-action"
                      type="button"
                      onClick={handleLogout}
                    >
                      Se déconnecter
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      <section className="welcome-banner" aria-labelledby="page-title">
        <div className="welcome-pattern" aria-hidden="true">
          <svg viewBox="0 0 840 720" preserveAspectRatio="xMidYMid slice">
            <defs>
              <pattern
                id="welcome-hexagons"
                width="84"
                height="72"
                patternUnits="userSpaceOnUse"
              >
                <path d="M21 2 38 11V29L21 38 4 29V11Z M63 38 80 47V65L63 74 46 65V47Z" />
              </pattern>
            </defs>
            <rect width="100%" height="100%" fill="url(#welcome-hexagons)" />
          </svg>
        </div>
        <h1 id="page-title">
          {getGreeting(profile?.name ?? null, profile?.salutation ?? null)}
        </h1>
        <p className="welcome-description">
          Sélectionnez l’espace auquel vous souhaitez accéder.
        </p>
      </section>

      <section className="spaces-section" aria-label="Espaces disponibles">
        {pageState.status === "loading" && (
          <p className="status-message" role="status">
            Chargement de vos accès…
          </p>
        )}

        {pageState.status === "error" && (
          <div className="notice notice-error" role="alert">
            <h2>Connexion requise</h2>
            <p>
              Votre connexion est absente ou invalide. Veuillez vous reconnecter
              pour continuer.
            </p>
          </div>
        )}

        {pageState.status === "unauthorized" && (
          <div className="notice notice-empty" role="status">
            <h2>Accès non autorisé</h2>
            <p>Aucun espace n’est associé à votre compte.</p>
          </div>
        )}

        {pageState.status === "ready" && (
          <>
            <div className="space-grid">
              {pageState.spaces.map((space) => {
                const content = MOCK_WORKSPACE_CONTENT[space.path] ?? {
                  description: "Consultez les FSE signalées et enregistrez vos décisions de contrôle.",
                  metrics: [],
                };
                const isLastUsed = lastUsedPath === space.path;
                const shortcut = space.path === "/chercheur" ? "1" : space.path === "/comite" ? "2" : "3";
                const destination = destinationEspace(space.path);

                return (
                  <a
                    className={`space-card space-card-${space.accent}`}
                    key={space.path}
                    href={destination.href}
                    aria-keyshortcuts={shortcut}
                    onClick={(event) => {
                      rememberSpace(space.path);
                      if (space.path === "/inspecteur-amo") {
                        event.preventDefault();
                        ouvrirInspecteur(destination);
                      }
                    }}
                  >
                    <div className="space-card-top">
                      <span className="space-icon">
                        <SpaceIcon path={space.path} />
                      </span>
                      {isLastUsed && (
                        <span className="last-used-badge">
                          Dernier utilisé
                        </span>
                      )}
                    </div>

                    <p className="space-category">
                      {space.category}
                      <span className="shortcut-key" aria-hidden="true">
                        {shortcut}
                      </span>
                    </p>
                    <h2 className="space-title">{space.title}</h2>
                    <p className="space-description">{content.description}</p>
                    <div
                      className="space-metrics"
                      aria-label={`Indicateurs pour ${space.title}`}
                    >
                      {content.metrics.map((metric) => (
                        <div className="space-metric" key={metric.label}>
                          <strong>
                            {new Intl.NumberFormat("fr-MA").format(
                              metric.value,
                            )}
                          </strong>
                          <span>{metric.label}</span>
                        </div>
                      ))}
                    </div>
                    <span className="space-action">
                      Accéder à l’espace
                      <span aria-hidden="true">→</span>
                    </span>
                    <span className="sr-only">
                      Raccourci clavier : touche {shortcut}
                    </span>
                  </a>
                );
              })}
            </div>

            <section
              className="recent-section"
              aria-labelledby="recent-heading"
            >
              <div className="section-heading">
                <span className="recent-heading-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none">
                    <path d="M4 5h16v15H4zM8 3v4m8-4v4M4 9h16" />
                    <path d="m8 14 2 2 5-5" />
                  </svg>
                </span>
                <div>
                  <span className="section-eyebrow">Activité récente</span>
                  <h2 id="recent-heading">Reprendre où vous en étiez</h2>
                  <p>Retrouvez vos derniers dossiers en un clic.</p>
                </div>
              </div>
              <ul className="recent-list">
                {recentActivities.map((activity) => {
                  const activitySpace =
                    ROLE_TO_SPACE[
                      activity.path === "/chercheur"
                        ? "CHERCHEUR"
                        : "COMITE_RECHERCHE"
                    ];

                  return (
                    <li key={`${activity.path}-${activity.title}`}>
                      <a
                        className={`recent-item recent-item-${activitySpace.accent}`}
                        href={activity.path}
                        onClick={() => rememberSpace(activity.path)}
                      >
                        <span className="recent-item-icon" aria-hidden="true">
                          <SpaceIcon path={activity.path} />
                        </span>
                        <span className="recent-copy">
                          <span className="recent-space-label">
                            {activitySpace.title}
                          </span>
                          <strong>{activity.title}</strong>
                        </span>
                        <time className="recent-time" dateTime={activity.date}>
                          <svg viewBox="0 0 16 16" aria-hidden="true">
                            <path d="M3 4h10v10H3zM5 2v4m6-4v4M3 7h10" />
                          </svg>
                          {new Intl.DateTimeFormat("fr-MA", {
                            day: "numeric",
                            month: "short",
                            year: "numeric",
                          }).format(new Date(activity.date))}
                        </time>
                      </a>
                    </li>
                  );
                })}
              </ul>
            </section>
          </>
        )}
      </section>
    </main>
  );
}
