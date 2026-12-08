import { lazy, Suspense, useEffect } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { restoreSession } from "./lib/session";
import { IdleLock } from "./components/IdleLock";
import { useAuth } from "./store/auth";
import { Login } from "./pages/Login";
import { Toaster } from "./components/Toasts";
import { AppShellSkeleton } from "./components/Skeleton";
import type { Role } from "./types";

// Chaque vue de rôle est un bundle séparé : une tablette cuisine ne télécharge jamais
// le code du tableau de bord gérant (Recharts, Framer Motion…), et inversement.
const ServerView = lazy(() => import("./pages/ServerView").then((m) => ({ default: m.ServerView })));
const KitchenView = lazy(() => import("./pages/KitchenView").then((m) => ({ default: m.KitchenView })));
const CashierView = lazy(() => import("./pages/CashierView").then((m) => ({ default: m.CashierView })));
const AdminView = lazy(() => import("./pages/AdminView").then((m) => ({ default: m.AdminView })));

/** Écran d'accueil par rôle. */
const homeByRole: Record<Role, string> = {
  SERVEUR: "/serveur",
  CUISINE: "/cuisine",
  CAISSE: "/caisse",
  ADMIN: "/admin",
};

function Guard({ roles, children }: { roles: Role[]; children: React.ReactNode }) {
  const user = useAuth((s) => s.user);
  if (!user) return <Navigate to="/login" replace />;
  if (user.role !== "ADMIN" && !roles.includes(user.role)) return <Navigate to={homeByRole[user.role]} replace />;
  return children;
}

export function App() {
  const user = useAuth((s) => s.user);
  const status = useAuth((s) => s.status);

  // Au chargement : la session éventuelle est portée par le cookie HttpOnly, on la vérifie auprès du serveur
  useEffect(() => {
    void restoreSession();
  }, []);

  if (status === "checking") {
    return <AppShellSkeleton />;
  }

  return (
    <>
      <Suspense fallback={<RouteFallback />}>
        <Routes>
          <Route path="/login" element={user ? <Navigate to={homeByRole[user.role]} replace /> : <Login />} />
          <Route
            path="/serveur"
            element={
              <Guard roles={["SERVEUR", "CAISSE"]}>
                <ServerView />
              </Guard>
            }
          />
          <Route
            path="/cuisine"
            element={
              <Guard roles={["CUISINE"]}>
                <KitchenView />
              </Guard>
            }
          />
          <Route
            path="/caisse"
            element={
              <Guard roles={["CAISSE"]}>
                <CashierView />
              </Guard>
            }
          />
          <Route
            path="/admin"
            element={
              <Guard roles={["ADMIN"]}>
                <AdminView />
              </Guard>
            }
          />
          <Route path="*" element={<Navigate to={user ? homeByRole[user.role] : "/login"} replace />} />
        </Routes>
      </Suspense>
      <IdleLock />
      <Toaster />
    </>
  );
}

/** Affiché le temps du téléchargement du bundle de la vue (changement de rôle, rechargement à froid). */
function RouteFallback() {
  return <AppShellSkeleton />;
}
