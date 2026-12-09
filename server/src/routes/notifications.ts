import { Router } from "express";
import { requireAuth } from "../middleware/requireRole.js";
import { langOf } from "../lib/i18n.js";
import { fcmEnabled } from "../lib/fcm.js";
import { registerDevice, unregisterDevice } from "../services/push.js";

/**
 * Inscription des téléphones / tablettes Android du personnel aux notifications reçues
 * écran verrouillé (Firebase). Tout rôle connecté ; un appareil appartient au compte
 * connecté dessus (déconnexion = désinscription).
 */
export const notificationsRouter = Router();

/** L'application n'active les notifications que si le serveur sait les envoyer. */
notificationsRouter.get("/config", ...requireAuth(), (_req, res) => {
  res.json({ fcm: fcmEnabled() });
});

notificationsRouter.post("/devices", ...requireAuth(), async (req, res) => {
  await registerDevice(req.user!.id, req.body, langOf(req));
  res.status(204).end();
});

notificationsRouter.delete("/devices", ...requireAuth(), async (req, res) => {
  await unregisterDevice(req.user!.id, req.body);
  res.status(204).end();
});
