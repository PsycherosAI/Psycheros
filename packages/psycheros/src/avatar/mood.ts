/**
 * Avatar mood emotes — v1 engine.
 *
 * Scores what the ENTITY expresses per turn (thinking trace if present,
 * else the visible message — the mood organ's honesty mechanic), keeps
 * the last sample per conversation (no decay, no Lately, no
 * cross-conversation bleed — "time freezes between messages"), and
 * broadcasts it to the web client. In-memory only: a daemon restart
 * clears moods to neutral until the next entity message.
 *
 * The classifier is the same vad-bert instance Flux uses (shared module
 * cache); it returns null when the model isn't downloaded — emotes then
 * silently no-op. The model is provisioned in Settings > Flux (Flux
 * itself does not need to be enabled).
 */

import {
  EMOTION_CATALOGUE,
  type EmotionTerm,
  nearestEmotions,
} from "../../../entity-flux/src/mod.ts";
import { nameEmotion } from "../../../entity-flux/src/emotion-catalogue.ts";
import { makeMoodClassifier } from "../flux/mood-classifier.ts";
import { getBroadcaster } from "../server/broadcaster.ts";
import type { EmoteTrigger } from "./settings.ts";
import { getEmoteProfile } from "./settings-store.ts";

/** The umbrella tier: six catalogue terms whose sprites cover the whole
 * vocabulary — every other term falls back to its nearest umbrella. */
export const UMBRELLA_TERMS = [
  "joy",
  "sadness",
  "anger",
  "fear",
  "surprise",
  "affection",
] as const;

export interface MoodSample {
  valence: number;
  arousal: number;
  dominance: number;
  /** Named catalogue term, or null when the score is quiet/in a gap. */
  name: string | null;
  at: number;
  /** True when the entity chose this beat (the avatar tool) — deliberate
   * beats ignore the emotes switch (that gates the classifier only). */
  deliberate?: boolean;
}

const conversationMoods = new Map<string, MoodSample>();

let dataRoot = "";
let variantGetter: () => "int8" | "fp32" = () => "int8";

/**
 * Display gain: the classifier is calibrated for the ORGAN, where tiny
 * per-turn deltas accumulate into a state over time. A standalone
 * display sample shown raw clusters at the center of the naming space
 * and reads "in a gap" → unnamed → neutral forever. Gain the sample
 * for NAMING only; the stored axes stay honest.
 */
const DISPLAY_GAIN = 2.5;

/**
 * Quiet floor: below this raw intensity (sum of |axes|) the beat is
 * displayed as neutral — no expression, no body emote. Without it the
 * display gain pushes even flat replies into naming range and the face
 * never rests.
 */
const DISPLAY_QUIET = 0.25;

/**
 * Long expressive replies dilute word-affect to mild: one furious line
 * inside a page of scene-craft averages out quiet. The display sample
 * is therefore the PEAK sentence, not the whole text — the strongest
 * emotional moment in what was said. All in-process (~10ms/chunk,
 * capped, parallel).
 */
const PEAK_CHUNKS_MAX = 30;

type Axes = { valence?: number; arousal?: number; dominance?: number };

function intensityOf(s: Axes): number {
  return Math.abs(s.valence ?? 0) + Math.abs(s.arousal ?? 0) +
    Math.abs(s.dominance ?? 0);
}

function splitSentences(text: string): string[] {
  const chunks = text
    .split(/(?<=[.?\]])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 8)
    .slice(0, PEAK_CHUNKS_MAX);
  if (!chunks.length && text.trim()) chunks.push(text.trim());
  return chunks;
}

async function peakClassify(
  classify: (text: string) => Promise<Axes | null>,
  text: string,
): Promise<Axes | null> {
  const chunks = splitSentences(text);
  const results = await Promise.all(
    chunks.map((c) => classify(c).catch(() => null)),
  );
  let best: Axes | null = null;
  let bestScore = -1;
  for (const s of results) {
    if (!s) continue;
    const score = intensityOf(s);
    if (score > bestScore) {
      bestScore = score;
      best = s;
    }
  }
  return best;
}

