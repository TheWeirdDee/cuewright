"use client";

import { useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { RequireUser } from "@/components/require-user";
import { dateLabel } from "@/lib/format";
import { ErrorNote, Spinner, Status } from "@/components/ui";

interface KeyRow {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  active: boolean;
}

const SCOPES = [
  { id: "jobs:read", label: "Read jobs", help: "Status, events, receipts and caption files of this workspace's jobs." },
  { id: "jobs:draft", label: "Draft jobs", help: "Import a sample and draft a job. You still approve and sign every payment yourself." },
] as const;

export default function Keys() {
  return (
    <Page>
      <RequireUser>
        {(me) =>
          me.isDemo ? (
            <section className="well p-5 sm:p-7 text-body text-ink-2">
              <h1 className="text-h2 text-ink mb-3">Agent keys need your own wallet</h1>
              <p>
              You&apos;re using a demo test wallet, which can&apos;t create agent keys. Sign out from the menu, then sign in with your own wallet.
              </p>
              <Link href="/app" className="btn btn-secondary mt-5">Back to your jobs</Link>
            </section>
          ) : (
            <Body />
          )
        }
      </RequireUser>
    </Page>
  );
}

function Body() {
  const qc = useQueryClient();
  const keys = useQuery({ queryKey: ["keys"], queryFn: () => api<{ data: KeyRow[] }>("/v1/api-keys").then((r) => r.data) });
  const [name, setName] = useState("My agent");
  const [scopes, setScopes] = useState<string[]>(["jobs:read"]);
  const [days, setDays] = useState(7);
  const [created, setCreated] = useState<{ token: string; name: string } | null>(null);
  const [copied, setCopied] = useState<"" | "yes" | "no">("");

  const create = useMutation({
    mutationFn: () => api<{ data: { token: string } }>("/v1/api-keys", { method: "POST", json: { name, scopes, expiresInDays: days } }).then((r) => r.data),
    onSuccess: (d) => { setCreated({ token: d.token, name }); setCopied(""); void qc.invalidateQueries({ queryKey: ["keys"] }); },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/v1/api-keys/${id}`, { method: "DELETE" }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["keys"] }),
  });

  return (
    <div className="grid gap-10 max-w-[760px]">
      <div>
        <h1 className="text-h1">Agent keys</h1>
        <p className="text-small text-ink-2 mt-2 max-w-[620px]">
          Give an agent, script or MCP client a key to watch your jobs or draft new ones. No key can sign, fund, move tokens or raise a
          limit: a drafted job waits for you on its approve page. Keys expire, and revoking one takes effect on its next request.
        </p>
      </div>

      <form
        className="panel p-5 grid gap-4"
        onSubmit={(e) => { e.preventDefault(); create.mutate(); }}
      >
        <label className="grid gap-1.5 text-small">
          <span className="text-ink-2">Name</span>
          <input className="field" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} required />
        </label>
        <fieldset className="grid gap-2 text-small">
          <legend className="text-ink-2 mb-1">What it can do</legend>
          {SCOPES.map((s) => (
            <label key={s.id} className="flex items-start gap-3">
              <input
                type="checkbox"
                className="mt-1"
                checked={scopes.includes(s.id)}
                onChange={(e) => setScopes((cur) => (e.target.checked ? [...cur, s.id] : cur.filter((x) => x !== s.id)))}
              />
              <span><span className="font-medium">{s.label}</span> <span className="mono text-ink-2">{s.id}</span><br /><span className="text-ink-2">{s.help}</span></span>
            </label>
          ))}
        </fieldset>
        <label className="grid gap-1.5 text-small max-w-[220px]">
          <span className="text-ink-2">Expires after</span>
          <select className="field" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {[1, 7, 30].map((d) => <option key={d} value={d}>{d} day{d > 1 ? "s" : ""}</option>)}
          </select>
        </label>
        <div>
          <button className="btn btn-primary" disabled={create.isPending || scopes.length === 0 || !name.trim()}>
            {create.isPending ? "Creating…" : "Create key"}
          </button>
        </div>
        {scopes.length === 0 ? <p className="text-small text-hold">Choose at least one thing this key can do.</p> : null}
        {create.error ? <ErrorNote error={create.error} /> : null}
      </form>

      {created ? (
        <div className="well p-5 grid gap-3 text-small" role="status">
          <p><span className="font-medium">{created.name}</span>: copy this key now. It won&apos;t be shown again.</p>
          <code className="mono break-all bg-surface px-3 py-2 rounded">{created.token}</code>
          <div className="flex gap-3">
            <button type="button" className="btn" onClick={() => void (navigator.clipboard?.writeText(created.token) ?? Promise.reject()).then(() => setCopied("yes"), () => setCopied("no"))}>{copied === "yes" ? "Copied" : copied === "no" ? "Select the key above and copy it" : "Copy"}</button>
            <button type="button" className="btn" onClick={() => setCreated(null)}>Done</button>
          </div>
          <p className="text-ink-2">
            Use it as <span className="mono">Authorization: Bearer …</span>, with <span className="mono">@cuewright/sdk</span>, or as{" "}
            <span className="mono">CUEWRIGHT_API_KEY</span> for the MCP server. See <Link className="underline" href="/docs#agents">the docs</Link>.
          </p>
        </div>
      ) : null}

      <section>
        <h2 className="text-h2 mb-3">Your keys</h2>
        {keys.isLoading ? <Spinner label="Loading keys…" /> : null}
        {keys.error ? <ErrorNote error={keys.error} onRetry={() => void keys.refetch()} /> : null}
        {keys.data && keys.data.length === 0 ? <p className="well p-5 text-small text-ink-2">No keys yet.</p> : null}
        {keys.data && keys.data.length > 0 ? (
          <ul className="panel divide-y divide-line">
            {keys.data.map((k) => (
              <li key={k.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 text-small">
                <div className="min-w-0">
                  <p className="font-medium">{k.name} <span className="mono text-ink-2">{k.prefix}…</span></p>
                  <p className="text-ink-2">
                    {k.scopes.join(", ")} · created {dateLabel(k.createdAt)}
                    {k.expiresAt ? ` · expires ${dateLabel(k.expiresAt)}` : ""}
                    {k.lastUsedAt ? ` · last used ${dateLabel(k.lastUsedAt)}` : " · never used"}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <Status tone={k.active ? "paid" : "idle"}>{k.revokedAt ? "Revoked" : k.active ? "Active" : "Expired"}</Status>
                  {k.active ? (
                    <button className="btn" disabled={revoke.isPending} onClick={() => revoke.mutate(k.id)}>Revoke</button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        ) : null}
        {revoke.error ? <div className="mt-3"><ErrorNote title="That key may still be active" message="We couldn't confirm it was revoked. Try again." /></div> : null}
      </section>
    </div>
  );
}

function Page({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto max-w-[1180px] px-5 pt-8 pb-12">{children}</div>;
}
