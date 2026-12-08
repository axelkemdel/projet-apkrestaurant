import { Router } from "express";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/prisma.js";
import { HttpError } from "../lib/errors.js";
import { authenticate, endSession, SESSION_COOKIE, startSession } from "../lib/auth.js";
import { audit } from "../lib/audit.js";
import { createLoginLimiters, normalizeLoginName, pinKey } from "../lib/security.js";

export const authRouter = Router();

// Plus de route publique listant les profils : l'écran de connexion demande désormais
// le nom directement (champ texte) plutôt que de proposer une tuile par compte actif.

const loginSchema = z.object({ name: z.string().trim().min(1).max(60), pin: z.string().regex(/^\d{4,6}$/) }).strict();

// Anti force brute (express-rate-limit) : 5 PIN erronés / 5 min par profil, 30 par appareil.
// Le verrouillage d'un profil est tracé dans le journal d'audit.
const limiters = createLoginLimiters((name, ip) => {
  const normalized = normalizeLoginName(name);
  if (!normalized) return;
  void prisma.user
    .findFirst({ where: { isActive: true, name: { equals: normalized, mode: "insensitive" } }, select: { id: true, name: true } })
    .then((u) => u && audit(prisma, { id: null, ip }, "LOGIN_LOCKED", { targetUserId: u.id, targetName: u.name }))
    .catch((e) => console.error("Audit LOGIN_LOCKED", e));
});

/** Lève le verrouillage d'un profil (après réinitialisation de son PIN par le gérant). */
export function clearLoginFailures(name: string) {
  void limiters.perProfile.resetKey(pinKey(name));
}

// Hash factice : ne correspond au PIN d'aucun utilisateur réel, mais sa comparaison bcrypt
// coûte le même temps qu'un vrai hash. Un nom inconnu passe quand même par cette comparaison
// (plutôt qu'un retour immédiat) pour qu'on ne puisse pas deviner, au temps de réponse, qu'un
// profil n'existe pas — c'est tout l'intérêt de retirer la liste publique des comptes.
const DUMMY_PIN_HASH = bcrypt.hashSync("0000000", 10);

authRouter.post("/login", limiters.perIp, limiters.perProfile, async (req, res) => {
  const { name, pin } = loginSchema.parse(req.body);
  const user = await prisma.user.findFirst({ where: { isActive: true, name: { equals: name, mode: "insensitive" } } });
  const pinOk = await bcrypt.compare(pin, user?.pinHash ?? DUMMY_PIN_HASH);
  if (!user || !user.isActive || !pinOk) {
    throw new HttpError(401, "auth.badPin");
  }
  startSession(res, user); // cookie HttpOnly, aucun jeton exposé au JavaScript
  res.json({ user: { id: user.id, name: user.name, role: user.role } });
});

/**
 * Session en cours (au chargement de l'application). Sans session valide, répond
 * { user: null } : ce n'est pas une erreur, l'écran de connexion s'affiche.
 */
authRouter.get("/me", async (req, res) => {
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token) return void res.json({ user: null });
  try {
    const { user } = await authenticate(token);
    res.json({ user });
  } catch (err) {
    if (!(err instanceof HttpError) || err.status !== 401) throw err;
    endSession(res);
    res.json({ user: null });
  }
});

authRouter.post("/logout", (_req, res) => {
  endSession(res);
  res.status(204).end();
});
