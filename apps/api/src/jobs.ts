import { getAddress, keccak256, verifyTypedData, type Address, type Hex } from "viem";
import {
  LayeredMerkleTree,
  TUSD8_EIP712,
  appDomain,
  audioCommitment,
  cuewrightTypes,
  providerLeafHash,
  receiveWithAuthorizationTypes,
  segmentId as computeSegmentId,
  segmentLeafHash,
  textDigest,
  type JobMandate,
  type ProviderLeaf,
} from "@cuewright/aevum";
import { priceFor } from "@cuewright/agent";
import { AppError, canonicalJson, formatTusd8, randomBytes32 } from "@cuewright/shared";
import type { Ctx } from "./context.ts";

export const SAMPLE_RATE = 16_000;

export interface MediaManifest {
  sampleRate: number;
  samples: number;
  durationMs: number;
  speechMs: number;
  contextMs: number;
  segments: { index: number; core_start: number; core_end: number; context_start: number; context_end: number; clip_file: string; clip_sha256: string; speech_ms: number }[];
}

export interface ProviderRow {
  id: string;
  slug: string;
  display_name: string;
  owner_wallet: string;
  payout_wallet: string;
  quote_signer: string;
  result_signer: string;
  terms_hash: string;
  price_atomic_per_min: string;
  min_atomic: string;
  identity_registry: string | null;
  identity_id: string | null;
  active: boolean;
  paused: boolean;
  last_heartbeat_at: Date | null;
  capacity: number;
  languages: string[];
}

/**
 * The acceptance rules the buyer signs: their hash is in the mandate, in every segment leaf and in every acceptance.
 * The verifier reads its thresholds from this document and refuses to sign if it doesn't hash to the signed value.
 */
export const policyFor = (profile: "standard" | "reviewed", assignmentTtlSec: number) => ({
  version: "cuewright.policy.v2",
  profile,
  verifier: "independent faster-whisper tiny re-transcription",
  // Chosen from measured results: docs/quality/README.md, "How the verifier decides".
  acceptMaxWer: 0.25,
  rejectMinWer: 0.75,
  maxCharsPerSec: 35,
  assignmentTtlSec,
});

export const identityRef = (p: { identity_registry: string | null; identity_id: string | null }): Hex =>
  p.identity_registry && p.identity_id !== null
    ? keccak256(new TextEncoder().encode(`${p.identity_registry.toLowerCase()}:${p.identity_id}`))
    : (`0x${"0".repeat(64)}` as Hex);

export const providerLeaf = (p: ProviderRow): ProviderLeaf => ({
  providerOwner: getAddress(p.owner_wallet),
  payout: getAddress(p.payout_wallet),
  quoteSigner: getAddress(p.quote_signer),
  resultSigner: getAddress(p.result_signer),
  termsHash: p.terms_hash as Hex,
  identityRef: identityRef(p),
});

export interface CreateJobInput {
  workspaceId: string;
  userId: string;
  mediaId: string;
  ownerWallet: string;
  language: string;
  profile: "standard" | "reviewed";
  capAtomic: bigint;
  providerIds: string[];
  assignmentTtlSec: number;
  deadlineMinutes: number;
  demoSessionId?: string;
}

