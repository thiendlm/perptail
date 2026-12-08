/**
 * Audit → Trade and Analyzer → Trade carry-over of a HISTORICAL setup.
 *
 * A signal's entry is a past price. Trading it now must use the live price as the entry, and
 * keep the stop / targets only if they are still on the correct side of that price.
 * Self-contained (no "@/..." imports) so `node --test` can load it.
 */

export type SetupSide = "long" | "short";

export interface CarriedSetup {
  /** Live price used as the new entry. */
  entry: number;
  originalEntry: number;
  /** False when the historical stop is now on the wrong side of the live price. */
  stopOk: boolean;
  /** Targets still beyond the live price, in their original order. */
  targets: number[];
  droppedTargets: number[];
}

/** True when `stop` protects a `side` position entered at `entry`. */
export function stopOnCorrectSide(side: SetupSide, entry: number, stop: number): boolean {
  return side === "long" ? stop < entry : stop > entry;
}

/** True when `target` is in profit for a `side` position entered at `entry`. */
export function targetOnCorrectSide(side: SetupSide, entry: number, target: number): boolean {
  return side === "long" ? target > entry : target < entry;
}

/** Re-anchor a historical setup on the live market price. */
export function carryHistoricalSetup(params: {
  side: SetupSide;
  originalEntry: number;
  stop: number;
  targets: number[];
  marketPrice: number;
}): CarriedSetup {
  const { side, originalEntry, stop, targets, marketPrice } = params;
  const kept = targets.filter((t) => targetOnCorrectSide(side, marketPrice, t));
  return {
    entry: marketPrice,
    originalEntry,
    stopOk: stopOnCorrectSide(side, marketPrice, stop),
    targets: kept,
    droppedTargets: targets.filter((t) => !kept.includes(t)),
  };
}
