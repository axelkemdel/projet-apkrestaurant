/**
 * Durée de préparation et compte à rebours (base de démo fraîche, API démarrée) :
 *
 *   npm run test:prep -w server
 *
 * Couvre : durée annoncée au lancement (1 à 180 min), fin prévue, ajustement (« +5 min »),
 * refus hors préparation et pour un serveur, temps restant envoyé au client (insensible à
 * l'horloge du téléphone), retour « prêt » → « en préparation » sans minuteur.
 */
import "dotenv/config";
import { finishLogin } from "./lib/mfa.mjs";

const API = "http://localhost:4000/api";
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
async function call(cookie, path, body, method) {
  const r = await fetch(`${API}${path}`, {
    method: method ?? (body !== undefined ? "POST" : "GET"),
    headers: { "content-type": "application/json", ...(cookie && { cookie }) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { s: r.status, j: await r.json().catch(() => null) };
}

const W = await login("awa", "1111");
const K = await login("cuisine", "3333");
const A = await login("admin", "0000");
const { tables } = (await call(A, "/admin/tables")).j;
const table = tables[0];
const simple = (await call(W, "/menu")).j.flatMap((c) => c.items).find((i) => i.isAvailable && !i.options?.cooking && !i.options?.extras);
const newOrder = async () => (await call(W, "/orders", { tableId: table.id, items: [{ menuItemId: simple.id, quantity: 1 }] })).j;
const status = (id, body) => call(K, `/orders/${id}/status`, body, "PATCH");
const portal = async () => (await call(null, `/public/table/${table.qrToken}`)).j.orders;

// --- Lancement avec durée ---------------------------------------------------------
const o1 = await newOrder();
for (const bad of [0, 181, 2.5, "15", -5]) {
  ok((await status(o1.id, { status: "PREPARING", prepMinutes: bad })).s === 400, `durée ${JSON.stringify(bad)} refusée`);
}
const t0 = Date.now();
const started = await status(o1.id, { status: "PREPARING", prepMinutes: 15 });
const eta = new Date(started.j?.estimatedReadyAt ?? 0).getTime();
ok(started.s === 200 && started.j.prepMinutes === 15 && Math.abs(eta - (t0 + 15 * 60_000)) < 5000, "lancé avec 15 min : fin prévue dans 15 min");

const pub = (await portal()).find((o) => o.id === o1.id);
ok(pub?.prepMinutes === 15 && pub.readyInSeconds > 890 && pub.readyInSeconds <= 900, `client : temps restant envoyé (${pub?.readyInSeconds} s), indépendant de l'horloge du téléphone`);
ok(!("estimatedReadyAt" in (pub ?? {})), "client : seule la durée restante est exposée");

// --- Ajustement -----------------------------------------------------------------
const more = await call(K, `/orders/${o1.id}/eta`, { minutes: 20 }, "PATCH");
ok(more.s === 200 && Math.abs(new Date(more.j.estimatedReadyAt).getTime() - (Date.now() + 20 * 60_000)) < 5000, "minuteur ajusté : prêt dans 20 min");
ok(more.j.prepMinutes === 15, "durée annoncée initialement conservée (statistiques)");
ok((await call(W, `/orders/${o1.id}/eta`, { minutes: 5 }, "PATCH")).s === 403, "un serveur ne peut pas modifier le minuteur");
ok((await call(K, `/orders/${o1.id}/eta`, { minutes: 0 }, "PATCH")).s === 400, "ajustement à 0 min refusé");
ok((await call(K, `/orders/${o1.id}/eta`, { minutes: 5, hack: true }, "PATCH")).s === 400, "champ inconnu refusé");

// --- Prêt, retour en préparation, refus hors préparation ------------------------------
ok((await status(o1.id, { status: "READY", prepMinutes: 10 })).s === 400, "durée refusée hors lancement en préparation");
const ready = await status(o1.id, { status: "READY" });
ok(ready.s === 200 && ready.j.estimatedReadyAt, "prêt : fin prévue conservée (comparaison annoncé / réel)");
ok((await portal()).find((o) => o.id === o1.id)?.readyInSeconds === null, "client : plus de compte à rebours une fois prêt");
ok((await call(K, `/orders/${o1.id}/eta`, { minutes: 5 }, "PATCH")).s === 409, "minuteur non modifiable sur un bon prêt");
const back = await status(o1.id, { status: "PREPARING" });
ok(back.s === 200 && back.j.estimatedReadyAt === null && back.j.prepMinutes === null, "renvoyé en préparation sans durée : pas de minuteur");

// --- Sans minuteur ----------------------------------------------------------------
const o2 = await newOrder();
const plain = await status(o2.id, { status: "PREPARING" });
ok(plain.s === 200 && plain.j.estimatedReadyAt === null, "lancé sans minuteur");
const added = await call(K, `/orders/${o2.id}/eta`, { minutes: 12 }, "PATCH");
ok(added.s === 200 && added.j.estimatedReadyAt, "minuteur ajouté en cours de préparation");

console.log(failures ? `\n✘ ${failures} échec(s)` : "\n✔ Durée de préparation : tous les contrôles passent");
process.exitCode = failures ? 1 : 0;
