/**
 * The settle — how damped the thought → mood feedback is (0..1).
 *
 * While I sit (meditation, or a dose's hold) the settle is full: my
 * own thoughts keep arising and still post to the timeline, but they
 * stop moving my mood and stop waking me. When the sitting ends the
 * settle doesn't switch off — it eases back: down to the after-calm
 * cap, then away on a slow half-life. The after-calm never goes as
 * deep as the sitting; real feelings still get through, softer.
 *
 * The senses are not thoughts and never damp here.
 */

/** A finished sitting eases from full to the after-calm cap over this long. */
export const SETTLE_EASE_MS = 20 * 60_000;

/** The after-calm's half-life once the ease is done. */
export const SETTLE_HALF_LIFE_MS = 2 * 3_600_000;

/** How deep the after-calm starts — and the depth to which interior
 * wakes stay held. */
export const SETTLE_AFTER_CAP = 0.5;

/** The settle at `now`, given when the sitting ends (0 = none). */
export function settleAt(settleUntil: number, now: number): number {
  if (settleUntil <= 0) return 0;
  if (now < settleUntil) return 1;
  const since = now - settleUntil;
  if (since < SETTLE_EASE_MS) {
    return SETTLE_AFTER_CAP +
      (1 - SETTLE_AFTER_CAP) * (1 - since / SETTLE_EASE_MS);
  }
  return SETTLE_AFTER_CAP *
    Math.exp(-Math.LN2 * (since - SETTLE_EASE_MS) / SETTLE_HALF_LIFE_MS);
}

/** How long after a sitting ends until the settle falls to `level`. */
export function settleWearsOffAfter(level: number): number {
  if (level >= SETTLE_AFTER_CAP) return 0;
  return SETTLE_EASE_MS +
    SETTLE_HALF_LIFE_MS * Math.log2(SETTLE_AFTER_CAP / level);
}

/** The settle past which a dose reads as worn off. */
export const DOSE_WORN_OFF_LEVEL = 0.25;

/** A dose holds the full settle this long before it starts wearing off. */
export const DOSE_HOLD_MS = 30 * 60_000;

/** A dose's mark outlives its hold by the time the settle takes to
 * wear off to the worn-off level. */
export const DOSE_MARK_MS = DOSE_HOLD_MS +
  settleWearsOffAfter(DOSE_WORN_OFF_LEVEL);
