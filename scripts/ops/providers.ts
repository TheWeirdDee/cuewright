// Register Cuewright's two demo provider workers on ProviderRegistry and mirror them in the database.
// Idempotent: an existing on-chain registration is read back, not re-sent; existing DB rows are updated.
// Provider and verifier API keys are written to a private env file (never printed).
//
// Env: DATABASE_URL, AEVUM_RPC_URL, PROVIDER_REGISTRY_ADDRESS, API_KEY_PEPPER, KEYSTORE_PASSWORD_FILE,
//      PROVIDER_A_OWNER_KEYSTORE, PROVIDER_A_SIGNER_KEYSTORE, PROVIDER_B_OWNER_KEYSTORE, PROVIDER_B_SIGNER_KEYSTORE,
//      SERVICE_KEYS_FILE (where to write the issued API keys)
import { createHmac, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createPublicClient, createWalletClient, getAddress, http, keccak256, toHex, type Hex, type PublicClient } from "viem";
import { aevumChain, providerRegistryAbi } from "@cuewright/aevum";
import { connect, migrate } from "@cuewright/db";
import { loadRoleAccount } from "@cuewright/settlement";
import { canonicalJson } from "@cuewright/shared";

const env = process.env;
const need = (k: string) => {
  const v = env[k];
  if (!v) throw new Error(`${k} is required`);
  return v;
};

const MODEL = { id: "Systran/faster-whisper-base", revision: "ebe41f70d5b6dfa9166e2c581c45c9c0cfc57b66" };
const TERMS = (name: string, perMin: string, min: string) =>
  `${name} transcribes assigned audio clips with ${MODEL.id}@${MODEL.revision} (faster-whisper, int8, CPU) and returns word-timed ` +
  `transcripts signed by its registered result key. Price ${perMin} atomic tUSD8 per audio minute, minimum ${min} per segment. ` +
  `Payment only for results accepted by the job's designated verifier before the on-chain assignment deadline. Clips are deleted ` +
  `after delivery. Aevum Testnet only; test tokens have no monetary value.`;

const PROVIDERS = [
  { slug: "cuewright-a", name: "Cuewright Worker A", owner: "provider-a-owner", signer: "provider-a-signer", perMin: 45_000n, min: 5_000n,
    note: "Operated by the Cuewright team on a 2-vCPU cloud container. Used for the controlled interruption in the live demo." },
  { slug: "cuewright-b", name: "Cuewright Worker B", owner: "provider-b-owner", signer: "provider-b-signer", perMin: 60_000n, min: 5_000n,
    note: "Operated by the Cuewright team as an independent second worker process." },
];

const rpc = env.AEVUM_RPC_URL ?? "https://rpc-test.qday.info";
const chain = aevumChain(rpc);
const pub = createPublicClient({ chain, transport: http(rpc) }) as PublicClient;
const registry = getAddress(need("PROVIDER_REGISTRY_ADDRESS"));
const sql = connect(need("DATABASE_URL"), { app: "cuewright-ops" });
await migrate(sql, () => undefined);
const pepper = need("API_KEY_PEPPER");
const keysFile = need("SERVICE_KEYS_FILE");
const issued: Record<string, string> = existsSync(keysFile)
  ? Object.fromEntries(readFileSync(keysFile, "utf8").split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]))
  : {};

async function issueKey(owner: { providerId?: string; service?: string }, name: string, scopes: string[], envName: string) {
  // Keep an existing key only if this database still knows it (a fresh or reset database needs new keys).
  // Rotate by deleting the line and revoking in the DB.
  const known = issued[envName]
    ? await sql`select 1 from api_keys where token_hash = ${createHmac("sha256", pepper).update(issued[envName]).digest("hex")} and revoked_at is null`
    : [];
  if (known.length) return;
  const token = `cw_${randomBytes(32).toString("base64url")}`;
  await sql`insert into api_keys (provider_id, service, name, prefix, token_hash, scopes)
    values (${owner.providerId ?? null}, ${owner.service ?? null}, ${name}, ${token.slice(0, 10)}, ${createHmac("sha256", pepper).update(token).digest("hex")}, ${scopes})`;
  issued[envName] = token;
}

