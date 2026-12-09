// Registers Cuewright's transcription workers and Cuewright's own procurement agent in the self-deployed
// ERC-8004 IdentityRegistry. Each worker registers from its own owner wallet, so the identity NFT and its
// default agentWallet are that owner (which is also its ProviderRegistry payout wallet). Idempotent.
//
// Env: DATABASE_URL, PUBLIC_URL (the site that serves the registration files), AEVUM_RPC_URL,
//      KEYSTORE_PASSWORD_FILE + PROVIDER_A_OWNER_KEYSTORE, PROVIDER_B_OWNER_KEYSTORE, AGENT_KEYSTORE
//      (or the matching *_PRIVATE_KEY).
import { connect } from "@cuewright/db";
import { createPublicClient, createWalletClient, decodeEventLog, getAddress, http } from "viem";
import { AEVUM_RPC_URL, IDENTITY_REGISTRY_ADDRESS, aevumChain, explorerTx, identityRegistryAbi } from "@cuewright/aevum";
import { loadRoleAccount } from "@cuewright/settlement";

const PUBLIC_URL = (process.env.PUBLIC_URL ?? "").replace(/\/$/, "");
if (!PUBLIC_URL.startsWith("https://")) throw new Error("Set PUBLIC_URL to the public https site address");
const chain = aevumChain(process.env.AEVUM_RPC_URL || AEVUM_RPC_URL);
const pub = createPublicClient({ chain, transport: http() });
const sql = connect(process.env.DATABASE_URL!, { max: 1, app: "erc8004-register" });

async function register(role: string, uri: string): Promise<{ agentId: bigint; tx: string }> {
  const account = loadRoleAccount(role);
  const wallet = createWalletClient({ chain, account, transport: http() });
  const hash = await wallet.writeContract({ address: IDENTITY_REGISTRY_ADDRESS, abi: identityRegistryAbi, functionName: "register", args: [uri] });
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`register reverted for ${role}: ${hash}`);
  for (const l of receipt.logs) {
    if (l.address.toLowerCase() !== IDENTITY_REGISTRY_ADDRESS.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi: identityRegistryAbi, data: l.data, topics: l.topics });
      if (ev.eventName === "Registered") return { agentId: (ev.args as { agentId: bigint }).agentId, tx: hash };
    } catch {
      // other registry events (Transfer, MetadataSet)
    }
  }
  throw new Error(`no Registered event in ${hash}`);
}

const workers = [
  { slug: "cuewright-a", role: "provider-a-owner" },
  { slug: "cuewright-b", role: "provider-b-owner" },
];
for (const w of workers) {
  const [p] = await sql<{ owner_wallet: string; identity_id: string | null }[]>`select owner_wallet, identity_id::text from providers where slug = ${w.slug}`;
  if (!p) throw new Error(`provider ${w.slug} not found`);
  if (p.identity_id !== null) {
    console.log(`${w.slug}: already registered as agent ${p.identity_id}`);
    continue;
  }
  if (loadRoleAccount(w.role).address.toLowerCase() !== p.owner_wallet.toLowerCase()) throw new Error(`${w.role} key is not ${w.slug}'s owner wallet`);
  const r = await register(w.role, `${PUBLIC_URL}/v1/identity/providers/${w.slug}/registration.json`);
  await sql`update providers set identity_registry = ${IDENTITY_REGISTRY_ADDRESS.toLowerCase()}, identity_id = ${r.agentId.toString()}, identity_tx = ${r.tx}, identity_status = 'identity_linked' where slug = ${w.slug}`;
  console.log(`${w.slug}: agent ${r.agentId}  ${explorerTx(r.tx)}`);
}

const agent = loadRoleAccount("agent");
const owned = (await pub.readContract({ address: IDENTITY_REGISTRY_ADDRESS, abi: identityRegistryAbi, functionName: "balanceOf", args: [agent.address] })) as bigint;
if (owned > 0n) {
  console.log(`cuewright agent ${getAddress(agent.address)}: already holds an identity (set CUEWRIGHT_AGENT_ERC8004_ID from the Registered event)`);
} else {
  const r = await register("agent", `${PUBLIC_URL}/v1/identity/agent/registration.json`);
  console.log(`cuewright agent: agent ${r.agentId}  ${explorerTx(r.tx)}  -> set CUEWRIGHT_AGENT_ERC8004_ID=${r.agentId}`);
}
await sql.end();
