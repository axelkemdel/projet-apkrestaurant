import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { env } from "./env.js";

/**
 * Double authentification par code à usage unique basé sur le temps (TOTP, RFC 6238),
 * compatible Google Authenticator, Microsoft Authenticator, Authy… : HMAC-SHA1, pas de
 * 30 s, 6 chiffres. Aucune dépendance externe.
 */
const STEP_SECONDS = 30;
const DIGITS = 6;
/** Tolérance d'horloge : le pas courant et un pas de chaque côté (±30 s). */
const DRIFT_STEPS = 1;
export const ISSUER = "Appresto";

// ---------------------------------------------------------------------------
// Base32 (RFC 4648, sans remplissage) : format du secret attendu par les applications
// ---------------------------------------------------------------------------
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  const clean = text.replace(/[\s=-]/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx < 0) throw new Error("base32 invalide");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

// ---------------------------------------------------------------------------
// Codes TOTP
// ---------------------------------------------------------------------------

/** Nouveau secret de 160 bits (taille recommandée pour HMAC-SHA1), encodé en base32. */
export function generateSecret(): string {
  return base32Encode(randomBytes(20));
}

export const currentStep = (now = Date.now()) => Math.floor(now / 1000 / STEP_SECONDS);

/** Code à 6 chiffres pour un pas de temps donné (RFC 4226, troncature dynamique). */
export function codeAt(secretBase32: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hmac = createHmac("sha1", base32Decode(secretBase32)).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary = (hmac.readUInt32BE(offset) & 0x7fffffff) % 10 ** DIGITS;
  return String(binary).padStart(DIGITS, "0");
}

/**
 * Vérifie un code dans la fenêtre de tolérance. Renvoie le pas de temps reconnu, ou null.
 * `lastStep` : dernier pas déjà accepté pour ce compte ; un code de ce pas ou d'un pas
 * antérieur est refusé (un code intercepté ou lu par-dessus l'épaule ne sert pas deux fois).
 */
export function verifyCode(secretBase32: string, code: string, lastStep: number | null, now = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const current = currentStep(now);
  let matched: number | null = null;
  // Toutes les comparaisons sont faites (pas de sortie anticipée sur le premier pas trouvé)
  for (let step = current - DRIFT_STEPS; step <= current + DRIFT_STEPS; step++) {
    const expected = Buffer.from(codeAt(secretBase32, step));
    if (timingSafeEqual(expected, Buffer.from(code)) && matched === null) matched = step;
  }
  if (matched === null || (lastStep !== null && matched <= lastStep)) return null;
  return matched;
}

/** URI lue par les applications d'authentification (contenu du QR code d'activation). */
export function otpauthUri(secretBase32: string, account: string): string {
  const label = encodeURIComponent(`${ISSUER}:${account}`);
  const params = new URLSearchParams({ secret: secretBase32, issuer: ISSUER, algorithm: "SHA1", digits: String(DIGITS), period: String(STEP_SECONDS) });
  return `otpauth://totp/${label}?${params.toString()}`;
}

// ---------------------------------------------------------------------------
// Chiffrement des secrets en base (AES-256-GCM)
// ---------------------------------------------------------------------------

const key = Buffer.from(hkdfSync("sha256", env.totpKeyMaterial, "restoapp-totp-salt", "restoapp-totp-v1", 32));

/** Chiffre un secret TOTP : la base seule (sauvegarde, fuite) ne suffit pas à générer les codes. */
export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ciphertext.toString("base64url")].join(":");
}

/** Déchiffre un secret ; null si la clé a changé ou si la valeur est altérée. */
export function decryptSecret(stored: string): string | null {
  const [version, iv, tag, data] = stored.split(":");
  if (version !== "v1" || !iv || !tag || !data) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Codes de secours
// ---------------------------------------------------------------------------

/** Alphabet sans caractères ambigus (0/O, 1/I/L) : codes dictés ou recopiés sur papier. */
const RECOVERY_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const RECOVERY_CODE_COUNT = 8;

export function generateRecoveryCode(): string {
  let raw = "";
  for (let i = 0; i < 10; i++) raw += RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)];
  return `${raw.slice(0, 5)}-${raw.slice(5)}`;
}

/** Forme canonique (majuscules, sans tiret ni espace) d'un code de secours saisi. */
export const normalizeRecoveryCode = (code: string) => code.toUpperCase().replace(/[\s-]/g, "");
export const looksLikeRecoveryCode = (code: string) => /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{10}$/.test(normalizeRecoveryCode(code));
export const hashRecoveryCode = (code: string) => createHash("sha256").update(`restoapp-recovery:${normalizeRecoveryCode(code)}`).digest("hex");
