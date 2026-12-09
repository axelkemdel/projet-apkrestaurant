import { createServer } from "node:http";
import express from "express";
import compression from "compression";
import { env } from "./lib/env.js";
import { prisma } from "./lib/prisma.js";
import { errorHandler } from "./lib/errors.js";
import { initRealtime } from "./realtime.js";
import { authRouter } from "./routes/auth.js";
import { menuRouter } from "./routes/menu.js";
import { tablesRouter } from "./routes/tables.js";
import { ordersRouter } from "./routes/orders.js";
import { checkoutRouter } from "./routes/checkout.js";
import { adminRouter } from "./routes/admin.js";
import { publicRouter } from "./routes/public.js";
import { notificationsRouter } from "./routes/notifications.js";
import { UPLOADS_DIR } from "./lib/uploads.js";
import { applySecurity } from "./lib/security.js";
import { langOf, translate } from "./lib/i18n.js";
import { serveClient } from "./lib/clientApp.js";
import { rejectNullBytes } from "./lib/security.js";

const app = express();
// helmet, CORS sans joker, cookies, limitation de débit, contrôle d'origine (anti-CSRF)
applySecurity(app);
// Compression des réponses (JSON de la carte/des stats/des bons, JS/CSS si jamais servis
// depuis l'API) : gain net sur le Wi-Fi du restaurant, partagé entre toutes les tablettes.
// Le filtre par défaut de `compression` exclut déjà les contenus déjà compressés
// (images JPEG/PNG/WebP servies sous /uploads), donc rien à exclure explicitement ici.
app.use(compression({ threshold: "1kb" }));
// Adresses anormalement longues (sondes automatiques, tentatives d'injection) : refusées
// avant tout routage. Aucune adresse légitime de l'application n'approche cette taille.
const MAX_URL_LENGTH = 2048;
app.use((req, res, next) => {
  if (req.originalUrl.length <= MAX_URL_LENGTH) return next();
  res.status(414).json({ code: "http.uriTooLong", error: translate(langOf(req), "http.uriTooLong") });
});
app.use(express.json({ limit: "100kb" }));
// Octet nul (\u0000) dans un texte : PostgreSQL le refuse (erreur 500 sinon) et il sert surtout
// à tromper les contrôles de chaînes. Refusé d'emblée dans le corps JSON et les paramètres.
app.use(rejectNullBytes);

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});
app.use("/api/auth", authRouter);
app.use("/api/menu", menuRouter);
app.use("/api/tables", tablesRouter);
app.use("/api/orders", ordersRouter);
app.use("/api/checkout", checkoutRouter);
app.use("/api/admin", adminRouter);
// Portail client (QR code) : sans compte, limité à la table du jeton
app.use("/api/public", publicRouter);
app.use("/api/notifications", notificationsRouter);

// Images des plats (noms aléatoires, contenu vérifié à l'upload). Le nom de fichier
// est un UUID généré à chaque upload (voir lib/uploads.ts) : une même URL ne change
// jamais de contenu, donc un cache long + immutable est sûr (pas de 7 jours à revalider :
// si l'image change, le plat obtient une nouvelle URL, l'ancienne reste simplement orpheline).
app.use(
  "/uploads",
  express.static(UPLOADS_DIR, {
    maxAge: "1y",
    immutable: true,
    index: false,
    setHeaders: (res) => res.setHeader("X-Content-Type-Options", "nosniff"),
  }),
);
// Interface compilée (production, application Android) : même origine que l'API
serveClient(app);
// Route inconnue (API, image absente, méthode non prévue) : 404 en JSON, sans page d'erreur Express
app.use((req, res) => {
  res.status(404).json({ code: "http.notFound", error: translate(langOf(req), "http.notFound") });
});
app.use(errorHandler);

const httpServer = createServer(app);
initRealtime(httpServer);

httpServer.listen(env.port, () => {
  console.log(`Appresto — API + Socket.io sur http://localhost:${env.port}`);
});

async function shutdown() {
  httpServer.close();
  await prisma.$disconnect();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
