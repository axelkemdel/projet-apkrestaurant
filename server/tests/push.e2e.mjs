/**
 * Notifications téléphone verrouillé, de bout en bout, contre de FAUX services Google :
 * le test démarre lui-même un faux serveur OAuth + Firebase (FCM HTTP v1) et un faux
 * service de notification du navigateur, sur http://localhost:4100.
 *
 * Configuration de l'API (server/.env), comme dans la CI :
 *   FIREBASE_SERVICE_ACCOUNT  compte de service de test (token_uri → http://localhost:4100/token)
 *   FCM_API_BASE=http://localhost:4100
 *   VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT
 *   WEBPUSH_ALLOWED_HOSTS=localhost:4100
 *
 *   npm run db:seed -w server && npm run dev -w server
 *   npm run test:push -w server
 *
 * Couvre : qui reçoit quoi (cuisine, salle, caisse, gérant), jamais l'auteur du geste,
 * langue de l'appareil, canal Android (son), jeton OAuth signé RS256, jetons invalides
 * supprimés, appareil partagé réattribué, désinscription, notifications des clients
 * chiffrées (RFC 8291) avec le bon texte, protection SSRF, nettoyage à la libération de la table.
 */
import { createDecipheriv, createECDH, createHmac, createPublicKey, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { PrismaClient } from "@prisma/client";
import jwt from "jsonwebtoken";
import "dotenv/config";
import { finishLogin } from "./lib/mfa.mjs";

const API = "http://localhost:4000/api";
const db = new PrismaClient();
let failures = 0;
const ok = (c, m) => {
  if (!c) failures++;
  console.log(c ? "✔" : "✘", m);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- Faux services Google / navigateur ---------------------------------------------
const account = JSON.parse(Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT ?? "", "base64").toString("utf8") || "{}");
const fcm = []; // messages FCM reçus
const pushes = []; // notifications navigateur reçues
let oauthOk = 0;
const fake = createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const body = Buffer.concat(chunks);
    if (req.url === "/token") {
      const assertion = new URLSearchParams(body.toString()).get("assertion") ?? "";
      try {
        const claims = jwt.verify(assertion, createPublicKey(account.private_key), { algorithms: ["RS256"] });
        if (claims.iss === account.client_email && claims.scope === "https://www.googleapis.com/auth/firebase.messaging") oauthOk++;
      } catch {}
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ access_token: "jeton-oauth-de-test", expires_in: 3600 }));
    }
    const m = /^\/v1\/projects\/([^/]+)\/messages:send$/.exec(req.url);
    if (m) {
      const { message } = JSON.parse(body.toString());
      fcm.push({ project: m[1], auth: req.headers.authorization, token: message.token, title: message.notification.title, body: message.notification.body, channel: message.android.notification.channel_id, visibility: message.android.notification.visibility, priority: message.android.priority });
      if (message.token.startsWith("dead")) {
        res.writeHead(404, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: { code: 404, status: "NOT_FOUND", details: [{ errorCode: "UNREGISTERED" }] } }));
      }
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ name: "projects/x/messages/1" }));
    }
    const p = /^\/push\/(\w+)$/.exec(req.url);
    if (p) {
      pushes.push({ id: p[1], headers: req.headers, body });
      res.writeHead(p[1] === "gone" ? 410 : 201);
      return res.end();
    }
    res.writeHead(404);
    res.end();
  });
});
await new Promise((r) => fake.listen(4100, r));

/** Attend qu'une condition sur les messages reçus soit vraie (envois en arrière-plan). */
async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await sleep(100);
  }
  return fn();
}
const since = (list, n) => list.slice(n);

