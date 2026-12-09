import jwt from "jsonwebtoken";

/**
 * Firebase Cloud Messaging (API HTTP v1) : notifications des applications Android du
 * personnel, reçues même téléphone verrouillé ou application fermée.
 *
 * Configuration : FIREBASE_SERVICE_ACCOUNT = contenu JSON du compte de service Firebase
 * (« Paramètres du projet → Comptes de service → Générer une nouvelle clé privée »), brut
 * ou encodé en base64. Sans cette variable, l'envoi est désactivé (rien d'autre ne change).
 *
 * Authentification : jeton OAuth 2.0 obtenu en signant un JWT (RS256) avec la clé du compte
 * de service ; gardé en mémoire jusqu'à 5 min avant son expiration (1 h).
 */

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
  token_uri?: string;
}

function loadServiceAccount(): ServiceAccount | null {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT?.trim();
  if (!raw) return null;
  try {
    const json = raw.startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
    const account = JSON.parse(json) as ServiceAccount;
    if (!account.project_id || !account.client_email || !account.private_key) throw new Error("champs manquants");
    return account;
  } catch (e) {
    console.error(`⚠ FIREBASE_SERVICE_ACCOUNT illisible (${e instanceof Error ? e.message : e}) : notifications Android désactivées.`);
    return null;
  }
}

const account = loadServiceAccount();
// Adresse de l'API remplaçable pour les tests de bout en bout (faux serveur FCM)
const API_BASE = (process.env.FCM_API_BASE ?? "https://fcm.googleapis.com").replace(/\/$/, "");
const TIMEOUT_MS = 8000;

export const fcmEnabled = () => account !== null;
if (account) console.log(`Notifications Android (Firebase) : projet ${account.project_id}`);

let cached: { token: string; expiresAt: number } | null = null;

async function accessToken(): Promise<string> {
  if (cached && cached.expiresAt > Date.now() + 5 * 60_000) return cached.token;
  const tokenUri = account!.token_uri ?? "https://oauth2.googleapis.com/token";
  const now = Math.floor(Date.now() / 1000);
  const assertion = jwt.sign(
    { iss: account!.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging", aud: tokenUri, iat: now, exp: now + 3600 },
    account!.private_key,
    { algorithm: "RS256" },
  );
  const res = await fetch(tokenUri, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`OAuth Firebase : HTTP ${res.status}`);
  const body = (await res.json()) as { access_token: string; expires_in: number };
  cached = { token: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 };
  return cached.token;
}

export interface FcmMessage {
  title: string;
  body: string;
  /** Canal Android (son, importance) créé par l'application : voir client/src/lib/push.ts */
  channelId: string;
  /** Regroupe les notifications d'un même bon : la nouvelle remplace l'ancienne */
  tag?: string;
  /** Données pour l'application au toucher (écran à ouvrir) */
  data?: Record<string, string>;
}

export type FcmResult = "sent" | "invalid-token" | "error";

/** Envoie une notification à un appareil. Ne lève jamais d'erreur : renvoie le résultat. */
export async function sendFcm(token: string, msg: FcmMessage): Promise<FcmResult> {
  if (!account) return "error";
  try {
    const res = await fetch(`${API_BASE}/v1/projects/${encodeURIComponent(account.project_id)}/messages:send`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${await accessToken()}` },
      body: JSON.stringify({
        message: {
          token,
          notification: { title: msg.title, body: msg.body },
          data: msg.data ?? {},
          android: {
            // Priorité haute : remise immédiate, même en mode économie d'énergie (Doze)
            priority: "high",
            // Une alerte de service périmée n'a plus de sens : abandonnée après 10 min
            ttl: "600s",
            notification: {
              channel_id: msg.channelId,
              tag: msg.tag,
              // Contenu visible sur l'écran verrouillé (texte de service, sans donnée sensible)
              visibility: "PUBLIC",
              default_vibrate_timings: true,
            },
          },
        },
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) return "sent";
    const text = await res.text();
    // Application désinstallée, jeton expiré ou d'un autre projet : à supprimer
    if (res.status === 404 || /UNREGISTERED|registration-token-not-registered|INVALID_ARGUMENT.*token/i.test(text)) return "invalid-token";
    if (res.status === 401) cached = null;
    console.error(`FCM : HTTP ${res.status} ${text.slice(0, 200)}`);
    return "error";
  } catch (e) {
    console.error("FCM :", e instanceof Error ? e.message : e);
    return "error";
  }
}