/** Plan a job: immutable manifest, provider set, policy and mandate. Nothing is signed or spent here. */
export async function createJob(ctx: Ctx, input: CreateJobInput) {
  const [media] = await ctx.sql<{ id: string; file_name: string; status: string; duration_ms: number }[]>`
    select id, file_name, status, duration_ms from media where id = ${input.mediaId} and workspace_id = ${input.workspaceId}`;
  if (!media) throw new AppError("NOT_FOUND", "That recording doesn't exist.");
  if (media.status !== "READY") throw new AppError("STATE_CONFLICT", "The recording is still being checked.");
  const manifest = JSON.parse((await ctx.storage.get(`media/${media.id}/manifest.json`)).toString("utf8")) as MediaManifest;

  const providers = await ctx.sql<ProviderRow[]>`select * from providers where id = any(${input.providerIds}) and active order by slug`;
  if (providers.length !== new Set(input.providerIds).size) throw new AppError("VALIDATION_FAILED", "A selected provider is not available.");
  if (providers.length === 0) throw new AppError("NO_PROVIDER", "No provider can finish this within your budget. Raise the budget or extend the deadline.");

  const chainJobId = randomBytes32();
  const policy = policyFor(input.profile, input.assignmentTtlSec);
  const policyHash = textDigest(canonicalJson(policy));

  // Per-segment cap: the most any approved provider would charge for that core duration.
  const segs = manifest.segments.map((s) => {
    const durationMs = Math.round(((s.core_end - s.core_start) * 1000) / SAMPLE_RATE);
    const maxAtomic = providers.reduce((m, p) => {
      const price = priceFor(
        { priceAtomicPerMin: BigInt(p.price_atomic_per_min), minAtomic: BigInt(p.min_atomic) } as never,
        durationMs,
      );
      return price > m ? price : m;
    }, 0n);
    const salt = randomBytes32();
    const commitment = audioCommitment(salt, `0x${s.clip_sha256}`, BigInt(s.core_start), BigInt(s.core_end));
    const segId = computeSegmentId(chainJobId, s.index, BigInt(s.core_start), BigInt(s.core_end), commitment);
    return { ...s, durationMs, maxAtomic, salt, commitment, segId };
  });

  const cheapestTotal = segs.reduce((sum, s) => {
    const cheapest = providers.reduce<bigint | null>((m, p) => {
      const price = priceFor({ priceAtomicPerMin: BigInt(p.price_atomic_per_min), minAtomic: BigInt(p.min_atomic) } as never, s.durationMs);
      return m === null || price < m ? price : m;
    }, null)!;
    return sum + cheapest;
  }, 0n);
  if (input.capAtomic < cheapestTotal) {
    throw new AppError("BUDGET_EXCEEDED", `No provider can finish this within your budget. This plan needs at least ${formatTusd8(cheapestTotal)}.`, {
      requiredAtomic: cheapestTotal.toString(),
    });
  }
  const maxSegment = segs.reduce((m, s) => (s.maxAtomic > m ? s.maxAtomic : m), 0n);

  const manifestTree = new LayeredMerkleTree(
    segs.map((s) =>
      segmentLeafHash(
        { index: s.index, segmentId: s.segId, startSample: BigInt(s.core_start), endSample: BigInt(s.core_end), commitment: s.commitment, maxAmount: s.maxAtomic },
        policyHash,
      ),
    ),
  );
  const leaves = providers.map((p) => providerLeaf(p));
  const providerTree = new LayeredMerkleTree(leaves.map((l) => providerLeafHash(l)));

  const now = Math.floor(Date.now() / 1000);
  const deadline = now + input.deadlineMinutes * 60;
  const mandate: JobMandate = {
    jobId: chainJobId,
    owner: getAddress(input.ownerWallet),
    agent: getAddress(ctx.cfg.AGENT_ADDRESS),
    verifier: getAddress(ctx.cfg.VERIFIER_ADDRESS),
    manifestRoot: manifestTree.root,
    providerRoot: providerTree.root,
    policyHash,
    cap: input.capAtomic,
    maxSegment: maxSegment > input.capAtomic ? input.capAtomic : maxSegment,
    segmentCount: segs.length,
    maxAttempts: 4,
    jobDeadline: BigInt(deadline),
    sessionExpiry: BigInt(deadline - 300),
    fundingNonce: randomBytes32(),
    mandateExpiry: BigInt(now + MANDATE_TTL_SEC),
  };

  return ctx.sql.begin(async (tx) => {
    const [job] = await tx<{ id: string }[]>`
      insert into jobs (workspace_id, owner_user_id, media_id, demo_session_id, title, language, quality_profile, chain_id, settlement_address,
        chain_job_id, owner_wallet, agent_wallet, verifier_wallet, cap_atomic, max_segment_atomic, max_attempts, assignment_ttl_sec,
        deadline_at, session_expiry_at, manifest_root, provider_root, policy_hash, policy_json, provider_ids, provider_leaves, funding_nonce, mandate_json, status)
      values (${input.workspaceId}, ${input.userId}, ${media.id}, ${input.demoSessionId ?? null}, ${media.file_name}, ${input.language}, ${input.profile},
        ${ctx.cfg.AEVUM_CHAIN_ID}, ${ctx.cfg.SETTLEMENT_ADDRESS.toLowerCase()}, ${chainJobId}, ${mandate.owner.toLowerCase()},
        ${mandate.agent.toLowerCase()}, ${mandate.verifier.toLowerCase()}, ${input.capAtomic.toString()}, ${mandate.maxSegment.toString()}, 4,
        ${input.assignmentTtlSec}, ${new Date(deadline * 1000)}, ${new Date(Number(mandate.sessionExpiry) * 1000)}, ${manifestTree.root},
        ${providerTree.root}, ${policyHash}, ${tx.json(policy)}, ${providers.map((p) => p.id)},
        ${tx.json(providers.map((p, i) => ({ providerId: p.id, leaf: leaves[i] })))}, ${mandate.fundingNonce},
        ${tx.json(serializeMandate(mandate))}, 'QUOTED')
      returning id`;
    for (const s of segs) {
      await tx`insert into segments (job_id, idx, core_start_sample, core_end_sample, context_start_sample, context_end_sample, duration_ms,
          clip_key, clip_sha256, salt, audio_commitment, segment_id, max_atomic)
        values (${job!.id}, ${s.index}, ${s.core_start}, ${s.core_end}, ${s.context_start}, ${s.context_end}, ${s.durationMs},
          ${`media/${media.id}/${s.clip_file}`}, ${`0x${s.clip_sha256}`}, ${s.salt}, ${s.commitment}, ${s.segId}, ${s.maxAtomic.toString()})`;
    }
    await tx`insert into job_events (job_id, type, actor, message, data)
      values (${job!.id}, 'job.planned', 'system', ${`Plan ready: ${segs.length} segments, up to ${formatTusd8(input.capAtomic)}.`},
        ${tx.json({ segments: segs.length, capAtomic: input.capAtomic.toString(), estimateAtomic: cheapestTotal.toString() })})`;
    return { id: job!.id, chainJobId, estimateAtomic: cheapestTotal, segments: segs.length };
  });
}

