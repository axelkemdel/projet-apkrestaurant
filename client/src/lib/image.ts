import type { SyntheticEvent } from "react";

const DISHES_PREFIX = "/uploads/dishes/";

/**
 * URL de la vignette d'un plat, déduite de `imageUrl` par convention de nom
 * (même fichier, suffixe `-thumb` avant l'extension — voir `saveDishImage` côté
 * serveur, `server/src/lib/uploads.ts`). Pas de colonne BDD dédiée : aucune
 * donnée à migrer, et un plat dont l'image a été téléversée avant l'ajout des
 * vignettes n'a simplement pas ce fichier — géré par `onError` à l'affichage
 * (voir `onDishImageError`), qui retombe alors sur l'image pleine taille.
 *
 * Une image externe (URL saisie à la main, CDN) n'a pas de vignette locale :
 * elle est retournée telle quelle, sans tentative ni requête supplémentaire.
 */
export function dishThumbnailUrl(imageUrl: string): string {
  if (!imageUrl.startsWith(DISHES_PREFIX)) return imageUrl;
  const dot = imageUrl.lastIndexOf(".");
  if (dot <= DISHES_PREFIX.length) return imageUrl;
  return `${imageUrl.slice(0, dot)}-thumb${imageUrl.slice(dot)}`;
}

/**
 * Gestionnaire `onError` pour un `<img src={dishThumbnailUrl(item.imageUrl)}>` :
 * si la vignette est introuvable (404), retombe une seule fois sur l'image
 * pleine taille ; si celle-ci échoue aussi, masque l'image (comportement
 * identique à avant l'ajout des vignettes).
 */
export function onDishImageError(fullUrl: string) {
  return (e: SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    if (!img.dataset.fallback) {
      img.dataset.fallback = "1";
      img.src = fullUrl;
    } else {
      img.style.display = "none";
    }
  };
}
