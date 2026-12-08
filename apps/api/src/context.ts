import type { Sql } from "@cuewright/db";
import type { PublicClient } from "viem";
import type { Config } from "./config.ts";
import type { PrivateStorage } from "./storage.ts";

export interface Ctx {
  cfg: Config;
  sql: Sql;
  storage: PrivateStorage;
  chain: PublicClient;
}

export interface Principal {
  kind: "user" | "provider" | "service" | "apikey";
  userId?: string;
  workspaceId?: string;
  wallet?: string;
  providerId?: string;
  service?: "verifier" | "ops";
  scopes: string[];
  sessionId?: string;
  csrf?: string;
  isDemo?: boolean;
}

declare module "fastify" {
  interface FastifyRequest {
    principal?: Principal;
  }
}
