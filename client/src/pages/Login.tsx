import { useState } from "react";
import { useTranslation } from "react-i18next";
import { LanguageSwitcher } from "../components/LanguageSwitcher";
import { loginWithPin } from "../lib/session";
import { PinPad } from "../components/PinPad";

export function Login() {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [submittedName, setSubmittedName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  function startPin(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setError(null);
    setSubmittedName(name.trim());
  }

  async function submit(pin: string) {
    if (!submittedName) return false;
    setLoading(true);
    setError(null);
    try {
      await loginWithPin(submittedName, pin);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="relative flex min-h-full items-center justify-center bg-slate-950 p-4">
      <LanguageSwitcher dark className="absolute right-3 top-3" />
      <div className="w-full max-w-md">
        <div className="mb-8 text-center">
          <span className="rounded-xl bg-brand-500 px-3 py-1.5 text-2xl font-black text-white">RestoApp</span>
          <p className="mt-4 text-slate-400">{submittedName ? t("login.hello", { name: submittedName }) : t("login.whoAreYou")}</p>
        </div>

        {!submittedName ? (
          <form onSubmit={startPin} className="flex flex-col gap-4">
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("login.namePlaceholder")}
              aria-label={t("login.namePlaceholder")}
              className="min-h-14 rounded-2xl bg-slate-800 px-4 text-center text-lg text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-brand-500"
            />
            <button
              type="submit"
              disabled={!name.trim()}
              className="min-h-14 rounded-2xl bg-brand-500 font-semibold text-white hover:bg-brand-600 disabled:bg-slate-700 disabled:text-slate-500"
            >
              {t("login.continue")}
            </button>
          </form>
        ) : (
          <>
            <PinPad onSubmit={submit} loading={loading} />
            <button
              onClick={() => {
                setSubmittedName(null);
                setError(null);
              }}
              className="mx-auto mt-4 block min-h-12 px-4 text-sm font-medium text-slate-400 hover:text-white"
            >
              {t("login.changeProfile")}
            </button>
          </>
        )}

        {error && <p className="mt-4 text-center text-sm font-medium text-red-400" role="alert">{error}</p>}
      </div>
    </div>
  );
}