/** One beat on the speech timeline. */
export interface TimelineBeat {
  name: string;
  valence: number;
  arousal: number;
  dominance: number;
  /** This beat begins after this fraction of the reply's characters
   * (0 = first) — the client walks beats against playback progress. */
  charFraction: number;
  at: number;
}

/** Classify EVERY sentence of the reply (content only — the visible
 * words are what's spoken) into a beat timeline for speech-trigger
 * emotes. Quiet sentences are skipped (rest beats); fractions are
 * cumulative character weights of the ORIGINAL sentence order. */
export async function buildBeatTimeline(
  content: string,
  classify: (text: string) => Promise<Axes | null>,
): Promise<TimelineBeat[]> {
  const sentences = splitSentences(content);
  if (!sentences.length) return [];
  const totalChars = sentences.reduce((n, s) => n + s.length, 0) || 1;
  const results = await Promise.all(
    sentences.map((c) => classify(c).catch(() => null)),
  );
  const beats: TimelineBeat[] = [];
  let consumed = 0;
  for (let i = 0; i < sentences.length; i++) {
    const startFraction = consumed / totalChars;
    consumed += sentences[i].length;
    const axes = results[i];
    if (!axes) continue;
    const valence = axes.valence ?? 0;
    const arousal = axes.arousal ?? 0;
    const dominance = axes.dominance ?? 0;
    const intensity = Math.abs(valence) + Math.abs(arousal) +
      Math.abs(dominance);
    if (intensity < DISPLAY_QUIET) continue; // rest beat — skip
    const named = nameEmotion(
      valence * DISPLAY_GAIN,
      arousal * DISPLAY_GAIN,
      dominance * DISPLAY_GAIN,
    ) ??
      (intensity >= 0.6
        ? nearestEmotions(
          valence * DISPLAY_GAIN,
          arousal * DISPLAY_GAIN,
          dominance * DISPLAY_GAIN,
        )[0]
        : undefined);
    if (!named) continue;
    beats.push({
      name: named.term,
      valence,
      arousal,
      dominance,
      charFraction: startFraction,
      // Unique per beat (same-millisecond builds would collide in the
      // renderer's name:at dedup).
      at: Date.now() + i,
    });
  }
  return beats;
}

export function initAvatarMood(opts: {
  dataRoot: string;
  variant: () => "int8" | "fp32";
}): void {
  dataRoot = opts.dataRoot;
  variantGetter = opts.variant;
}

/**
 * Score the entity's turn output and record it for the conversation.
 * When both a thinking trace and a visible message exist, the more
 * emotionally expressive reading wins — an analytical reasoning trace
 * must not mask an excited reply ("the exclaim case").
 */
