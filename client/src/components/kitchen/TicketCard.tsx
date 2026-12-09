import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { CheckCircle2, Clock, Flame, HandPlatter, Languages, Loader2, Martini, Minus, Plus, QrCode, ShoppingBag, Timer, Undo2, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { formatElapsed, formatTime, minutesSince } from "../../lib/format";
import { itemName, modifiersText, orderLang, quickNotesText } from "../../lib/localize";
import type { Lang, Order, OrderStatus, Station } from "../../types";

/** Code couleur d'ancienneté : vert < 10 min, orange < 20 min, rouge ≥ 20 min. */
export function ageLevel(minutes: number): "ok" | "warn" | "late" {
  if (minutes < 10) return "ok";
  if (minutes < 20) return "warn";
  return "late";
}

const ageStyle = {
  ok: { bar: "bg-emerald-500", text: "text-emerald-400", ring: "ring-emerald-500/30" },
  warn: { bar: "bg-amber-500", text: "text-amber-400", ring: "ring-amber-500/40" },
  late: { bar: "bg-red-600", text: "text-red-400", ring: "ring-red-500/60" },
};

const actions: Partial<Record<OrderStatus, { next: OrderStatus; label: "kds.start" | "kds.ready" | "kds.served"; Icon: typeof Flame; cls: string }>> = {
  PENDING: { next: "PREPARING", label: "kds.start", Icon: Flame, cls: "bg-amber-500 hover:bg-amber-400 text-slate-950" },
  PREPARING: { next: "READY", label: "kds.ready", Icon: CheckCircle2, cls: "bg-emerald-500 hover:bg-emerald-400 text-slate-950" },
  READY: { next: "SERVED", label: "kds.served", Icon: HandPlatter, cls: "bg-sky-500 hover:bg-sky-400 text-slate-950" },
};

const VIEW_IN: Record<Lang, "kds.viewInFr" | "kds.viewInEn"> = { fr: "kds.viewInFr", en: "kds.viewInEn" };
const FROM: Record<Lang, "kds.fromFr" | "kds.fromEn"> = { fr: "kds.fromFr", en: "kds.fromEn" };

export function TicketCard({
  order,
  now,
  station,
  busy,
  isNew,
  onAction,
  onEta,
  displayLang,
}: {
  order: Order;
  now: number;
  station: Station | "ALL";
  busy: boolean;
  isNew: boolean;
  /** `prepMinutes` : durée annoncée au lancement (compte à rebours) */
  onAction: (order: Order, status: OrderStatus, prepMinutes?: number) => void;
  /** Minuteur ajusté : prêt dans `minutes` à partir de maintenant */
  onEta: (order: Order, minutes: number) => void;
  /** Langue d'affichage du contenu du bon (réglage de l'écran) ; basculable par bon */
  displayLang: Lang;
}) {
  const { t } = useTranslation();
  const original = orderLang(order.language);
  // Bascule de traduction propre à ce bon (ex. bon pris en anglais → lu en français)
  const [contentLang, setContentLang] = useState<Lang>(displayLang);
  useEffect(() => setContentLang(displayLang), [displayLang]);
  const otherLang: Lang = contentLang === "fr" ? "en" : "fr";
  const translated = contentLang !== original;

  // Une fois prête, le chrono s'arrête : on mesure le temps de préparation
  const reference = order.status === "READY" && order.readyAt ? new Date(order.readyAt).getTime() : now;
  const minutes = minutesSince(order.createdAt, reference);
  const level = order.status === "READY" ? "ok" : ageLevel(minutes);
  const style = ageStyle[level];
  const items = station === "ALL" ? order.items : order.items.filter((i) => i.station === station);
  const action = actions[order.status];
  // Choix de la durée : au lancement (« start ») ou pour régler le minuteur en cours (« adjust »)
  const [picker, setPicker] = useState<"start" | "adjust" | null>(null);
  const deadline = order.status === "PREPARING" && order.estimatedReadyAt ? new Date(order.estimatedReadyAt).getTime() : null;
  const remainingMin = deadline ? Math.max(0, Math.ceil((deadline - now) / 60_000)) : 0;

  return (
    <motion.article
      layout
      initial={{ opacity: 0, scale: 0.9, y: -12 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.9 }}
      transition={{ type: "spring", damping: 24, stiffness: 300 }}
      className={`overflow-hidden rounded-xl bg-slate-800 ring-2 ${style.ring} ${isNew ? "animate-pulse" : ""} ${
        level === "late" && order.status !== "READY" ? "shadow-lg shadow-red-900/40" : ""
      }`}
    >
      <div className={`h-1.5 ${style.bar}`} />
      <header className="flex items-start justify-between gap-2 px-3 pt-2.5">
        <div>
          <div className="flex items-center gap-2 text-xl font-bold text-white">
            {order.table ? (
              t("common.table", { number: order.table.number })
            ) : (
              <>
                <ShoppingBag size={18} /> {t("common.takeaway")}
              </>
            )}
            {order.source === "CUSTOMER" && (
              <span className="flex items-center rounded bg-violet-500/20 px-1.5 py-0.5 text-violet-300" title={t("kds.qrOrder")} aria-label={t("kds.qrOrder")}>
                <QrCode size={14} />
              </span>
            )}
            {order.language === "EN" && (
              <span className="rounded bg-sky-500/20 px-1.5 py-0.5 text-[11px] font-bold text-sky-300" title={t("kds.takenInEnglish")}>
                EN
              </span>
            )}
          </div>
          <div className="text-xs text-slate-400">
            {t("common.ticket", { number: order.number })} · {order.server?.name ?? t("common.qrGuest")} · {formatTime(order.createdAt)}
          </div>
        </div>
        <div className={`flex items-center gap-1 font-mono text-lg font-bold tabular-nums ${style.text}`}>
          <Clock size={16} />
          {order.status === "READY" ? `${minutes} min` : formatElapsed(order.createdAt, now)}
        </div>
      </header>

      {/* Bascule rapide FR ⇄ EN du contenu du bon (noms, options, notes rapides) */}
      <div className="flex items-center gap-2 px-3 pt-2">
        <button
          onClick={() => setContentLang(otherLang)}
          className={`flex min-h-10 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold ${
            translated ? "bg-sky-500/20 text-sky-200" : "bg-slate-700 text-slate-300 hover:bg-slate-600"
          }`}
          aria-pressed={translated}
        >
          <Languages size={14} />
          {t(VIEW_IN[otherLang])}
        </button>
        {translated && <span className="text-[11px] text-slate-400">{t(FROM[original])}</span>}
      </div>

      <ul className="space-y-1.5 px-3 py-3" lang={contentLang}>
        {items.map((i) => {
          const details = modifiersText(i.modifiers, contentLang);
          const quick = quickNotesText(i.quickNotes, t, contentLang);
          return (
            <li key={i.id} className="text-slate-100">
              <div className="flex gap-2">
                <span className="min-w-7 rounded bg-slate-700 text-center font-bold">{i.quantity}</span>
                <span className="flex-1 font-semibold leading-tight">
                  {itemName(i, contentLang)}
                  {station === "ALL" && i.station === "BAR" && <Martini size={14} className="ml-1 inline text-sky-400" />}
                </span>
              </div>
              {details && <div className="ml-9 text-sm text-slate-300">{details}</div>}
              {quick && <div className="ml-9 text-sm font-semibold text-amber-300">⚠ {quick}</div>}
              {i.notes && (
                <div className="ml-9 text-sm font-semibold text-amber-200" lang={original}>
                  📝 {i.notes}
                  {translated && <span className="ml-1 text-[11px] font-normal text-slate-400">({t("kds.freeTextNotTranslated")})</span>}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {order.customerNote && <p className="mx-3 mb-3 rounded bg-amber-500/15 px-2 py-1 text-sm text-amber-200">{order.customerNote}</p>}

      {deadline !== null && !picker && (
        <Countdown
          deadline={deadline}
          total={(order.prepMinutes ?? remainingMin) * 60_000}
          now={now}
          busy={busy}
          onAddFive={() => onEta(order, remainingMin + 5)}
          onEdit={() => setPicker("adjust")}
        />
      )}
      {order.status === "PREPARING" && deadline === null && !picker && (
        <button
          onClick={() => setPicker("adjust")}
          className="mx-3 mb-3 flex min-h-11 w-[calc(100%-1.5rem)] items-center justify-center gap-2 rounded-lg border border-dashed border-slate-600 text-sm font-semibold text-slate-300 hover:border-slate-400"
        >
          <Timer size={16} /> {t("kds.prep.addTimer")}
        </button>
      )}
      {picker && (
        <PrepPicker
          mode={picker}
          busy={busy}
          onPick={(minutes) => {
            setPicker(null);
            if (picker === "start") onAction(order, "PREPARING", minutes);
            else onEta(order, minutes);
          }}
          onWithoutTimer={
            picker === "start"
              ? () => {
                  setPicker(null);
                  onAction(order, "PREPARING");
                }
              : undefined
          }
          onCancel={() => setPicker(null)}
        />
      )}

      <footer className={`flex gap-2 px-3 pb-3 ${picker ? "hidden" : ""}`}>
        {order.status === "READY" && (
          <button
            onClick={() => onAction(order, "PREPARING")}
            disabled={busy}
            className="min-h-12 min-w-12 rounded-lg bg-slate-700 px-3 text-slate-300 hover:bg-slate-600"
            aria-label={t("kds.backToPreparing")}
            title={t("kds.backToPreparing")}
          >
            <Undo2 size={18} />
          </button>
        )}
        {action && (
          <button
            // Lancer : la cuisine annonce d'abord le temps de préparation
            onClick={() => (order.status === "PENDING" ? setPicker("start") : onAction(order, action.next))}
            disabled={busy}
            className={`flex min-h-12 flex-1 items-center justify-center gap-2 rounded-lg text-base font-bold disabled:opacity-60 ${action.cls}`}
          >
            {busy ? <Loader2 size={18} className="animate-spin" /> : <action.Icon size={18} />}
            {t(action.label)}
          </button>
        )}
      </footer>
    </motion.article>
  );
}

const PRESETS = [5, 10, 15, 20, 30, 45];

/** Choix rapide de la durée de préparation : un toucher sur une durée lance le bon. */
function PrepPicker({
  mode,
  busy,
  onPick,
  onWithoutTimer,
  onCancel,
}: {
  mode: "start" | "adjust";
  busy: boolean;
  onPick: (minutes: number) => void;
  onWithoutTimer?: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [custom, setCustom] = useState(25);
  const step = (d: number) => setCustom((m) => Math.min(180, Math.max(1, m + d)));
  return (
    <div className="mx-3 mb-3 rounded-xl bg-slate-900/70 p-3 ring-1 ring-amber-500/40" role="group" aria-label={t(mode === "start" ? "kds.prep.question" : "kds.prep.adjustQuestion")}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-sm font-bold text-amber-300">
          <Timer size={16} /> {t(mode === "start" ? "kds.prep.question" : "kds.prep.adjustQuestion")}
        </span>
        <button onClick={onCancel} className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white" aria-label={t("common.cancel")}>
          <X size={16} />
        </button>
      </div>
      <div className="grid grid-cols-3 gap-2">
        {PRESETS.map((m) => (
          <button
            key={m}
            disabled={busy}
            onClick={() => onPick(m)}
            className="min-h-12 rounded-lg bg-amber-500 text-base font-bold text-slate-950 hover:bg-amber-400 active:scale-95 disabled:opacity-60"
          >
            {t("kds.prep.minutes", { count: m })}
          </button>
        ))}
      </div>
      {/* Autre durée : 1 à 180 min, par pas de 5 (ou 1 sous 10 min) */}
      <div className="mt-2 flex items-center gap-2">
        <button onClick={() => step(custom <= 10 ? -1 : -5)} className="flex h-12 w-12 items-center justify-center rounded-lg bg-slate-700 text-white hover:bg-slate-600" aria-label="−">
          <Minus size={18} />
        </button>
        <button
          disabled={busy}
          onClick={() => onPick(custom)}
          className="min-h-12 flex-1 rounded-lg border border-amber-500/60 text-base font-bold text-amber-200 hover:bg-amber-500/10 disabled:opacity-60"
        >
          {t("kds.prep.minutes", { count: custom })}
        </button>
        <button onClick={() => step(custom < 10 ? 1 : 5)} className="flex h-12 w-12 items-center justify-center rounded-lg bg-slate-700 text-white hover:bg-slate-600" aria-label="+">
          <Plus size={18} />
        </button>
      </div>
      {onWithoutTimer && (
        <button onClick={onWithoutTimer} disabled={busy} className="mt-2 min-h-10 w-full rounded-lg text-xs font-medium text-slate-400 hover:bg-slate-800 hover:text-slate-200">
          {t("kds.prep.withoutTimer")}
        </button>
      )}
    </div>
  );
}

const two = (n: number) => String(n).padStart(2, "0");
const clock = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
};

/** Compte à rebours du bon : vert, orange dans les 2 dernières minutes, rouge en retard. */
function Countdown({
  deadline,
  total,
  now,
  busy,
  onAddFive,
  onEdit,
}: {
  deadline: number;
  total: number;
  now: number;
  busy: boolean;
  onAddFive: () => void;
  onEdit: () => void;
}) {
  const { t } = useTranslation();
  const left = deadline - now;
  const late = left <= 0;
  const soon = !late && left <= 120_000;
  const ratio = total > 0 ? Math.min(1, Math.max(0, left / total)) : 0;
  const tone = late ? "text-red-300 bg-red-500/15 ring-red-500/50" : soon ? "text-amber-200 bg-amber-500/15 ring-amber-500/40" : "text-emerald-200 bg-emerald-500/10 ring-emerald-500/30";
  const bar = late ? "bg-red-500" : soon ? "bg-amber-400" : "bg-emerald-400";
  return (
    <div className={`mx-3 mb-3 rounded-xl p-3 ring-1 ${tone} ${late ? "animate-pulse" : ""}`} role="timer" aria-live="off">
      <div className="flex items-center gap-3">
        <Timer size={22} className="shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-semibold uppercase tracking-wide opacity-80">{t(late ? "kds.prep.late" : "kds.prep.readyIn")}</div>
          <div className="font-mono text-3xl font-bold leading-none tabular-nums">{late ? `+${clock(-left)}` : clock(left)}</div>
        </div>
        <button
          onClick={onAddFive}
          disabled={busy}
          className="min-h-12 rounded-lg bg-slate-700 px-3 text-sm font-bold text-white hover:bg-slate-600 disabled:opacity-60"
        >
          {t("kds.prep.addFive")}
        </button>
        <button onClick={onEdit} disabled={busy} className="flex h-12 w-12 items-center justify-center rounded-lg bg-slate-700 text-white hover:bg-slate-600" aria-label={t("kds.prep.edit")} title={t("kds.prep.edit")}>
          <Clock size={18} />
        </button>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-700/70">
        <div className={`h-full rounded-full ${bar} transition-[width] duration-1000 ease-linear`} style={{ width: `${(late ? 1 : ratio) * 100}%` }} />
      </div>
    </div>
  );
}
