// Moves test funds between Cuewright roles on Aevum Testnet. Prints addresses and tx hashes only.
// Env: FROM_ROLE (e.g. demo-pool), TO (address), AMOUNT (decimal), ASSET (tusd8 | native),
//      <FROM_ROLE>_KEYSTORE + KEYSTORE_PASSWORD_FILE or <FROM_ROLE>_PRIVATE_KEY, AEVUM_RPC_URL.
import { createPublicClient, createWalletClient, getAddress, http, parseEther, parseUnits } from "viem";
import { AEVUM_RPC_URL, TUSD8_ADDRESS, aevumChain, erc20Abi, explorerTx } from "@cuewright/aevum";
import { loadRoleAccount } from "@cuewright/settlement";

const role = process.env.FROM_ROLE;
const to = process.env.TO;
const amount = process.env.AMOUNT;
const asset = (process.env.ASSET ?? "tusd8").toLowerCase();
if (!role || !to || !amount) throw new Error("Set FROM_ROLE, TO and AMOUNT");

const chain = aevumChain(process.env.AEVUM_RPC_URL || AEVUM_RPC_URL);
const account = loadRoleAccount(role);
const pub = createPublicClient({ chain, transport: http() });
const wallet = createWalletClient({ chain, account, transport: http() });

const hash =
  asset === "native"
    ? await wallet.sendTransaction({ to: getAddress(to), value: parseEther(amount) })
    : await wallet.writeContract({ address: TUSD8_ADDRESS, abi: erc20Abi, functionName: "transfer", args: [getAddress(to), parseUnits(amount, 6)] });
const receipt = await pub.waitForTransactionReceipt({ hash });
console.log(`${role} ${account.address} -> ${getAddress(to)} ${amount} ${asset === "native" ? "tQDAY" : "tUSD8"}: ${receipt.status}`);
console.log(explorerTx(hash));
