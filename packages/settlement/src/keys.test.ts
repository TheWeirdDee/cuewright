import { describe, expect, it } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { decryptKeystore } from "./keys.ts";

// TEST ONLY: a throwaway key encrypted with eth-account (scrypt n=2) for this test; holds no funds.
const KEY = "0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318";
const KEYSTORE = `{"address": "2c7536E3605D9C16a7a3D7b1898e529396a65c23", "crypto": {"cipher": "aes-128-ctr", "cipherparams": {"iv": "ea17f9f7683f9468be0a7722b0423a82"}, "ciphertext": "7c2e9f4d9d6fdb58a3c717574229d03b2eea7a046b8ff8f3a15f002f791fa133", "kdf": "scrypt", "kdfparams": {"dklen": 32, "n": 2, "r": 8, "p": 1, "salt": "ea134762016bee6a6623a7da781bf53f"}, "mac": "999f3e058ba54bcf7d5d94e9fda5f57e9e41eb6260ef23af86dbddc7e1c43a9d"}, "id": "db2132c0-d5e1-4681-9bc5-4067fbb6313b", "version": 3}`;

describe("keystore", () => {
  it("decrypts an eth-account V3 keystore", () => {
    expect(decryptKeystore(KEYSTORE, "test-password")).toBe(KEY);
    expect(privateKeyToAccount(KEY).address).toBe("0x2c7536E3605D9C16a7a3D7b1898e529396a65c23");
  });
  it("rejects a wrong password", () => {
    expect(() => decryptKeystore(KEYSTORE, "nope")).toThrow("Wrong keystore password");
  });
});
