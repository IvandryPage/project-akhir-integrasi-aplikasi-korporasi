export interface RewardSummary {
  pointsEarned: number;
  couponsEarned: number;
}

export function calculateRewards(total: number): RewardSummary {
  if (!Number.isSafeInteger(total) || total < 0) {
    throw new RangeError("Sale total must be a non-negative safe integer");
  }
  return {
    pointsEarned: Math.floor(total / 10_000),
    couponsEarned: Math.floor(total / 30_000)
  };
}
