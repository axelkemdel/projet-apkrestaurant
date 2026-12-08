import { useState, type ReactNode } from "react";
import { NavLink } from "react-router-dom";
import { Lock, LogOut, Wifi, WifiOff } from "lucide-react";
import { useAuth } from "../store/auth";
import { useSocketStatus } from "../lib/socket";
import { autoLogoutApplies, lockSession, logout } from "../lib/session";
import { LogoutConfirmationModal } from "./LogoutConfirmationModal";
import { useTranslation } from "react-i18next";
import { LanguageSwitcher } from "./LanguageSwitcher";
import { NotifyToggle } from "./NotifyToggle";

export function AppHeader({
  title,
  children,
  dark = false,
  hideNav = false,
}: {
  title: string;
  children?: ReactNode;
  dark?: boolean;
  /** Le tableau de bord gérant porte sa propre navigation (barre latérale / barre du bas). */
  hideNav?: boolean;
}) {
  const { t } = useTranslation();
  const user = useAuth((s) => s.user);
  const connected = useSocketStatus();
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  async function confirmAndLogout() {
    setLoggingOut(true);
    try {
      await logout();
    } finally {
      setLoggingOut(false);
      setConfirmLogout(false);
    }
  }

  return (
    <header
      className={`flex h-14 shrink-0 items-center gap-2 px-3 sm:gap-3 sm:px-4 ${
        dark ? "border-b border-slate-800 bg-slate-950 text-slate-100" : "border-b border-slate-200 bg-white"
      }`}
    >
      <span className="flex shrink-0 items-center gap-2">
        <img src="/assets/logoresto.png" alt="Appresto" className="h-9 w-9 rounded-lg object-cover" />
        <span className="hidden text-sm font-black tracking-tight sm:inline">
          APP<span className="text-brand-500">RESTO</span>
        </span>
      </span>
      <h1 className="truncate text-base font-semibold">{title}</h1>
      {user?.role === "ADMIN" && !hideNav && (
        <nav className="hidden gap-1 md:flex">
          {(
            [
              ["/pos/tables", t("nav.floor")],
              ["/kds/kitchen", t("nav.kitchen")],
              ["/cashier/checkout", t("nav.cashier")],
              ["/admin/dashboard", t("nav.admin")],
            ] as const
          ).map(([to, label]) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) =>
                `rounded-lg px-2.5 py-1 text-sm font-medium ${
                  isActive ? "bg-brand-500 text-white" : dark ? "text-slate-400 hover:bg-slate-800" : "text-slate-500 hover:bg-slate-100"
                }`
              }
            >
              {label}
            </NavLink>
          ))}
        </nav>
      )}
      <div className="flex-1" />
      {children}
      <span
        className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
          connected ? "bg-emerald-500/15 text-emerald-600" : "bg-red-500/15 text-red-600"
        }`}
        title={connected ? t("common.realtimeOn") : t("common.realtimeOff")}
      >
        {connected ? <Wifi size={14} /> : <WifiOff size={14} />}
        <span className="hidden lg:inline">{connected ? t("common.online") : t("common.offline")}</span>
      </span>
      {user && (
        <span className="hidden text-sm opacity-70 xl:inline">
          {user.name} · {t(`roles.${user.role}`)}
        </span>
      )}
      <LanguageSwitcher dark={dark} />
      <NotifyToggle tone={dark ? "dark" : "light"} />
      {user && autoLogoutApplies(user.role) && (
        <button
          onClick={() => void lockSession()}
          className={`flex h-11 w-11 items-center justify-center rounded-lg ${dark ? "hover:bg-slate-800" : "hover:bg-slate-100"}`}
          aria-label={t("common.lockScreen")}
          title={t("common.lockScreen")}
        >
          <Lock size={18} />
        </button>
      )}
      <button
        // Jamais de déconnexion directe : confirmation d'abord
        onClick={() => setConfirmLogout(true)}
        className={`flex h-11 w-11 items-center justify-center rounded-lg ${dark ? "hover:bg-slate-800" : "hover:bg-slate-100"}`}
        aria-label={t("common.logout")}
        title={t("common.logout")}
      >
        <LogOut size={18} />
      </button>
      <LogoutConfirmationModal
        open={confirmLogout}
        busy={loggingOut}
        onCancel={() => setConfirmLogout(false)}
        onConfirm={() => void confirmAndLogout()}
      />
    </header>
  );
}
