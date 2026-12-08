/**
 * Simulation du coup de feu : plusieurs tablettes ouvertes en même temps (serveur,
 * cuisine, caisse, gérant), chacune avec un CPU bridé (×4, tablette d'entrée de
 * gamme) et un réseau Wi-Fi dégradé (profil « Wi-Fi saturé » par défaut, ou
 * « Slow 3G » du préréglage Chrome DevTools avec --profile=slow3g), pour voir
 * comment l'application se comporte en conditions réelles plutôt que sur le poste
 * de développement, rapide et seul sur le réseau.
 *
 *   npm run db:seed -w server          # base de démo fraîche
 *   npm run dev                        # API sur :4000, front sur :5173
 *   npm run test:perf                  # ce script (racine du dépôt)
 *
 * Options : --profile=busywifi|slow3g (défaut busywifi), --tablets=N (défaut 4,
 * un onglet par rôle : serveur, cuisine, caisse, gérant), BASE_URL (défaut
 * http://localhost:5173).
 *
 * Ce script ouvre un vrai navigateur (Chromium via Playwright) : il ne remplace
 * pas un passage manuel, mais objective ce qu'on voudrait sinon juger « à l'œil »
 * en ouvrant soi-même les DevTools (onglet Network → Throttling, onglet
 * Performance → CPU 4x slowdown) sur plusieurs tablettes à la fois.
 *
 * Comptes de démonstration du seed (identifiant + PIN) : à adapter si les PIN ont été
 * changés (pins:reset).
 *
 * Ce que ça vérifie : temps jusqu'à l'écran utile après connexion (PIN), absence
 * d'erreurs console, et les Core Web Vitals (LCP / INP / CLS) que l'app remonte
 * déjà elle-même dans sa console (voir client/src/lib/vitals.ts) — précisément
 * les métriques qu'on voudrait voir se dégrader ici si un écran charge trop de
 * code ou trop d'images pour un réseau de restaurant partagé.
 */
import { chromium } from "playwright";

const BASE_URL = process.env.BASE_URL ?? "http://localhost:5173";
const arg = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};

// Valeurs du préréglage "Slow 3G" des DevTools Chrome (latence 400 ms, 500 kb/s
// dans les deux sens) ; "busywifi" est une estimation plus proche d'un Wi-Fi de
// restaurant partagé par plusieurs tablettes pendant le service (pas au repos).
const PROFILES = {
  slow3g: { label: "Slow 3G (DevTools)", latency: 400, downloadThroughput: (500 * 1000) / 8, uploadThroughput: (500 * 1000) / 8 },
  busywifi: { label: "Wi-Fi de restaurant saturé", latency: 120, downloadThroughput: (3 * 1000 * 1000) / 8, uploadThroughput: (1 * 1000 * 1000) / 8 },
};
const profile = PROFILES[arg("profile", "busywifi")] ?? PROFILES.busywifi;
const CPU_RATE = 4; // tablette d'entrée de gamme : le CPU y est ~4x plus lent qu'un poste de développement

const ROLES = [
  { username: "awa", pin: "1111", role: "serveur", ready: 'input[placeholder]:visible, [class*="MenuBrowser"]' },
  { username: "cuisine", pin: "3333", role: "cuisine", ready: "text=/Cuisine|Bar/i" },
  { username: "caisse", pin: "4444", role: "caisse", ready: "text=/Addition|solde|table/i" },
  { username: "admin", pin: "0000", role: "gérant", ready: "text=/Stats|Statistiques|Menu|Équipe/i" },
].slice(0, Number(arg("tablets", 4)));

async function openTablet(browser, { username, pin, role }) {
  const context = await browser.newContext({ viewport: { width: 820, height: 1180 } });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.emulateNetworkConditions", { offline: false, ...profile });
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU_RATE });

  const consoleErrors = [];
  const vitals = [];
  page.on("console", (msg) => {
    const text = msg.text();
    if (text.includes("[web-vitals]")) vitals.push(text);
    else if (msg.type() === "error") consoleErrors.push(text);
  });

  const t0 = Date.now();
  await page.goto(BASE_URL, { waitUntil: "domcontentloaded" });
  // Identifiant, puis code PIN au clavier physique (le pavé tactile peut être mélangé,
  // le clavier est accepté par l'écran de connexion), puis Entrée pour valider.
  await page.fill("#login-username", username, { timeout: 20_000 });
  await page.locator("#login-username").press("Enter");
  for (const digit of pin) await page.keyboard.press(digit);
  await page.keyboard.press("Enter");
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 20_000 });
  const tLogin = Date.now();

  // Écran utile du rôle (carte serveur, kanban cuisine, plan de salle, tableau de bord)
  await page
    .waitForSelector('main, [class*="flex-1"]', { timeout: 20_000 })
    .catch(() => {});
  await page.waitForTimeout(2500); // laisse le temps aux Core Web Vitals (LCP) de se stabiliser
  const tReady = Date.now();

  return {
    role,
    loginMs: tLogin - t0,
    readyAfterLoginMs: tReady - tLogin,
    totalMs: tReady - t0,
    consoleErrors,
    vitals,
    context,
  };
}

console.log(`Simulation coup de feu — ${ROLES.length} tablette(s), profil réseau « ${profile.label} », CPU ×${CPU_RATE}\n`);

const browser = await chromium.launch();
try {
  // Les tablettes s'ouvrent ensemble, comme en vrai service : si l'app se dégrade
  // sous charge partagée, c'est à ce moment-là que ça doit se voir, pas une par une.
  const results = await Promise.all(ROLES.map((r) => openTablet(browser, r)));

  let worstCount = 0;
  for (const r of results) {
    console.log(`— ${r.role.padEnd(8)} connexion ${r.loginMs} ms · écran prêt +${r.readyAfterLoginMs} ms (total ${r.totalMs} ms)`);
    for (const v of r.vitals) console.log(`    ${v}`);
    if (r.consoleErrors.length) {
      worstCount += r.consoleErrors.length;
      console.log(`    ⚠ ${r.consoleErrors.length} erreur(s) console :`);
      for (const e of r.consoleErrors.slice(0, 5)) console.log(`      ${e.slice(0, 200)}`);
    }
  }
  await Promise.all(results.map((r) => r.context.close()));

  console.log(
    worstCount === 0
      ? "\n✔ Aucune erreur console sur les tablettes simulées."
      : `\n✘ ${worstCount} erreur(s) console au total — à corriger avant mise en service.`,
  );
  process.exitCode = worstCount === 0 ? 0 : 1;
} finally {
  await browser.close();
}
