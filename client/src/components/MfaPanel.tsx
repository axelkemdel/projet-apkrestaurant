import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import QRCode from "qrcode";
import { AlertCircle, ArrowLeft, Check, Copy, KeyRound, LifeBuoy, Loader2, Printer, ShieldCheck, Smartphone } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../lib/api";
import { completeLogin, mfaConfirmEnrollment, mfaStartEnrollment, mfaVerify, type MfaStage } from "../lib/session";
import { toast } from "./Toasts";
import type { User } from "../types";

const errorText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/**
 * Second facteur des gérants, affiché sur l'écran de connexion après un PIN correct :
 *  - « verify » : code à 6 chiffres de Google Authenticator, ou code de secours ;
 *  - « enroll » : activation obligatoire (QR code à scanner, premier code), puis les
 *    8 codes de secours, affichés une seule fois, avant d'entrer dans l'application.
 */
export function MfaPanel({ stage, onCancel }: { stage: MfaStage; onCancel: () => void }) {
  const [recovery, setRecovery] = useState<{ user: User; codes: string[] } | null>(null);
  if (recovery) return <RecoveryCodes codes={recovery.codes} onDone={() => completeLogin(recovery.user)} />;
  return stage === "verify" ? <VerifyStep onCancel={onCancel} /> : <EnrollStep onCancel={onCancel} onEnrolled={(user, codes) => setRecovery({ user, codes })} />;
}

// ---------------------------------------------------------------------------
// Vérification
// ---------------------------------------------------------------------------

function VerifyStep({ onCancel }: { onCancel: () => void }) {
  const { t } = useTranslation();
  const [useRecovery, setUseRecovery] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const busy = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => inputRef.current?.focus(), [useRecovery]);

  async function submit(value = code) {
    if (busy.current) return;
    const clean = value.replace(/\s/g, "");
    if (useRecovery ? clean.replace(/-/g, "").length < 10 : clean.length !== 6) {
      setError(t(useRecovery ? "mfa.recoveryRequired" : "mfa.codeRequired"));
      return;
    }
    busy.current = true;
    setLoading(true);
    setError(null);
    try {
      const r = await mfaVerify(clean);
      if (r.recoveryCodesLeft !== undefined) toast.info(t("mfa.recoveryLeft", { count: r.recoveryCodesLeft }));
    } catch (e) {
      setError(errorText(e, t("login.network")));
      setCode("");
      inputRef.current?.focus();
    } finally {
      busy.current = false;
      setLoading(false);
    }
  }

  return (
    <PanelLayout
      icon={<ShieldCheck size={26} />}
      title={t("mfa.verifyTitle")}
      intro={t(useRecovery ? "mfa.recoveryHint" : "mfa.verifyHint")}
      onCancel={onCancel}
    >
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="flex flex-col gap-4"
      >
        <label htmlFor="mfa-code" className="text-sm font-semibold text-slate-200">
          {t(useRecovery ? "mfa.recoveryLabel" : "mfa.codeLabel")}
        </label>
        {useRecovery ? (
          <input
            ref={inputRef}
            id="mfa-code"
            value={code}
            onChange={(e) => {
              setCode(e.target.value.toUpperCase().replace(/[^0-9A-Z-]/g, "").slice(0, 11));
              setError(null);
            }}
            disabled={loading}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder="XXXXX-XXXXX"
            aria-invalid={Boolean(error)}
            className="min-h-16 rounded-2xl border border-slate-700 bg-slate-950/70 px-4 text-center font-mono text-2xl tracking-[0.2em] text-white outline-none transition placeholder:text-slate-600 focus:border-orange-500 focus:ring-4 focus:ring-orange-500/25"
          />
        ) : (
          <CodeInput
            inputRef={inputRef}
            value={code}
            disabled={loading}
            invalid={Boolean(error)}
            onChange={(v) => {
              setCode(v);
              setError(null);
              if (v.length === 6) void submit(v);
            }}
          />
        )}
        <SubmitButton loading={loading} label={t("mfa.verify")} loadingLabel={t("mfa.verifying")} />
        <ErrorAlert message={error} />
        <button
          type="button"
          onClick={() => {
            setUseRecovery((v) => !v);
            setCode("");
            setError(null);
          }}
          className="mx-auto flex min-h-11 items-center gap-2 rounded-xl px-3 text-sm font-medium text-orange-300 hover:bg-white/5"
        >
          {useRecovery ? <Smartphone size={16} /> : <LifeBuoy size={16} />}
          {t(useRecovery ? "mfa.useApp" : "mfa.useRecovery")}
        </button>
        <p className="text-center text-xs text-slate-400">{t("mfa.trustNote")}</p>
      </form>
    </PanelLayout>
  );
}

