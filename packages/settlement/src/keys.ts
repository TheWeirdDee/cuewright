import { createDecipheriv, scryptSync, pbkdf2Sync } from "node:crypto";
import { readFileSync } from "node:fs";
import { keccak256, type Hex } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";

/**
 * Load a role key. Hosted: `<ROLE>_PRIVATE_KEY` injected by the platform secret manager.
 * Local: encrypted V3 keystore at `<ROLE>_KEYSTORE` with the password in `KEYSTORE_PASSWORD_FILE`.
 * Keys never come from the repository, logs or API responses.
 */
export function loadRoleAccount(role: string, env: NodeJS.ProcessEnv = process.env): PrivateKeyAccount {
  const envName = role.toUpperCase().replace(/-/g, "_");
  const raw = env[`${envName}_PRIVATE_KEY`];
  if (raw) return privateKeyToAccount(normalizeKey(raw));
  const ks = env[`${envName}_KEYSTORE`];
  const pwFile = env.KEYSTORE_PASSWORD_FILE;
  if (!ks || !pwFile) throw new Error(`No key configured for role ${role}: set ${envName}_KEYSTORE and KEYSTORE_PASSWORD_FILE`);
  return privateKeyToAccount(decryptKeystore(readFileSync(ks, "utf8"), readFileSync(pwFile, "utf8").trim()));
}

export function hasRoleKey(role: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const envName = role.toUpperCase().replace(/-/g, "_");
  return Boolean(env[`${envName}_PRIVATE_KEY`] || (env[`${envName}_KEYSTORE`] && env.KEYSTORE_PASSWORD_FILE));
}

const normalizeKey = (k: string): Hex => (k.startsWith("0x") ? k : `0x${k}`) as Hex;

/** Web3 Secret Storage v3 (scrypt or pbkdf2, aes-128-ctr), as written by eth-account and Foundry. */
export function decryptKeystore(json: string, password: string): Hex {
  const ks = JSON.parse(json) as {
    crypto?: KeystoreCrypto;
    Crypto?: KeystoreCrypto;
  };
  const c = ks.crypto ?? ks.Crypto;
  if (!c || c.cipher !== "aes-128-ctr") throw new Error("Unsupported keystore");
  const salt = Buffer.from(c.kdfparams.salt, "hex");
  let dk: Buffer;
  if (c.kdf === "scrypt") {
    const { n, r, p, dklen } = c.kdfparams;
    dk = scryptSync(password, salt, dklen, { N: n, r, p, maxmem: 256 * n * r + 1024 * 1024 });
  } else if (c.kdf === "pbkdf2") {
    dk = pbkdf2Sync(password, salt, c.kdfparams.c, c.kdfparams.dklen, "sha256");
  } else {
    throw new Error(`Unsupported kdf ${c.kdf}`);
  }
  const ciphertext = Buffer.from(c.ciphertext, "hex");
  const mac = keccak256(Buffer.concat([dk.subarray(16, 32), ciphertext])).slice(2);
  if (mac !== c.mac.toLowerCase()) throw new Error("Wrong keystore password");
  const decipher = createDecipheriv("aes-128-ctr", dk.subarray(0, 16), Buffer.from(c.cipherparams.iv, "hex"));
  return `0x${Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("hex")}`;
}

interface KeystoreCrypto {
  cipher: string;
  ciphertext: string;
  cipherparams: { iv: string };
  kdf: "scrypt" | "pbkdf2";
  kdfparams: { salt: string; n: number; r: number; p: number; dklen: number; c: number };
  mac: string;
}
