import { useEffect } from "react";
import i18n from "../i18n";
import { useAuth } from "../store/auth";
import { getSocket } from "./socket";
import { isOwnAction, notify, signal } from "./notify";
import type { Order, OrderStatus } from "../types";

export type NotifyScreen = "kitchen" | "floor" | "cashier" | "admin";

/** Une étape vient-elle vraiment de changer ? Sert quand l'écran ne connaissait pas encore ce bon. */
const FRESH_MS = 20_000;
function justChanged(order: Order): boolean {
  const at: Partial<Record<OrderStatus, string | null | undefined>> = {
    PREPARING: order.startedAt,
    READY: order.readyAt,
    SERVED: order.servedAt,
    PAID: order.paidAt,
  };
  const stamp = at[order.status];
  // Annulation : pas d'horodatage dédié, on fait confiance à l'événement
  if (order.status === "CANCELLED") return true;
  return Boolean(stamp && Date.now() - new Date(stamp).getTime() < FRESH_MS);
}

const where = (o: Order) => (o.table ? i18n.t("common.table", { number: o.table.number }) : i18n.t("common.takeaway"));

/**
 * Son, vibration et message à chaque étape d'une commande, selon l'écran :
 *  - cuisine : bon annulé (les nouveaux bons sont déjà signalés par l'écran cuisine) ;
 *  - salle : bon prêt à servir, bon annulé (ses bons et ceux des clients QR) ;
 *  - caisse : à emporter prêt à remettre, table servie (addition à venir), bon annulé ;
 *  - gérant : nouveau bon et encaissement (son discret), bon annulé (message).
 * Les gestes faits depuis cet appareil ne déclenchent rien (voir markOwnAction).
 */
export function useOrderNotifications(screen: NotifyScreen) {
  const userId = useAuth((s) => s.user?.id);

  useEffect(() => {
    const socket = getSocket();
    const statuses = new Map<string, OrderStatus>();

    const onNew = (order: Order) => {
      statuses.set(order.id, order.status);
      if (screen === "admin") signal("newOrder");
    };

    const onUpdate = (order: Order) => {
      const previous = statuses.get(order.id);
      statuses.set(order.id, order.status);
      if (previous === order.status) return; // mise à jour sans changement d'étape (article ajouté, paiement…)
      if (previous === undefined && !justChanged(order)) return;
      if (isOwnAction(order.id)) return;

      const label = { where: where(order), number: order.number };
      const mine = !order.server || order.server.id === userId; // bons du serveur, ou passés par un client (QR)

      if (order.status === "CANCELLED") {
        if (screen === "floor" && !mine) return;
        return notify("cancelled", i18n.t("notify.cancelled", label), "error");
      }
      if (screen === "floor" && order.status === "READY" && mine) {
        return notify("ready", i18n.t("order.readyToServe", label), "success");
      }
      if (screen === "cashier") {
        if (order.status === "READY" && !order.table) return notify("ready", i18n.t("notify.takeawayReady", label), "success");
        if (order.status === "SERVED" && order.table) return notify("served", i18n.t("notify.servedToBill", label));
      }
    };

    const onPayment = () => {
      if (screen === "admin") signal("paid");
    };

    socket.on("new_order", onNew);
    socket.on("order_updated", onUpdate);
    socket.on("payment_recorded", onPayment);
    return () => {
      socket.off("new_order", onNew);
      socket.off("order_updated", onUpdate);
      socket.off("payment_recorded", onPayment);
    };
  }, [screen, userId]);
}
