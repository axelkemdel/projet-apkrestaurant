import { api, ApiError } from "./api";

/**
 * Notifications du navigateur pour les clients (page QR) : le téléphone du client reçoit
 * « votre bon est prêt » même verrouillé. Inscription uniquement sur un geste du client
 * (bouton), jamais de demande d'autorisation au chargement de la page.
 */

const SW_URL = "/sw.js";
const SCOPE = "/qr/";

export const webPushSupported = () =>
  typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window && window.isSecureContext;

/** iPhone : notifications seulement depuis la page ajoutée à l'écran d'accueil. */
export const needsHomeScreenOnIos = () =>
  /iPad|iPhone|iPod/.test(navigator.userAgent) && !(window.matchMedia?.("(display-mode: standalone)").matches ?? false);

/** Clé publique du serveur, ou null si le serveur n'envoie pas de notifications. */
export async function fetchPushKey(): Promise<string | null> {
  try {
    return (await api<{ publicKey: string }>("/public/push/key")).publicKey;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    return null;
  }
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!webPushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration(SCOPE);
  return (await reg?.pushManager.getSubscription()) ?? null;
}

export type SubscribeResult = "subscribed" | "denied" | "error";

/** Sur un geste du client : autorisation, inscription du téléphone pour SA table. */
export async function subscribeTable(token: string, publicKey: string, lang: "fr" | "en"): Promise<SubscribeResult> {
  try {
    const permission = await Notification.requestPermission();
    if (permission !== "granted") return "denied";
    const reg = await navigator.serviceWorker.register(SW_URL, { scope: SCOPE });
    await navigator.serviceWorker.ready;
    const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }));
    const json = sub.toJSON();
    await api(`/public/table/${token}/push`, {
      method: "POST",
      body: JSON.stringify({ endpoint: json.endpoint, keys: { p256dh: json.keys?.p256dh, auth: json.keys?.auth }, lang }),
    });
    return "subscribed";
  } catch (e) {
    console.warn("Notifications du navigateur indisponibles", e);
    return "error";
  }
}

export async function unsubscribeTable(token: string) {
  const sub = await currentSubscription();
  if (!sub) return;
  await api(`/public/table/${token}/push`, { method: "DELETE", body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => {});
  await sub.unsubscribe().catch(() => {});
}
