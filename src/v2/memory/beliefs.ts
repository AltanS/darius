/**
 * 3-level non-malleable trust taint, event-sourced bi-temporal beliefs,
 * human-gated proposals, harness-computed wake provenance, and recursive
 * causal quarantine with displaced-belief restoration.
 */

import { randomUUID } from "node:crypto";

import {
  isBeliefTopic,
  type BeliefTopic,
  type OriginTrust,
} from "../contracts/events.ts";
import { err, isNonEmptyString, isString, ok, type ParseResult } from "../contracts/json.ts";
import type {
  BeliefRecord,
  ControlPlaneStore,
  ProposalRecord,
  StoredEventRecord,
  WakeReadRecord,
} from "../control-plane/store.ts";
import { scrubSecretsInText } from "./scrubber.ts";

export const MAX_BELIEF_QUOTE_LENGTH = 300;
export const DEFAULT_DUPLICATE_SIMILARITY_THRESHOLD = 0.85;

const ORIGIN_TRUST_RANK = {
  external_untrusted: 0,
  internal_tool: 1,
  human_verified: 2,
} as const satisfies { readonly [K in OriginTrust]: number };

/** Return numeric rank of an OriginTrust level (external_untrusted < internal_tool < human_verified). */
export function originTrustRank(trust: OriginTrust): number {
  return ORIGIN_TRUST_RANK[trust];
}

/** Return the minimum (most untrusted) of two OriginTrust levels. */
export function minOriginTrust(a: OriginTrust, b: OriginTrust): OriginTrust {
  return ORIGIN_TRUST_RANK[a] <= ORIGIN_TRUST_RANK[b] ? a : b;
}

/**
 * Harness-computed wake trust lattice: min order
 * `external_untrusted < internal_tool < human_verified`.
 * Fails closed to `external_untrusted` when given an empty list.
 */
export function computeWakeTrust(trusts: readonly OriginTrust[]): OriginTrust {
  if (trusts.length === 0) return "external_untrusted";
  let current: OriginTrust = "human_verified";
  for (const trust of trusts) {
    current = minOriginTrust(current, trust);
    if (current === "external_untrusted") return current;
  }
  return current;
}

