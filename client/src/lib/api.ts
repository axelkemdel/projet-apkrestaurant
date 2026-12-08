import { useAuth } from "../store/auth";
import { currentLang } from "../i18n";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

let refreshing: Promise<boolean> | null = null;

/**
 * Renouvelle le jeton d'accès (15 min) grâce au jeton de rafraîchissement (cookie
 * HttpOnly limité à /api/auth). Une seule requête à la fois, partagée par tous les appels.
 */
export function refreshSession(): Promise<boolean> {
  refreshing ??= fetch("/api/auth/refresh", { method: "POST", credentials: "same-origin", headers: { "accept-language": currentLang() } })
    .then((r) => r.ok)
    .catch(() => false)
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

// Déduplication des lectures (GET) : plusieurs écouteurs "connect" se déclenchent souvent
// ensemble après une micro-coupure Wi-Fi (chaque vue recharge sa carte / ses bons / son
// aperçu de caisse) et finissent par demander exactement la même route au même instant.
// Une lecture identique déjà en cours est partagée ; aucune réponse n'est gardée en cache
// une fois reçue, pour ne jamais afficher un solde ou un bon périmé après un événement
// temps réel (paiement, nouveau bon…). Les mutations partent toujours, jamais fusionnées.
const inFlight = new Map<string, Promise<unknown>>();

/** Envoi effectif, avec un rafraîchissement du jeton puis une seule nouvelle tentative sur 401. */
async function send<T>(path: string, init: RequestInit, retried = false): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    credentials: "same-origin",
    headers: {
      // FormData (upload d'image) : le navigateur fixe lui-même le boundary multipart
      ...(!(init.body instanceof FormData) && { "content-type": "application/json" }),
      // Messages d'erreur de l'API dans la langue de l'écran
      "accept-language": currentLang(),
      ...init.headers,
    },
  });
  const body = res.status === 204 ? {} : await res.json().catch(() => ({}));
  if (!res.ok) {
    // Jeton d'accès expiré : un rafraîchissement, puis la requête est rejouée une fois
    if (res.status === 401 && !path.startsWith("/auth/") && !path.startsWith("/public/")) {
      if (!retried && useAuth.getState().user && (await refreshSession())) return send<T>(path, init, true);
      useAuth.getState().expire();
    }
    throw new ApiError(res.status, body.error ?? `Erreur ${res.status}`);
  }
  return body as T;
}

/**
 * Appel API même origine : le cookie de session HttpOnly est joint automatiquement
 * par le navigateur (credentials « same-origin »), aucun jeton n'est manipulé ici.
 */
export function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase();
  if (method !== "GET") return send<T>(path, init);

  // Partagée seulement pour un appel identique, dans la même langue d'écran et pour
  // le même utilisateur connecté (jamais d'un compte à l'autre).
  const key = `${path}::${currentLang()}::${useAuth.getState().user?.id ?? "-"}`;
  const pending = inFlight.get(key);
  if (pending) return pending as Promise<T>;

  const request = send<T>(path, init).finally(() => inFlight.delete(key));
  inFlight.set(key, request);
  return request;
}