// --- Comptes, appareils ------------------------------------------------------------
async function login(username, pin, lang = "fr") {
  const headers = { "content-type": "application/json", "accept-language": lang };
  const r = await fetch(`${API}/auth/login`, { method: "POST", headers, body: JSON.stringify({ username, pin }) });
  const done = await finishLogin({ r, body: await r.json().catch(() => ({})) }, username, pin);
  if (done.r.status !== 200) throw new Error(`login ${username} → ${done.r.status}`);
  return done.cookie;
}
async function call(cookie, path, body, method, lang = "fr") {
  const r = await fetch(`${API}${path}`, {
    method: method ?? (body !== undefined ? "POST" : "GET"),
    headers: { "content-type": "application/json", "accept-language": lang, ...(cookie && { cookie }) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { s: r.status, j: json };
}
const tok = (name) => `${name}-jeton-fcm-de-test:APA91b${"x".repeat(40)}`;

const W = await login("awa", "1111");
const I = await login("issa", "2222");
const K = await login("cuisine", "3333");
const C = await login("caisse", "4444");
const A = await login("admin", "0000");

ok((await call(W, "/notifications/config")).j?.fcm === true, "serveur configuré pour Firebase");
ok((await call(null, "/notifications/devices", { token: tok("anonyme") })).s === 401, "inscription d'un appareil sans session refusée");
ok((await call(W, "/notifications/devices", { token: "court" })).s === 400, "jeton d'appareil invalide refusé");
ok((await call(W, "/notifications/devices", { token: `${tok("x")}<script>` })).s === 400, "jeton d'appareil avec caractères interdits refusé");
for (const [cookie, name, lang] of [[W, "awa", "fr"], [I, "issa", "fr"], [K, "cuisine", "fr"], [C, "caisse", "en"], [A, "admin", "fr"]]) {
  ok((await call(cookie, "/notifications/devices", { token: tok(name), platform: "android" }, "POST", lang)).s === 204, `appareil de ${name} inscrit`);
}
await call(K, "/notifications/devices", { token: tok("dead-cuisine") });

// --- Nouveau bon : cuisine seulement, jamais l'auteur --------------------------------
const portalAdmin = await call(A, "/admin/tables");
const tables = portalAdmin.j?.tables ?? portalAdmin.j ?? [];
const [t1, t2] = tables;
const menu = await call(W, "/menu");
const simple = (menu.j ?? []).flatMap((c) => c.items ?? []).find((i) => i.isAvailable && !i.options?.cooking && !i.options?.extras);
let mark = fcm.length;
const o1 = await call(W, "/orders", { tableId: t1.id, items: [{ menuItemId: simple.id, quantity: 2 }] });
ok(o1.s === 201, "bon créé par Awa");
await until(() => since(fcm, mark).some((m) => m.token === tok("cuisine")) && since(fcm, mark).some((m) => m.token === tok("dead-cuisine")));
let got = since(fcm, mark);
const kitchenMsg = got.find((m) => m.token === tok("cuisine"));
ok(kitchenMsg?.title === `Nouveau bon #${o1.j.number}` && kitchenMsg.body === `Table ${t1.number} · 2 article(s)` && kitchenMsg.channel === "appresto_new_order_v1", "cuisine : « Nouveau bon », canal sonore des nouveaux bons");
ok(kitchenMsg?.visibility === "PUBLIC" && kitchenMsg.priority === "high", "visible écran verrouillé, priorité haute");
ok(kitchenMsg?.auth === "Bearer jeton-oauth-de-test" && kitchenMsg.project === account.project_id && oauthOk >= 1, "jeton OAuth obtenu par JWT RS256 signé avec le compte de service");
ok(!got.some((m) => [tok("awa"), tok("issa"), tok("caisse"), tok("admin")].includes(m.token)), "ni l'auteur ni la salle / caisse / gérant pour un bon du personnel");
await sleep(300);
ok((await db.pushDevice.count({ where: { token: tok("dead-cuisine") } })) === 0, "jeton déclaré invalide par Firebase supprimé");

// --- Étapes : prêt → serveur du bon ; servi → caisse (anglais) ------------------------
mark = fcm.length;
await call(K, `/orders/${o1.j.id}/status`, { status: "PREPARING" }, "PATCH");
await call(K, `/orders/${o1.j.id}/status`, { status: "READY" }, "PATCH");
await until(() => since(fcm, mark).some((m) => m.token === tok("awa")));
got = since(fcm, mark);
const ready = got.find((m) => m.token === tok("awa"));
ok(ready?.title === `Bon #${o1.j.number} prêt` && ready.body === `Table ${t1.number} : à servir` && ready.channel === "appresto_ready_v1", "salle : « Bon prêt » au serveur du bon, canal sonore « prêt »");
ok(!got.some((m) => m.token === tok("cuisine") || m.token === tok("issa")), "ni la cuisine (auteur) ni un autre serveur");
mark = fcm.length;
await call(W, `/orders/${o1.j.id}/status`, { status: "SERVED" }, "PATCH");
await until(() => since(fcm, mark).some((m) => m.token === tok("caisse")));
const served = since(fcm, mark).find((m) => m.token === tok("caisse"));
ok(served?.title === `Table ${t1.number} served` && served.body === `Order #${o1.j.number}: bill to prepare` && served.channel === "appresto_info_v1", "caisse : « table servie » dans la langue de son appareil (anglais)");
ok(!since(fcm, mark).some((m) => m.token === tok("awa")), "Awa (auteur) non notifiée");

// --- Annulation : cuisine, serveur, caisse, gérant (sauf l'auteur) --------------------
const o2 = await call(W, "/orders", { tableId: t1.id, items: [{ menuItemId: simple.id, quantity: 1 }] });
await sleep(400);
mark = fcm.length;
await call(K, `/orders/${o2.j.id}/status`, { status: "CANCELLED" }, "PATCH");
await until(() => ["awa", "caisse", "admin"].every((n) => since(fcm, mark).some((m) => m.token === tok(n))));
got = since(fcm, mark);
ok(["awa", "caisse", "admin"].every((n) => got.some((m) => m.token === tok(n) && m.channel === "appresto_cancelled_v1")), "annulation : serveur du bon, caisse, gérant (canal « annulé »)");
ok(!got.some((m) => m.token === tok("cuisine") || m.token === tok("issa")), "ni la cuisine (auteur) ni les autres serveurs");

// --- Appareil partagé, déconnexion ---------------------------------------------------
await call(I, "/notifications/devices", { token: tok("awa") });
ok((await db.pushDevice.findUnique({ where: { token: tok("awa") }, include: { user: true } }))?.user.username === "issa", "appareil partagé : rattaché au dernier compte connecté");
await call(W, "/notifications/devices", { token: tok("awa") });
ok((await call(W, "/notifications/devices", { token: tok("awa") }, "DELETE")).s === 204, "déconnexion : appareil désinscrit");
ok((await db.pushDevice.count({ where: { token: tok("awa") } })) === 0, "plus aucune alerte pour ce compte sur cet appareil");

// --- Clients (page QR) : Web Push chiffré ---------------------------------------------
const table2 = await db.table.findUnique({ where: { id: t2.id } });
const keyRes = await call(null, "/public/push/key");
ok(keyRes.s === 200 && /^[A-Za-z0-9_-]{80,}$/.test(keyRes.j?.publicKey ?? ""), "clé publique VAPID publiée");
const ecdh = createECDH("prime256v1");
ecdh.generateKeys();
const authSecret = randomBytes(16);
const b64u = (b) => Buffer.from(b).toString("base64url");
const sub = (id) => ({ endpoint: `http://localhost:4100/push/${id}`, keys: { p256dh: b64u(ecdh.getPublicKey()), auth: b64u(authSecret) }, lang: "fr" });
for (const evil of ["http://169.254.169.254/latest/meta-data", "https://evil.example.com/push/1", "https://fcm.googleapis.com.evil.com/x", "file:///etc/passwd"]) {
  const r = await call(null, `/public/table/${table2.qrToken}/push`, { ...sub("x"), endpoint: evil });
  ok(r.s === 400, `adresse d'envoi ${evil} refusée (SSRF) → ${r.s}`);
}
ok((await call(null, `/public/table/${"0".repeat(8)}-0000-4000-8000-${"0".repeat(12)}/push`, sub("x"))).s === 404, "jeton de table inconnu refusé");
ok((await call(null, `/public/table/${table2.qrToken}/push`, sub("client1"))).s === 204, "téléphone du client inscrit pour sa table");
ok((await call(null, `/public/table/${table2.qrToken}/push`, sub("gone"))).s === 204, "second téléphone (abonnement qui sera résilié)");

const o3 = await call(I, "/orders", { tableId: t2.id, items: [{ menuItemId: simple.id, quantity: 1 }] });
let pmark = pushes.length;
await call(K, `/orders/${o3.j.id}/status`, { status: "PREPARING", prepMinutes: 12 }, "PATCH");
await until(() => since(pushes, pmark).some((p) => p.id === "client1"));
await call(K, `/orders/${o3.j.id}/status`, { status: "READY" }, "PATCH");
await until(() => since(pushes, pmark).filter((p) => p.id === "client1").length >= 2);
const received = since(pushes, pmark).filter((p) => p.id === "client1");
ok(received.length === 2, "client : « en préparation » puis « prêt »");
const h = received[1]?.headers ?? {};
ok(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/.test(h.authorization ?? "") && h["content-encoding"] === "aes128gcm" && h.urgency === "high" && h.ttl === "600", "envoi signé VAPID, chiffré aes128gcm, urgence haute, 10 min");

/** Déchiffrement RFC 8291 avec la clé privée du « téléphone » : prouve le chiffrement de bout en bout. */
function decrypt(body) {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const ciphertext = body.subarray(21 + idlen);
  const secret = ecdh.computeSecret(asPublic);
  const hmac = (key, data) => createHmac("sha256", key).update(data).digest();
  const ikm = hmac(hmac(authSecret, secret), Buffer.concat([Buffer.from("WebPush: info\0"), ecdh.getPublicKey(), asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01", "binary")).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01", "binary")).subarray(0, 12);
  const d = createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
  const plain = Buffer.concat([d.update(ciphertext.subarray(0, ciphertext.length - 16)), d.final()]);
  return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString("utf8"));
}
let payload = null;
try {
  payload = decrypt(received[1].body);
} catch (e) {
  console.log("  déchiffrement :", e.message);
}
ok(payload?.title?.endsWith(`Table ${t2.number}`) && payload.body === `Bon #${o3.j.number} prêt : il arrive à votre table` && payload.kind === "ready", "contenu déchiffré : « Bon prêt : il arrive à votre table »");
ok(payload?.url === `/qr/${table2.qrToken}`, "toucher la notification rouvre la page de la table");
let preparing = null;
try {
  preparing = decrypt(received[0].body);
} catch {}
ok(preparing?.body === `Bon #${o3.j.number} : la cuisine s'en occupe, prêt dans 12 min environ`, "« en préparation » avec la durée annoncée par la cuisine");
ok(!received[0].body.includes(Buffer.from("prêt")) && !received[1].body.includes(Buffer.from("Bon #")), "aucun texte en clair dans l'envoi");
await sleep(300);
ok((await db.webPushSubscription.count({ where: { endpoint: "http://localhost:4100/push/gone" } })) === 0, "abonnement résilié par le navigateur (410) supprimé");

// --- Appels du client : salle (+ caisse pour l'addition) -------------------------------
mark = fcm.length;
await call(null, `/public/table/${table2.qrToken}/call-server`, {});
await until(() => since(fcm, mark).some((m) => m.token === tok("issa")));
got = since(fcm, mark);
ok(got.some((m) => m.token === tok("issa") && m.title === `Table ${t2.number} appelle` && m.channel === "appresto_alert_v1"), "appel du client : serveurs, canal « appel »");
ok(!got.some((m) => m.token === tok("caisse") || m.token === tok("cuisine")), "appel : ni la caisse ni la cuisine");
mark = fcm.length;
await call(null, `/public/table/${table2.qrToken}/request-bill`, {});
await until(() => since(fcm, mark).some((m) => m.token === tok("caisse")));
ok(since(fcm, mark).some((m) => m.token === tok("caisse") && m.title === `Table ${t2.number}: bill requested`), "demande d'addition : caisse (en anglais) et serveurs");

// --- Table libérée : plus de notifications pour les clients partis ---------------------
// (bon annulé avant préparation : seule annulation permise ; la table redevient libre)
const t3 = tables[2];
const table3 = await db.table.findUnique({ where: { id: t3.id } });
await call(null, `/public/table/${table3.qrToken}/push`, sub("partis"));
const o4 = await call(W, "/orders", { tableId: t3.id, items: [{ menuItemId: simple.id, quantity: 1 }] });
ok((await db.webPushSubscription.count({ where: { tableId: t3.id } })) === 1, "client inscrit sur une autre table");
const cancelled = await call(K, `/orders/${o4.j.id}/status`, { status: "CANCELLED" }, "PATCH");
await sleep(800);
ok(cancelled.s === 200 && (await db.table.findUnique({ where: { id: t3.id } })).status === "FREE", "dernier bon annulé : table libérée");
ok((await db.webPushSubscription.count({ where: { tableId: t3.id } })) === 0, "table libérée : téléphones des clients désinscrits");

await db.$disconnect();
fake.close();
console.log(failures ? `\n✘ ${failures} échec(s)` : "\n✔ Notifications téléphone verrouillé : tous les contrôles passent");
process.exitCode = failures ? 1 : 0;