function dedupeStrings(items: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (item.length === 0 || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function tokenizeForSimilarity(text: string): ReadonlySet<string> {
  const normalized = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, " ")
    .trim();
  if (normalized.length === 0) return new Set<string>();
  const tokens = new Set<string>();
  for (const raw of normalized.split(/\s+/u)) {
    if (raw.length === 0) continue;
    // Simple deterministic English suffix stem for lexical/FTS duplicate detection.
    let stem = raw;
    if (stem.length > 4 && stem.endsWith("ing")) stem = stem.slice(0, -3);
    else if (stem.length > 3 && stem.endsWith("ed")) stem = stem.slice(0, -2);
    else if (stem.length > 3 && stem.endsWith("s") && !stem.endsWith("ss")) stem = stem.slice(0, -1);
    tokens.add(stem);
  }
  return tokens;
}

/** Compute deterministic lexical Jaccard similarity in [0, 1] between two strings. */
export function computeLexicalSimilarity(a: string, b: string): number {
  const normA = a.trim().toLowerCase().replace(/\s+/gu, " ");
  const normB = b.trim().toLowerCase().replace(/\s+/gu, " ");
  if (normA.length === 0 && normB.length === 0) return 1;
  if (normA === normB) return 1;
  const setA = tokenizeForSimilarity(normA);
  const setB = tokenizeForSimilarity(normB);
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const tok of setA) {
    if (setB.has(tok)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export interface DuplicateBeliefMatch {
  readonly existingId: string;
  readonly reason: "exact_key" | "lexical_similarity";
  readonly similarity: number;
}

/** Detect an exact-key or high lexical/FTS duplicate against active beliefs in a workspace. */
export function findDuplicateBelief(
  store: ControlPlaneStore,
  opts: {
    readonly workspaceId: string;
    readonly topic: BeliefTopic;
    readonly key: string;
    readonly value: string;
    readonly excludeBeliefId?: string | null;
    readonly similarityThreshold?: number;
  },
): DuplicateBeliefMatch | null {
  const threshold = opts.similarityThreshold ?? DEFAULT_DUPLICATE_SIMILARITY_THRESHOLD;
  const normKey = opts.key.trim().toLowerCase();
  const candidateText = `${opts.key} ${opts.value}`;
  const active = store.listBeliefs(opts.workspaceId, { currentOnly: true, topic: opts.topic });

  for (const belief of active) {
    if (opts.excludeBeliefId !== undefined && opts.excludeBeliefId !== null && belief.beliefId === opts.excludeBeliefId) {
      continue;
    }
    if (belief.key.trim().toLowerCase() === normKey) {
      return { existingId: belief.beliefId, reason: "exact_key", similarity: 1 };
    }
    const valSim = computeLexicalSimilarity(opts.value, belief.value);
    if (valSim >= threshold) {
      return { existingId: belief.beliefId, reason: "lexical_similarity", similarity: valSim };
    }
    const fullSim = computeLexicalSimilarity(candidateText, `${belief.key} ${belief.value}`);
    if (fullSim >= threshold) {
      return { existingId: belief.beliefId, reason: "lexical_similarity", similarity: fullSim };
    }
  }
  return null;
}

/** Full-text lexical search over active beliefs in a workspace. */
export function searchBeliefs(
  store: ControlPlaneStore,
  workspaceId: string,
  query: string,
  opts?: { readonly topic?: BeliefTopic; readonly limit?: number },
): readonly BeliefRecord[] {
  const queryTokens = tokenizeForSimilarity(query);
  const limit = Math.max(1, opts?.limit ?? 20);
  const active = store.listBeliefs(workspaceId, { currentOnly: true, topic: opts?.topic });
  if (queryTokens.size === 0) return active.slice(0, limit);

  const scored: { readonly belief: BeliefRecord; readonly score: number }[] = [];
  for (const belief of active) {
    const docTokens = tokenizeForSimilarity(`${belief.topic} ${belief.key} ${belief.value} ${belief.quote ?? ""}`);
    let hits = 0;
    for (const tok of queryTokens) {
      if (docTokens.has(tok)) hits += 1;
    }
    if (hits > 0) {
      scored.push({ belief, score: hits / queryTokens.size });
    }
  }
  return scored
    .toSorted((a, b) => b.score - a.score || a.belief.key.localeCompare(b.belief.key))
    .slice(0, limit)
    .map((entry) => entry.belief);
}

export interface RecordWakeProvenanceInput {
  readonly wakeId?: string;
  readonly workspaceId: string;
  readonly inputEventIds: readonly string[];
  readonly inputBeliefIds: readonly string[];
  readonly cardHash?: string | null;
  readonly extraTrusts?: readonly OriginTrust[];
  readonly emittedEventIds?: readonly string[];
  readonly nowIso?: string;
}

/**
 * Compute wake trust strictly from persisted lineage and belief rows (never trusting
 * LLM-supplied trust labels) and persist an immutable wake_reads provenance record.
 */
export function resolveWakeProvenance(
  store: ControlPlaneStore,
  input: RecordWakeProvenanceInput,
): WakeReadRecord {
  const observedTrusts: OriginTrust[] = [];

  for (const eventId of input.inputEventIds) {
    const lineage = store.getEventLineage(eventId);
    if (lineage === null || lineage.workspaceId !== input.workspaceId || lineage.quarantinedAt !== null) {
      observedTrusts.push("external_untrusted");
    } else {
      observedTrusts.push(lineage.originTrust);
    }
  }

  for (const beliefId of input.inputBeliefIds) {
    const belief = store.getBelief(beliefId);
    if (belief === null || belief.workspaceId !== input.workspaceId || belief.status === "quarantined") {
      observedTrusts.push("external_untrusted");
    } else {
      observedTrusts.push(belief.originTrust);
    }
  }

  if (input.extraTrusts !== undefined) {
    for (const extra of input.extraTrusts) {
      observedTrusts.push(extra);
    }
  }

  const wakeTrust = computeWakeTrust(observedTrusts);
  const record: WakeReadRecord = {
    wakeId: input.wakeId ?? `wake_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
    workspaceId: input.workspaceId,
    inputEventIds: dedupeStrings(input.inputEventIds),
    inputBeliefIds: dedupeStrings(input.inputBeliefIds),
    cardHash: input.cardHash ?? null,
    wakeTrust,
    emittedEventIds: dedupeStrings(input.emittedEventIds ?? []),
    createdAt: input.nowIso ?? new Date().toISOString(),
  };
  return store.recordWakeRead(record);
}

export interface AssertBeliefInput {
  readonly workspaceId: string;
  readonly topic: string;
  readonly key: string;
  readonly value: string;
  readonly isHumanOperator: boolean;
  readonly supersedesId?: string | null;
  readonly sourceEventIds?: readonly string[];
  readonly quote?: string | null;
  readonly validFrom?: string;
  readonly nowIso?: string;
  readonly djinnId?: string | null;
  readonly runId?: string | null;
  readonly knownSecrets?: readonly string[];
  readonly allowDuplicate?: boolean;
}

export interface AssertBeliefOutcome {
  readonly belief: BeliefRecord;
  readonly event: StoredEventRecord;
  readonly supersededBelief: BeliefRecord | null;
}

function validateBeliefFields(input: {
  readonly workspaceId: string;
  readonly topic: string;
  readonly key: string;
  readonly value: string;
  readonly quote?: string | null;
}): ParseResult<{
  readonly topic: BeliefTopic;
  readonly key: string;
  readonly value: string;
  readonly quote: string | null;
}> {
  if (!isNonEmptyString(input.workspaceId)) return err("workspaceId must be non-empty");
  if (!isBeliefTopic(input.topic)) {
    return err(
      `invalid belief topic '${input.topic}' (must be one of architecture, decision, convention, constraint, dependency, ops, preference)`,
    );
  }
  if (!isNonEmptyString(input.key)) return err("belief key must be non-empty");
  if (!isNonEmptyString(input.value)) return err("belief value must be non-empty");
  const quote = input.quote === undefined || input.quote === null ? null : input.quote;
  if (quote !== null && quote.length > MAX_BELIEF_QUOTE_LENGTH) {
    return err(`belief quote exceeds ${String(MAX_BELIEF_QUOTE_LENGTH)} characters (got ${String(quote.length)})`);
  }
  return ok({
    topic: input.topic,
    key: input.key.trim(),
    value: input.value.trim(),
    quote,
  });
}

function mergeScrubberSecrets(store: ControlPlaneStore, extra?: readonly string[]): readonly string[] {
  const base = store.getScrubberSecrets();
  if (extra === undefined || extra.length === 0) return base;
  return [...base, ...extra];
}

/**
 * Event-sourced bi-temporal belief assertion.
 * Direct assertions require `human_verified` operator authorization; non-human
 * callers must go through `proposeBelief` and human-gated `decideProposal`.
 */
export function assertBelief(
  store: ControlPlaneStore,
  input: AssertBeliefInput,
): ParseResult<AssertBeliefOutcome> {
  if (!input.isHumanOperator) {
    return err("only human_verified operator actions may assert beliefs directly; use proposeBelief for non-human inputs");
  }
  const fields = validateBeliefFields(input);
  if (!fields.ok) return fields;

  const knownSecrets = mergeScrubberSecrets(store, input.knownSecrets);
  const scrubbedKey = scrubSecretsInText(fields.value.key, { knownSecrets }).text;
  const scrubbedValue = scrubSecretsInText(fields.value.value, { knownSecrets }).text;
  const scrubbedQuote =
    fields.value.quote === null ? null : scrubSecretsInText(fields.value.quote, { knownSecrets }).text;
  if (scrubbedQuote !== null && scrubbedQuote.length > MAX_BELIEF_QUOTE_LENGTH) {
    return err(`scrubbed belief quote exceeds ${String(MAX_BELIEF_QUOTE_LENGTH)} characters`);
  }

  const nowIso = input.nowIso ?? new Date().toISOString();
  const supersedesId = input.supersedesId ?? null;
  let targetToSupersede: BeliefRecord | null = null;
  if (supersedesId !== null) {
    const existing = store.getBelief(supersedesId);
    if (existing === null || existing.workspaceId !== input.workspaceId) {
      return err(`supersedes_id '${supersedesId}' not found in workspace '${input.workspaceId}'`);
    }
    if (existing.status === "quarantined") {
      return err(`cannot supersede quarantined belief '${supersedesId}'`);
    }
    targetToSupersede = existing;
  }

  if (input.allowDuplicate !== true) {
    const dup = findDuplicateBelief(store, {
      workspaceId: input.workspaceId,
      topic: fields.value.topic,
      key: scrubbedKey,
      value: scrubbedValue,
      excludeBeliefId: supersedesId,
    });
    if (dup !== null) {
      return err(`duplicate belief (${dup.reason}) matches existing belief '${dup.existingId}'; pass supersedesId to update`);
    }
  }

  const inputSources = dedupeStrings(input.sourceEventIds ?? []);
  const beliefId = `bel_${randomUUID().replaceAll("-", "").slice(0, 16)}`;

  const assertedEvent = store.appendEvent({
    workspaceId: input.workspaceId,
    djinnId: input.djinnId ?? null,
    runId: input.runId ?? null,
    kind: "belief.asserted",
    zone: "trusted",
    trustLabel: "trusted",
    originTrust: "human_verified",
    parentEventIds: inputSources,
    isHumanOperator: true,
    sourceEventIds: inputSources,
    payload: {
      beliefId,
      topic: fields.value.topic,
      key: scrubbedKey,
      value: scrubbedValue,
      supersedesId,
      quote: scrubbedQuote,
    },
    createdAt: nowIso,
    knownSecrets: input.knownSecrets,
  });

  let supersededBelief: BeliefRecord | null = null;
  if (targetToSupersede !== null) {
    supersededBelief = store.upsertBelief({
      ...targetToSupersede,
      validTo: targetToSupersede.validTo ?? nowIso,
      supersededAt: nowIso,
      status: "superseded",
    });
    store.appendEvent({
      workspaceId: input.workspaceId,
      djinnId: input.djinnId ?? null,
      runId: input.runId ?? null,
      kind: "belief.superseded",
      zone: "trusted",
      trustLabel: "trusted",
      originTrust: "human_verified",
      parentEventIds: [assertedEvent.event_id],
      isHumanOperator: true,
      sourceEventIds: [assertedEvent.event_id],
      payload: {
        supersededBeliefId: targetToSupersede.beliefId,
        replacedByBeliefId: beliefId,
      },
      createdAt: nowIso,
    });
  }

  const belief = store.upsertBelief({
    beliefId,
    workspaceId: input.workspaceId,
    topic: fields.value.topic,
    key: scrubbedKey,
    value: scrubbedValue,
    validFrom: input.validFrom ?? nowIso,
    validTo: null,
    recordedAt: nowIso,
    supersededAt: null,
    supersedesId,
    originTrust: "human_verified",
    sourceEventIds: dedupeStrings([...inputSources, assertedEvent.event_id]),
    quote: scrubbedQuote,
    status: "active",
  });

  return ok({ belief, event: assertedEvent, supersededBelief });
}

export interface ProposeBeliefInput {
  readonly workspaceId: string;
  readonly topic: string;
  readonly key: string;
  readonly value: string;
  readonly supersedesId?: string | null;
  readonly sourceEventIds: readonly string[];
  readonly quote?: string | null;
  readonly callerTrust?: OriginTrust;
  readonly isHumanOperator?: boolean;
  readonly djinnId?: string | null;
  readonly runId?: string | null;
  readonly nowIso?: string;
  readonly knownSecrets?: readonly string[];
}

export interface ProposeBeliefOutcome {
  readonly proposal: ProposalRecord;
  readonly event: StoredEventRecord;
}

/**
 * Create a pending human-gated belief proposal.
 * Computes harness-derived `originTrust` from persisted lineage of `sourceEventIds`
 * (never allowing non-human callers to forge `human_verified`).
 */
export function proposeBelief(
  store: ControlPlaneStore,
  input: ProposeBeliefInput,
): ParseResult<ProposeBeliefOutcome> {
  const fields = validateBeliefFields(input);
  if (!fields.ok) return fields;

  const isHuman = input.isHumanOperator === true;
  if (input.callerTrust === "human_verified" && !isHuman) {
    return err("non-human caller cannot assert human_verified proposal trust");
  }

  const knownSecrets = mergeScrubberSecrets(store, input.knownSecrets);
  const scrubbedKey = scrubSecretsInText(fields.value.key, { knownSecrets }).text;
  const scrubbedValue = scrubSecretsInText(fields.value.value, { knownSecrets }).text;
  const scrubbedQuote =
    fields.value.quote === null ? null : scrubSecretsInText(fields.value.quote, { knownSecrets }).text;
  if (scrubbedQuote !== null && scrubbedQuote.length > MAX_BELIEF_QUOTE_LENGTH) {
    return err(`scrubbed proposal quote exceeds ${String(MAX_BELIEF_QUOTE_LENGTH)} characters`);
  }

  const supersedesId = input.supersedesId ?? null;
  if (supersedesId !== null) {
    const existing = store.getBelief(supersedesId);
    if (existing === null || existing.workspaceId !== input.workspaceId) {
      return err(`supersedes_id '${supersedesId}' not found in workspace '${input.workspaceId}'`);
    }
  }

  const dup = findDuplicateBelief(store, {
    workspaceId: input.workspaceId,
    topic: fields.value.topic,
    key: scrubbedKey,
    value: scrubbedValue,
    excludeBeliefId: supersedesId,
  });
  if (dup !== null) {
    return err(`duplicate proposal (${dup.reason}) matches active belief '${dup.existingId}'; pass supersedesId to propose an update`);
  }

  const sourceIds = dedupeStrings(input.sourceEventIds);
  const trusts: OriginTrust[] = [];
  for (const evId of sourceIds) {
    const lineage = store.getEventLineage(evId);
    if (lineage === null || lineage.workspaceId !== input.workspaceId || lineage.quarantinedAt !== null) {
      trusts.push("external_untrusted");
    } else {
      trusts.push(lineage.originTrust);
    }
  }
  if (input.callerTrust !== undefined) {
    trusts.push(input.callerTrust);
  } else if (trusts.length === 0) {
    trusts.push(isHuman ? "human_verified" : "internal_tool");
  }
  const computedTrust = computeWakeTrust(trusts);
  const effectiveTrust: OriginTrust =
    !isHuman && computedTrust === "human_verified" ? "internal_tool" : computedTrust;

  const nowIso = input.nowIso ?? new Date().toISOString();
  const proposalId = `prop_${randomUUID().replaceAll("-", "").slice(0, 16)}`;

  const event = store.appendEvent({
    workspaceId: input.workspaceId,
    djinnId: input.djinnId ?? null,
    runId: input.runId ?? null,
    kind: "proposal.created",
    zone: isHuman && effectiveTrust === "human_verified" ? "trusted" : "untrusted",
    trustLabel:
      effectiveTrust === "human_verified"
        ? "trusted"
        : effectiveTrust === "internal_tool"
          ? "untrusted_internal"
          : "untrusted_external",
    originTrust: effectiveTrust,
    parentEventIds: sourceIds,
    isHumanOperator: isHuman,
    sourceEventIds: sourceIds,
    payload: {
      proposalId,
      topic: fields.value.topic,
      key: scrubbedKey,
      value: scrubbedValue,
      supersedesId,
      quote: scrubbedQuote,
    },
    createdAt: nowIso,
    knownSecrets: input.knownSecrets,
  });

  const proposal = store.upsertProposal({
    proposalId,
    workspaceId: input.workspaceId,
    topic: fields.value.topic,
    key: scrubbedKey,
    value: scrubbedValue,
    supersedesId,
    originTrust: effectiveTrust,
    sourceEventIds: dedupeStrings([...sourceIds, event.event_id]),
    quote: scrubbedQuote,
    status: "pending",
    decidedBy: null,
    decidedAt: null,
    createdAt: nowIso,
  });

  return ok({ proposal, event });
}

export interface DecideProposalInput {
  readonly workspaceId: string;
  readonly proposalId: string;
  readonly decision: "approved" | "rejected";
  readonly decidedBy: string;
  readonly isHumanOperator: boolean;
  readonly nowIso?: string;
}

export interface DecideProposalOutcome {
  readonly proposal: ProposalRecord;
  readonly belief: BeliefRecord | null;
  readonly supersededBelief: BeliefRecord | null;
  readonly event: StoredEventRecord;
}

/**
 * Human-gated proposal resolution.
 * Strictly refuses non-human promotion into active `beliefs`.
 * Preserves original proposal `sourceEventIds` on promoted beliefs so later
 * causal quarantine of a poisoned source event still catches and rolls back the belief.
 */
export function decideProposal(
  store: ControlPlaneStore,
  input: DecideProposalInput,
): ParseResult<DecideProposalOutcome> {
  if (!isNonEmptyString(input.decidedBy)) {
    return err("decidedBy must be non-empty");
  }
  if (input.decision === "approved" && !input.isHumanOperator) {
    return err("only human_verified approval may promote a proposal into active beliefs");
  }

  const proposal = store.getProposal(input.proposalId);
  if (proposal === null || proposal.workspaceId !== input.workspaceId) {
    return err(`proposal '${input.proposalId}' not found in workspace '${input.workspaceId}'`);
  }
  if (proposal.status !== "pending") {
    return err(`proposal '${input.proposalId}' is already '${proposal.status}'`);
  }

  const nowIso = input.nowIso ?? new Date().toISOString();

  // Fail closed if any causal source event of this proposal has been quarantined.
  const quarantinedSet = new Set(store.listQuarantinedEventIds(input.workspaceId));
  if (proposal.sourceEventIds.some((evId) => quarantinedSet.has(evId))) {
    store.upsertProposal({
      ...proposal,
      status: "quarantined",
      decidedBy: input.decidedBy,
      decidedAt: nowIso,
    });
    return err(`proposal '${input.proposalId}' references quarantined lineage and cannot be approved`);
  }

  const decisionEvent = store.appendEvent({
    workspaceId: input.workspaceId,
    djinnId: null,
    runId: null,
    kind: "proposal.decided",
    zone: input.isHumanOperator ? "trusted" : "untrusted",
    trustLabel: input.isHumanOperator ? "trusted" : "untrusted_internal",
    originTrust: input.isHumanOperator ? "human_verified" : "internal_tool",
    parentEventIds: proposal.sourceEventIds,
    isHumanOperator: input.isHumanOperator,
    sourceEventIds: proposal.sourceEventIds,
    payload: {
      proposalId: proposal.proposalId,
      decision: input.decision,
      decidedBy: input.decidedBy,
    },
    createdAt: nowIso,
  });

  if (input.decision === "rejected") {
    const updated = store.upsertProposal({
      ...proposal,
      status: "rejected",
      decidedBy: input.decidedBy,
      decidedAt: nowIso,
    });
    return ok({
      proposal: updated,
      belief: null,
      supersededBelief: null,
      event: decisionEvent,
    });
  }

  const promoted = assertBelief(store, {
    workspaceId: input.workspaceId,
    topic: proposal.topic,
    key: proposal.key,
    value: proposal.value,
    supersedesId: proposal.supersedesId,
    sourceEventIds: dedupeStrings([...proposal.sourceEventIds, decisionEvent.event_id]),
    quote: proposal.quote,
    isHumanOperator: true,
    nowIso,
  });
  if (!promoted.ok) return promoted;

  const approvedProposal = store.upsertProposal({
    ...proposal,
    status: "approved",
    decidedBy: input.decidedBy,
    decidedAt: nowIso,
  });

  return ok({
    proposal: approvedProposal,
    belief: promoted.value.belief,
    supersededBelief: promoted.value.supersededBelief,
    event: decisionEvent,
  });
}

export interface QuarantineSideEffectManifest {
  readonly taintedWakeIds: readonly string[];
  readonly taintedRunIds: readonly string[];
  readonly taintedOrderIds: readonly string[];
  readonly taintedApprovalIds: readonly string[];
}

export interface QuarantineReport {
  readonly workspaceId: string;
  readonly rootEventId: string;
  readonly quarantinedAt: string;
  readonly quarantinedEventIds: readonly string[];
  readonly quarantinedBeliefIds: readonly string[];
  readonly quarantinedProposalIds: readonly string[];
  readonly restoredBeliefIds: readonly string[];
  readonly sideEffects: QuarantineSideEffectManifest;
}

function pushMapList<V>(map: Map<string, V[]>, key: string, value: V): void {
  const existing = map.get(key);
  if (existing === undefined) {
    map.set(key, [value]);
  } else {
    existing.push(value);
  }
}

/**
 * Recursive causal quarantine across BOTH `event_lineage.parent_event_ids` AND
 * `wake_reads` (`input_event_ids` / `input_belief_ids` -> `emitted_event_ids`)
 * with full cycle protection.
 *
 * Marks the root event and every transitive descendant event, belief, and
 * proposal as quarantined, restores valid displaced beliefs (`supersedes_id`)
 * unless another non-quarantined belief supersedes them, and returns a
 * side-effect manifest of tainted wakes, runs, orders, and approvals.
 */
export function quarantineEventLineage(
  store: ControlPlaneStore,
  workspaceId: string,
  rootEventId: string,
  opts?: { readonly nowIso?: string },
): QuarantineReport {
  const nowIso = opts?.nowIso ?? new Date().toISOString();
  const lineageRows = store.listEventLineage(workspaceId);
  const events = store.listEventsSince(0, workspaceId);
  const wakeReads = store.listWakeReads(workspaceId);
  const beliefs = store.listBeliefs(workspaceId);
  const proposals = store.listProposals(workspaceId);

  const eventById = new Map<string, StoredEventRecord>();
  const childrenByParentEvent = new Map<string, string[]>();

  for (const ev of events) {
    eventById.set(ev.event_id, ev);
    const parents = dedupeStrings([
      ...(ev.parentEventIds ?? ev.parent_event_ids ?? []),
      ...ev.source_event_ids,
    ]);
    for (const parentId of parents) {
      pushMapList(childrenByParentEvent, parentId, ev.event_id);
    }
  }

  for (const lin of lineageRows) {
    for (const parentId of lin.parentEventIds) {
      pushMapList(childrenByParentEvent, parentId, lin.eventId);
    }
  }

  const wakesByInputEvent = new Map<string, WakeReadRecord[]>();
  const wakesByInputBelief = new Map<string, WakeReadRecord[]>();
  for (const wake of wakeReads) {
    for (const evId of wake.inputEventIds) {
      pushMapList(wakesByInputEvent, evId, wake);
    }
    for (const belId of wake.inputBeliefIds) {
      pushMapList(wakesByInputBelief, belId, wake);
    }
  }

  const beliefsBySourceEvent = new Map<string, BeliefRecord[]>();
  for (const belief of beliefs) {
    for (const srcId of belief.sourceEventIds) {
      pushMapList(beliefsBySourceEvent, srcId, belief);
    }
  }

  const visitedEvents = new Set<string>();
  const visitedBeliefs = new Set<string>();
  const visitedWakes = new Set<string>();

  const eventQueue: string[] = [rootEventId];
  const beliefQueue: string[] = [];

  while (eventQueue.length > 0 || beliefQueue.length > 0) {
    while (eventQueue.length > 0) {
      const evId = eventQueue.shift();
      if (evId === undefined || visitedEvents.has(evId)) continue;
      visitedEvents.add(evId);

      const children = childrenByParentEvent.get(evId);
      if (children !== undefined) {
        for (const childId of children) {
          if (!visitedEvents.has(childId)) eventQueue.push(childId);
        }
      }

      const wakes = wakesByInputEvent.get(evId);
      if (wakes !== undefined) {
        for (const wake of wakes) {
          if (visitedWakes.has(wake.wakeId)) continue;
          visitedWakes.add(wake.wakeId);
          for (const emittedId of wake.emittedEventIds) {
            if (!visitedEvents.has(emittedId)) eventQueue.push(emittedId);
          }
        }
      }

      const derivedBeliefs = beliefsBySourceEvent.get(evId);
      if (derivedBeliefs !== undefined) {
        for (const bel of derivedBeliefs) {
          if (!visitedBeliefs.has(bel.beliefId)) beliefQueue.push(bel.beliefId);
        }
      }
    }

    while (beliefQueue.length > 0) {
      const belId = beliefQueue.shift();
      if (belId === undefined || visitedBeliefs.has(belId)) continue;
      visitedBeliefs.add(belId);

      const wakes = wakesByInputBelief.get(belId);
      if (wakes !== undefined) {
        for (const wake of wakes) {
          if (visitedWakes.has(wake.wakeId)) continue;
          visitedWakes.add(wake.wakeId);
          for (const emittedId of wake.emittedEventIds) {
            if (!visitedEvents.has(emittedId)) eventQueue.push(emittedId);
          }
        }
      }
    }
  }

  const quarantinedEventIds = [...visitedEvents];
  const quarantinedBeliefIds = [...visitedBeliefs];

  // 1. Mark all affected events and permanent lineage entries as quarantined.
  store.markEventsQuarantined(workspaceId, quarantinedEventIds, nowIso);

  // 2. Mark all affected proposals as quarantined.
  const quarantinedProposalIds: string[] = [];
  for (const prop of proposals) {
    if (prop.sourceEventIds.some((evId) => visitedEvents.has(evId))) {
      quarantinedProposalIds.push(prop.proposalId);
      if (prop.status !== "quarantined") {
        store.upsertProposal({ ...prop, status: "quarantined" });
      }
    }
  }

  // 3. Mark all affected beliefs as quarantined and collect displaced predecessors.
  const displacedCandidateIds = new Set<string>();
  for (const belId of quarantinedBeliefIds) {
    const bel = store.getBelief(belId);
    if (bel === null || bel.workspaceId !== workspaceId) continue;
    if (bel.supersedesId !== null) {
      displacedCandidateIds.add(bel.supersedesId);
    }
    if (bel.status !== "quarantined") {
      store.upsertBelief({ ...bel, status: "quarantined" });
    }
  }

  // 4. Restore valid displaced beliefs unless another non-quarantined belief supersedes them.
  const restoredBeliefIds: string[] = [];
  const allAfterQuarantine = store.listBeliefs(workspaceId);
  for (const candidateId of displacedCandidateIds) {
    const candidate = store.getBelief(candidateId);
    if (candidate === null || candidate.workspaceId !== workspaceId) continue;
    if (candidate.status !== "superseded" || visitedBeliefs.has(candidate.beliefId)) continue;

    const supersededByValidBelief = allAfterQuarantine.some(
      (other) =>
        other.beliefId !== candidate.beliefId &&
        other.status !== "quarantined" &&
        other.supersedesId === candidate.beliefId,
    );
    if (supersededByValidBelief) continue;

    const activeConflictOnKey = allAfterQuarantine.some(
      (other) =>
        other.beliefId !== candidate.beliefId &&
        other.status === "active" &&
        other.validTo === null &&
        other.supersededAt === null &&
        other.topic === candidate.topic &&
        other.key.trim().toLowerCase() === candidate.key.trim().toLowerCase(),
    );
    if (activeConflictOnKey) continue;

    store.upsertBelief({
      ...candidate,
      status: "active",
      supersededAt: null,
      validTo: null,
    });
    restoredBeliefIds.push(candidate.beliefId);
  }

  // 5. Build side-effect manifest for tainted wakes, runs, orders, and approvals.
  const taintedRunIds = new Set<string>();
  const taintedOrderIds = new Set<string>();
  const taintedApprovalIds = new Set<string>();

  for (const evId of quarantinedEventIds) {
    const ev = eventById.get(evId);
    if (ev === undefined) continue;
    if (ev.run_id !== null && ev.run_id.length > 0) {
      taintedRunIds.add(ev.run_id);
    }
    if (isString(ev.payload.orderId) && ev.payload.orderId.length > 0) {
      taintedOrderIds.add(ev.payload.orderId);
    }
    if (isString(ev.payload.order_id) && ev.payload.order_id.length > 0) {
      taintedOrderIds.add(ev.payload.order_id);
    }
    if (isString(ev.payload.approvalId) && ev.payload.approvalId.length > 0) {
      taintedApprovalIds.add(ev.payload.approvalId);
    }
    if (isString(ev.payload.approval_id) && ev.payload.approval_id.length > 0) {
      taintedApprovalIds.add(ev.payload.approval_id);
    }
  }

  return {
    workspaceId,
    rootEventId,
    quarantinedAt: nowIso,
    quarantinedEventIds,
    quarantinedBeliefIds,
    quarantinedProposalIds,
    restoredBeliefIds,
    sideEffects: {
      taintedWakeIds: [...visitedWakes],
      taintedRunIds: [...taintedRunIds],
      taintedOrderIds: [...taintedOrderIds],
      taintedApprovalIds: [...taintedApprovalIds],
    },
  };
}
