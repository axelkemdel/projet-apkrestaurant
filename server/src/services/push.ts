import type { Role, Table } from "@prisma/client";
import { z } from "zod";
import { HttpError } from "../lib/errors.js";
import { translate, type Lang, type MessageKey, type MessageParams } from "../lib/i18n.js";
import { prisma } from "../lib/prisma.js";
import { restaurantInfo } from "../lib/restaurant.js";
import { fcmEnabled, sendFcm } from "../lib/fcm.js";
import { isAllowedEndpoint, sendWebPush, webPushEnabled } from "../lib/webpush.js";
import type { OrderWithRelations } from "./orders.js";

/**
 * Notifications reçues téléphone verrouillé :
 *  - personnel : application Android (Firebase Cloud Messaging) ;
 *  - clients : page QR (notifications du navigateur, Web Push).
 * Mêmes règles que les notifications dans l'application (client/src/lib/useOrderNotifications.ts),
 * sans jamais notifier l'auteur du geste. Tout est envoyé en arrière-plan : une panne de
 * Firebase ou d'un navigateur ne retarde ni ne bloque jamais le service.
 */

/** Canaux Android (son et importance), créés par l'application : client/src/lib/push.ts. */
export const CHANNELS = {
  newOrder: "appresto_new_order_v1",
  ready: "appresto_ready_v1",
  cancelled: "appresto_cancelled_v1",
  alert: "appresto_alert_v1",
  info: "appresto_info_v1",
} as const;

const SUBSCRIPTION_TTL_MS = 8 * 3_600_000;
const MAX_DEVICES_PER_USER = 10;
const MAX_SUBSCRIPTIONS_PER_TABLE = 30;

const langOfEnum = (l: "FR" | "EN"): Lang => (l === "EN" ? "en" : "fr");
const toEnum = (l: Lang): "FR" | "EN" => (l === "en" ? "EN" : "FR");

function where(order: Pick<OrderWithRelations, "table">, lang: Lang) {
  return order.table ? translate(lang, "push.whereTable", { number: order.table.number }) : translate(lang, "push.whereTakeaway");
}

// ---------------------------------------------------------------------------
// Personnel (Android, FCM)
// ---------------------------------------------------------------------------

interface Audience {
  roles?: Role[];
  userIds?: string[];
}

interface StaffMessage {
  title: [MessageKey, MessageParams?];
  body: [MessageKey, MessageParams?];
  channelId: string;
  tag: string;
  kind: string;
}

async function pushToStaff(audience: Audience, build: (lang: Lang) => StaffMessage, excludeUserId?: string | null) {
  if (!fcmEnabled()) return;
  const or = [
    ...(audience.roles?.length ? [{ role: { in: audience.roles } }] : []),
    ...(audience.userIds?.length ? [{ id: { in: audience.userIds } }] : []),
  ];
  if (or.length === 0) return;
  const devices = await prisma.pushDevice.findMany({
    where: { user: { isActive: true, OR: or }, ...(excludeUserId && { userId: { not: excludeUserId } }) },
    select: { id: true, token: true, lang: true },
  });
  await Promise.all(
    devices.map(async (d) => {
      const lang = langOfEnum(d.lang);
      const m = build(lang);
      const result = await sendFcm(d.token, {
        title: translate(lang, m.title[0], m.title[1]),
        body: translate(lang, m.body[0], m.body[1]),
        channelId: m.channelId,
        tag: m.tag,
        data: { kind: m.kind },
      });
      if (result === "invalid-token") await prisma.pushDevice.deleteMany({ where: { id: d.id } });
    }),
  );
}

/** Nouveau bon : cuisine ; commande passée par un client (QR) : aussi la salle. */
export async function pushNewOrder(order: OrderWithRelations) {
  const roles: Role[] = order.source === "CUSTOMER" ? ["CUISINE", "SERVEUR"] : ["CUISINE"];
  await pushToStaff(
    { roles },
    (lang) => ({
      title: [order.source === "CUSTOMER" ? "push.qrOrderTitle" : "push.newOrderTitle", { number: order.number }],
      body: ["push.newOrderBody", { where: where(order, lang), count: order.items.reduce((n, i) => n + i.quantity, 0) }],
      channelId: CHANNELS.newOrder,
      tag: `order-${order.id}`,
      kind: "new_order",
    }),
    order.serverId,
  );
}

