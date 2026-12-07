import type { TokenClaims } from "../types/auth";

export interface DecodedToken {
  claims: TokenClaims;
  roles: string[];
}

const LOCAL_DEV_MOCK_TOKEN =
  "eyJhbGciOiJub25lIiwidHlwIjoiSldU.eyJyb2xlcyI6WyJDSEVSQ0hFVVIiLCJDT01JVEVfUkVDSEVSQ0hFIl0sImVtYWlsIjoibmFkaWEuZWxtYW5zb3VyaUBleGFtcGxlLnRlc3QiLCJuYW1lIjoiRHIuIE5hZGlhIEVsIE1hbnNvdXJpIiwib3JnYW5pemF0aW9uIjoiQ0hVIElibiBTaW5hIOKAkyBSYWJhdCJ9.dev-mock-signature";

export function getToken(): string | null {
  const token = window.sessionStorage.getItem("token") || window.localStorage.getItem("token");
  if (token) return token;
  if (import.meta.env.DEV) {
    return LOCAL_DEV_MOCK_TOKEN;
  }

  return window.localStorage.getItem("token");
}

export function clearToken(): void {
  window.sessionStorage.removeItem("token");
  window.localStorage.removeItem("token");
}

export function decodeToken(token: string): DecodedToken {
  const segments = token.split(".");
  if (segments.length !== 3 || !segments[1]) {
    throw new Error("Invalid JWT structure.");
  }

  const encodedPayload = segments[1].replace(/-/g, "+").replace(/_/g, "/");
  const paddedPayload = encodedPayload.padEnd(
    encodedPayload.length + ((4 - (encodedPayload.length % 4)) % 4),
    "=",
  );

  let payload: unknown;
  try {
    const binaryPayload = window.atob(paddedPayload);
    const payloadBytes = Uint8Array.from(binaryPayload, (character) =>
      character.charCodeAt(0),
    );
    payload = JSON.parse(new TextDecoder().decode(payloadBytes));
  } catch {
    throw new Error("Invalid JWT payload.");
  }

  if (!isTokenClaims(payload)) {
    throw new Error("Invalid JWT claims.");
  }

  const roleClaim = payload.roles;
  if (roleClaim === undefined) {
    return { claims: payload, roles: [] };
  }
  if (typeof roleClaim === "string") {
    return { claims: payload, roles: [roleClaim] };
  }
  if (Array.isArray(roleClaim) && roleClaim.every((role) => typeof role === "string")) {
    return { claims: payload, roles: roleClaim };
  }

  throw new Error("Invalid roles claim.");
}

function isTokenClaims(value: unknown): value is TokenClaims {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
