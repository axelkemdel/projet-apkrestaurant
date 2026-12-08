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

// Déduplication des lectures (GET) : plusieurs écouteurs "connect" se déclenchent souvent
// ensemble après une micro-coupure Wi-Fi (chaque vue recharge sa carte / ses bons / son
// aperçu de caisse) et finissent par demander exactement la même route au même instant.
// On ne couvre que les GET : une mutation (commande, paiement, rupture de stock…) part
// toujours, jamais servie depuis un cache, jamais fusionnée avec une autre.
const DEDUP_WINDOW_MS = 1500;
const inFlight = new Map<string, Promise<unknown>>();
const recent = new Map<string, { at: number; data: unknown }>();

/**
 * Appel API même origine : le cookie de session HttpOnly est joint automatiquement
 * par le navigateur (credentials « same-origin »), aucun jeton n'est manipulé ici.
 */
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase();
  const isGet = method === "GET";
  // La langue fait partie des en-têtes envoyés : une réponse ne peut être réutilisée
  // que pour un appel identique dans la même langue d'écran.
  const key = `${path}::${currentLang()}`;

  if (isGet) {
    const cached = recent.get(key);
    if (cached && Date.now() - cached.at < DEDUP_WINDOW_MS) return cached.data as T;
    const pending = inFlight.get(key);
    if (pending) return pending as Promise<T>;
  }

  const request = (async () => {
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
      if (res.status === 401 && !path.startsWith("/auth/")) useAuth.getState().expire();
      throw new ApiError(res.status, body.error ?? `Erreur ${res.status}`);
    }
    return body as T;
  })();

  if (isGet) {
    inFlight.set(key, request);
    request
      .then((data) => recent.set(key, { at: Date.now(), data }))
      .catch(() => recent.delete(key))
      .finally(() => inFlight.delete(key));
  }

  return request;
}