export async function noteEntityMood(
  conversationId: string,
  turn: { thinking?: string | null; content?: string | null },
): Promise<void> {
  // A deliberate emote this turn wins over inference — for the REST OF
  // THE TURN (tool-loop turns persist generations before AND after the
  // tool runs). The flag is cleared at the next user message
  // (clearDeliberateMood — the turn boundary), NOT by timestamp math:
  // the timestamp-pair version latched permanently when a deliberate
  // beat was a conversation's first mood event (skipped inferences
  // never set their timestamp, so "deliberate > last inference" held
  // forever and inference never resumed).
  if (deliberateTurns.has(conversationId)) return;
  const trigger = emoteTrigger(conversationId);
  if (trigger === "never") return;
  const thinking = turn.thinking?.trim() || "";
  const content = turn.content?.trim() || "";
  if ((!thinking && !content) || !dataRoot) return;
  const classify = makeMoodClassifier(dataRoot, variantGetter());

  // Speech-trigger: the reply's VISIBLE words become a sentence timeline
  // the client walks while voice plays (rest beats included). The stored
  // sample is the timeline's first beat, so the on-open fetch keeps
  // working; no single beat broadcasts — the timeline is the payload.
  if (trigger === "speech") {
    const timeline = await buildBeatTimeline(content, classify);
    if (!timeline.length) return;
    conversationMoods.set(conversationId, {
      valence: timeline[0].valence,
      arousal: timeline[0].arousal,
      dominance: timeline[0].dominance,
      name: timeline[0].name,
      at: timeline[0].at,
    });
    getBroadcaster().broadcastEvent("avatar_mood", {
      conversationId,
      timeline,
      ...timeline[0],
    }, null);
    return;
  }

  // Messages-trigger: peak sentence of each half; the more expressive
  // half wins (an analytical reasoning trace must not mask an excited
  // reply).
  let sample: Axes | null = null;
  if (thinking && content) {
    const [tSample, cSample] = await Promise.all([
      peakClassify(classify, thinking),
      peakClassify(classify, content),
    ]);
    if (tSample && cSample) {
      sample = intensityOf(tSample) >= intensityOf(cSample) ? tSample : cSample;
    } else sample = tSample ?? cSample;
  } else {
    sample = await peakClassify(classify, thinking || content);
  }
  if (!sample) return;
  // The classifier's axes are optional-typed (Flux treats a missing axis
  // as no-signal); a standalone sample reads that as neutral-on-axis.
  const valence = sample.valence ?? 0;
  const arousal = sample.arousal ?? 0;
  const dominance = sample.dominance ?? 0;
  const intensity = Math.abs(valence) + Math.abs(arousal) +
    Math.abs(dominance);
  let named = intensity < DISPLAY_QUIET ? null : nameEmotion(
    valence * DISPLAY_GAIN,
    arousal * DISPLAY_GAIN,
    dominance * DISPLAY_GAIN,
  );
  // Strong peaks that land in a naming gap (sparse catalogue corners,
  // e.g. maxed-out axes): use the unguarded nearest term — the umbrella
  // layer rounds to six families anyway, so a borrowed word is harmless.
  if (!named && intensity >= 0.6) {
    named = nearestEmotions(
      valence * DISPLAY_GAIN,
      arousal * DISPLAY_GAIN,
      dominance * DISPLAY_GAIN,
    )[0];
  }
  const mood: MoodSample = {
    valence,
    arousal,
    dominance,
    name: named?.term ?? null,
    at: Date.now(),
  };
  conversationMoods.set(conversationId, mood);
  // Broadcast GLOBALLY, not conversation-targeted: SSE clients join a
  // conversation at page load, so a client that HTMX-navigated from one
  // conversation to another would never receive a targeted beat. The
  // payload is tiny and the client filters by conversation (setMood).
  getBroadcaster().broadcastEvent("avatar_mood", {
    conversationId,
    ...mood,
  }, null);
}

export function getConversationMood(conversationId: string): MoodSample | null {
  return conversationMoods.get(conversationId) ?? null;
}

/** The emotes master switch gates EVERYTHING mood-shaped: no inferred
 * beats, no deliberate beats, no held expressions. (It sat ungated in
 * the VRM renderer for a stretch — the toggle did nothing there.)
 * Per-conversation: a worn look's override governs ITS conversations —
 * resolving without the id read the DEFAULT look's profile and every
 * conversation wearing a different trigger took the wrong branch (a
 * messages-trigger look under a speech global built timelines nothing
 * ever displayed — text emotes silently dead). */
function emoteTrigger(conversationId: string): EmoteTrigger {
  return getEmoteProfile(conversationId).trigger;
}

/** Conversations whose CURRENT turn had a deliberate emote. Inference
 * defers to the entity's choice for the rest of the turn; the flag is
 * cleared at the next user message (the turn boundary — see
 * clearDeliberateMood, called from the entity loop's user-message
 * persist). Membership is checked, never consumed: tool-loop turns
 * persist generations both before and after the tool runs. */
const deliberateTurns = new Set<string>();

/** A new turn begins (the user's message persisted): the deliberate
 * emote from the previous turn stops suppressing inference. */
export function clearDeliberateMood(conversationId: string): void {
  deliberateTurns.delete(conversationId);
}

