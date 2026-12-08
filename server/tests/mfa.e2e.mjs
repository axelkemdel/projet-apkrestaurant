/**
 * Double authentification (TOTP) des gérants, de bout en bout, sur une base de démo
 * fraîche et une API redémarrée (compteurs anti force brute en mémoire) :
 *
 *   npm run db:seed -w server && npm run dev -w server
 *   npm run test:mfa -w server
 *
 * Couvre : PIN correct sans session tant que le code manque, activation obligatoire
 * (QR / secret, premier code, codes de secours), secrets chiffrés en base, anti-rejeu
 * d'un code, appareil de confiance 12 h (par compte, invalidé par un changement de PIN),
 * codes de secours à usage unique, réinitialisation par un autre gérant (pas soi-même),
 * limitation des essais, journal d'audit, aucune fuite du secret par l'API.
 */
import { PrismaClient } from "@prisma/client";
import "dotenv/config";
import { cookiesOf, currentStep, freshCode, rememberSecret, totp } from "./lib/mfa.mjs";

const API = "http://localhost:4000/api";
const db = new PrismaClient();

let failures = 0;
const ok = (c, m) => {
  if (!c) failures++;
  console.log(c ? "✔" : "✘", m);
};
const pick = (cookie, name) => cookie.split("; ").find((c) => c.startsWith(`${name}=`)) ?? "";
const join = (...parts) => parts.filter(Boolean).join("; ");