// ---------------------------------------------------------------------------
// Activation
// ---------------------------------------------------------------------------

function EnrollStep({ onCancel, onEnrolled }: { onCancel: () => void; onEnrolled: (user: User, codes: string[]) => void }) {
  const { t } = useTranslation();
  const [setup, setSetup] = useState<{ secret: string; qr: string; uri: string } | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const busy = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    mfaStartEnrollment()
      .then(async ({ secret, otpauthUrl }) => {
        const qr = await QRCode.toDataURL(otpauthUrl, { margin: 1, width: 240, errorCorrectionLevel: "M", color: { dark: "#0f172a", light: "#ffffff" } });
        if (!cancelled) setSetup({ secret, qr, uri: otpauthUrl });
      })
      .catch((e) => !cancelled && setError(errorText(e, t("login.network"))));
    return () => {
      cancelled = true;
    };
  }, [t]);

  async function submit(value = code) {
    if (busy.current || !setup) return;
    if (value.length !== 6) return setError(t("mfa.codeRequired"));
    busy.current = true;
    setLoading(true);
    setError(null);
    try {
      const r = await mfaConfirmEnrollment(value);
      onEnrolled(r.user, r.recoveryCodes);
    } catch (e) {
      setError(errorText(e, t("login.network")));
      setCode("");
      inputRef.current?.focus();
    } finally {
      busy.current = false;
      setLoading(false);
    }
  }

  // Clé groupée par 4 pour la saisie manuelle (« ABCD EFGH … »)
  const groupedSecret = setup?.secret.replace(/(.{4})/g, "$1 ").trim();

  return (
    <PanelLayout icon={<Smartphone size={26} />} title={t("mfa.enrollTitle")} intro={t("mfa.enrollIntro")} onCancel={onCancel} wide>
      {/* Paysage : étapes + code à gauche, QR code + clé à droite ; portrait : étapes, QR code, code */}
      <div className="grid gap-5 md:landscape:grid-cols-2 md:landscape:gap-x-8">
        <ol className="flex flex-col gap-3 text-sm text-slate-200">
          {(["mfa.step1", "mfa.step2", "mfa.step3"] as const).map((key, i) => (
            <li key={key} className="flex gap-3">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-orange-500/20 text-xs font-bold text-orange-300">{i + 1}</span>
              <span className="pt-1 leading-snug">{t(key)}</span>
            </li>
          ))}
        </ol>

        <div className="flex flex-col items-center gap-3 md:landscape:row-span-2">
          <div className="flex h-56 w-56 items-center justify-center rounded-2xl bg-white p-2 shadow-lg md:landscape:h-52 md:landscape:w-52">
            {setup ? <img src={setup.qr} alt={t("mfa.qrAlt")} className="h-full w-full" /> : <Loader2 className="animate-spin text-slate-400" />}
          </div>
          {setup && (
            // Activation depuis le téléphone lui-même : impossible de scanner son propre écran,
            // le lien otpauth:// ouvre directement l'application d'authentification
            <a
              href={setup.uri}
              className="flex min-h-12 w-full max-w-xs items-center justify-center gap-2 rounded-xl border border-orange-500/40 bg-orange-500/10 px-3 text-sm font-semibold text-orange-200 sm:hidden"
            >
              <Smartphone size={16} /> {t("mfa.openInApp")}
            </a>
          )}
          {setup && (
            <div className="w-full max-w-xs rounded-2xl border border-white/10 bg-slate-950/50 p-3">
              <p className="text-xs text-slate-400">{t("mfa.manualEntry")}</p>
              <div className="mt-1.5 flex items-center gap-2">
                <code className="min-w-0 flex-1 break-all font-mono text-sm tracking-wider text-white">{groupedSecret}</code>
                <CopyButton text={setup.secret} label={t("mfa.copyKey")} done={t("mfa.keyCopied")} />
              </div>
            </div>
          )}
        </div>

        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
          className="mx-auto flex w-full max-w-xs flex-col gap-3 md:landscape:mx-0 md:landscape:max-w-none"
        >
          <label htmlFor="mfa-code" className="text-sm font-semibold text-slate-200">
            {t("mfa.codeLabel")}
          </label>
          <CodeInput
            inputRef={inputRef}
            value={code}
            disabled={loading || !setup}
            invalid={Boolean(error)}
            onChange={(v) => {
              setCode(v);
              setError(null);
              if (v.length === 6) void submit(v);
            }}
          />
          <SubmitButton loading={loading} disabled={!setup} label={t("mfa.activate")} loadingLabel={t("mfa.verifying")} />
          <ErrorAlert message={error} />
        </form>
      </div>
    </PanelLayout>
  );
}

