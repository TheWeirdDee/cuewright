import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { JobEvent, JobSnapshot } from "@/lib/api";
import { serverGet, serverRead } from "@/lib/server";
import { Unavailable } from "@/components/unavailable";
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
  const read = await serverRead<{ data: Detail }>(`/v1/evidence/${encodeURIComponent(runId)}`, 30);
  if (!read.ok) {
    if (read.missing) notFound();
    return (
      <div className="mx-auto max-w-[720px] px-5 pt-24 pb-24">
        <Unavailable what="this run" />
      </div>
    );
  }
  const d = read.data;
  const w = await serverGet<{ data: { peaks: [number, number][] } }>(`/v1/evidence/${encodeURIComponent(runId)}/waveform`, 3600);
  return <EvidenceJob detail={d.data} peaks={w?.data.peaks ?? []} />;
}