async function req(path, { cookie, body, method, headers = {} } = {}) {
  const r = await fetch(`${API}${path}`, {
    method: method ?? (body !== undefined ? "POST" : "GET"),
    headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await r.json().catch(() => ({}));
  return { s: r.status, body: json, cookie: cookiesOf(r), raw: r.headers.getSetCookie() };
}
const login = (username, pin, cookie, headers) => req("/auth/login", { body: { username, pin }, cookie, headers });

// --- Activation obligatoire ------------------------------------------------------
const first = await login("admin", "0000");
ok(first.s === 200 && first.body.mfa === "enroll" && !first.body.user, "gérant sans double authentification : activation demandée, pas de session");
ok(!pick(first.cookie, "restoapp_at") && !pick(first.cookie, "restoapp_rt"), "aucun cookie de session avant le second facteur");
const mfaCookieRaw = first.raw.find((c) => c.startsWith("restoapp_mfa=")) ?? "";
ok(/HttpOnly/i.test(mfaCookieRaw) && /Path=\/api\/auth/i.test(mfaCookieRaw) && /SameSite=Strict/i.test(mfaCookieRaw), "cookie de défi HttpOnly, limité à /api/auth");
const challenge = first.cookie;
ok((await req("/auth/me", { cookie: challenge })).body.user === null, "cookie de défi : aucune session (/auth/me)");
ok((await req("/admin/users", { cookie: challenge })).s === 401, "cookie de défi : API gérant refusée");
ok((await req("/auth/mfa/verify", { cookie: challenge, body: { code: "123456" } })).s === 401, "défi d'activation refusé sur la vérification");
ok((await req("/auth/mfa/enroll/start", { cookie: "restoapp_mfa=forged.token.value", body: {} })).s === 401, "défi falsifié refusé");

const start = await req("/auth/mfa/enroll/start", { cookie: challenge, body: {} });
ok(start.s === 200 && /^[A-Z2-7]{32}$/.test(start.body.secret ?? ""), "secret TOTP de 160 bits (base32)");
ok(/^otpauth:\/\/totp\/Appresto(:|%3A)admin\?/.test(start.body.otpauthUrl ?? "") && start.body.otpauthUrl.includes("issuer=Appresto"), "URI otpauth pour le QR code");
const secret = start.body.secret;
const pending = await db.user.findUnique({ where: { username: "admin" } });
ok(pending.totpPendingSecret && !pending.totpPendingSecret.includes(secret) && !pending.totpEnabledAt, "secret en attente chiffré en base, pas encore actif");

const wrongEnroll = await req("/auth/mfa/enroll/confirm", { cookie: challenge, body: { code: totp(secret, currentStep() - 5) } });
ok(wrongEnroll.s === 401 && wrongEnroll.body.code === "mfa.invalidCode", "code erroné à l'activation refusé");
rememberSecret("admin", secret, undefined);
const enrollCode = await freshCode("admin");
const confirm = await req("/auth/mfa/enroll/confirm", { cookie: challenge, body: { code: enrollCode } });
ok(confirm.s === 200 && confirm.body.user?.role === "ADMIN", "activation confirmée : session ouverte");
const codes = confirm.body.recoveryCodes ?? [];
ok(codes.length === 8 && codes.every((c) => /^[2-9A-HJ-NP-Z]{5}-[2-9A-HJ-NP-Z]{5}$/.test(c)) && new Set(codes).size === 8, "8 codes de secours distincts");
ok(["restoapp_at", "restoapp_rt", "restoapp_td"].every((n) => pick(confirm.cookie, n)), "cookies de session + appareil de confiance posés");
const tdRaw = confirm.raw.find((c) => c.startsWith("restoapp_td=")) ?? "";
ok(/HttpOnly/i.test(tdRaw) && /Path=\/api\/auth/i.test(tdRaw) && /Max-Age=43200/i.test(tdRaw), "appareil de confiance : HttpOnly, /api/auth, 12 h");
const A = confirm.cookie;
const trusted = pick(confirm.cookie, "restoapp_td");
ok((await req("/admin/users", { cookie: A })).s === 200, "session de gérant utilisable après activation");

const enrolled = await db.user.findUnique({ where: { username: "admin" } });
ok(enrolled.totpEnabledAt && enrolled.totpSecret && !enrolled.totpSecret.includes(secret) && !enrolled.totpPendingSecret, "secret actif chiffré en base");
const storedCodes = await db.recoveryCode.findMany({ where: { userId: enrolled.id } });
ok(storedCodes.length === 8 && storedCodes.every((c) => !codes.some((p) => c.codeHash.includes(p.replace("-", "")))), "codes de secours stockés hachés");
ok((await req("/auth/mfa/enroll/confirm", { cookie: challenge, body: { code: totp(secret) } })).s === 409, "seconde activation refusée");

// --- Vérification, anti-rejeu, appareil de confiance ---------------------------
const second = await login("admin", "0000");
ok(second.body.mfa === "verify" && !pick(second.cookie, "restoapp_at"), "nouvel appareil : code demandé");
ok((await req("/auth/mfa/verify", { cookie: second.cookie, body: { code: enrollCode } })).s === 401, "code déjà utilisé refusé (anti-rejeu)");
const verified = await req("/auth/mfa/verify", { cookie: second.cookie, body: { code: await freshCode("admin") } });
ok(verified.s === 200 && verified.body.user?.username === "admin" && pick(verified.cookie, "restoapp_td"), "code valide : session ouverte, appareil mémorisé");

const viaTrusted = await login("admin", "0000", trusted);
ok(viaTrusted.s === 200 && viaTrusted.body.user?.role === "ADMIN" && pick(viaTrusted.cookie, "restoapp_at"), "appareil de confiance : PIN seul suffit");
ok((await login("admin", "9999", trusted)).s === 401, "appareil de confiance : le PIN reste exigé");
ok((await login("admin", "0000", "restoapp_td=ckabcdefghijklmnopqrstuv.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")).body.mfa === "verify", "cookie d'appareil falsifié ignoré");

const awa = await login("awa", "1111");
ok(awa.s === 200 && awa.body.user?.role === "SERVEUR" && !awa.body.mfa, "serveur : pas de double authentification");

// --- Codes de secours ----------------------------------------------------------
const third = await login("admin", "0000");
const recovery = await req("/auth/mfa/verify", { cookie: third.cookie, body: { code: codes[0].toLowerCase() } });
ok(recovery.s === 200 && recovery.body.recoveryCodesLeft === 7, "code de secours accepté (insensible à la casse), 7 restants");
const fourth = await login("admin", "0000");
ok((await req("/auth/mfa/verify", { cookie: fourth.cookie, body: { code: codes[0] } })).s === 401, "code de secours à usage unique");

// --- Second gérant : appareil de confiance par compte, réinitialisations ---------
const created = await req("/admin/users", { cookie: A, body: { name: "Gérant 2", username: "gerant2", role: "ADMIN", pin: "482916" } });
ok(created.s === 201 && !("totpSecret" in created.body.user), "second gérant créé (aucun secret renvoyé)");
const g2first = await login("gerant2", "482916", trusted);
ok(g2first.body.mfa === "enroll", "appareil de confiance d'un autre compte sans effet : activation demandée");
const g2start = await req("/auth/mfa/enroll/start", { cookie: g2first.cookie, body: {} });
rememberSecret("gerant2", g2start.body.secret, undefined);
const g2 = await req("/auth/mfa/enroll/confirm", { cookie: g2first.cookie, body: { code: await freshCode("gerant2") } });
ok(g2.s === 200, "second gérant : activation");
const g2trusted = pick(g2.cookie, "restoapp_td");

const users = await req("/admin/users", { cookie: A });
const g2row = users.body.find?.((u) => u.username === "gerant2");
ok(g2row?.totpEnabledAt && !JSON.stringify(users.body).includes("totpSecret") && !JSON.stringify(users.body).includes(g2start.body.secret), "liste du personnel : état affiché, secret jamais renvoyé");

// Changement de PIN par un autre gérant → appareil de confiance invalidé
const pinReset = await req(`/admin/users/${g2row.id}/pin`, { cookie: A, body: { pin: "739104" }, method: "PUT" });
ok(pinReset.s === 200, "PIN du second gérant réinitialisé");
ok((await login("gerant2", "739104", g2trusted)).body.mfa === "verify", "PIN réinitialisé : appareil de confiance invalidé, code redemandé");

ok((await req(`/admin/users/${enrolled.id}/mfa/reset`, { cookie: A, body: {} })).s === 409, "réinitialiser sa propre double authentification : refusé");
const awaRow = users.body.find?.((u) => u.username === "awa");
ok((await req(`/admin/users/${awaRow.id}/mfa/reset`, { cookie: A, body: {} })).s === 409, "réinitialisation sans objet pour un serveur");
ok((await req(`/admin/users/${g2row.id}/mfa/reset`, { cookie: awa.cookie, body: {} })).s === 403, "serveur : réinitialisation interdite");

const g2session = (await req("/auth/mfa/verify", { cookie: (await login("gerant2", "739104")).cookie, body: { code: await freshCode("gerant2") } })).cookie;
ok((await req("/admin/users", { cookie: g2session })).s === 200, "second gérant connecté");
const reset = await req(`/admin/users/${g2row.id}/mfa/reset`, { cookie: A, body: {} });
ok(reset.s === 200 && reset.body.totpEnabledAt === null, "double authentification du second gérant réinitialisée");
ok((await req("/admin/users", { cookie: g2session })).s === 401, "ses sessions sont fermées");
ok((await login("gerant2", "739104")).body.mfa === "enroll", "nouvelle activation demandée à sa prochaine connexion");

// --- Journal d'audit -----------------------------------------------------------
const logs = await req("/admin/audit-logs?limit=100", { cookie: A });
const actions = new Set((logs.body.items ?? []).map((l) => l.action));
ok(["MFA_ENROLLED", "MFA_FAILED", "MFA_RECOVERY_USED", "MFA_RESET"].every((a) => actions.has(a)), "journal : activation, échecs, code de secours, réinitialisation");
const logText = JSON.stringify(logs.body);
ok(!logText.includes(secret) && !codes.some((c) => logText.includes(c)), "journal : ni secret ni code de secours");
const success = (logs.body.items ?? []).filter((l) => l.action === "LOGIN_SUCCESS" && l.details.username === "admin").map((l) => l.details.mfa);
ok(["enrolled", "totp", "recovery", "trusted_device"].every((m) => success.includes(m)), "connexions du gérant tracées avec la méthode (activation, code, secours, appareil)");

// --- Limitation des essais (en dernier : bloque le compte 5 minutes) -------------
// Appareil distinct (IP simulée) : on mesure le seuil par compte, pas celui par appareil
const device = { "x-forwarded-for": "10.77.0.1" };
const limited = await login("gerant2", "739104", undefined, device);
const g2s2 = await req("/auth/mfa/enroll/start", { cookie: limited.cookie, body: {}, headers: device });
let statuses = [];
for (let i = 0; i < 6; i++) {
  statuses.push((await req("/auth/mfa/enroll/confirm", { cookie: limited.cookie, body: { code: totp(g2s2.body.secret, currentStep() - 10 - i) }, headers: device })).s);
}
ok(statuses.slice(0, 5).every((s) => s === 401) && statuses[5] === 429, `5 codes erronés puis blocage (${statuses.join(", ")})`);

await db.$disconnect();
console.log(failures ? `\n✘ ${failures} échec(s)` : "\n✔ Double authentification : tous les contrôles passent");
process.exitCode = failures ? 1 : 0;
