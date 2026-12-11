import React from "react";
import { AbsoluteFill, Audio, Composition, Easing, Img, Sequence, interpolate, registerRoot, staticFile, useCurrentFrame } from "remotion";

const C = { bg: "#08090b", ink: "#f6f5f2", muted: "#a4a4ad", accent: "#f08a52", green: "#76d8a1" };
const ease = Easing.bezier(0.22, 1, 0.36, 1);
type Shot = { image?: string; at: number; until: number; label?: string; focus?: [number, number]; zoom?: number; note?: string; underline?: [number, number, number]; pointer?: [number, number]; highlight?: [number, number, number, number] };
type Scene = { id: number; start: number; duration: number; title: string; text: string; audio: string; shots: Shot[] };
type Props = { scenes: Scene[]; proof: any; owner: any; srt: string; captions: { start: number; end: number; text: string }[] };
const fmt = (n: string) => (Number(n) / 1e6).toFixed(6);

function Caption({ captions, time }: { captions: Props["captions"]; time: number }) {
  const c = captions.find((x) => time >= x.start && time < x.end);
  if (!c) return null;
  return <div style={{ position: "absolute", bottom: 30, width: "100%", textAlign: "center", zIndex: 50 }}><span style={{ display: "inline-block", background: "rgba(7,8,10,.94)", border: "1px solid #ffffff16", borderRadius: 12, padding: "12px 24px", fontSize: 29, lineHeight: 1.35, maxWidth: 1650, boxShadow: "0 8px 40px #0008" }}>{c.text}</span></div>;
}

function BrowserShot({ shot, time }: { shot: Shot; time: number }) {
  const local = time - shot.at;
  const enter = interpolate(local, [0, .6], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: ease });
  const zoom = interpolate(local, [.8, 2.8], [1, shot.zoom || 1.13], { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: ease });
  const f = shot.focus || [.5, .38];
  const imageWidth = 1740 * zoom, imageHeight = imageWidth * 900 / 1440;
  const left = Math.max(1740 - imageWidth, Math.min(0, 870 - f[0] * imageWidth));
  const top = Math.max(702 - imageHeight, Math.min(0, 351 - f[1] * imageHeight));
  return <div style={{ position: "absolute", left: 90, top: 180, width: 1740, height: 740, borderRadius: 22, overflow: "hidden", border: "1px solid #ffffff24", background: "#0b0b0d", boxShadow: "0 35px 100px #0009", opacity: enter, transform: `translateY(${(1 - enter) * 22}px)` }}>
    <div style={{ height: 38, borderBottom: "1px solid #ffffff15", background: "#131417", display: "flex", alignItems: "center", gap: 8, padding: "0 17px", position: "relative", zIndex: 2 }}>
      {["#ff6058", "#febc2e", "#28c840"].map((color) => <span key={color} style={{ width: 10, height: 10, borderRadius: "50%", background: color, opacity: .7 }} />)}
      <span style={{ marginLeft: 28, color: "#b6b6be", fontSize: 15 }}>cuewright-six.vercel.app{shot.label?.includes("explorer") ? " → explorer-test.qday.info" : ""}</span>
      <span style={{ marginLeft: "auto", color: C.accent, fontSize: 13, letterSpacing: 1 }}>REAL TESTNET CAPTURE</span>
    </div>
    <div style={{ position: "absolute", top: 38, insetInline: 0, height: 702, overflow: "hidden" }}>
      {shot.image ? <Img src={staticFile(shot.image)} style={{ position: "absolute", width: imageWidth, height: imageHeight, left, top }} /> : null}
      {shot.highlight ? <>
        <div style={{ position: "absolute", left: left + shot.highlight[0] * imageWidth, top: top + (shot.highlight[1] + shot.highlight[3]) * imageHeight, width: shot.highlight[2] * imageWidth * interpolate(local, [2, 2.7], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: ease }), height: 5, background: C.accent, borderRadius: 5, boxShadow: `0 0 20px ${C.accent}66` }} />
        <svg width="38" height="46" viewBox="0 0 45 55" style={{ position: "absolute", left: left + (shot.highlight[0] + shot.highlight[2]) * imageWidth + 10, top: top + (shot.highlight[1] + shot.highlight[3]) * imageHeight + 4, opacity: interpolate(local, [2.5, 3], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }), filter: "drop-shadow(0 3px 5px #000)" }}><path d="M5 2 L7 43 L17 32 L26 50 L34 46 L25 29 L41 28 Z" fill="white" stroke="#111" strokeWidth="2" /></svg>
      </> : null}
      {shot.underline ? <div style={{ position: "absolute", left: shot.underline[0] * 1740, top: shot.underline[1] * 702, width: shot.underline[2] * 1740 * interpolate(local, [2.7, 3.3], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: ease }), height: 5, borderRadius: 5, background: C.accent, boxShadow: `0 0 16px ${C.accent}44` }} /> : null}
      {shot.pointer ? <svg width="45" height="55" viewBox="0 0 45 55" style={{ position: "absolute", left: shot.pointer[0] * 1740, top: shot.pointer[1] * 702, opacity: interpolate(local, [2, 2.5], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }), filter: "drop-shadow(0 3px 5px #000)" }}><path d="M5 2 L7 43 L17 32 L26 50 L34 46 L25 29 L41 28 Z" fill="white" stroke="#111" strokeWidth="2" /></svg> : null}
    </div>
    {shot.note ? <div style={{ position: "absolute", left: 22, bottom: 18, background: "#08090bf2", border: `1px solid ${C.accent}66`, color: C.ink, padding: "10px 16px", borderRadius: 10, fontSize: 20, maxWidth: 1450 }}>{shot.note}</div> : null}
  </div>;
}

