import { Bell, BellOff } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNotifyPrefs } from "../lib/notify";

/**
 * Son + vibration des notifications, par appareil (mémorisé). À l'activation, un son
 * d'essai est joué : le geste débloque l'audio du navigateur.
 */
export function NotifyToggle({ tone = "light" }: { tone?: "light" | "dark" }) {
  const { t } = useTranslation();
  const enabled = useNotifyPrefs((s) => s.enabled);
  const setEnabled = useNotifyPrefs((s) => s.setEnabled);
  const label = enabled ? t("notify.disable") : t("notify.enable");
  const base = "flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition";
  const colors =
    tone === "dark"
      ? enabled
        ? "text-slate-300 hover:bg-slate-800 hover:text-white"
        : "bg-amber-500/15 text-amber-300 hover:bg-amber-500/25"
      : enabled
        ? "text-slate-500 hover:bg-slate-100 hover:text-slate-900"
        : "bg-amber-50 text-amber-700 hover:bg-amber-100";
  return (
    <button type="button" onClick={() => setEnabled(!enabled)} aria-pressed={enabled} aria-label={label} title={label} className={`${base} ${colors}`}>
      {enabled ? <Bell size={20} /> : <BellOff size={20} />}
    </button>
  );
}
