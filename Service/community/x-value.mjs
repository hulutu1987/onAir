// SPDX-License-Identifier: Apache-2.0
// Adapted for onAir from xai-org/x-algorithm, xai-value-model/scoring.rs
// https://github.com/xai-org/x-algorithm/blob/303c941ad2758d42e51c1224782d25782e9dcdb6/xai-value-model/scoring.rs
// Changes: JavaScript additive path only, named onAir features and publisher
// keys instead of Phoenix outputs and author IDs. See licenses/x-algorithm-LICENSE.txt.
const negativeOffset = 0.001

// compute_weighted_score + offset_score. Inputs from onAir are in [0, 1].
export function valueScore(features, weights) {
  let score = 0, negative = 0, total = 0
  for (const [key, weight] of Object.entries(weights)) {
    const term = features[key] * weight
    if (Number.isFinite(term)) score += term
    total += Math.abs(weight)
    if (weight < 0) negative -= weight
  }
  if (!total) return Math.max(0, score)
  return score < 0 ? (score + negative) / total * negativeOffset : score + negativeOffset
}

// author_pool_counts + diversity_multiplier. Compute counts in pre-penalty
// score order. Preserve the input order on ties, including after re-sorting.
export function diversify(candidates, decay, floor) {
  const counts = new Map()
  return candidates.map((entry, index) => ({...entry, index}))
    .sort((a, b) => b.score - a.score)
    .map(entry => {
      const exponent = counts.get(entry.publisher) ?? 0
      counts.set(entry.publisher, exponent + 1)
      entry.score *= (1 - floor) * decay ** exponent + floor
      return entry
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(entry => entry.item)
}