function Result({ proof, srt, time }: { proof: any; srt: string; time: number }) {
  const lines = srt.trim().split(/\r?\n/).slice(0, 12).join("\n");
  const p = interpolate(time, [0, .8], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: ease });
  return <div style={{ position: "absolute", left: 100, right: 100, top: 205, bottom: 170, display: "grid", gridTemplateColumns: "1.15fr 1fr", gap: 38, opacity: p, transform: `translateY(${(1 - p) * 20}px)` }}>
    <div style={{ padding: 36, borderRadius: 24, background: "#111216", border: "1px solid #ffffff1f", overflow: "hidden" }}>
      <div style={{ display: "flex", justifyContent: "space-between", color: C.muted, fontSize: 19 }}><span>subtitles.srt</span><span style={{ color: C.green }}>ACTUAL DOWNLOADED FILE</span></div>
      <pre style={{ fontFamily: "JetBrains Mono, Consolas, monospace", fontSize: 23, lineHeight: 1.7, color: "#ecebf0", whiteSpace: "pre-wrap", marginTop: 30 }}>{lines}</pre>
    </div>
    <div style={{ display: "flex", flexDirection: "column", justifyContent: "center", gap: 23 }}>
      <div style={{ color: C.green, fontSize: 20, letterSpacing: 3 }}>5 OF 5 SECTIONS · COMPLETE</div>
      {[ ["Funded", proof.accounting.funded], ["Worker payments", proof.accounting.paid], ["Returned to demo wallet", proof.accounting.refunded] ].map(([label, value]) => <div key={label} style={{ borderBottom: "1px solid #ffffff1f", paddingBottom: 18 }}><div style={{ fontSize: 22, color: C.muted }}>{label}</div><div style={{ fontSize: 45, fontWeight: 600, letterSpacing: -1, marginTop: 7 }}>{fmt(value)} <span style={{ fontSize: 21, color: C.muted }}>tUSD8</span></div></div>)}
      <div style={{ color: C.green, fontSize: 23 }}>Remaining escrow: 0.000000 tUSD8</div>
    </div>
  </div>;
}