export const serializeMandate = (m: JobMandate) => ({
  ...m,
  cap: m.cap.toString(),
  maxSegment: m.maxSegment.toString(),
  jobDeadline: m.jobDeadline.toString(),
  sessionExpiry: m.sessionExpiry.toString(),
  mandateExpiry: m.mandateExpiry.toString(),
});

export const deserializeMandate = (j: Record<string, unknown>): JobMandate => ({
  jobId: j.jobId as Hex,
  owner: getAddress(j.owner as string),
  agent: getAddress(j.agent as string),
  verifier: getAddress(j.verifier as string),
  manifestRoot: j.manifestRoot as Hex,
  providerRoot: j.providerRoot as Hex,
  policyHash: j.policyHash as Hex,
  cap: BigInt(j.cap as string),
  maxSegment: BigInt(j.maxSegment as string),
  segmentCount: Number(j.segmentCount),
  maxAttempts: Number(j.maxAttempts),
  jobDeadline: BigInt(j.jobDeadline as string),
  sessionExpiry: BigInt(j.sessionExpiry as string),
  fundingNonce: j.fundingNonce as Hex,
  mandateExpiry: BigInt(j.mandateExpiry as string),
});

const MANDATE_TTL_SEC = 15 * 60;

/**
 * A plan's prices and signatures are valid for 15 minutes. If the owner comes back later (an agent drafted it, or
 * funding failed once), give the same plan new dates and a new funding nonce: the cap, sections, workers and policy
 * don't change. Only an unfunded plan is refreshed, and only when the old dates have run out or are about to.
 */
