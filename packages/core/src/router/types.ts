// Router-local types: the working state and config Stage 0 operates on.
// Distinct from packages/core/src/types.ts's storage-level Frond/Leaflet/
// Decision — those are what gets persisted; these are what the pure router
// functions pass around turn to turn. See docs/spec.md §5.

import type { RouterAction } from "../types";

export interface FrondState {
  id: string;
  /** Running mean of prompt embeddings seen on this frond so far. */
  centroid: number[] | null;
  /** Leaflets routed to this frond; the running-mean weight. A leaflet routed with no embedding still counts, so the first real embedding after it weighs slightly less. */
  count: number;
  files: string[];
  status: "active" | "resting";
}

export interface RouterState {
  activeFrondId: string | null;
  /** Static in this PR — the stem is only updated by the merge command (out of scope here). */
  stemCentroid: number[] | null;
  stemFiles: string[];
  fronds: Record<string, FrondState>;
}

export interface CueConfig {
  new: string[];
  return: string[];
  stray: string[];
}

export interface RouterThresholds {
  continueMin: number;
  newMax: number;
  returnMin: number;
  strayMaxSimilarity: number;
  strayMaxPromptWords: number;
}

export interface RouterWeights {
  embedding: number;
  fileOverlap: number;
}

/**
 * Stage 2 escalation band: Stage 2 is only asked when Stage 0's
 * confidence falls in [low, high] — spec §5. Draft defaults, like
 * RouterThresholds — real numbers come from measured data, not hand
 * tuning (see docs/decisions.md).
 */
export interface EscalationConfig {
  low: number;
  high: number;
}

/**
 * Minimum Stage 0 (or Stage 2) confidence for a `new`/`stray` decision to
 * be shown to the user as a suggestion in suggest mode — spec §5. Below
 * this, the decision is still computed (for `fern status`/the journal/UI)
 * but not suggested; the turn stays `continue` until the user routes it
 * manually.
 *
 * INTERIM: measured on spliced/synthetic data only
 * (`bench/results/day30-report.md`), not natural labels. Spec §16's real
 * gate is natural-label precision; re-validate these once natural labels
 * exist. See `docs/decisions.md`, 2026-10-26.
 */
export interface SuggestionPrecisionConfig {
  new: number;
  stray: number;
}

/** What the brief files keep. Text only ever lives in the brief file, never in fern.db. */
export interface BriefsConfig {
  /** Keep the first line of the assistant's reply (max 120 chars, secrets redacted, never file contents) next to its prompt in a brief's Recent section. On by default. */
  recordReplyGist: boolean;
}

/** Which suggestions the daemon may show. Routing decisions are unchanged; this only gates what is displayed. */
export interface SuggestionsConfig {
  /** Show the "new frond?" suggestion. Off by default: measured precision on spliced data was 0.105 (docs/decisions.md). A stray and a return are still suggested. */
  newFrond: boolean;
}

export interface RouterConfig {
  thresholds: RouterThresholds;
  weights: RouterWeights;
  cues: CueConfig;
  escalation: EscalationConfig;
  suggestionPrecision: SuggestionPrecisionConfig;
  briefs: BriefsConfig;
  suggestions: SuggestionsConfig;
}

export interface FrondSignal {
  frondId: string;
  cosine: number;
  fileOverlap: number;
  combined: number;
}

export interface Signals {
  promptEmbedding: Float32Array;
  mentionedFiles: string[];
  stemCosine: number;
  frondSignals: FrondSignal[];
  hasCue: { new: boolean; return: boolean; stray: boolean };
  isShortQuestion: boolean;
  /** A short question about the conversation itself ("what were we working on?"), not about any real topic — see docs/decisions.md. */
  isConversationMeta: boolean;
  /** True when the embedder returned a zero-length vector (no usable model): every cosine here is a structural 0, not a measurement. decide() then routes on cue phrases and file overlap only and tags the decision. See docs/decisions.md. */
  embeddingUnavailable?: boolean;
}

/**
 * What Stage 0 outputs for one leaflet — spec §5's `{ action, target?,
 * with?, confidence, signals, stage }`. Lighter than the full journaled
 * `Decision` (no id/leafletId/tokens/etc.) — the caller wraps this into a
 * Decision when it journals.
 */
export interface RouterDecision {
  action: RouterAction;
  target: string | null;
  with?: string;
  confidence: number;
  signals: string[];
  stage: 0 | 2;
}