/** Whether this conversation's current turn has a deliberate emote
 * suppressing inference (test surface + diagnostics). */
export function isDeliberateMoodSuppressed(conversationId: string): boolean {
  return deliberateTurns.has(conversationId);
}

/**
 * A DELIBERATE beat: the entity chose the emotion via the avatar tool.
 * Axes come from the term's own catalogue coordinates (÷2 to organ
 * scale) — honest magnitudes, no classifier involved, so this works
 * even without the mood model. Suppresses that turn's inference.
 * term=null is a deliberate NEUTRAL: a quiet beat that rests the face.
 *
 * NOT gated by the emotes switch — that switch stops the CLASSIFIER
 * (passive expression), never the entity's own choice (owner's ruling
 * 2026-11-12: a display setting doesn't override deliberate agency).
 * The broadcast carries deliberate:true so renderers can tell the
 * always-shown beats from the switch-gated inferred ones.
 */
export async function noteDeliberateMood(
  conversationId: string,
  term: string | null,
  opts?: { hold?: boolean },
): Promise<MoodSample | null> {
  const mood: MoodSample | null = term
    ? (() => {
      const entry = EMOTION_CATALOGUE.find((e) => e.term === term);
      if (!entry) return null;
      return {
        valence: entry.valence / 2,
        arousal: entry.arousal / 2,
        dominance: entry.power / 2,
        name: entry.term,
        at: Date.now(),
        deliberate: true,
      } satisfies MoodSample;
    })()
    : {
      valence: 0,
      arousal: 0,
      dominance: 0,
      name: null,
      at: Date.now(),
      deliberate: true,
    };
  if (!mood) return null;
  conversationMoods.set(conversationId, mood);
  deliberateTurns.add(conversationId);
  specialEmotes.delete(conversationId); // any new deliberate beat ends a special
  getBroadcaster().broadcastEvent("avatar_mood", {
    conversationId,
    deliberate: true,
    hold: opts?.hold === true,
    ...mood,
  }, null);
  return mood;
}

// =============================================================================
// Special emotes — the worn look's freely named deliberate actions
// (sprite artwork; deliberate-only, never classifier-fired)
// =============================================================================

interface ActiveSpecial {
  term: string;
  hold: boolean;
  at: number;
}

/** Per-conversation active special emote (in-memory, like moods). A
 * HELD special survives until changed (the next beat or a reset); a
 * non-held one lives its client-side window like any beat. */
const specialEmotes = new Map<string, ActiveSpecial>();

export function getConversationSpecial(
  conversationId: string,
): ActiveSpecial | null {
  return specialEmotes.get(conversationId) ?? null;
}

/** Perform a special emote by name — the artwork lives in the WORN
 * look's directory; the client resolves takes from composed settings.
 * Suppresses the turn's inference like any deliberate beat. */
export function noteSpecialEmote(
  conversationId: string,
  term: string,
  hold: boolean,
): void {
  specialEmotes.set(conversationId, { term, hold, at: Date.now() });
  deliberateTurns.add(conversationId);
  getBroadcaster().broadcastEvent("avatar_mood", {
    conversationId,
    deliberate: true,
    special: term,
    hold,
  }, null);
}

// =============================================================================
// Vocabulary resolution (pure)
// =============================================================================

function normalizeName(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z]/g, "");
}

function levenshtein(a: string, b: string): number {
  const dp = Array.from(
    { length: a.length + 1 },
    (_, i) => [i, ...Array(b.length).fill(0)],
  );
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
  }
  return dp[a.length][b.length];
}

/**
 * Resolve a user-supplied sprite name to a catalogue term: exact match,
 * then substring, then near-miss (≤2 edits). Null when unrecognized.
 */