/** Changement d'étape d'un bon, notifié à ceux qui doivent agir. */
export async function pushOrderStatus(order: OrderWithRelations, actorId: string | null) {
  // Serveur du bon, ou toute la salle pour une commande passée par un client
  const floor: Audience = order.serverId ? { userIds: [order.serverId] } : { roles: ["SERVEUR"] };
  const n = { number: order.number };
  const staff = (() => {
    switch (order.status) {
      case "READY":
        return order.table
          ? { audience: floor, title: "push.readyTitle", body: "push.readyBody", channelId: CHANNELS.ready }
          : {
              audience: { roles: ["CAISSE"] as Role[], userIds: order.serverId ? [order.serverId] : [] },
              title: "push.readyTitle",
              body: "push.takeawayReadyBody",
              channelId: CHANNELS.ready,
            };
      case "SERVED":
        return order.table ? { audience: { roles: ["CAISSE"] as Role[] }, title: "push.servedTitle", body: "push.servedBody", channelId: CHANNELS.info } : null;
      case "CANCELLED":
        return {
          audience: { roles: ["CUISINE", "CAISSE", "ADMIN", ...(order.serverId ? [] : (["SERVEUR"] as Role[]))] as Role[], userIds: order.serverId ? [order.serverId] : [] },
          title: "push.cancelledTitle",
          body: "push.cancelledBody",
          channelId: CHANNELS.cancelled,
        };
      default:
        return null;
    }
  })();
  await Promise.all([
    staff &&
      pushToStaff(
        staff.audience,
        (lang) => ({
          title: [staff.title as MessageKey, { ...n, where: where(order, lang) }],
          body: [staff.body as MessageKey, { ...n, where: where(order, lang) }],
          channelId: staff.channelId,
          tag: `order-${order.id}`,
          kind: `order_${order.status.toLowerCase()}`,
        }),
        actorId,
      ),
    pushOrderToCustomers(order),
  ]);
}

/** Client qui appelle un serveur ou demande l'addition. */
export async function pushAssistance(table: Pick<Table, "id" | "number">, kind: "CALL" | "BILL") {
  await pushToStaff({ roles: kind === "CALL" ? ["SERVEUR"] : ["SERVEUR", "CAISSE"] }, (lang) => ({
    title: [kind === "CALL" ? "push.callTitle" : "push.billTitle", { where: translate(lang, "push.whereTable", { number: table.number }) }],
    body: [kind === "CALL" ? "push.callBody" : "push.billBody"],
    channelId: CHANNELS.alert,
    tag: `table-${table.id}-${kind}`,
    kind: kind === "CALL" ? "call" : "bill",
  }));
}

// ---------------------------------------------------------------------------
// Inscription des appareils du personnel
// ---------------------------------------------------------------------------

const deviceSchema = z
  .object({
    // Jeton FCM : ~150-200 caractères [A-Za-z0-9_:-]
    token: z.string().trim().min(20).max(4096).regex(/^[A-Za-z0-9_:.-]+$/),
    platform: z.enum(["android"]).default("android"),
  })
  .strict();

/** Appareil rattaché au compte connecté (un appareil partagé passe au dernier connecté). */
export async function registerDevice(userId: string, input: unknown, lang: Lang) {
  const { token, platform } = deviceSchema.parse(input);
  await prisma.pushDevice.upsert({
    where: { token },
    create: { token, userId, platform, lang: toEnum(lang) },
    update: { userId, platform, lang: toEnum(lang), lastSeenAt: new Date() },
  });
  // Plafond par compte : les plus anciens appareils sont oubliés
  const extra = await prisma.pushDevice.findMany({ where: { userId }, orderBy: { lastSeenAt: "desc" }, skip: MAX_DEVICES_PER_USER, select: { id: true } });
  if (extra.length) await prisma.pushDevice.deleteMany({ where: { id: { in: extra.map((d) => d.id) } } });
}

/** Déconnexion : l'appareil ne reçoit plus les alertes de ce compte. */
export async function unregisterDevice(userId: string, input: unknown) {
  const { token } = deviceSchema.pick({ token: true }).parse(input);
  await prisma.pushDevice.deleteMany({ where: { token, userId } });
}