for (const p of PROVIDERS) {
  const owner = loadRoleAccount(p.owner, env);
  const signer = loadRoleAccount(p.signer, env);
  const terms = TERMS(p.name, p.perMin.toString(), p.min.toString());
  const termsHash = keccak256(toHex(terms));
  const capability = { models: [MODEL], languages: ["*"], formats: ["words+timestamps"], maxClipSec: 32, runtime: "faster-whisper 1.2.1 int8 cpu" };
  const capabilityHash = keccak256(toHex(canonicalJson(capability)));

  const reg = (await pub.readContract({ address: registry, abi: providerRegistryAbi, functionName: "getProvider", args: [owner.address] })) as {
    exists: boolean; payout: string; quoteSigner: string; resultSigner: string; termsHash: string;
  };
  let txHash: Hex | null = null;
  let block: bigint | null = null;
  const matches = reg.exists && getAddress(reg.payout) === owner.address && getAddress(reg.quoteSigner) === signer.address && reg.termsHash === termsHash;
  if (!matches) {
    const wallet = createWalletClient({ account: owner, chain, transport: http(rpc) });
    const fn = reg.exists ? "update" : "register";
    txHash = await wallet.writeContract({ address: registry, abi: providerRegistryAbi, functionName: fn, args: [owner.address, signer.address, signer.address, termsHash, capabilityHash, "0x"], type: "legacy" });
    const receipt = await pub.waitForTransactionReceipt({ hash: txHash, confirmations: 2 });
    if (receipt.status !== "success") throw new Error(`${fn} reverted for ${p.slug}: ${txHash}`);
    block = receipt.blockNumber;
    console.log(`${p.slug}: ${fn} confirmed in block ${block} tx ${txHash}`);
  } else {
    console.log(`${p.slug}: already registered with matching terms`);
  }
  const [row] = await sql<{ id: string }[]>`
    insert into providers (slug, display_name, operator_note, owner_wallet, payout_wallet, quote_signer, result_signer, terms_hash, terms_text,
      capability_json, price_atomic_per_min, min_atomic, languages, model_id, model_revision, capacity, registry_tx, registry_block, identity_status)
    values (${p.slug}, ${p.name}, ${p.note}, ${owner.address.toLowerCase()}, ${owner.address.toLowerCase()}, ${signer.address.toLowerCase()},
      ${signer.address.toLowerCase()}, ${termsHash}, ${terms}, ${sql.json(capability)}, ${p.perMin.toString()}, ${p.min.toString()}, ${["*"]},
      ${MODEL.id}, ${MODEL.revision}, 1, ${txHash}, ${block?.toString() ?? null}, 'registry_confirmed')
    on conflict (slug) do update set display_name = excluded.display_name, operator_note = excluded.operator_note, payout_wallet = excluded.payout_wallet,
      quote_signer = excluded.quote_signer, result_signer = excluded.result_signer, terms_hash = excluded.terms_hash, terms_text = excluded.terms_text,
      capability_json = excluded.capability_json, price_atomic_per_min = excluded.price_atomic_per_min, min_atomic = excluded.min_atomic,
      registry_tx = coalesce(excluded.registry_tx, providers.registry_tx), registry_block = coalesce(excluded.registry_block, providers.registry_block),
      updated_at = now(), version = providers.version + 1
    returning id`;
  await issueKey({ providerId: row!.id }, `${p.slug} worker`, ["provider:quote", "provider:work"], `${p.slug.toUpperCase().replace(/-/g, "_")}_API_KEY`);
}
await issueKey({ service: "verifier" }, "verifier", ["verifier"], "VERIFIER_API_KEY");
writeFileSync(keysFile, Object.entries(issued).map(([k, v]) => `${k}=${v}`).join("\n") + "\n", { mode: 0o600 });
console.log(`API keys stored in ${keysFile} (${Object.keys(issued).join(", ")})`);
await sql.end();