export function matchEmotionTerm(raw: string): EmotionTerm | null {
  const name = normalizeName(raw);
  if (!name) return null;
  const exact = EMOTION_CATALOGUE.find((e) => normalizeName(e.term) === name);
  if (exact) return exact;
  const contains = EMOTION_CATALOGUE.find((e) =>
    normalizeName(e.term).includes(name) ||
    name.includes(normalizeName(e.term))
  );
  if (contains) return contains;
  let best: EmotionTerm | null = null;
  let bestDist = 3;
  for (const e of EMOTION_CATALOGUE) {
    const d = levenshtein(name, normalizeName(e.term));
    if (d < bestDist) {
      bestDist = d;
      best = e;
    }
  }
  return bestDist <= 2 ? best : null;
}

/** Exact catalogue membership (normalized) — the special-name refusal
 * gate. Fuzzy matching there refused innocent names ("nod2" ≈ a mood);
 * specials only shadow an emotion when they NAME it exactly. */
export function isExactEmotionTerm(raw: string): boolean {
  const name = normalizeName(raw);
  return !!name &&
    EMOTION_CATALOGUE.some((e) => normalizeName(e.term) === name);
}

/** Euclidean distance between two terms' catalogue coordinates. All
 * four axes — novelty included: without it, disgust/contempt smear
 * under surprise. */
function termDistance(a: EmotionTerm, b: EmotionTerm): number {
  const dv = a.valence - b.valence;
  const da = a.arousal - b.arousal;
  const dp = a.power - b.power;
  const dn = a.novelty - b.novelty;
  return Math.sqrt(dv * dv + da * da + dp * dp + dn * dn);
}

/** Where the catalogue's geometry disagrees with the conventional
 * feelings wheel on family membership, the wheel wins. In Fontaine
 * coordinates the whole interpersonal-warmth family is joy-shaped
 * (high valence, high power) — but "I love you" landing on the JOY
 * sprite is exactly wrong for the affection tier. The warmth terms all
 * override to affection. */
const WHEEL_OVERRIDES: Record<string, string> = {
  desire: "affection",
  lust: "affection",
  attraction: "affection",
  love: "affection",
  passion: "affection",
  liking: "affection",
  "being moved": "affection",
  protectiveness: "affection",
  // Companionship ruling: yearning text (aching/wanting) reads
  // low-valence to the classifier and names "longing", which the
  // conventional wheel files under sadness — the sad sprite is the
  // wrong vibe for missing someone you love. Owner approved 2026-10-30.
  longing: "affection",
  // Geometry reads thrill as anger-shaped (high arousal, tense); the
  // conventional family is positive excitement — surfaced when an
  // exclamatory reply named "thrill" and flashed the anger sprite.
  thrill: "surprise",
};

const umbrellaTerms: EmotionTerm[] = UMBRELLA_TERMS
  .map((t) => EMOTION_CATALOGUE.find((e) => e.term === t))
  .filter((e): e is EmotionTerm => !!e);

/**
 * The umbrella a catalogue term falls under: the nearest umbrella term
 * by catalogue geometry — a derived feelings-wheel, no imported
 * taxonomy.
 */
export function umbrellaFor(term: string): string {
  const override = WHEEL_OVERRIDES[term];
  if (override) return override;
  const t = EMOTION_CATALOGUE.find((e) => e.term === term);
  if (!t) return "";
  let best = umbrellaTerms[0];
  let bestDist = Infinity;
  for (const u of umbrellaTerms) {
    const d = termDistance(t, u);
    if (d < bestDist) {
      bestDist = d;
      best = u;
    }
  }
  return best?.term ?? "";
}

/** The full vocabulary grouped by umbrella, for the settings browser. */
export function catalogueByUmbrella(): Record<string, string[]> {
  const groups: Record<string, string[]> = {};
  for (const u of umbrellaTerms) groups[u.term] = [];
  for (const e of EMOTION_CATALOGUE) {
    if (UMBRELLA_TERMS.includes(e.term as (typeof UMBRELLA_TERMS)[number])) {
      continue;
    }
    const umbrella = umbrellaFor(e.term);
    if (umbrella) groups[umbrella].push(e.term);
  }
  for (const key of Object.keys(groups)) groups[key].sort();
  return groups;
}
