import { Component, type ErrorInfo, type ReactNode } from "react";
import { Home, RefreshCw, TriangleAlert } from "lucide-react";
import i18n from "../i18n";

const RELOAD_FLAG = "restoapp-chunk-reload";

/**
 * Module d'écran introuvable après une mise à jour du serveur (l'ancienne page demande un
 * fichier JS qui n'existe plus) : un simple rechargement récupère la nouvelle version.
 */
const isStaleChunk = (error: unknown) =>
  error instanceof Error && /dynamically imported module|Importing a module script failed|ChunkLoadError|Loading chunk/i.test(error.message);

/**
 * Dernier filet : une erreur d'affichage (adresse inattendue, donnée incomplète, mise à jour
 * en cours) affiche un écran clair avec « Recharger » et « Accueil » au lieu d'une page blanche.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Erreur d'affichage", error, info.componentStack);
    if (isStaleChunk(error)) {
      // Un seul rechargement automatique (pas de boucle si le fichier manque vraiment)
      try {
        if (!sessionStorage.getItem(RELOAD_FLAG)) {
          sessionStorage.setItem(RELOAD_FLAG, "1");
          window.location.reload();
        }
      } catch {
        /* stockage indisponible : l'écran d'erreur reste affiché */
      }
    }
  }

  render() {
    if (!this.state.error) return this.props.children;
    const t = i18n.t.bind(i18n);
    return (
      <div role="alert" className="flex min-h-dvh items-center justify-center bg-slate-950 p-6 text-slate-100">
        <div className="w-full max-w-sm rounded-3xl border border-white/10 bg-slate-900 p-8 text-center shadow-2xl">
          <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-400">
            <TriangleAlert size={28} />
          </span>
          <h1 className="mt-4 text-xl font-bold">{t("errors.title")}</h1>
          <p className="mt-2 text-sm text-slate-400">{t("errors.text")}</p>
          <div className="mt-6 flex flex-col gap-2">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="flex min-h-12 items-center justify-center gap-2 rounded-2xl bg-orange-500 font-semibold text-white hover:bg-orange-400"
            >
              <RefreshCw size={18} /> {t("errors.reload")}
            </button>
            <button
              type="button"
              onClick={() => window.location.assign("/")}
              className="flex min-h-12 items-center justify-center gap-2 rounded-2xl border border-slate-700 font-semibold text-slate-200 hover:border-slate-500"
            >
              <Home size={18} /> {t("errors.home")}
            </button>
          </div>
        </div>
      </div>
    );
  }
}

/** Chargement réussi : un prochain module manquant pourra de nouveau déclencher un rechargement. */
export function clearStaleChunkFlag() {
  try {
    sessionStorage.removeItem(RELOAD_FLAG);
  } catch {
    /* rien à effacer */
  }
}
