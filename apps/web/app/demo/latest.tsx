"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { api, type JobSnapshot } from "@/lib/api";
import { Proof } from "@/components/proof";

/** The newest finished run's money, so the proof is there before anyone presses a button. Left out if it can't load. */
export function LatestProof() {
  const q = useQuery({
    queryKey: ["latest-run-proof"],
    queryFn: async () => {
      const { data } = await api<{ data: { runId: string } }>("/v1/evidence/latest");
      const run = await api<{ data: { job: JobSnapshot } }>(`/v1/evidence/${data.runId}`);
      return { runId: data.runId, job: run.data.job };
    },
  });
  if (!q.data?.job.accounting) return null;
  return (
    <div className="pb-16">
      <Proof job={q.data.job} title="The latest finished run">
        <Link className="link text-small" href={`/evidence/${q.data.runId}`}>
          Open the full run
        </Link>
      </Proof>
    </div>
  );
}
