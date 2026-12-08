/**
 * Primitives d'écran squelette : remplacent les spinners plein écran sur les
 * chargements initiaux (carte, addition, statistiques…) par une mise en page
 * qui ressemble déjà au contenu final, pour que l'écran paraisse prêt
 * immédiatement au lieu d'afficher un vide qui tourne pendant le coup de feu.
 *
 * Un spinner reste approprié ailleurs (bouton d'action en cours, sauvegarde) :
 * ces primitives ne couvrent que les chargements de page/section, pas les
 * actions ponctuelles.
 */

/** Bloc de base, pulsé, aux dimensions données via `className`. */
export function Skeleton({ className = "" }: { className?: string }) {
  return <div aria-hidden className={`animate-pulse rounded-md bg-slate-200 ${className}`} />;
}

/** Carte de plat (grille Vue Serveur / liste Gestion du menu). */
export function DishCardSkeleton() {
  return (
    <div className="flex min-h-28 flex-col rounded-2xl border border-slate-200 bg-white p-3">
      <Skeleton className="-mx-3 -mt-3 mb-2 h-24 w-[calc(100%+1.5rem)] max-w-none rounded-none rounded-t-2xl" />
      <Skeleton className="h-4 w-4/5" />
      <Skeleton className="mt-1.5 h-3 w-3/5" />
      <Skeleton className="mt-auto h-4 w-1/3 pt-2" />
    </div>
  );
}

/** Vue Serveur : barre de catégories + grille de plats, pendant le chargement de la carte. */
export function MenuBrowserSkeleton() {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="space-y-3 border-b border-slate-200 bg-white p-3">
        <Skeleton className="h-10 w-full rounded-xl" />
        <div className="flex gap-2">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-8 w-20 shrink-0 rounded-full" />
          ))}
        </div>
      </div>
      <div className="grid flex-1 auto-rows-min grid-cols-2 gap-3 overflow-hidden p-3 sm:grid-cols-3 xl:grid-cols-4">
        {Array.from({ length: 8 }).map((_, i) => (
          <DishCardSkeleton key={i} />
        ))}
      </div>
    </div>
  );
}

/** Caisse : liste des tables (plan de salle), pendant le chargement de l'aperçu. */
export function FloorPlanSkeleton() {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="space-y-3 border-b border-slate-200 p-3">
        <Skeleton className="h-10 w-full rounded-xl" />
        <div className="flex justify-between px-1">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-4 w-16" />
        </div>
      </div>
      <div className="flex-1 space-y-2 overflow-hidden p-3">
        {Array.from({ length: 6 }).map((_, i) => (
          <Skeleton key={i} className="h-16 w-full rounded-xl" />
        ))}
      </div>
    </div>
  );
}

/** Caisse : addition (articles + total), pendant le chargement du bon sélectionné. */
export function BillSkeleton() {
  return (
    <div className="flex flex-1 flex-col gap-3 overflow-hidden p-4">
      <div className="grid grid-cols-3 gap-2">
        {Array.from({ length: 3 }).map((_, i) => (
          <Skeleton key={i} className="h-14 rounded-xl" />
        ))}
      </div>
      {Array.from({ length: 4 }).map((_, i) => (
        <Skeleton key={i} className="h-12 w-full rounded-lg" />
      ))}
    </div>
  );
}

/** Tableau de bord gérant : 4 indicateurs + 2 cartes, pendant le chargement des statistiques. */
export function StatsSkeleton() {
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="rounded-2xl bg-white p-4 shadow-sm">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="mt-2 h-7 w-20" />
            <Skeleton className="mt-2 h-3 w-32" />
          </div>
        ))}
      </div>
      <div className="grid gap-4 xl:grid-cols-5">
        <div className="rounded-2xl bg-white p-4 shadow-sm xl:col-span-2">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="mt-3 h-40 w-full rounded-xl" />
        </div>
        <div className="rounded-2xl bg-white p-4 shadow-sm xl:col-span-3">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="mt-3 h-40 w-full rounded-xl" />
        </div>
      </div>
    </div>
  );
}

/** Gestion du menu : une section de catégorie avec quelques lignes de plats. */
export function MenuTabSkeleton() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-12 w-full rounded-xl" />
      <div className="overflow-hidden rounded-2xl bg-white shadow-sm">
        <div className="border-b border-slate-100 p-3">
          <Skeleton className="h-4 w-32" />
        </div>
        <ul className="divide-y divide-slate-100">
          {Array.from({ length: 4 }).map((_, i) => (
            <li key={i} className="flex items-center gap-3 px-4 py-2.5">
              <Skeleton className="h-14 w-14 shrink-0 rounded-xl" />
              <div className="min-w-0 flex-1 space-y-1.5">
                <Skeleton className="h-4 w-1/3" />
                <Skeleton className="h-3 w-1/2" />
              </div>
              <Skeleton className="h-4 w-12" />
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** Coquille d'application (en-tête + contenu) affichée pendant la vérification de session
 * ou le téléchargement du bundle d'une vue — on ne connaît pas encore le rôle à cet instant. */
export function AppShellSkeleton() {
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-14 items-center gap-3 border-b border-slate-200 bg-white px-4">
        <Skeleton className="h-8 w-8 rounded-full" />
        <Skeleton className="h-4 w-32" />
      </div>
      <div className="flex-1 space-y-3 overflow-hidden bg-slate-50 p-4">
        <Skeleton className="h-24 w-full rounded-2xl" />
        <Skeleton className="h-24 w-full rounded-2xl" />
      </div>
    </div>
  );
}
