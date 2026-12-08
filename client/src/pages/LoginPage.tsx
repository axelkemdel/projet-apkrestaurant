import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertCircle, KeyRound, Loader2, LogIn, ShieldCheck, Shuffle, UserRound, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { LanguageSwitcher } from "../components/LanguageSwitcher";
import { PIN_MAX_LENGTH, PIN_MIN_LENGTH, PinPad } from "../components/PinPad";
import { ApiError } from "../lib/api";
import { loginWithCredentials } from "../lib/session";

const SHUFFLE_PREF = "restoapp-keypad-shuffle";
const RECENT_KEY = "restoapp-recent-usernames";
const RECENT_MAX = 4;
const USERNAME_MIN_LENGTH = 3;

function readShufflePref(): boolean {
  try {
    return localStorage.getItem(SHUFFLE_PREF) !== "off";
  } catch {
    return true;
  }
}

/**
 * Identifiants déjà utilisés avec succès sur CET appareil (jamais une liste venue du
 * serveur) : un serveur qui reprend la même tablette se reconnecte en un toucher + PIN.
 */
function readRecent(): string[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((u): u is string => typeof u === "string").slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

function writeRecent(list: string[]) {
  try {
    if (list.length) localStorage.setItem(RECENT_KEY, JSON.stringify(list));
    else localStorage.removeItem(RECENT_KEY);
  } catch {
    /* liste non mémorisée (navigation privée…) */
  }
}

type FieldErrors = { username?: string; pin?: string };

/**
 * Connexion « Zero-Trust ».
 *  - Aucune liste de comptes venue du serveur : l'employé saisit son identifiant (ou touche
 *    l'un des identifiants déjà utilisés sur cet appareil) puis son code PIN ;
 *  - pavé numérique mélangé par défaut (nouvelle disposition après chaque échec) ;
 *  - message d'erreur unique renvoyé par le serveur (« Identifiants invalides »), qui
 *    ne révèle jamais si l'identifiant existe ; blocage après trop d'essais ;
 *  - aucune inscription : les comptes sont créés par le gérant.
 * Mise en page : une colonne en portrait (téléphone, tablette debout) ; deux colonnes
 * (identifiant | code PIN) dès qu'une tablette ou un poste est en paysage, pour que le
 * pavé reste entièrement visible sans défilement.
 * Après connexion, l'application redirige vers l'écran du rôle (voir App.tsx).
 */
export function LoginPage() {
  const { t } = useTranslation();
  const [username, setUsername] = useState("");
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [loading, setLoading] = useState(false);
  const [shuffle, setShuffle] = useState(readShufflePref);
  const [shuffleKey, setShuffleKey] = useState(0);
  const [shake, setShake] = useState(0);
  const [recent, setRecent] = useState(readRecent);
  const usernameRef = useRef<HTMLInputElement>(null);
  // Garde synchrone : Entrée sur le bouton déclenche aussi l'écouteur clavier du pavé
  const submitting = useRef(false);
  const pinAreaRef = useRef<HTMLDivElement>(null);

  // Identifiant mémorisé : on va droit au code PIN ; sinon le curseur attend l'identifiant
  useEffect(() => {
    if (recent.length === 0) usernameRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const usernameOk = username.trim().length >= USERNAME_MIN_LENGTH;
  const pinOk = pin.length >= PIN_MIN_LENGTH;
  const canSubmit = usernameOk && pinOk && !loading;

  function changeUsername(value: string) {
    setUsername(value.replace(/\s/g, "").slice(0, 32));
    setFieldErrors((f) => ({ ...f, username: undefined }));
    setError(null);
  }

  function changePin(value: string) {
    setPin(value);
    setFieldErrors((f) => ({ ...f, pin: undefined }));
    if (value) setError(null);
  }

  /** Passe au code PIN : le clavier physique alimente alors le pavé. */
  function goToPin() {
    usernameRef.current?.blur();
    pinAreaRef.current?.focus({ preventScroll: true });
  }

  function pickRecent(name: string) {
    changeUsername(name);
    setPin("");
    goToPin();
  }

  function forgetRecent() {
    writeRecent([]);
    setRecent([]);
    usernameRef.current?.focus();
  }

  async function submit() {
    if (submitting.current) return;
    // Champs incomplets : on dit précisément quoi corriger au lieu d'un bouton muet
    if (!usernameOk || !pinOk) {
      setFieldErrors({
        username: usernameOk ? undefined : t("login.usernameRequired", { min: USERNAME_MIN_LENGTH }),
        pin: pinOk ? undefined : t("login.pinRequired", { min: PIN_MIN_LENGTH, max: PIN_MAX_LENGTH }),
      });
      if (!usernameOk) usernameRef.current?.focus();
      setShake((n) => n + 1);
      return;
    }
    const name = username.trim().toLowerCase();
    submitting.current = true;
    setLoading(true);
    setError(null);
    setFieldErrors({});
    try {
      await loginWithCredentials(name, pin);
      writeRecent([name, ...recent.filter((u) => u !== name)].slice(0, RECENT_MAX));
    } catch (e) {
      // Erreur de l'API : message déjà traduit par le serveur ; sinon réseau injoignable
      setError(e instanceof ApiError ? e.message : t("login.network"));
      setPin("");
      setShake((n) => n + 1);
      // Nouvelle disposition des touches après chaque échec
      setShuffleKey((k) => k + 1);
    } finally {
      submitting.current = false;
      setLoading(false);
    }
  }

  function toggleShuffle() {
    setShuffle((on) => {
      try {
        localStorage.setItem(SHUFFLE_PREF, on ? "off" : "on");
      } catch {
        /* préférence non mémorisée */
      }
      return !on;
    });
    setShuffleKey((k) => k + 1);
  }

  const notes = (
    <div className="space-y-1.5 text-xs text-slate-400">
      <p className="flex items-center gap-1.5">
        <ShieldCheck size={14} className="shrink-0 text-emerald-400" /> {t("login.secure")}
      </p>
      <p>{t("login.forgot")}</p>
      <p>{t("login.closedRegistration")}</p>
    </div>
  );

  return (
    // Identité Appresto : photo de salle en fond, voile sombre flouté et lueur orange discrète
    <div
      className="relative min-h-dvh overflow-hidden bg-slate-950 bg-cover bg-center bg-no-repeat text-slate-100"
      style={{ backgroundImage: "url(/assets/arrierreplanresto.png)" }}
    >
      <div className="absolute inset-0 bg-slate-950/80 backdrop-blur-md" aria-hidden="true" />
      <div
        className="pointer-events-none absolute -top-40 left-1/2 h-[28rem] w-[46rem] -translate-x-1/2 rounded-full bg-orange-600/20 blur-3xl"
        aria-hidden="true"
      />
      <div
        className="pointer-events-none absolute -bottom-48 -right-32 h-96 w-96 rounded-full bg-amber-500/10 blur-3xl"
        aria-hidden="true"
      />

      <LanguageSwitcher glass className="absolute right-3 top-3 z-10" />

      <main className="relative flex min-h-dvh items-center justify-center px-4 py-16 landscape:py-6">
        <motion.div
          key={shake}
          animate={shake ? { x: [0, -10, 10, -6, 6, 0] } : undefined}
          transition={{ duration: 0.35 }}
          className="w-full max-w-md overflow-hidden rounded-3xl border border-white/10 bg-slate-900/75 shadow-2xl shadow-black/50 ring-1 ring-orange-500/10 backdrop-blur-xl md:landscape:max-w-4xl"
        >
          <form
            noValidate
            autoComplete="off"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
            className="grid grid-cols-1 md:landscape:grid-cols-2"
          >
            {/* ── Colonne 1 : identité + identifiant ─────────────────────────────── */}
            <section className="flex min-w-0 flex-col gap-6 p-6 sm:p-8 md:landscape:border-r md:landscape:border-white/10">
              <header className="flex items-center gap-4">
                <img
                  src="/assets/logoresto.png"
                  alt="Appresto"
                  className="h-16 w-16 shrink-0 rounded-2xl shadow-lg shadow-orange-600/20 ring-1 ring-white/10 sm:h-20 sm:w-20"
                />
                <div className="min-w-0">
                  <h1 className="text-2xl font-bold tracking-tight text-white">{t("login.title")}</h1>
                  <p className="mt-1 text-sm leading-snug text-slate-300">{t("login.subtitle")}</p>
                </div>
              </header>

              <div>
                <label htmlFor="login-username" className="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-200">
                  <StepBadge n={1} done={usernameOk} />
                  {t("login.username")}
                </label>
                <div
                  className={`flex items-center gap-2 rounded-2xl border bg-slate-950/70 px-4 transition focus-within:ring-4 ${
                    fieldErrors.username
                      ? "border-red-500/80 focus-within:ring-red-500/25"
                      : "border-slate-700 focus-within:border-orange-500 focus-within:ring-orange-500/25"
                  }`}
                >
                  <UserRound size={20} className="shrink-0 text-slate-500" aria-hidden="true" />
                  <input
                    ref={usernameRef}
                    id="login-username"
                    name="username"
                    value={username}
                    onChange={(e) => changeUsername(e.target.value)}
                    // Entrée : PIN déjà saisi → connexion ; sinon on passe au code PIN
                    onKeyDown={(e) => {
                      if (e.key !== "Enter") return;
                      e.preventDefault();
                      if (pinOk) void submit();
                      else goToPin();
                    }}
                    disabled={loading}
                    aria-invalid={Boolean(fieldErrors.username)}
                    aria-describedby={fieldErrors.username ? "login-username-error" : undefined}
                    autoComplete="username"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    enterKeyHint="next"
                    placeholder={t("login.usernamePlaceholder")}
                    className="min-h-14 min-w-0 flex-1 bg-transparent text-lg text-white outline-none placeholder:text-slate-500 disabled:opacity-60"
                  />
                  {username && !loading && (
                    <button
                      type="button"
                      onClick={() => {
                        changeUsername("");
                        usernameRef.current?.focus();
                      }}
                      aria-label={t("login.clearUsername")}
                      className="-mr-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-slate-400 hover:bg-white/5 hover:text-white"
                    >
                      <X size={18} />
                    </button>
                  )}
                </div>
                <FieldError id="login-username-error" message={fieldErrors.username} />
              </div>

              {recent.length > 0 && (
                <div>
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span id="login-recent" className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                      {t("login.recent")}
                    </span>
                    <button
                      type="button"
                      onClick={forgetRecent}
                      className="min-h-9 rounded-lg px-2 text-xs font-medium text-slate-400 hover:bg-white/5 hover:text-slate-200"
                    >
                      {t("login.forgetRecent")}
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-2" role="group" aria-labelledby="login-recent">
                    {recent.map((name) => {
                      const active = username.toLowerCase() === name;
                      return (
                        <button
                          key={name}
                          type="button"
                          onClick={() => pickRecent(name)}
                          disabled={loading}
                          aria-pressed={active}
                          className={`flex min-h-12 items-center gap-2.5 rounded-2xl border py-1.5 pl-1.5 pr-4 text-base font-medium transition active:scale-95 ${
                            active
                              ? "border-orange-500 bg-orange-500/15 text-white"
                              : "border-slate-700 bg-slate-800/60 text-slate-200 hover:border-slate-500"
                          }`}
                        >
                          <span
                            className={`flex h-9 w-9 items-center justify-center rounded-xl text-sm font-bold uppercase ${
                              active ? "bg-orange-500 text-white" : "bg-slate-700 text-slate-200"
                            }`}
                            aria-hidden="true"
                          >
                            {name.slice(0, 1)}
                          </span>
                          {name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* En paysage, les mentions restent dans la colonne de gauche */}
              <div className="mt-auto hidden md:landscape:block">{notes}</div>
            </section>

            {/* ── Colonne 2 : code PIN + validation ──────────────────────────────── */}
            <section className="flex min-w-0 flex-col gap-4 border-t border-white/10 bg-slate-950/30 p-6 sm:p-8 md:landscape:border-t-0">
              <div className="flex items-center justify-between gap-2">
                <span id="login-pin-label" className="flex items-center gap-2 text-sm font-semibold text-slate-200">
                  <StepBadge n={2} done={pinOk} />
                  <KeyRound size={16} className="text-slate-500" aria-hidden="true" />
                  {t("login.pin")}
                </span>
                <button
                  type="button"
                  onClick={toggleShuffle}
                  aria-pressed={shuffle}
                  title={t("login.shuffleHint")}
                  className={`flex min-h-11 items-center gap-1.5 rounded-xl px-3 text-xs font-semibold transition ${
                    shuffle ? "bg-orange-500/15 text-orange-300" : "text-slate-400 hover:bg-white/5 hover:text-slate-200"
                  }`}
                >
                  <Shuffle size={14} /> {t("login.shuffle")}
                </button>
              </div>

              {/* Zone focalisable : après l'identifiant, le clavier physique saisit le PIN ici */}
              <div
                ref={pinAreaRef}
                tabIndex={-1}
                role="group"
                aria-labelledby="login-pin-label"
                aria-describedby={fieldErrors.pin ? "login-pin-error" : undefined}
                className="-mx-2 rounded-2xl p-2 pt-3 outline-none ring-orange-500/30 focus-visible:ring-2"
              >
                <PinPad
                  value={pin}
                  onChange={changePin}
                  onSubmit={() => void submit()}
                  canSubmit={canSubmit}
                  maxLength={PIN_MAX_LENGTH}
                  loading={loading}
                  shuffle={shuffle}
                  shuffleKey={shuffleKey}
                  brand
                />
                <FieldError id="login-pin-error" message={fieldErrors.pin} center />
              </div>

              <button
                type="submit"
                disabled={loading}
                aria-busy={loading}
                className={`mx-auto flex min-h-14 w-full max-w-xs items-center justify-center gap-2 rounded-2xl text-lg font-semibold text-white shadow-lg transition active:scale-[0.98] disabled:cursor-wait ${
                  canSubmit || loading
                    ? "bg-gradient-to-r from-orange-500 to-amber-500 shadow-orange-600/30 hover:brightness-110"
                    : "bg-slate-800 text-slate-300 shadow-none hover:bg-slate-700"
                }`}
              >
                {loading ? <Loader2 size={20} className="animate-spin" /> : <LogIn size={20} />}
                {loading ? t("login.submitting") : t("login.submit")}
              </button>

              <AnimatePresence initial={false}>
                {error && (
                  <motion.p
                    initial={{ opacity: 0, y: -4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0 }}
                    role="alert"
                    className="mx-auto flex w-full max-w-xs items-start gap-2 rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2.5 text-sm font-medium text-red-200"
                  >
                    <AlertCircle size={18} className="mt-0.5 shrink-0 text-red-400" aria-hidden="true" />
                    {error}
                  </motion.p>
                )}
              </AnimatePresence>
            </section>
          </form>

          {/* En portrait, les mentions passent sous le pavé */}
          <div className="border-t border-white/10 px-6 py-4 sm:px-8 md:landscape:hidden">{notes}</div>
        </motion.div>
      </main>
    </div>
  );
}

/** Pastille d'étape (1 identifiant, 2 code PIN), verte une fois l'étape complète. */
function StepBadge({ n, done }: { n: number; done: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold transition-colors ${
        done ? "bg-emerald-500 text-white" : "bg-orange-500/20 text-orange-300"
      }`}
    >
      {n}
    </span>
  );
}

function FieldError({ id, message, center = false }: { id: string; message?: string; center?: boolean }) {
  if (!message) return null;
  return (
    <p id={id} className={`mt-2 flex items-center gap-1.5 text-sm font-medium text-red-300 ${center ? "justify-center" : ""}`}>
      <AlertCircle size={15} className="shrink-0" aria-hidden="true" />
      {message}
    </p>
  );
}
