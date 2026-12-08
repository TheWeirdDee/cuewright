// Decrypts each role keystore locally and prints only the derived public address (sanity check).
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { loadRoleAccount } from "@cuewright/settlement";

const dir = process.env.CUEWRIGHT_SECRETS_DIR ?? join(homedir(), ".cuewright-secrets");
for (const f of readdirSync(join(dir, "keystores"))) {
  const role = f.replace(/\.json$/, "");
  const acct = loadRoleAccount(role, { [`${role.toUpperCase().replace(/-/g, "_")}_KEYSTORE`]: join(dir, "keystores", f), KEYSTORE_PASSWORD_FILE: join(dir, "keystore-password") });
  console.log(role.padEnd(18), acct.address);
}
