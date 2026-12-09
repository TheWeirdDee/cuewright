import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { JobEvent, JobSnapshot } from "@/lib/api";
import { serverGet } from "@/lib/server";
import { EvidenceJob } from "./view";

export const metadata: Metadata = { title: "Live run" };
export const revalidate = 30;

interface Detail {
  run: { public_id: string; scenario: string; deployment_commit: string; started_at: string; finished_at: string | null; stall_at: string | null; replacement_paid_at: string | null; hero_tx: string | null; hardware: string; model: string };
  job: JobSnapshot;
  events: JobEvent[];
}

export default async function EvidenceRun({ params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params;
  const d = await serverGet<{ data: Detail }>(`/v1/evidence/${encodeURIComponent(runId)}`, 30);
  if (!d) notFound();
  const w = await serverGet<{ data: { peaks: [number, number][] } }>(`/v1/evidence/${encodeURIComponent(runId)}/waveform`, 3600);
  return <EvidenceJob detail={d.data} peaks={w?.data.peaks ?? []} />;
}
