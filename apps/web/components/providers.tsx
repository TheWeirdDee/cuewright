"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { WagmiProvider } from "wagmi";
import { ConnectionBanner } from "./connection";
import { worthRetrying } from "@/lib/errors";
import { wagmiConfig } from "@/lib/wallet";

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: (n, e) => n < 2 && worthRetrying(e), refetchOnWindowFocus: false, networkMode: "always" }, mutations: { networkMode: "always" } } }));
  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={client}>
        {children}
        <ConnectionBanner />
      </QueryClientProvider>
    </WagmiProvider>
  );
}
