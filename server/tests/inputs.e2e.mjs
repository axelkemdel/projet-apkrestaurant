/**
 * Entrées hostiles, de bout en bout (base de démo fraîche, API redémarrée) :
 *
 *   npm run db:seed -w server && npm run dev -w server
 *   npm run test:inputs -w server
 *
 * Couvre : adresses mal formées (encodage invalide, octet nul, traversée de répertoire,
 * adresse trop longue, route inconnue) → erreurs 4xx en JSON, jamais de 500 ni de fichier
 * servi ; tentatives d'injection SQL et d'opérateurs dans les identifiants, filtres,
 * dates et corps JSON → refusées par la validation ; texte « SQL » enregistré tel quel
 * (requêtes paramétrées) ; base intacte à la fin.
 */
import { request as httpRequest } from "node:http";
import { PrismaClient } from "@prisma/client";
import "dotenv/config";
import { finishLogin } from "./lib/mfa.mjs";

const BASE = "http://localhost:4000";
const API = `${BASE}/api`;
const db = new PrismaClient();

let failures = 0;
const ok = (c, m) => {
  if (!c) failures++;
  console.log(c ? "✔" : "✘", m);
};

async function login(username, pin) {
  const r = await fetch(`${API}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username, pin }) });
  const done = await finishLogin({ r, body: await r.json().catch(() => ({})) }, username, pin);
  if (done.r.status !== 200) throw new Error(`login ${username} → ${done.r.status}`);
  return done.cookie;
}
/**
 * Requête brute : `path` part EXACTEMENT tel quel (node:http). fetch normaliserait l'adresse
 * (« %2e%2e » → « .. » résolu) et ne testerait pas ce qu'un attaquant envoie réellement.
 */
function raw(path, { cookie, method = "GET", body } = {}) {
  const payload = body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: "localhost", port: 4000, path, method, headers: { "content-type": "application/json", ...(cookie && { cookie }), ...(payload && { "content-length": Buffer.byteLength(payload) }) } },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (text += c));
        res.on("end", () => {
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {}
          resolve({ s: res.statusCode, json, text, type: res.headers["content-type"] ?? "" });
        });
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}
const clientError = (r) => r.s >= 400 && r.s < 500;

const usersBefore = await db.user.count();
const ordersBefore = await db.order.count();
const K = await login("cuisine", "3333");
const A = await login("admin", "0000");

// --- Adresses mal formées --------------------------------------------------------
const badEncoding = await raw("/api/tables/%E0%A4%A/orders", { cookie: K });
ok(badEncoding.s === 400 && badEncoding.json?.code === "http.badUrl" && badEncoding.type.includes("json"), `encodage invalide → 400 « Adresse invalide » en JSON (${badEncoding.s})`);
const badEncodingAnon = await raw("/api/public/table/%C0%AF");
ok(clientError(badEncodingAnon) && badEncodingAnon.json?.code, `encodage invalide sans session → 4xx JSON (${badEncodingAnon.s})`);
const nul = await raw("/api/tables/abc%00def/orders", { cookie: K });
ok(nul.s === 400, `octet nul dans l'identifiant → 400 (${nul.s})`);
for (const p of ["/uploads/%2e%2e/%2e%2e/.env", "/uploads/..%2f..%2fpackage.json", "/uploads/%2e%2e%2f%2e%2e%2fsrc%2findex.ts", "/uploads/dishes/%00.png", "/uploads/%E0%A4%A"]) {
  const r = await raw(p);
  // 200 admis seulement pour la page d'accueil de l'interface (adresse inconnue), jamais un autre fichier
  const spaPage = r.s === 200 && r.type.includes("text/html") && r.text.includes('id="root"');
  ok((r.s !== 200 || spaPage) && r.s < 500 && !/DATABASE_URL|JWT_SECRET|"workspaces"|import express/.test(r.text), `${p} → ${r.s}${spaPage ? " (page de l'interface)" : ""}, aucun fichier hors des images`);
}
const unknownApi = await raw("/api/does-not-exist");
ok(unknownApi.s === 404 && unknownApi.json?.code === "http.notFound", "route d'API inconnue → 404 JSON");
const unknownPost = await raw("/api/nope/nope", { method: "POST", body: {} });
ok(unknownPost.s === 404 && unknownPost.json?.code === "http.notFound", "POST sur une route inconnue → 404 JSON");
const unknownFile = await raw("/uploads/dishes/inexistant.png");
ok(unknownFile.s === 404 && unknownFile.json?.code === "http.notFound", "image absente → 404 JSON (pas de page d'erreur Express)");
const tooLong = await raw(`/api/menu?x=${"a".repeat(3000)}`, { cookie: K });
ok(tooLong.s === 414 && tooLong.json?.code === "http.uriTooLong", `adresse de plus de 2 048 caractères → 414 (${tooLong.s})`);
const spa = await raw("/qr/%E0%A4%A");
ok(spa.s < 500, `page de l'interface avec encodage invalide → pas d'erreur serveur (${spa.s})`);

// --- Injections SQL et d'opérateurs : validation stricte ------------------------
for (const username of ["admin' OR '1'='1", "admin'--", "\"; DROP TABLE \"User\";--", "' UNION SELECT * FROM \"User\"--"]) {
  const r = await raw("/api/auth/login", { method: "POST", body: { username, pin: "0000" } });
  ok(r.s === 401 && r.json?.code === "auth.invalidCredentials", `connexion « ${username} » → refus générique (${r.s})`);
}
const nulLogin = await raw("/api/auth/login", { method: "POST", body: { username: "admin\u0000", pin: "0000" } });
ok(nulLogin.s === 400, `octet nul dans un corps JSON → 400 (${nulLogin.s})`);
const nulQuery = await raw("/api/admin/audit-logs?action=LOGIN%00", { cookie: A });
ok(nulQuery.s === 400, `octet nul dans un paramètre → 400 (${nulQuery.s})`);
const opLogin = await raw("/api/auth/login", { method: "POST", body: { username: { contains: "adm" }, pin: "0000" } });
ok(opLogin.s === 400, `objet-opérateur à la place de l'identifiant → 400 (${opLogin.s})`);
const opPin = await raw("/api/auth/login", { method: "POST", body: { username: "admin", pin: { not: "x" } } });
ok(opPin.s === 400, `objet-opérateur à la place du PIN → 400 (${opPin.s})`);

const injectedQueries = [
  ["/api/admin/audit-logs?action=LOGIN_SUCCESS'%20OR%201=1--", "action"],
  ["/api/admin/audit-logs?userId=1'%20OR%20'1'='1", "userId"],
  ["/api/admin/audit-logs?from=2026-01-01'%20OR%201=1--", "date (from)"],
  ["/api/admin/audit-logs?cursor=x%22%3B%20DROP%20TABLE%20%22AuditLog%22", "curseur"],
  ["/api/admin/audit-logs?action=LOGIN_SUCCESS&action=LOGOUT", "paramètre dupliqué"],
  ["/api/admin/audit-logs?action[contains]=LOGIN", "paramètre-objet"],
  ["/api/admin/stats/daily?date=2026-12-08';%20DROP%20TABLE%20%22Order%22;--", "date des statistiques"],
  ["/api/admin/stats/top-items?period=day'%20OR%201=1&limit=1;DELETE", "période / limite"],
];
for (const [path, label] of injectedQueries) {
  const r = await raw(path, { cookie: A });
  ok(r.s === 400, `filtre ${label} piégé → 400 (${r.s})`);
}
const idInjection = await raw(`/api/tables/${encodeURIComponent("1' OR '1'='1")}/orders`, { cookie: K });
ok(idInjection.s === 400 && idInjection.json?.code === "http.invalidId", "identifiant piégé dans l'URL → 400 « Identifiant invalide »");
const qrInjection = await raw(`/api/public/table/${encodeURIComponent("' OR 1=1 --")}`);
ok(qrInjection.s === 404 && qrInjection.json?.code === "portal.invalidQr", `jeton QR piégé → « QR code invalide » (${qrInjection.s})`);
const statusInjection = await raw("/api/orders/abc/status", { cookie: K, method: "PATCH", body: { status: { not: "PAID" } } });
ok(clientError(statusInjection), `statut-objet dans un corps JSON → refusé (${statusInjection.s})`);

// --- Requêtes paramétrées : un texte « SQL » est une simple donnée ---------------
const categories = await raw("/api/admin/menu", { cookie: A });
const categoryId = categories.json?.[0]?.id ?? categories.json?.categories?.[0]?.id;
const sqlName = `Robert'); DROP TABLE "MenuItem";-- 🍗`;
const form = new FormData();
form.set("nameFr", sqlName);
form.set("nameEn", sqlName);
form.set("price", "1000");
if (categoryId) form.set("categoryId", categoryId);
const created = await fetch(`${API}/admin/menu`, { method: "POST", headers: { cookie: A }, body: form }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
const stored = created.j?.id ? await db.menuItem.findUnique({ where: { id: created.j.id } }) : null;
ok(created.s === 201 && stored?.nameFr === sqlName, `nom de plat contenant du SQL enregistré à l'identique (${created.s})`);
if (created.j?.id) await raw(`/api/admin/menu/${created.j.id}`, { cookie: A, method: "DELETE" });
const nulForm = new FormData();
nulForm.set("nameFr", "Poulet\u0000braisé");
nulForm.set("nameEn", "Chicken");
nulForm.set("price", "1000");
if (categoryId) nulForm.set("categoryId", categoryId);
const nulCreated = await fetch(`${API}/admin/menu`, { method: "POST", headers: { cookie: A }, body: nulForm });
ok(nulCreated.status === 400, `octet nul dans un formulaire multipart → 400, pas d'erreur serveur (${nulCreated.status})`);

// --- Base intacte --------------------------------------------------------------
ok((await db.user.count()) === usersBefore && (await db.order.count()) === ordersBefore, "base intacte : comptes et commandes inchangés");
ok((await db.menuItem.count()) > 0 && (await db.auditLog.count()) > 0, "tables MenuItem et AuditLog toujours présentes");
const stillWorks = await raw("/api/menu", { cookie: K });
ok(stillWorks.s === 200, "l'API répond toujours normalement");
const logs = await raw("/api/admin/audit-logs?limit=100", { cookie: A });
ok(!JSON.stringify(logs.json ?? {}).includes("DROP TABLE \"User\""), "aucune requête piégée ne fuit dans un message d'erreur du journal");

await db.$disconnect();
console.log(failures ? `\n✘ ${failures} échec(s)` : "\n✔ Entrées hostiles : tous les contrôles passent");
process.exitCode = failures ? 1 : 0;
