import { create } from "zustand";
import { toast } from "../components/Toasts";
import { playTone, unlockAudio, type Tone } from "./sound";

/**
 * Notifications des étapes de commande : son + vibration (+ message affiché), selon les
 * préférences de l'appareil. La vibration fonctionne sur Android (navigateur et application) ;
 * iPhone et ordinateurs l'ignorent sans erreur.
 */

/** Motifs de vibration (ms vibré, ms de pause, …) : reconnaissables au toucher, poche ou ceinture. */
const VIBRATION: Record<Tone, number[]> = {
  newOrder: [200, 80, 200],
  preparing: [60],
  ready: [150, 70, 150, 70, 300],
  served: [80],
  paid: [60, 40, 60],
  cancelled: [400],
  alert: [300, 100, 300, 100, 300],
};

const PREFS_KEY = "restoapp-notify";

interface NotifyPrefs {
  /** Son et vibration activés sur cet appareil */
  enabled: boolean;
  setEnabled: (on: boolean) => void;
}

function readEnabled(): boolean {
  try {
    return localStorage.getItem(PREFS_KEY) !== "off";
  } catch {
    return true;
  }
}

export const useNotifyPrefs = create<NotifyPrefs>()((set) => ({
  enabled: readEnabled(),
  setEnabled: (on) => {
    try {
      localStorage.setItem(PREFS_KEY, on ? "on" : "off");
    } catch {
      /* préférence non mémorisée (navigation privée) */
    }
    set({ enabled: on });
    if (on) {
      // Le bouton est un geste de l'utilisateur : audio débloqué, puis son d'essai
      void unlockAudio().then(() => signal("ready"));
    }
  },
}));

/** Son + vibration seuls (l'écran affiche déjà l'information). */
export function signal(tone: Tone) {
  if (!useNotifyPrefs.getState().enabled) return;
  playTone(tone);
  try {
    navigator.vibrate?.(VIBRATION[tone]);
  } catch {
    /* vibration indisponible */
  }
}

type ToastKind = "info" | "success" | "error";

/** Son + vibration + message. Le message s'affiche même si le son est coupé. */
export function notify(tone: Tone, message?: string, kind: ToastKind = "info") {
  signal(tone);
  if (message) toast[kind](message);
}

// ---------------------------------------------------------------------------
// Actions faites depuis cet appareil : pas de notification de ses propres gestes
// ---------------------------------------------------------------------------

const OWN_ACTION_MS = 8000;
const ownActions = new Map<string, number>();

/** À appeler juste avant d'envoyer un changement de statut d'un bon depuis cet écran. */
export function markOwnAction(orderId: string) {
  ownActions.set(orderId, Date.now());
}

export function isOwnAction(orderId: string): boolean {
  const at = ownActions.get(orderId);
  if (at === undefined) return false;
  if (Date.now() - at > OWN_ACTION_MS) {
    ownActions.delete(orderId);
    return false;
  }
  return true;
}
