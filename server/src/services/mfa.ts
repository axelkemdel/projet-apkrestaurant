import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Request, Response } from "express";
import jwt from "jsonwebtoken";
import type { Prisma, Role } from "@prisma/client";
import { z } from "zod";
import { env } from "../lib/env.js";
import { HttpError } from "../lib/errors.js";
import { prisma } from "../lib/prisma.js";
import { revokeUserSessions } from "../lib/auth.js";
import {
  RECOVERY_CODE_COUNT,
  decryptSecret,
  encryptSecret,
  generateRecoveryCode,
  generateSecret,
  hashRecoveryCode,
  looksLikeRecoveryCode,
  otpauthUri,
  verifyCode,
} from "../lib/totp.js";

/**
 * Double authentification (TOTP) des gérants.
 *
 * Connexion d'un gérant : identifiant + PIN corrects → si l'appareil n'est pas « de
 * confiance », aucune session n'est ouverte ; le serveur pose un cookie de défi (5 min)
 * et répond { mfa: "verify" } (code de l'application) ou { mfa: "enroll" } (première
 * connexion : activation obligatoire). La session n'est créée qu'après un code valide,
 * et l'appareil devient de confiance pour 12 h (le code n'y est plus demandé, le PIN si).
 */

export const MFA_COOKIE = "restoapp_mfa";
export const TRUSTED_DEVICE_COOKIE = "restoapp_td";
const COOKIE_PATH = "/api/auth";
const CHALLENGE_TTL_MS = 5 * 60_000;
export const TRUSTED_DEVICE_TTL_MS = 12 * 3_600_000;
const JWT_OPTIONS = { algorithm: "HS256" as const, issuer: "restoapp", audience: "restoapp-mfa" };

type Stage = "verify" | "enroll";
interface ChallengeClaims {
  sub: string;
  sv: number;
  stage: Stage;
  typ: "mfa";
}

/** Rôles soumis à la double authentification. */
export const requiresMfa = (role: Role) => role === "ADMIN";

export const codeSchema = z.object({ code: z.string().trim().min(6).max(16) }).strict();

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const baseCookie = () => ({ httpOnly: true, sameSite: env.cookieSameSite, secure: env.cookieSecure, path: COOKIE_PATH });

// ---------------------------------------------------------------------------
// Cookie de défi (entre le PIN et le code)
// ---------------------------------------------------------------------------

export function issueChallenge(res: Response, user: { id: string; sessionVersion: number }, stage: Stage) {
  const claims: Omit<ChallengeClaims, "sub"> = { sv: user.sessionVersion, stage, typ: "mfa" };
  const token = jwt.sign(claims, env.jwtSecret, { ...JWT_OPTIONS, subject: user.id, expiresIn: Math.floor(CHALLENGE_TTL_MS / 1000) });
  res.cookie(MFA_COOKIE, token, { ...baseCookie(), maxAge: CHALLENGE_TTL_MS });
}

export function clearChallenge(res: Response) {
  res.clearCookie(MFA_COOKIE, baseCookie());
}

/** Identifiant du compte porté par le cookie de défi, sans vérification (clé des limiteurs de débit). */
export function challengeSubject(req: Request): string {
  const decoded = jwt.decode(String(req.cookies?.[MFA_COOKIE] ?? ""));
  return decoded && typeof decoded === "object" && typeof decoded.sub === "string" ? decoded.sub.slice(0, 40) : "none";
}

/** Défi valide : signature, expiration, étape attendue, compte actif et inchangé depuis le PIN. */
export async function readChallenge(req: Request, stage: Stage) {
  let claims: ChallengeClaims;
  try {
    claims = jwt.verify(String(req.cookies?.[MFA_COOKIE] ?? ""), env.jwtSecret, {
      algorithms: ["HS256"],
      issuer: JWT_OPTIONS.issuer,
      audience: JWT_OPTIONS.audience,
    }) as ChallengeClaims;
  } catch {
    throw new HttpError(401, "mfa.challengeExpired");
  }
  if (claims.typ !== "mfa" || claims.stage !== stage) throw new HttpError(401, "mfa.challengeExpired");
  const user = await prisma.user.findUnique({ where: { id: claims.sub } });
  if (!user || !user.isActive || user.sessionVersion !== claims.sv || !requiresMfa(user.role)) {
    throw new HttpError(401, "mfa.challengeExpired");
  }
  return user;
}

// ---------------------------------------------------------------------------
// Appareil de confiance (12 h)
// ---------------------------------------------------------------------------

function parseDeviceCookie(value: unknown): { id: string; secret: string } | null {
  if (typeof value !== "string") return null;
  const match = /^([a-z0-9]{20,40})\.([A-Za-z0-9_-]{43})$/.exec(value);
  return match ? { id: match[1], secret: match[2] } : null;
}

/** Cet appareil a-t-il validé un code pour ce compte il y a moins de 12 h (et rien n'a changé depuis) ? */
export async function isTrustedDevice(req: Request, user: { id: string; sessionVersion: number }): Promise<boolean> {
  const parsed = parseDeviceCookie(req.cookies?.[TRUSTED_DEVICE_COOKIE]);
  if (!parsed) return false;
  const device = await prisma.trustedDevice.findUnique({ where: { id: parsed.id } });
  if (!device || device.userId !== user.id || device.sessionVersion !== user.sessionVersion || device.expiresAt.getTime() <= Date.now()) {
    return false;
  }
  const presented = Buffer.from(sha256(parsed.secret));
  return presented.length === device.tokenHash.length && timingSafeEqual(presented, Buffer.from(device.tokenHash));
}