function Demo(props: Props) {
  const frame = useCurrentFrame(); const time = frame / 30;
  const scene = props.scenes.find((s) => time >= s.start && time < s.start + s.duration) || props.scenes[props.scenes.length - 1];
  if (!scene) return <AbsoluteFill style={{ background: C.bg }} />;
  const t = time - scene.start;
  const shot = [...scene.shots].reverse().find((s) => t >= s.at && t < s.until);
  const textIn = interpolate(t, [0, .6], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: ease });
  const mainId = props.proof.jobId.slice(0, 8);
  const label = scene.id === 5 || shot?.image?.startsWith("owner/") ? `SEPARATE OWNER-CONTROL JOB · ${props.owner.jobId?.slice(0, 8) || ""}` : `RECOVERY RUN · ${mainId}`;
  return <AbsoluteFill style={{ background: C.bg, color: C.ink, fontFamily: "Inter, Segoe UI, sans-serif" }}>
    <style>{`@font-face{font-family:Inter;src:url('${staticFile("fonts/Inter.woff2")}')} @font-face{font-family:'Inter Tight';src:url('${staticFile("fonts/InterTight.woff2")}')} @font-face{font-family:'JetBrains Mono';src:url('${staticFile("fonts/JetBrainsMono.woff2")}')}`}</style>
    <AbsoluteFill style={{ background: "radial-gradient(ellipse at 75% 15%, #f08a5209, transparent 55%)" }} />
    <div style={{ position: "absolute", left: 96, right: 96, top: 36, display: "flex", justifyContent: "space-between", fontSize: 18, color: C.muted }}><span>Cuewright <span style={{ color: C.accent, paddingLeft: 15 }}>●</span></span><span>Aevum Testnet · test tUSD8 · no real funds</span></div>
    <div style={{ position: "absolute", left: 96, top: 86, opacity: textIn, transform: `translateY(${(1 - textIn) * 16}px)`, display: "flex", alignItems: "baseline", gap: 30 }}><h1 style={{ fontFamily: "Inter Tight, Inter, sans-serif", fontSize: 56, lineHeight: 1.1, letterSpacing: -2, margin: 0, fontWeight: 650 }}>{scene.title}</h1>{scene.id !== 7 ? <span style={{ fontFamily: "JetBrains Mono, monospace", fontSize: 15, color: C.accent }}>{label}</span> : null}</div>
    {[0, 4, 7].includes(scene.id) && !shot ? <Result proof={props.proof} srt={props.srt} time={scene.id === 0 ? t + 1 : t} /> : shot ? <BrowserShot shot={shot} time={t} /> : null}
    {scene.id === 6 && t > 13 ? <div style={{ position: "absolute", left: 200, right: 200, top: 615, background: "#0b0c10f7", border: "1px solid #76d8a155", borderRadius: 20, padding: "28px 36px", textAlign: "center", boxShadow: "0 20px 70px #000b" }}><div style={{ fontSize: 20, color: C.green, letterSpacing: 2, marginBottom: 12 }}>RECONCILED FROM AEVUM LOGS · ZERO ESCROW LEFT</div><div style={{ fontFamily: "JetBrains Mono, monospace", fontSize: 42 }}>{fmt(props.proof.accounting.funded)} = {fmt(props.proof.accounting.paid)} + {fmt(props.proof.accounting.refunded)}</div><div style={{ color: C.muted, fontSize: 20, marginTop: 12 }}>Funded = worker payments + refund · tUSD8</div></div> : null}
    {scene.id === 7 ? <div style={{ position: "absolute", left: 1010, top: 800, fontSize: 23, color: C.accent }}>cuewright-six.vercel.app/evidence/{props.proof.runId}</div> : null}
    <div style={{ position: "absolute", left: 96, right: 96, bottom: 126, display: "flex", gap: 8 }}>{props.scenes.map((s) => <div key={s.id} style={{ height: 3, flex: s.duration, borderRadius: 4, background: time >= s.start ? C.accent : "#ffffff18", opacity: scene.id === s.id ? 1 : .45 }} />)}</div>
    <Caption captions={props.captions} time={time} />
    {props.scenes.map((s) => <Sequence key={s.id} from={Math.round((s.start + .3) * 30)} durationInFrames={Math.round((s.duration - .3) * 30)}><Audio src={staticFile(s.audio)} /></Sequence>)}
  </AbsoluteFill>;
}
registerRoot(() => <Composition id="CuewrightDemo" component={Demo} durationInFrames={4800} fps={30} width={1920} height={1080} defaultProps={{ scenes: [], proof: {}, owner: {}, srt: "", captions: [] }} />);
