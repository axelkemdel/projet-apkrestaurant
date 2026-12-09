import { create } from "zustand";

/**
 * Sons de l'application, générés par le navigateur (Web Audio) : aucun fichier à charger,
 * fonctionne hors connexion et dans l'application Android. Un son par étape de commande,
 * reconnaissable à l'oreille en plein service sans regarder l'écran.
 */
export type Tone =
  /** Nouveau bon (cuisine), commande passée par un client */
  | "newOrder"
  /** Bon pris en charge par la cuisine */
  | "preparing"
  /** Bon prêt à servir / à remettre */
  | "ready"
  /** Bon servi */
  | "served"
  /** Encaissement */
  | "paid"
  /** Bon annulé */
  | "cancelled"
  /** Appel d'un client, demande d'addition */
  | "alert";

interface Note {
  freq: number;
  at: number;
  dur: number;
  type?: OscillatorType;
}

const TONES: Record<Tone, { gain: number; notes: Note[] }> = {
  // « Ding-dong » de cuisine
  newOrder: { gain: 0.4, notes: [{ freq: 880, at: 0, dur: 0.45 }, { freq: 660, at: 0.22, dur: 0.45 }] },
  // Petit « tic » discret
  preparing: { gain: 0.25, notes: [{ freq: 587, at: 0, dur: 0.18 }, { freq: 784, at: 0.09, dur: 0.2 }] },
  // Trois notes montantes, claires : le son le plus important pour la salle
  ready: {
    gain: 0.4,
    notes: [
      { freq: 784, at: 0, dur: 0.3 },
      { freq: 988, at: 0.13, dur: 0.3 },
      { freq: 1319, at: 0.26, dur: 0.5 },
    ],
  },
  // Deux notes descendantes, douces
  served: { gain: 0.22, notes: [{ freq: 659, at: 0, dur: 0.25 }, { freq: 523, at: 0.14, dur: 0.35 }] },
  // « Ka-ching » de caisse
  paid: {
    gain: 0.3,
    notes: [
      { freq: 1568, at: 0, dur: 0.12, type: "triangle" },
      { freq: 2093, at: 0.08, dur: 0.35, type: "triangle" },
    ],
  },
  // Deux notes graves descendantes : quelque chose ne se fera pas
  cancelled: {
    gain: 0.3,
    notes: [
      { freq: 392, at: 0, dur: 0.25, type: "triangle" },
      { freq: 262, at: 0.2, dur: 0.45, type: "triangle" },
    ],
  },
  // Appel insistant (client qui appelle, addition demandée)
  alert: {
    gain: 0.45,
    notes: [
      { freq: 988, at: 0, dur: 0.16 },
      { freq: 784, at: 0.16, dur: 0.16 },
      { freq: 988, at: 0.32, dur: 0.16 },
      { freq: 784, at: 0.48, dur: 0.3 },
    ],
  },
};

let ctx: AudioContext | null = null;

/** Audio débloqué (un geste a eu lieu sur la page) : l'écran cuisine l'affiche. */
export const useAudioReady = create<{ ready: boolean }>()(() => ({ ready: false }));

/** À appeler suite à un geste utilisateur : les navigateurs bloquent l'audio sinon. */
export async function unlockAudio(): Promise<boolean> {
  try {
    ctx ??= new AudioContext();
    if (ctx.state === "suspended") await ctx.resume();
    const ready = ctx.state === "running";
    useAudioReady.setState({ ready });
    return ready;
  } catch {
    return false;
  }
}

// Premier toucher / première touche sur la page : audio débloqué pour toute la session
if (typeof window !== "undefined") {
  const unlock = () => void unlockAudio();
  window.addEventListener("pointerdown", unlock, { passive: true });
  window.addEventListener("keydown", unlock);
}

export function playTone(tone: Tone) {
  if (!ctx || ctx.state !== "running") return;
  const { gain: peak, notes } = TONES[tone];
  const t0 = ctx.currentTime + 0.01;
  for (const { freq, at, dur, type = "sine" } of notes) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, t0 + at);
    gain.gain.exponentialRampToValueAtTime(peak, t0 + at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + dur);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t0 + at);
    osc.stop(t0 + at + dur + 0.05);
  }
}

/** Compatibilité : « ding-dong » d'un nouveau bon. */
export const playNewOrderChime = () => playTone("newOrder");
