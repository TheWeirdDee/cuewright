import type { Metadata } from "next";

export const metadata: Metadata = { title: "New job" };

export default function NewJobLayout({ children }: { children: React.ReactNode }) {
  return children;
}
