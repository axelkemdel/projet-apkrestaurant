/**
 * Outils de test de la double authentification des gérants : calcul des codes TOTP
 * (comme Google Authenticator) et fin de connexion automatique pour les tests existants,
 * qui se connectent en « admin » sans s'intéresser au second facteur.
 */
import { createHmac } from "node:crypto";

const API = "http://localhost:4000/api";
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Decode(text) {
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of text.replace(/[\s=]/g, "").toUpperCase()) {
    value = (value << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export const currentStep = () => Math.floor(Date.now() / 30_000);

export function totp(secret, step = currentStep()) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", base32Decode(secret)).update(counter).digest();
  const o = h[h.length - 1] & 0x0f;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const cookiesOf = (r) =>
  r.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .filter((c) => !/=$/.test(c)) // cookies effacés (valeur vide)
    .join("; ");

/** Secret et dernier pas de temps utilisé, par identifiant (le serveur refuse un pas déjà consommé). */
const accounts = new Map();

/**
 * Code valide et jamais utilisé : pas courant, ou le suivant (tolérance ±1 du serveur)
 * si le courant a déjà servi ; sinon on attend le pas suivant.
 */
export async function freshCode(username) {
  const acc = accounts.get(username);
  for (;;) {
    const cur = currentStep();
    const step = [cur, cur + 1].find((s) => acc.lastStep === undefined || s > acc.lastStep);
    if (step !== undefined) {
      acc.lastStep = step;
      return totp(acc.secret, step);
    }
    await sleep(1000);
  }
}

export function rememberSecret(username, secret, lastStep) {
  accounts.set(username, { secret, lastStep });
}
export const secretOf = (username) => accounts.get(username)?.secret;

async function post(path, cookie, body, headers) {
  const r = await fetch(`${API}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie, ...headers },
    body: JSON.stringify(body ?? {}),
  });
  return { r, body: await r.json().catch(() => ({})) };
}

/**
 * Termine une connexion de gérant si le serveur demande le second facteur.
 * `login` : résultat du POST /auth/login ({ r, body }). Renvoie { r, body, cookie, raw }
 * de la réponse qui ouvre la session (identique à `login` sans double authentification).
 */
export async function finishLogin(login, username, pin, headers = {}) {
  const user = String(username).trim().toLowerCase();
  let { r, body } = login;
  if (r.status === 200 && body.mfa) {
    // Compte déjà activé par un autre test sans re-seed : secret inconnu ici, on réinitialise
    if (body.mfa === "verify" && !accounts.has(user)) {
      const { PrismaClient } = await import("@prisma/client");
      const db = new PrismaClient();
      const u = await db.user.findUnique({ where: { username: user } });
      await db.user.update({ where: { id: u.id }, data: { totpSecret: null, totpPendingSecret: null, totpEnabledAt: null, totpLastStep: null } });
      await db.recoveryCode.deleteMany({ where: { userId: u.id } });
      await db.trustedDevice.deleteMany({ where: { userId: u.id } });
      await db.$disconnect();
      const again = await fetch(`${API}/auth/login`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ username: user, pin }) });
      return finishLogin({ r: again, body: await again.json() }, user, pin, headers);
    }
    const challenge = cookiesOf(r);
    if (body.mfa === "enroll") {
      const start = await post("/auth/mfa/enroll/start", challenge, {}, headers);
      rememberSecret(user, start.body.secret, undefined);
      ({ r, body } = await post("/auth/mfa/enroll/confirm", challenge, { code: await freshCode(user) }, headers));
    } else {
      ({ r, body } = await post("/auth/mfa/verify", challenge, { code: await freshCode(user) }, headers));
    }
  }
  return { r, body, cookie: cookiesOf(r), raw: r.headers.getSetCookie() };
}
