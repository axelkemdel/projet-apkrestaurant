import { Router, type Request, type RequestHandler, type Response } from "express";
import { prisma } from "../lib/prisma.js";
import { env } from "../lib/env.js";
import { HttpError } from "../lib/errors.js";
import {
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  authenticate,
  clearAuthCookies,
  createSession,
  refreshSession,
  revokeSession,
  sessionIdOf,
  type AuthUser,
} from "../lib/auth.js";
import { createLoginLimiters, createMfaLimiters, loginKey, refreshLimiter } from "../middleware/rateLimiter.js";
import { validateBody } from "../middleware/validateZod.js";
import { auditEvent, auditLogger, userAgentOf } from "../middleware/auditLogger.js";
import { loginSchema, verifyCredentials } from "../services/authService.js";
import { disconnectSession } from "../realtime.js";
import {
  challengeSubject,
  clearChallenge,
  codeSchema,
  confirmEnrollment,
  isTrustedDevice,
  issueChallenge,
  readChallenge,
  requiresMfa,
  startEnrollment,
  trustDevice,
  verifySecondFactor,
} from "../services/mfa.js";

/**
 * Authentification. Aucune route d'inscription : les comptes sont créés uniquement par
 * le gérant (POST /api/admin/users). Aucune liste de comptes n'est exposée.
 */
export const authRouter = Router();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const noStore: RequestHandler = (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
};
authRouter.use(noStore);

// Identifiant bloqué après trop d'échecs : tracé au journal (sans révéler s'il existe)
const limiters = createLoginLimiters(async (req) => {
  const username = loginKey(req.body?.username).slice("login:".length);
  try {
    const u = await prisma.user.findUnique({ where: { username }, select: { id: true, name: true } });
    await auditEvent(req, "LOGIN_LOCKED", { targetUsername: username, ...(u && { targetUserId: u.id, targetName: u.name }) }, null);
  } catch (e) {
    console.error("Audit LOGIN_LOCKED", e);
  }
});

/** Lève le blocage d'un identifiant (après réinitialisation de son PIN par le gérant). */
export function clearLoginFailures(username: string) {
  void limiters.perAccount.resetKey(loginKey(username));
  void limiters.perAccountDaily.resetKey(`daily:${loginKey(username)}`);
}

/**
 * Connexion : identifiant + PIN. Réponse uniforme et à durée constante (≥ LOGIN_MIN_RESPONSE_MS),
 * que l'identifiant existe ou non, que le PIN soit faux ou le compte désactivé.
 */
authRouter.post("/login", limiters.perIp, limiters.perAccount, limiters.perAccountDaily, validateBody(loginSchema), async (req, res) => {
  const started = Date.now();
  // Durée constante : la réponse (succès ou échec) ne part jamais avant LOGIN_MIN_RESPONSE_MS,
  // le temps de réponse ne trahit ni l'existence du compte ni la cause de l'échec
  const padResponse = () => sleep(Math.max(0, env.loginMinResponseMs - (Date.now() - started)));
  const input = req.body as { username: string; pin: string };
  const result = await verifyCredentials(input);
  if (!result.ok) {
    void auditEvent(req, "LOGIN_FAILED", { username: input.username.replace(/[\u0000-\u001f\u007f]/g, "").trim().toLowerCase().slice(0, 32), reason: result.reason, userAgent: userAgentOf(req) ?? null }, result.userId);
    await padResponse();
    throw new HttpError(401, "auth.invalidCredentials");
  }
  // Gérant : second facteur (code TOTP), sauf sur un appareil de confiance (code validé il y a moins de 12 h)
  let mfa: "trusted_device" | undefined;
  if (requiresMfa(result.user.role)) {
    if (await isTrustedDevice(req, result.user)) {
      mfa = "trusted_device";
    } else {
      const stage = result.user.totpEnabledAt ? "verify" : "enroll";
      issueChallenge(res, result.user, stage);
      await padResponse();
      return void res.json({ mfa: stage });
    }
  }
  const user = await openSession(req, res, result.user, mfa ? { mfa } : {});
  await padResponse();
  res.json({ user });
});

/** Ouvre la session (cookies) et trace la connexion réussie. */
async function openSession(
  req: Request,
  res: Response,
  user: { id: string; name: string; username: string; role: AuthUser["role"]; sessionVersion: number },
  details: Record<string, string | number>,
): Promise<AuthUser> {
  const session = await createSession(res, user, { ip: req.ip ?? null, userAgent: userAgentOf(req) });
  void auditEvent(req, "LOGIN_SUCCESS", { username: user.username, sessionId: session.id, userAgent: userAgentOf(req) ?? null, ...details }, user.id);
  const { id, name, username, role } = user;
  return { id, name, username, role };
}

// ---------------------------------------------------------------------------
// Double authentification des gérants (après un PIN correct, cookie de défi requis)
// ---------------------------------------------------------------------------

