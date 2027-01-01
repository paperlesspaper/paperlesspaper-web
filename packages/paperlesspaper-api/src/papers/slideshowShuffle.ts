export type ShuffleState = {
  seen: string[];
  failures?: Record<string, number>;
};

// Draw a uniform permutation one entry at a time. Changes to the selection
// take effect without restarting the current round or relying on list indices.
export function drawRandomSlide<T extends { key: string }>(
  slides: T[],
  state: ShuffleState | undefined,
  legacyLastId: string | undefined,
  maxAttempts: number,
) {
  const history = state?.seen ?? [];
  const lastId = history[history.length - 1] ?? legacyLastId;
  const active = new Set(slides.map((slide) => slide.key));
  const seen = new Set(history.filter((id) => active.has(id)));
  const remaining = slides.filter((slide) => !seen.has(slide.key));

  // If every remaining source keeps failing, start with a previously working
  // alternative. Never fall back to the last photo just to advance the round.
  const failures = state?.failures ?? {};
  const canFallBack = seen.size > 1 && remaining.length > 0;
  let candidates = canFallBack
    ? remaining.filter((slide) => (failures[slide.key] ?? 0) < maxAttempts)
    : remaining;
  const restart = candidates.length === 0;
  if (restart) {
    candidates = slides.filter((slide) => seen.has(slide.key));
  }
  if (lastId && candidates.length > 1) {
    candidates = candidates.filter((slide) => slide.key !== lastId);
  }
  const slide = candidates[Math.floor(Math.random() * candidates.length)];
  const next: ShuffleState = {
    seen: restart ? [slide.key] : [...seen, slide.key],
  };

  // A failed upload never consumes a slide. Only track retries when there
  // is a different known-good photo to fall back to. A successful upload or
  // failed fallback clears the counters, so transient outages can recover.
  let retry: ShuffleState | undefined;
  if (canFallBack) {
    retry = restart
      ? { seen: history }
      : {
          seen: history,
          failures: {
            ...failures,
            [slide.key]: (failures[slide.key] ?? 0) + 1,
          },
        };
  }
  return { slide, next, retry };
}
