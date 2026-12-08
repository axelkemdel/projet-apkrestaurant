/**
 * Urgence : désactive la double authentification (TOTP) d'un gérant qui ne peut plus
 * produire de code (téléphone perdu, codes de secours épuisés) et qu'aucun autre gérant
 * ne peut débloquer depuis « Personnel ». Il la réactivera à sa prochaine connexion
 * (nouveau QR code à scanner).
 *
 *   npm run totp:reset -w server -- --list               # gérants et état de leur double authentification
 *   npm run totp:reset -w server -- --user admin         # désactive pour l'identifiant « admin »
 *
 * Base de production (Railway) : depuis un poste de confiance, avec l'URL PUBLIQUE de la
 * base (service PostgreSQL → Variables → DATABASE_PUBLIC_URL) :
 *
 *   DATABASE_URL="postgresql://…" NODE_ENV=production npm run totp:reset -w server -- --user admin --confirm
 *
 * Effets : secret, codes de secours et appareils de confiance supprimés, sessions fermées,
 * action MFA_RESET au journal d'audit. Le PIN n'est pas modifié (voir pins:reset).
 */
import { PrismaClient } from "@prisma/client";
import "dotenv/config";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const option = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

async function main() {
  const prisma = new PrismaClient();
  try {
    if (flag("list") || !option("user")) {
      const admins = await prisma.user.findMany({
        where: { OR: [{ role: "ADMIN" }, { totpEnabledAt: { not: null } }] },
        select: { username: true, name: true, role: true, isActive: true, totpEnabledAt: true },
        orderBy: { username: "asc" },
      });
      console.log("Gérants :");
      for (const a of admins) {
        const state = a.totpEnabledAt ? `activée le ${a.totpEnabledAt.toLocaleString("fr-FR")}` : "non activée (sera demandée à la prochaine connexion)";
        console.log(`  ${a.username.padEnd(20)} ${a.isActive ? "actif  " : "inactif"} double authentification ${state}   ${a.name}`);
      }
      if (!option("user")) console.log("\nPour désactiver : --user <identifiant>");
      return;
    }

    const username = option("user")!.trim().toLowerCase();
    if (process.env.NODE_ENV === "production" && !flag("confirm")) {
      throw new Error("Base de production : relancez avec --confirm.");
    }
    const user = await prisma.user.findUnique({ where: { username } });
    if (!user) throw new Error(`Identifiant introuvable : ${username}`);

    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: { totpSecret: null, totpPendingSecret: null, totpEnabledAt: null, totpLastStep: null, sessionVersion: { increment: 1 } },
      });
      await tx.recoveryCode.deleteMany({ where: { userId: user.id } });
      await tx.trustedDevice.deleteMany({ where: { userId: user.id } });
      await tx.authSession.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: "mfa_reset" } });
      await tx.auditLog.create({
        data: { userId: null, action: "MFA_RESET", ipAddress: null, details: { targetUserId: user.id, name: user.name, by: "maintenance_script" } },
      });
    });
    console.log(`✔ Double authentification désactivée pour « ${username} » : nouvelle activation à sa prochaine connexion. Sessions fermées, action tracée au journal d'audit.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(`✘ ${e instanceof Error ? e.message : e}`);
  process.exit(1);
});