// ---------------------------------------------------------------------------
// Clients (page QR, Web Push)
// ---------------------------------------------------------------------------

const subscriptionSchema = z
  .object({
    endpoint: z.string().trim().url().max(1024),
    keys: z.object({ p256dh: z.string().trim().min(20).max(256).regex(/^[A-Za-z0-9_=-]+$/), auth: z.string().trim().min(8).max(64).regex(/^[A-Za-z0-9_=-]+$/) }).strict(),
    lang: z.enum(["fr", "en"]).default("fr"),
  })
  .strict();

/** Téléphone du client inscrit aux étapes des commandes de sa table (jusqu'à la libération de la table). */
export async function subscribeCustomer(tableId: string, input: unknown) {
  if (!webPushEnabled()) throw new HttpError(404, "push.disabled");
  const { endpoint, keys, lang } = subscriptionSchema.parse(input);
  if (!isAllowedEndpoint(endpoint)) throw new HttpError(400, "push.invalidEndpoint");
  const data = { tableId, p256dh: keys.p256dh, auth: keys.auth, lang: toEnum(lang), expiresAt: new Date(Date.now() + SUBSCRIPTION_TTL_MS) };
  await prisma.webPushSubscription.upsert({ where: { endpoint }, create: { endpoint, ...data }, update: data });
  const extra = await prisma.webPushSubscription.findMany({ where: { tableId }, orderBy: { createdAt: "desc" }, skip: MAX_SUBSCRIPTIONS_PER_TABLE, select: { id: true } });
  if (extra.length) await prisma.webPushSubscription.deleteMany({ where: { id: { in: extra.map((s) => s.id) } } });
}

export async function unsubscribeCustomer(tableId: string, input: unknown) {
  const { endpoint } = z.object({ endpoint: z.string().trim().max(1024) }).parse(input);
  await prisma.webPushSubscription.deleteMany({ where: { endpoint, tableId } });
}

/** Table libérée (payée, vidée) : les téléphones des clients partis ne reçoivent plus rien. */
export async function clearTableSubscriptions(tableId: string) {
  await prisma.webPushSubscription.deleteMany({ where: { OR: [{ tableId }, { expiresAt: { lte: new Date() } }] } });
}

const CUSTOMER_STEPS: Partial<Record<OrderWithRelations["status"], MessageKey>> = {
  PREPARING: "push.portalPreparing",
  READY: "push.portalReady",
  SERVED: "push.portalServed",
  CANCELLED: "push.portalCancelled",
};

async function pushOrderToCustomers(order: OrderWithRelations) {
  const key = CUSTOMER_STEPS[order.status];
  if (!key || !order.tableId || !order.table || !webPushEnabled()) return;
  const subs = await prisma.webPushSubscription.findMany({ where: { tableId: order.tableId, expiresAt: { gt: new Date() } } });
  if (subs.length === 0) return;
  // Page du client à rouvrir au toucher (contenu chiffré de bout en bout jusqu'au téléphone)
  const table = await prisma.table.findUnique({ where: { id: order.tableId }, select: { qrToken: true } });
  const url = table ? `/qr/${table.qrToken}` : undefined;
  await Promise.all(
    subs.map(async (s) => {
      const lang = langOfEnum(s.lang);
      const result = await sendWebPush(s, {
        title: translate(lang, "push.portalTitle", { restaurant: restaurantInfo.name, number: order.table!.number }),
        // En préparation avec une durée annoncée : « prêt dans ~15 min »
        body:
          order.status === "PREPARING" && order.prepMinutes
            ? translate(lang, "push.portalPreparingEta", { number: order.number, minutes: order.prepMinutes })
            : translate(lang, key, { number: order.number }),
        tag: `order-${order.id}`,
        kind: order.status.toLowerCase(),
        url,
      });
      if (result === "gone") await prisma.webPushSubscription.deleteMany({ where: { id: s.id } });
    }),
  );
}

/** Lance un envoi en arrière-plan : jamais d'attente ni d'erreur côté service. */
export function background(task: Promise<unknown>) {
  task.catch((e) => console.error("Notifications push :", e instanceof Error ? e.message : e));
}
