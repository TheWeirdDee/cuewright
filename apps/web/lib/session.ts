"use client";

import { useQuery } from "@tanstack/react-query";
import { api, ApiError } from "./api";

export interface Me {
  wallet: string;
  workspaceId: string;
  csrfToken: string;
  isDemo: boolean;
  provider: { id: string; slug: string } | null;
}

export function useMe() {
  return useQuery({
    queryKey: ["me"],
    queryFn: async () => {
      try {
        return (await api<{ data: Me }>("/v1/me")).data;
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
  });
}
