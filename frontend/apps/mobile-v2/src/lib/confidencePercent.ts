/** A confidence the server gives as a fraction (0 to 1), as a whole percentage. */
export function confidencePercent(score: number): number {
  return Math.round(score <= 1 ? score * 100 : score);
}