export async function refreshMandate(ctx: Ctx, jobId: string, mandate: JobMandate): Promise<JobMandate> {
  const now = Math.floor(Date.now() / 1000);
  if (Number(mandate.mandateExpiry) > now + 120) return mandate;
  const plannedAt = Number(mandate.mandateExpiry) - MANDATE_TTL_SEC;
  const deadline = now + (Number(mandate.jobDeadline) - plannedAt);
  const next: JobMandate = { ...mandate, jobDeadline: BigInt(deadline), sessionExpiry: BigInt(deadline - 300), mandateExpiry: BigInt(now + MANDATE_TTL_SEC), fundingNonce: randomBytes32() };
  const upd = await ctx.sql`update jobs set mandate_json = ${ctx.sql.json(serializeMandate(next))}, funding_nonce = ${next.fundingNonce},
      deadline_at = ${new Date(deadline * 1000)}, session_expiry_at = ${new Date((deadline - 300) * 1000)}, version = version + 1
    where id = ${jobId} and status = 'QUOTED' and mandate_json->>'fundingNonce' = ${mandate.fundingNonce} returning id`;
  if (upd.length) return next;
  const [row] = await ctx.sql<{ mandate_json: Record<string, unknown> }[]>`select mandate_json from jobs where id = ${jobId}`;
  return row ? deserializeMandate(row.mandate_json) : mandate;
}

/** The two signatures gasless funding needs, as exact EIP-712 payloads plus plain-language display values. */
export function fundingIntent(ctx: Ctx, mandate: JobMandate, display: { fileName: string; providers: string[]; segments: number }) {
  const settlement = getAddress(ctx.cfg.SETTLEMENT_ADDRESS);
  const validBefore = mandate.mandateExpiry;
  return {
    mandate: {
      domain: appDomain(ctx.cfg.AEVUM_CHAIN_ID, settlement),
      types: { JobMandate: cuewrightTypes.JobMandate },
      primaryType: "JobMandate" as const,
      message: serializeMandate(mandate),
    },
    tokenAuthorization: {
      domain: { ...TUSD8_EIP712, chainId: ctx.cfg.AEVUM_CHAIN_ID, verifyingContract: getAddress(ctx.cfg.TUSD8_ADDRESS) },
      types: receiveWithAuthorizationTypes,
      primaryType: "ReceiveWithAuthorization" as const,
      message: {
        from: mandate.owner,
        to: settlement,
        value: mandate.cap.toString(),
        validAfter: "0",
        validBefore: validBefore.toString(),
        nonce: mandate.fundingNonce,
      },
    },
    display: {
      buying: `subtitles for ${display.fileName}, ${display.segments} segments`,
      mostYouCanSpend: formatTusd8(mandate.cap),
      canBePaid: display.providers,
      ends: new Date(Number(mandate.jobDeadline) * 1000).toISOString(),
      gas: "Gasless, Cuewright's relayer pays gas.",
    },
  };
}

/** Check both signatures before queueing a relay, so a bad signature never costs gas. */
export async function verifyFundingSignatures(ctx: Ctx, mandate: JobMandate, ownerSig: Hex, tokenSig: Hex): Promise<boolean> {
  const settlement = getAddress(ctx.cfg.SETTLEMENT_ADDRESS);
  const m = await verifyTypedData({
    address: mandate.owner,
    domain: appDomain(ctx.cfg.AEVUM_CHAIN_ID, settlement),
    types: { JobMandate: cuewrightTypes.JobMandate },
    primaryType: "JobMandate",
    message: mandate,
    signature: ownerSig,
  });
  const t = await verifyTypedData({
    address: mandate.owner,
    domain: { ...TUSD8_EIP712, chainId: ctx.cfg.AEVUM_CHAIN_ID, verifyingContract: getAddress(ctx.cfg.TUSD8_ADDRESS) },
    types: receiveWithAuthorizationTypes,
    primaryType: "ReceiveWithAuthorization",
    message: { from: mandate.owner, to: settlement, value: mandate.cap, validAfter: 0n, validBefore: mandate.mandateExpiry, nonce: mandate.fundingNonce },
    signature: tokenSig,
  });
  return m && t;
}

export const providerAddress = (a: string): Address => getAddress(a);
