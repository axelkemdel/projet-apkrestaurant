import { Capacitor } from "@capacitor/core";
import { PushNotifications, type Channel } from "@capacitor/push-notifications";
import { api } from "./api";

/**
 * Notifications reçues téléphone verrouillé, application Android du personnel (Firebase).
 *
 * - Ne s'active que dans l'application Android, et si le serveur est configuré pour Firebase
 *   (sinon : rien, l'application fonctionne comme avant).
 * - Un canal Android par type d'alerte, chacun avec son son (res/raw, mêmes motifs que dans
 *   l'application), vibration, et contenu visible sur l'écran verrouillé.
 * - Application ouverte : les notifications Firebase ne s'affichent pas, les alertes de
 *   l'application (temps réel) prennent le relais — jamais de doublon.
 */

const CHANNELS: Channel[] = [
  { id: "appresto_new_order_v1", name: "Nouveaux bons", description: "Nouveaux bons en cuisine, commandes des clients (QR)", importance: 5, sound: "appresto_new_order.wav", vibration: true, visibility: 1, lights: true },
  { id: "appresto_ready_v1", name: "Bons prêts", description: "Bons prêts à servir ou à remettre", importance: 5, sound: "appresto_ready.wav", vibration: true, visibility: 1, lights: true },
  { id: "appresto_alert_v1", name: "Appels des clients", description: "Appels de serveur et demandes d'addition", importance: 5, sound: "appresto_alert.wav", vibration: true, visibility: 1, lights: true },
  { id: "appresto_cancelled_v1", name: "Bons annulés", description: "Bons annulés", importance: 4, sound: "appresto_cancelled.wav", vibration: true, visibility: 1 },
  { id: "appresto_info_v1", name: "Suivi des tables", description: "Tables servies (addition à préparer)", importance: 3, sound: "appresto_info.wav", vibration: true, visibility: 1 },
];

const isNative = () => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("PushNotifications");

let token: string | null = null;
let listenersReady = false;
let openHandler: (() => void) | null = null;

/** Écran à ouvrir quand on touche une notification (défini par l'application, selon le rôle). */
export function onPushOpened(handler: () => void) {
  openHandler = handler;
}

function setupListeners() {
  if (listenersReady) return;
  listenersReady = true;
  void PushNotifications.addListener("registration", ({ value }) => {
    token = value;
    void api("/notifications/devices", { method: "POST", body: JSON.stringify({ token: value, platform: "android" }) }).catch(() => {});
  });
  void PushNotifications.addListener("registrationError", (e) => console.warn("Notifications : inscription impossible", e.error));
  void PushNotifications.addListener("pushNotificationActionPerformed", () => openHandler?.());
}

/**
 * Après connexion : demande l'autorisation (Android 13+), crée les canaux et inscrit
 * l'appareil pour le compte connecté. Sans effet hors application Android.
 */
export async function enableStaffPush() {
  if (!isNative()) return;
  try {
    const { fcm } = await api<{ fcm: boolean }>("/notifications/config");
    if (!fcm) return;
    let perm = await PushNotifications.checkPermissions();
    if (perm.receive === "prompt" || perm.receive === "prompt-with-rationale") perm = await PushNotifications.requestPermissions();
    if (perm.receive !== "granted") return;
    for (const channel of CHANNELS) await PushNotifications.createChannel(channel);
    setupListeners();
    await PushNotifications.register();
  } catch (e) {
    // Application compilée sans configuration Firebase, service Google absent… : on continue sans
    console.warn("Notifications téléphone verrouillé indisponibles", e);
  }
}

/** Déconnexion : l'appareil ne reçoit plus les alertes de ce compte. */
export async function disableStaffPush() {
  if (!isNative() || !token) return;
  const current = token;
  token = null;
  await api("/notifications/devices", { method: "DELETE", body: JSON.stringify({ token: current }) }).catch(() => {});
  await PushNotifications.removeAllDeliveredNotifications().catch(() => {});
}
