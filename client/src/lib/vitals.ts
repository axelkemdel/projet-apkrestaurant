import { onCLS, onINP, onLCP, type Metric } from "web-vitals";

/**
 * Remonte discrètement les Core Web Vitals (LCP, INP, CLS) dans la console du
 * navigateur de chaque tablette, pour repérer un ralentissement en service réel
 * (plusieurs tablettes sur le même Wi-Fi pendant le coup de feu) sans attendre
 * une plainte du personnel. Il n'y a pas de service d'analytics dans cette app
 * (déploiement LAN, pas d'infrastructure de collecte) : ce sont des mesures
 * consultables au besoin (devtools d'une tablette), pas un tableau de bord.
 */
function log(metric: Metric) {
  const tag = metric.rating === "good" ? "✅" : metric.rating === "needs-improvement" ? "⚠️" : "🔴";
  console.info(`${tag} [web-vitals] ${metric.name} = ${Math.round(metric.value)} (${metric.rating})`);
}

export function reportWebVitals() {
  onCLS(log);
  onINP(log);
  onLCP(log);
}