// ---------------------------------------------------------------------------
// Codes de secours (affichés une seule fois)
// ---------------------------------------------------------------------------

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const { t } = useTranslation();
  const [acknowledged, setAcknowledged] = useState(false);
  const text = codes.join("\n");

  function print() {
    const w = window.open("", "_blank", "width=420,height=600");
    if (!w) return;
    const doc = w.document;
    doc.title = t("mfa.recoveryTitle");
    const h = doc.createElement("h1");
    h.textContent = `Appresto — ${t("mfa.recoveryTitle")}`;
    h.style.cssText = "font:600 18px system-ui;margin:0 0 12px";
    const pre = doc.createElement("pre");
    pre.textContent = text;
    pre.style.cssText = "font:20px/1.8 ui-monospace,monospace;letter-spacing:.1em";
    doc.body.append(h, pre);
    w.print();
  }

  return (
    <PanelLayout icon={<KeyRound size={26} />} title={t("mfa.recoveryTitle")} intro={t("mfa.recoveryIntro")}>
      <ul className="grid grid-cols-2 gap-2 rounded-2xl border border-white/10 bg-slate-950/60 p-4 font-mono text-base tracking-wider text-white sm:text-lg">
        {codes.map((c) => (
          <li key={c} className="text-center">
            {c}
          </li>
        ))}
      </ul>
      <div className="mt-3 flex gap-2">
        <CopyButton text={text} label={t("mfa.copyCodes")} done={t("mfa.codesCopied")} wide />
        <button
          type="button"
          onClick={print}
          className="flex min-h-12 flex-1 items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-800/60 text-sm font-semibold text-slate-100 hover:border-slate-500"
        >
          <Printer size={16} /> {t("mfa.print")}
        </button>
      </div>
      <label className="mt-5 flex min-h-12 cursor-pointer items-center gap-3 rounded-xl px-1 text-sm text-slate-200">
        <input
          type="checkbox"
          checked={acknowledged}
          onChange={(e) => setAcknowledged(e.target.checked)}
          className="h-6 w-6 shrink-0 accent-orange-500"
        />
        {t("mfa.acknowledge")}
      </label>
      <button
        type="button"
        disabled={!acknowledged}
        onClick={onDone}
        className="mt-3 flex min-h-14 w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-orange-500 to-amber-500 text-lg font-semibold text-white shadow-lg shadow-orange-600/30 transition hover:brightness-110 disabled:from-slate-800 disabled:to-slate-800 disabled:text-slate-500 disabled:shadow-none"
      >
        <Check size={20} /> {t("mfa.continue")}
      </button>
    </PanelLayout>
  );
}

