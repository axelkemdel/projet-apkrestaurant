import webpush from "web-push";

/**
 * Notifications du navigateur (Web Push, norme W3C) pour les clients de la page QR :
 * « votre plat est prêt » même téléphone verrouillé (Chrome / Firefox Android ; iPhone
 * seulement si la page est ajoutée à l'écran d'accueil).
 *
 * Configuration : VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY (npm run push:keys -w server) et
 * VAPID_SUBJECT (mailto:contact@restaurant…). Sans clés, la fonction est désactivée.
 */

const publicKey = process.env.VAPID_PUBLIC_KEY?.trim() ?? "";
const privateKey = process.env.VAPID_PRIVATE_KEY?.trim() ?? "";
const subject = process.env.VAPID_SUBJECT?.trim() || "mailto:contact@appresto.local";

let enabled = false;
if (publicKey && privateKey) {
  try {
    webpush.setVapidDetails(subject, publicKey, privateKey);
    enabled = true;
  } catch (e) {
    console.error(`⚠ Clés VAPID invalides (${e instanceof Error ? e.message : e}) : notifications des clients désactivées.`);
  }
}

export const webPushEnabled = () => enabled;
export const vapidPublicKey = () => (enabled ? publicKey : null);

/**
 * Services de notification reconnus. L'adresse d'envoi est fournie par le téléphone du
 * client : sans cette liste, le serveur pourrait être amené à appeler n'importe quelle
 * adresse (y compris interne) — attaque SSRF. WEBPUSH_ALLOWED_HOSTS en ajoute (tests).
 */
const OFFICIAL_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/];
const extraHosts = (process.env.WEBPUSH_ALLOWED_HOSTS ?? "")
  .split(",")
  .map((h) => h.trim().toLowerCase())
  .filter(Boolean);

export function isAllowedEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  if (extraHosts.includes(`${host}:${url.port}`) || extraHosts.includes(host)) return url.protocol === "https:" || url.protocol === "http:";
  return url.protocol === "https:" && !url.username && !url.password && OFFICIAL_HOSTS.some((re) => re.test(host));
}

export interface WebPushPayload {
  title: string;
  body: string;
  tag?: string;
  url?: string;
  /** Étape (pour le motif de vibration côté service worker) */
  kind?: string;
}

export type WebPushResult = "sent" | "gone" | "error";

export async function sendWebPush(sub: { endpoint: string; p256dh: string; auth: string }, payload: WebPushPayload): Promise<WebPushResult> {
  if (!enabled || !isAllowedEndpoint(sub.endpoint)) return "error";
  try {
    // web-push chiffre (RFC 8291) et signe (VAPID) ; l'envoi est fait ici pour refuser toute
    // redirection (un service autorisé ne doit pas pouvoir renvoyer vers une adresse interne)
    const req = webpush.generateRequestDetails({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(payload), {
      TTL: 600,
      urgency: "high",
    });
    const headers = Object.fromEntries(
      Object.entries(req.headers)
        .filter(([name]) => name.toLowerCase() !== "content-length")
        .map(([name, value]) => [name, String(value)]),
    );
    const res = await fetch(req.endpoint, {
      method: req.method,
      headers,
      body: req.body ? new Uint8Array(req.body) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) return "sent";
    // Abonnement résilié ou expiré côté navigateur : à supprimer
    if (res.status === 404 || res.status === 410) return "gone";
    console.error(`Web Push : HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    return "error";
  } catch (e) {
    console.error(`Web Push : ${e instanceof Error ? e.message : e}`);
    return "error";
  }
}
