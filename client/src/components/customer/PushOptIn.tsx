import { useEffect, useState } from "react";
import { BellRing, Check, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { currentLang } from "../../i18n";
import { toast } from "../Toasts";
import { currentSubscription, fetchPushKey, needsHomeScreenOnIos, subscribeTable, unsubscribeTable, webPushSupported } from "../../lib/webPush";

/**
 * « Prévenez-moi quand c'est prêt » : le client reçoit les étapes de ses commandes sur son
 * téléphone, même verrouillé. Affiché seulement si le navigateur et le serveur le permettent ;
 * l'autorisation n'est demandée qu'au toucher du bouton.
 */
export function PushOptIn({ token }: { token: string }) {
  const { t } = useTranslation();
  const [key, setKey] = useState<string | null>(null);
  const [state, setState] = useState<"unknown" | "off" | "on" | "denied">("unknown");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!webPushSupported()) return;
    let cancelled = false;
    void (async () => {
      const k = await fetchPushKey();
      if (cancelled || !k) return;
      setKey(k);
      if (Notification.permission === "denied") return setState("denied");
      setState((await currentSubscription()) ? "on" : "off");
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (!key || state === "unknown") {
    // iPhone sans la page sur l'écran d'accueil : on explique comment l'obtenir
    if (typeof navigator !== "undefined" && needsHomeScreenOnIos() && !webPushSupported()) {
      return <p className="mt-3 rounded-2xl bg-slate-50 px-4 py-3 text-xs text-slate-500 ring-1 ring-slate-200/70">{t("portal.push.iosHint")}</p>;
    }
    return null;
  }

  if (state === "denied") return null;

  if (state === "on") {
    return (
      <div className="mt-3 flex items-center gap-3 rounded-2xl bg-emerald-50 px-4 py-3 text-sm text-emerald-800 ring-1 ring-emerald-200">
        <Check size={18} className="shrink-0" />
        <span className="flex-1">{t("portal.push.enabled")}</span>
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await unsubscribeTable(token);
            setBusy(false);
            setState("off");
          }}
          className="min-h-10 rounded-lg px-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
        >
          {t("portal.push.disable")}
        </button>
      </div>
    );
  }

  return (
    <button
      type="button"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        const result = await subscribeTable(token, key, currentLang() === "en" ? "en" : "fr");
        setBusy(false);
        if (result === "subscribed") {
          setState("on");
          toast.success(t("portal.push.enabled"));
        } else if (result === "denied") {
          setState("denied");
          toast.info(t("portal.push.denied"));
        } else toast.error(t("portal.push.error"));
      }}
      className="mt-3 flex w-full items-center gap-3 rounded-2xl bg-white px-4 py-3 text-left shadow-sm ring-1 ring-brand-200 transition active:scale-[0.99]"
    >
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-500/10 text-brand-600">
        {busy ? <Loader2 size={20} className="animate-spin" /> : <BellRing size={20} />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-semibold text-slate-800">{t("portal.push.title")}</span>
        <span className="block text-xs text-slate-500">{t("portal.push.text")}</span>
      </span>
    </button>
  );
}