// ---------------------------------------------------------------------------
// Éléments communs
// ---------------------------------------------------------------------------

function PanelLayout({
  icon,
  title,
  intro,
  onCancel,
  wide = false,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  intro: string;
  onCancel?: () => void;
  wide?: boolean;
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className={`w-full p-6 sm:p-8 md:landscape:py-6 ${wide ? "" : "mx-auto max-w-md"}`}>
      {onCancel && (
        <button
          type="button"
          onClick={onCancel}
          className="-ml-2 mb-3 flex min-h-11 items-center gap-1.5 rounded-xl px-2 text-sm font-medium text-slate-400 hover:bg-white/5 hover:text-white"
        >
          <ArrowLeft size={16} /> {t("mfa.back")}
        </button>
      )}
      <header className="mb-5 flex items-start gap-4">
        <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-orange-500/15 text-orange-400 ring-1 ring-orange-500/20">{icon}</span>
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight text-white">{title}</h1>
          <p className="mt-1 text-sm leading-snug text-slate-300">{intro}</p>
        </div>
      </header>
      {children}
    </div>
  );
}

/** Champ unique, chiffres seulement, avec suggestion du code par le système (« one-time-code »). */
function CodeInput({
  inputRef,
  value,
  onChange,
  disabled,
  invalid,
}: {
  inputRef: React.RefObject<HTMLInputElement | null>;
  value: string;
  onChange: (v: string) => void;
  disabled: boolean;
  invalid: boolean;
}) {
  return (
    <input
      ref={inputRef}
      id="mfa-code"
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
      disabled={disabled}
      inputMode="numeric"
      autoComplete="one-time-code"
      pattern="[0-9]*"
      maxLength={6}
      placeholder="000000"
      aria-invalid={invalid}
      className={`min-h-14 w-full rounded-2xl border bg-slate-950/70 px-4 text-center font-mono text-3xl tracking-[0.5em] text-white outline-none transition placeholder:text-slate-700 focus:ring-4 disabled:opacity-60 ${
        invalid ? "border-red-500/80 focus:ring-red-500/25" : "border-slate-700 focus:border-orange-500 focus:ring-orange-500/25"
      }`}
    />
  );
}

function SubmitButton({ loading, disabled = false, label, loadingLabel }: { loading: boolean; disabled?: boolean; label: string; loadingLabel: string }) {
  return (
    <button
      type="submit"
      disabled={loading || disabled}
      aria-busy={loading}
      className="flex min-h-14 w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-orange-500 to-amber-500 text-lg font-semibold text-white shadow-lg shadow-orange-600/30 transition hover:brightness-110 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60"
    >
      {loading ? <Loader2 size={20} className="animate-spin" /> : <ShieldCheck size={20} />}
      {loading ? loadingLabel : label}
    </button>
  );
}

function ErrorAlert({ message }: { message: string | null }) {
  return (
    <AnimatePresence initial={false}>
      {message && (
        <motion.p
          initial={{ opacity: 0, y: -4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0 }}
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2.5 text-sm font-medium text-red-200"
        >
          <AlertCircle size={18} className="mt-0.5 shrink-0 text-red-400" aria-hidden="true" />
          {message}
        </motion.p>
      )}
    </AnimatePresence>
  );
}

function CopyButton({ text, label, done, wide = false }: { text: string; label: string; done: string; wide?: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() =>
        void navigator.clipboard
          ?.writeText(text)
          .then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          })
          .catch(() => {})
      }
      aria-label={label}
      title={label}
      className={`flex min-h-12 items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-800/60 text-sm font-semibold text-slate-100 hover:border-slate-500 ${
        wide ? "flex-1" : "w-12 shrink-0"
      }`}
    >
      {copied ? <Check size={16} className="text-emerald-400" /> : <Copy size={16} />}
      {wide && (copied ? done : label)}
    </button>
  );
}