const mfaLimiters = createMfaLimiters(challengeSubject);
const deviceMeta = (req: Request) => ({ ip: req.ip ?? null, userAgent: userAgentOf(req) });

/** Activation, étape 1 : nouveau secret, à scanner (QR code) ou saisir dans l'application. */
authRouter.post("/mfa/enroll/start", mfaLimiters.perIp, async (req, res) => {
  const user = await readChallenge(req, "enroll");
  res.json(await startEnrollment(user));
});

/** Activation, étape 2 : premier code valide → activée, codes de secours (une seule fois), session ouverte. */
authRouter.post("/mfa/enroll/confirm", mfaLimiters.perIp, mfaLimiters.perAccount, validateBody(codeSchema), async (req, res) => {
  const user = await readChallenge(req, "enroll");
  const recoveryCodes = await confirmEnrollment(user, (req.body as { code: string }).code);
  if (!recoveryCodes) {
    void auditEvent(req, "MFA_FAILED", { stage: "enroll", userAgent: userAgentOf(req) ?? null }, user.id);
    throw new HttpError(401, "mfa.invalidCode");
  }
  void auditEvent(req, "MFA_ENROLLED", { username: user.username, userAgent: userAgentOf(req) ?? null }, user.id);
  clearChallenge(res);
  await trustDevice(res, user, deviceMeta(req));
  res.json({ user: await openSession(req, res, user, { mfa: "enrolled" }), recoveryCodes });
});

/** Connexion d'un gérant : code de l'application ou code de secours. */
authRouter.post("/mfa/verify", mfaLimiters.perIp, mfaLimiters.perAccount, validateBody(codeSchema), async (req, res) => {
  const user = await readChallenge(req, "verify");
  const outcome = await verifySecondFactor(user, (req.body as { code: string }).code);
  if (!outcome.ok) {
    void auditEvent(req, "MFA_FAILED", { stage: "verify", userAgent: userAgentOf(req) ?? null }, user.id);
    throw new HttpError(401, "mfa.invalidCode");
  }
  if (outcome.method === "recovery") {
    void auditEvent(req, "MFA_RECOVERY_USED", { username: user.username, remaining: outcome.remaining }, user.id);
  }
  clearChallenge(res);
  await trustDevice(res, user, deviceMeta(req));
  const sessionUser = await openSession(req, res, user, { mfa: outcome.method });
  res.json({ user: sessionUser, ...(outcome.method === "recovery" && { recoveryCodesLeft: outcome.remaining }) });
});

/** Jeton de rafraîchissement rejoué : session révoquée (fait par refreshSession), temps réel coupé, alerte au journal. */
function onTokenReuse(req: Request, reuse: { userId: string; sessionId: string }) {
  disconnectSession(reuse.sessionId);
  void auditEvent(req, "SESSION_REVOKED", { reason: "refresh_token_reuse", sessionId: reuse.sessionId }, reuse.userId);
}

/** Rafraîchissement explicite (jeton d'accès expiré) : rotation du jeton de rafraîchissement. */
authRouter.post("/refresh", refreshLimiter, async (req, res) => {
  const outcome = await refreshSession(res, req.cookies?.[REFRESH_COOKIE]);
  if ("error" in outcome) {
    clearAuthCookies(res);
    if (outcome.reuse) onTokenReuse(req, outcome.reuse);
    throw outcome.error;
  }
  res.json({ user: outcome.user });
});

/**
 * Session en cours (au chargement de l'application). Jeton d'accès expiré : tentative de
 * rafraîchissement silencieuse. Sans session valide : { user: null } (écran de connexion).
 */
authRouter.get("/me", async (req, res) => {
  try {
    const { user } = await authenticate(req.cookies?.[ACCESS_COOKIE]);
    return void res.json({ user });
  } catch (err) {
    if (!(err instanceof HttpError) || err.status !== 401) throw err;
  }
  if (!req.cookies?.[REFRESH_COOKIE]) return void res.json({ user: null });
  const outcome = await refreshSession(res, req.cookies[REFRESH_COOKIE]);
  if ("error" in outcome) {
    clearAuthCookies(res);
    if (outcome.reuse) onTokenReuse(req, outcome.reuse);
    return void res.json({ user: null });
  }
  res.json({ user: outcome.user });
});

/** Déconnexion : session révoquée en base (le jeton d'accès devient inutilisable) et cookies effacés. */
authRouter.post("/logout", auditLogger("LOGOUT"), async (req, res) => {
  const sessionId = await sessionIdOf(req);
  if (sessionId) {
    const session = await prisma.authSession.findUnique({ where: { id: sessionId }, select: { userId: true, revokedAt: true } });
    await revokeSession(sessionId, "logout");
    disconnectSession(sessionId);
    if (session && !session.revokedAt) res.locals.audit = { userId: session.userId, details: { sessionId } };
  }
  clearAuthCookies(res);
  res.status(204).end();
});