/** Mémorise cet appareil 12 h pour ce compte (après un code valide). */
export async function trustDevice(res: Response, user: { id: string; sessionVersion: number }, meta: { ip: string | null; userAgent?: string }) {
  const secret = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + TRUSTED_DEVICE_TTL_MS);
  // Ménage : appareils expirés de ce compte
  await prisma.trustedDevice.deleteMany({ where: { userId: user.id, expiresAt: { lte: new Date() } } });
  const device = await prisma.trustedDevice.create({
    data: {
      userId: user.id,
      tokenHash: sha256(secret),
      sessionVersion: user.sessionVersion,
      expiresAt,
      ipAddress: meta.ip?.slice(0, 64) ?? null,
      userAgent: meta.userAgent?.slice(0, 200) ?? null,
    },
  });
  res.cookie(TRUSTED_DEVICE_COOKIE, `${device.id}.${secret}`, { ...baseCookie(), maxAge: TRUSTED_DEVICE_TTL_MS });
}

// ---------------------------------------------------------------------------
// Activation
// ---------------------------------------------------------------------------

/** Nouveau secret proposé (remplace un éventuel secret en attente) ; rien n'est activé avant confirmation. */
export async function startEnrollment(user: { id: string; username: string; totpEnabledAt: Date | null }) {
  if (user.totpEnabledAt) throw new HttpError(409, "mfa.alreadyEnabled");
  const secret = generateSecret();
  await prisma.user.update({ where: { id: user.id }, data: { totpPendingSecret: encryptSecret(secret) } });
  return { secret, otpauthUrl: otpauthUri(secret, user.username) };
}

/** Premier code valide : la double authentification est activée et 8 codes de secours sont émis (affichés une seule fois). */
export async function confirmEnrollment(user: { id: string; totpEnabledAt: Date | null; totpPendingSecret: string | null }, code: string) {
  if (user.totpEnabledAt) throw new HttpError(409, "mfa.alreadyEnabled");
  const pending = user.totpPendingSecret ? decryptSecret(user.totpPendingSecret) : null;
  if (!pending) throw new HttpError(409, "mfa.enrollmentNotStarted");
  const step = verifyCode(pending, code.replace(/\s/g, ""), null);
  if (step === null) return null;
  const recoveryCodes = Array.from({ length: RECOVERY_CODE_COUNT }, generateRecoveryCode);
  await prisma.$transaction(async (tx) => {
    // Conditionnel : deux confirmations simultanées n'activent qu'une fois
    const { count } = await tx.user.updateMany({
      where: { id: user.id, totpEnabledAt: null, totpPendingSecret: user.totpPendingSecret },
      data: { totpSecret: user.totpPendingSecret, totpPendingSecret: null, totpEnabledAt: new Date(), totpLastStep: step },
    });
    if (count !== 1) throw new HttpError(409, "mfa.alreadyEnabled");
    await tx.recoveryCode.deleteMany({ where: { userId: user.id } });
    await tx.recoveryCode.createMany({ data: recoveryCodes.map((c) => ({ userId: user.id, codeHash: hashRecoveryCode(c) })) });
  });
  return recoveryCodes;
}

// ---------------------------------------------------------------------------
// Vérification
// ---------------------------------------------------------------------------

export type SecondFactorResult = { ok: true; method: "totp" } | { ok: true; method: "recovery"; remaining: number } | { ok: false };

/** Code de l'application (6 chiffres) ou code de secours (usage unique). */
export async function verifySecondFactor(
  user: { id: string; totpSecret: string | null; totpLastStep: number | null },
  rawCode: string,
): Promise<SecondFactorResult> {
  const code = rawCode.replace(/\s/g, "");
  if (/^\d{6}$/.test(code)) {
    const secret = user.totpSecret ? decryptSecret(user.totpSecret) : null;
    // Clé de chiffrement changée (JWT_SECRET / TOTP_ENCRYPTION_KEY) : réinitialisation par l'exploitant
    if (!secret) throw new HttpError(503, "mfa.keyChanged");
    const step = verifyCode(secret, code, user.totpLastStep);
    if (step === null) return { ok: false };
    // Pas de temps consommé de façon atomique : deux envois simultanés du même code → un seul accepté
    const { count } = await prisma.user.updateMany({
      where: { id: user.id, OR: [{ totpLastStep: null }, { totpLastStep: { lt: step } }] },
      data: { totpLastStep: step },
    });
    return count === 1 ? { ok: true, method: "totp" } : { ok: false };
  }
  if (!looksLikeRecoveryCode(code)) return { ok: false };
  const { count } = await prisma.recoveryCode.updateMany({
    where: { userId: user.id, codeHash: hashRecoveryCode(code), usedAt: null },
    data: { usedAt: new Date() },
  });
  if (count !== 1) return { ok: false };
  const remaining = await prisma.recoveryCode.count({ where: { userId: user.id, usedAt: null } });
  return { ok: true, method: "recovery", remaining };
}

// ---------------------------------------------------------------------------
// Réinitialisation (autre gérant, ou script d'urgence totp:reset)
// ---------------------------------------------------------------------------

/**
 * Désactive la double authentification d'un compte : secret, codes de secours et appareils
 * de confiance supprimés, sessions fermées. Le gérant devra la réactiver à sa prochaine
 * connexion (nouveau QR code).
 */
export async function resetMfaTx(tx: Prisma.TransactionClient, userId: string) {
  await tx.user.update({
    where: { id: userId },
    data: { totpSecret: null, totpPendingSecret: null, totpEnabledAt: null, totpLastStep: null, sessionVersion: { increment: 1 } },
  });
  await tx.recoveryCode.deleteMany({ where: { userId } });
  await tx.trustedDevice.deleteMany({ where: { userId } });
  await revokeUserSessions(tx, userId, "mfa_reset");
}
