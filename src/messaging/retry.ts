export function retryDelayMs(attempt: number, random = Math.random, timeScale = 1): number {
  if (!Number.isInteger(attempt) || attempt < 1) throw new RangeError("attempt must be >= 1");
  if (!Number.isFinite(timeScale) || timeScale <= 0) throw new RangeError("timeScale must be > 0");
  const baseMs = Math.min(1000 * 2 ** (attempt - 1), 32_000);
  return Math.round(baseMs * (0.7 + random() * 0.6) * timeScale);
}
