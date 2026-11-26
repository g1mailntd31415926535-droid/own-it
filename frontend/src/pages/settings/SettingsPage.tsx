import { useLiveQuery } from "dexie-react-hooks";
import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { usePrefs } from "../../app/prefs";
import { db, DB_VERSION, uid } from "../../db/db";
import { deleteAllData, exportAll, importAll } from "../../db/repo";
import { loadSampleData, removeSampleData } from "../../domain/sampleData";
import { scenarioById, TEST_SCENARIOS } from "../../domain/testScenarios";
import { listMicrophones } from "../../lib/audio";
import { llm } from "../../llm/api";
import { englishVoices, kokoroVoices, onVoicesChanged, speak, stopSpeaking, ttsSupported, voiceOpts, type KokoroVoice } from "../../speech/tts";
import { Badge, Button, Dialog, Field, Input, Notice, Page, PageHeader, Select, Spinner, TextArea, Toggle, fmtDate } from "../../ui/ui";
import { downloadText } from "../listen/TranscriptView";

const EngineBench = lazy(() => import("./EngineBench"));
const MicCheck = lazy(() => import("./MicCheck"));

function Section({ id, title, desc, children }: { id?: string; title: string; desc?: string; children: ReactNode }) {
  return (
    <section id={id} className="grid scroll-mt-8 gap-6 border-t border-line py-10 md:grid-cols-[260px_1fr]">
      <div>
        <h2 className="font-display text-[22px]">{title}</h2>
        {desc && <p className="mt-2 text-[13.5px] leading-relaxed text-mute">{desc}</p>}
      </div>
      <div className="flex max-w-[640px] flex-col gap-5">{children}</div>
    </section>
  );
}

const Grid = ({ children }: { children: ReactNode }) => <div className="grid gap-5 sm:grid-cols-2">{children}</div>;

export default function SettingsPage() {
  const { prefs, set } = usePrefs();
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(englishVoices());
  const [diag, setDiag] = useState(false);
  useEffect(() => {
    listMicrophones().then(setMics).catch(() => undefined);
    if (location.hash) setTimeout(() => document.querySelector(location.hash)?.scrollIntoView({ behavior: "smooth" }), 150);
    return onVoicesChanged(() => setVoices(englishVoices()));
  }, []);

  return (
    <Page>
      <PageHeader kicker="Preferences" title="Settings" />
      <Section title="Speech" desc="Recognition runs on this computer. Audio is never stored.">
        <Field label="Microphone">
          <Select value={prefs.micId} onChange={(e) => set("micId", e.target.value)}>
            <option value="">System default</option>
            {mics.map((m, i) => <option key={m.deviceId || i} value={m.deviceId}>{m.label || `Microphone ${i + 1}`}</option>)}
          </Select>
        </Field>
        <Grid>
          <Field label="Spoken language" hint="A fixed language is faster and more accurate than Auto (measured).">
            <Select value={prefs.language} onChange={(e) => set("language", e.target.value)}>
              <option value="auto">Auto (English / Vietnamese)</option><option value="en">English</option><option value="vi">Vietnamese</option>
            </Select>
          </Field>
          <Field label="Translation">
            <Select value={prefs.translationMode} onChange={(e) => set("translationMode", e.target.value)}>
              <option value="auto">Auto (EN ↔ VI)</option><option value="en-vi">English → Vietnamese</option><option value="vi-en">Vietnamese → English</option><option value="off">Off</option>
            </Select>
          </Field>
        </Grid>
        <Field label="Translation engine" hint="VinAI is more accurate but AGPL-3.0 licensed; OPUS-MT is faster and Apache-2.0.">
          <Select value={prefs.translationBackend} onChange={(e) => set("translationBackend", e.target.value)}>
            <option value="opus-mt">OPUS-MT (default)</option><option value="vinai">VinAI Translate v2</option>
          </Select>
        </Field>
        <Toggle checked={prefs.termHint} onChange={(v) => set("termHint", v)} label="Technical-term hint for Vietnamese"
          hint="Keeps English AI terms in Vietnamese speech; slightly lowers accuracy on non-technical speech." />
        <Suspense fallback={<Spinner />}><MicCheck /></Suspense>
      </Section>

      <Section title="Learning" desc="Defaults for new challenges. Each challenge can override them.">
        <Grid>
          <Field label="Research (minutes)"><Input type="number" min={1} value={prefs.researchMinutes} onChange={(e) => set("researchMinutes", Math.max(1, +e.target.value || 30))} /></Field>
          <Field label="Explanation (minutes)"><Input type="number" min={1} value={prefs.presentationMinutes} onChange={(e) => set("presentationMinutes", Math.max(1, +e.target.value || 5))} /></Field>
          <Field label="Defense questions"><Input type="number" min={1} max={6} value={prefs.defenseQuestions} onChange={(e) => set("defenseQuestions", Math.min(6, Math.max(1, +e.target.value || 2)))} /></Field>
          <Field label="Answer time (seconds)"><Input type="number" min={30} step={15} value={prefs.answerSeconds} onChange={(e) => set("answerSeconds", Math.max(30, +e.target.value || 120))} /></Field>
        </Grid>
        <Toggle checked={prefs.autoAnalysis} onChange={(v) => set("autoAnalysis", v)} label="Automatic AI analysis while listening" hint="Runs on finalized text only, when enough new speech exists." />
        <Field label="Analysis interval (minutes)" hint="Fewer requests protect the Gemini free-tier quota.">
          <Input type="number" min={1} max={30} value={prefs.analysisIntervalMin} onChange={(e) => set("analysisIntervalMin", Math.min(30, Math.max(1, +e.target.value || 4)))} />
        </Field>
      </Section>

      <AIProviders />

      <ExaminerVoice voices={voices} />

      <TestingMode />
      <SampleData />
      <DataSection />

      <Section title="Advanced" desc="Speech-engine options. The defaults are the measured best for this laptop.">
        <Grid>
          <Field label="Live draft engine">
            <Select value={prefs.draftEngine} onChange={(e) => set("draftEngine", e.target.value)}>
              <option value="faster-whisper:base:cpu">Whisper base · CPU (default)</option>
              <option value="faster-whisper:tiny:cpu">Whisper tiny · CPU (faster, rougher drafts)</option>
            </Select>
          </Field>
          <Field label="Accurate final pass">
            <Select value={prefs.finalEngine} onChange={(e) => set("finalEngine", e.target.value)}>
              <option value="openvino:small:GPU">Whisper small · Intel GPU (default)</option>
              <option value="openvino:small:CPU">Whisper small · OpenVINO CPU</option>
              <option value="faster-whisper:small:cpu">Whisper small · faster-whisper CPU</option>
              <option value="off">Off (draft only)</option>
            </Select>
          </Field>
        </Grid>
        <div><Button variant="subtle" onClick={() => setDiag((d) => !d)}>{diag ? "Hide speech diagnostics" : "Open speech diagnostics"}</Button></div>
      </Section>
      {diag && <Suspense fallback={<Spinner />}><div className="pb-10"><EngineBench /></div></Suspense>}
    </Page>
  );
}

const PREVIEW_Q = "You said a larger learning rate always converges faster. What would happen if it were ten times larger than the optimum?";

function ExaminerVoice({ voices }: { voices: SpeechSynthesisVoice[] }) {
  const { prefs, set } = usePrefs();
  const [kv, setKv] = useState<{ available: boolean; detail: string; voices: KokoroVoice[] } | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { void kokoroVoices().then(setKv); }, []);
  const preview = async (id: string, opts: Parameters<typeof speak>[1]) => {
    stopSpeaking();
    setErr(null);
    setPlaying(id);
    const t = performance.now();
    try { await speak(PREVIEW_Q, opts); } catch (e: any) { setErr(String(e?.message ?? e)); } // eslint-disable-line @typescript-eslint/no-explicit-any
    if (performance.now() - t < 300) setErr((x) => x ?? "Playback did not start.");
    setPlaying(null);
  };
  return (
    <Section title="Examiner voice" desc="Defense questions are read aloud exactly as shown. Kokoro is a free neural voice that runs on this computer; the browser voice is the fallback.">
      <Field label="Voice engine">
        <Select value={prefs.ttsEngine} onChange={(e) => set("ttsEngine", e.target.value as "kokoro" | "browser")}>
          <option value="kokoro">Kokoro neural voice · local (recommended)</option>
          <option value="browser">Browser voice</option>
        </Select>
      </Field>
      {prefs.ttsEngine === "kokoro" ? (
        !kv ? <Spinner /> : !kv.available ? <Notice tone="warn">Kokoro is unavailable ({kv.detail}). The browser voice will be used.</Notice> : (
          <ul className="overflow-hidden rounded-2xl bg-paper shadow-soft">
            {kv.voices.map((v, i) => (
              <li key={v.id} className={`flex items-center gap-3 px-5 py-3 ${i ? "border-t border-line-2" : ""}`}>
                <input type="radio" name="kokoro" checked={prefs.kokoroVoice === v.id} onChange={() => set("kokoroVoice", v.id)} className="accent-[var(--color-accent)]" />
                <span className="flex-1 text-[14px]">{v.label}</span>
                <Button size="sm" variant="ghost" disabled={!!playing && playing !== v.id}
                  onClick={() => playing === v.id ? stopSpeaking() : preview(v.id, { engine: "kokoro", kokoroVoice: v.id })}>
                  {playing === v.id ? "Stop" : "Preview"}
                </Button>
              </li>
            ))}
          </ul>
        )
      ) : !ttsSupported() ? <Notice tone="warn">This browser has no speech synthesis. Questions will be shown as text only.</Notice> : (
        <div className="flex gap-2">
          <Select value={prefs.ttsVoice} onChange={(e) => set("ttsVoice", e.target.value)} className="flex-1">
            <option value="">Best available English voice</option>
            {voices.map((v) => <option key={v.voiceURI} value={v.voiceURI}>{v.name} ({v.lang})</option>)}
          </Select>
          <Button onClick={() => preview("browser", { engine: "browser", browserVoice: prefs.ttsVoice || undefined })}>Preview</Button>
        </div>
      )}
      <p className="text-[12.5px] text-mute">The first preview of a voice takes 1–3 s to synthesise; replays are instant. The microphone stays off while the examiner speaks.</p>
      {err && <Notice tone="warn">{err}</Notice>}
    </Section>
  );
}

function AIProviders() {
  const [st, setSt] = useState<any>(null); // eslint-disable-line @typescript-eslint/no-explicit-any
  const [models, setModels] = useState<any>(null); // eslint-disable-line @typescript-eslint/no-explicit-any
  const [key, setKey] = useState("");
  const [cloudKey, setCloudKey] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    (async () => {
      setSt(await llm.status());
      try { setModels(await llm.models()); } catch { setModels(null); }
    })();
  }, []);
  const save = async (c: Record<string, string>) => {
    setBusy(true);
    setSt(await llm.config(c));
    setKey("");
    try { setModels(await llm.models()); } catch { /* ignore */ }
    setBusy(false);
  };
  const p = (n: string) => st?.providers?.find((x: { name: string }) => x.name === n);
  return (
    <Section title="AI providers" desc="Gemini free tier first, local Ollama as fallback. Keys live only in the local backend's .env file — never in the browser.">
      {!st ? <Spinner /> : (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            {(["gemini", "cloud", "ollama"] as const).map((n) => (
              <div key={n} className="rounded-2xl bg-paper px-5 py-4 shadow-soft">
                <div className="flex items-center gap-2">
                  <span className={`h-2 w-2 rounded-full ${p(n)?.available ? "bg-ok" : "bg-[#d6cfc4]"}`} />
                  <span className="text-[14.5px] font-semibold">{n === "gemini" ? "Gemini" : n === "cloud" ? "Cloud (free tier)" : "Ollama"}</span>
                  {st.primary === n && <Badge tone="accent">primary</Badge>}
                </div>
                <div className="mt-1 truncate text-[13px] text-mute">{p(n)?.detail ?? "—"}{p(n)?.cooldown ? ` · cooling down ${p(n).cooldown}s` : ""}</div>
              </div>
            ))}
          </div>
          <Field label="Gemini API key" hint={<>Free key from Google AI Studio (aistudio.google.com/apikey). Never enable billing. {st.gemini_key_set && <b className="text-ok">A key is saved.</b>}</>}>
            <div className="flex gap-2">
              <Input type="password" autoComplete="off" value={key} placeholder={st.gemini_key_set ? "•••••••• saved" : "Paste your key"} onChange={(e) => setKey(e.target.value)} className="flex-1" />
              <Button variant="primary" disabled={!key || busy} onClick={() => save({ gemini_api_key: key })}>Save</Button>
              {st.gemini_key_set && <Button variant="ghost" onClick={() => save({ gemini_api_key: "" })}>Remove</Button>}
            </div>
          </Field>
          <Grid>
            <Field label="Gemini model" hint={models?.gemini?.error ? models.gemini.error : models?.gemini?.recommended ? `Auto selects ${models.gemini.recommended}.` : undefined}>
              <Select value={st.gemini_model} onChange={(e) => save({ gemini_model: e.target.value })} disabled={!st.gemini_key_set}>
                <option value="">Auto (newest stable Flash)</option>
                {(models?.gemini?.models ?? []).filter((m: string) => m.includes("flash")).map((m: string) => <option key={m}>{m}</option>)}
              </Select>
            </Field>
            <Field label="Primary provider" hint="The others are used as fallbacks, in this order.">
              <Select value={st.primary} onChange={(e) => save({ primary: e.target.value })}>
                <option value="gemini">Gemini → Cloud → Ollama</option>
                <option value="cloud">Cloud → Gemini → Ollama</option>
                <option value="ollama">Ollama → Gemini → Cloud</option>
              </Select>
            </Field>
          </Grid>
          <Field label="Free cloud API (OpenAI-compatible)" hint={<>Optional, fast 70B models on a free tier with no billing: Groq (console.groq.com), Cerebras (cloud.cerebras.ai) or OpenRouter free models. Transcript text is sent to that provider. {st.cloud_key_set && <b className="text-ok">A key is saved.</b>}</>}>
            <div className="flex flex-wrap gap-2">
              <Select value={st.cloud_preset || ""} onChange={(e) => save({ cloud_preset: e.target.value })} className="w-[170px]">
                <option value="">Choose provider</option>
                <option value="groq">Groq</option>
                <option value="cerebras">Cerebras</option>
                <option value="openrouter">OpenRouter (free models)</option>
              </Select>
              <Input type="password" autoComplete="off" value={cloudKey} placeholder={st.cloud_key_set ? "•••••••• saved" : "API key"} onChange={(e) => setCloudKey(e.target.value)} className="min-w-[180px] flex-1" />
              <Button variant="primary" disabled={!cloudKey || busy} onClick={async () => { await save({ cloud_api_key: cloudKey }); setCloudKey(""); }}>Save</Button>
              {st.cloud_key_set && <Button variant="ghost" onClick={() => save({ cloud_api_key: "" })}>Remove</Button>}
            </div>
          </Field>
          <Grid>
            <Field label="Ollama URL"><Input defaultValue={st.ollama_url} onBlur={(e) => e.target.value !== st.ollama_url && save({ ollama_url: e.target.value })} /></Field>
            <Field label="Ollama model" hint={models?.ollama?.error}>
              <Select value={st.ollama_model} onChange={(e) => save({ ollama_model: e.target.value })}>
                <option value="">Auto</option>
                {(models?.ollama?.models ?? []).map((m: string) => <option key={m}>{m}</option>)}
              </Select>
            </Field>
          </Grid>
          <p className="text-[12.5px] text-faint">Local models never run background analysis during a recording, and never change mastery automatically. Requests {st.stats.requests} · rate-limited {st.stats.rate_limited} · fallbacks {st.stats.fallbacks} · failures {st.stats.failures}</p>
        </>
      )}
    </Section>
  );
}

function TestingMode() {
  const nav = useNavigate();
  const { prefs } = usePrefs();
  const [st, setSt] = useState<any>(null); // eslint-disable-line @typescript-eslint/no-explicit-any
  const [provider, setProvider] = useState("");
  const [count, setCount] = useState(2);
  const [scenarioId, setScenarioId] = useState(TEST_SCENARIOS[0].id);
  const scenario = scenarioById(scenarioId) ?? TEST_SCENARIOS[0];
  const [pres, setPres] = useState(scenario.presentation);
  const [playing, setPlaying] = useState(false);
  const attempts = useLiveQuery(() => db.evaluations.where("dataset").equals("test").reverse().sortBy("createdAt"), []) ?? [];
  useEffect(() => { void llm.status().then(setSt); }, []);
  useEffect(() => () => stopSpeaking(), []);
  const avail = (n: string) => !!st?.providers?.find((x: { name: string; available: boolean }) => x.name === n && x.available);
  const pick = (id: string) => { stopSpeaking(); setPlaying(false); setScenarioId(id); setPres(scenarioById(id)?.presentation ?? ""); };
  const play = async () => {
    if (playing) { stopSpeaking(); setPlaying(false); return; }
    setPlaying(true);
    try { await speak(pres, voiceOpts(prefs)); } catch { /* shown as text anyway */ }
    setPlaying(false);
  };
  const start = async () => {
    stopSpeaking();
    const id = uid();
    await db.challenges.add({
      id, dataset: "test", scenario: scenario.id, testProvider: provider || undefined, conceptId: `test:${scenario.id}`, keyword: scenario.topic, mode: "direct", phase: "defense",
      createdAt: Date.now(), language: "en", researchPlannedS: 0, researchUsedS: 0, presentationPlannedS: 0, presentationUsedS: 0,
      questionCount: count, answerSeconds: 120, notes: "", objectives: {}, presentationTranscript: pres.trim() || scenario.presentation,
    });
    nav(`/challenge?resume=${id}`);
  };
  return (
    <Section id="testing" title="Testing mode" desc="Try Knowledge Defense in a minute: a sample presentation goes straight to real AI questions, real English speech and a real assessment. Test attempts never touch your learning history or mastery.">
      <Field label="Scenario">
        <Select value={scenarioId} onChange={(e) => pick(e.target.value)}>
          {TEST_SCENARIOS.map((s) => <option key={s.id} value={s.id}>{s.topic} · {s.profile}</option>)}
        </Select>
      </Field>
      <p className="-mt-2 text-[12.5px] leading-relaxed text-mute"><b className="font-medium text-ink-2">A good examiner should:</b> {scenario.expect}</p>
      <Field label="Presentation" hint="Sample input (test data). Edit it freely. Only the inputs are predefined; questions and the assessment come from the selected AI.">
        <TextArea rows={6} value={pres} onChange={(e) => setPres(e.target.value)} />
      </Field>
      <div className="flex flex-wrap items-end gap-3">
        <Button onClick={play} disabled={!pres.trim()}>{playing ? "Stop playback" : "Play presentation aloud"}</Button>
        <Field label="AI provider">
          <Select value={provider} onChange={(e) => setProvider(e.target.value)} className="w-[230px]">
            <option value="">Auto (primary with fallback)</option>
            {(["gemini", "cloud", "ollama"] as const).map((n) => (
              <option key={n} value={n} disabled={!avail(n)}>{n === "cloud" ? "Cloud (free tier)" : n[0].toUpperCase() + n.slice(1)}{avail(n) ? "" : " (unavailable)"}</option>
            ))}
          </Select>
        </Field>
        <Field label="Questions"><Input type="number" min={1} max={4} value={count} onChange={(e) => setCount(Math.min(4, Math.max(1, +e.target.value || 2)))} className="w-[90px]" /></Field>
      </div>
      <p className="text-[12.5px] leading-relaxed text-mute">During the defense, answer by microphone or insert a labelled <b>Correct</b>, <b>Incomplete</b> or <b>Incorrect</b> test answer. Tick <b>Adapt to this question</b> to have the AI write a test answer that matches the question actually asked.</p>
      <div><Button variant="primary" size="lg" onClick={start} disabled={!pres.trim()}>Skip to Knowledge Defense</Button></div>
      {attempts.length > 0 && (
        <div className="mt-2">
          <div className="mb-2 text-[12.5px] font-medium text-mute">Previous test attempts</div>
          <ul className="overflow-hidden rounded-2xl bg-paper shadow-soft">
            {attempts.slice(0, 8).map((e, i) => (
              <li key={e.id} className={i ? "border-t border-line-2" : ""}>
                <Link to={`/progress?evaluation=${e.id}`} className="flex items-center justify-between px-5 py-3 text-[14px] hover:bg-canvas/60">
                  <span>{fmtDate(e.createdAt)} · <b className="font-medium">{e.provider}</b> <span className="text-mute">{e.model}</span></span>
                  <span className="font-display text-[19px] tabular-nums">{e.overall ?? (e.report.partial ? `${e.report.partial.score}*` : "—")}</span>
                </Link>
              </li>
            ))}
          </ul>
          <button className="mt-2 text-[12.5px] text-faint hover:text-rec" onClick={async () => {
            const chs = await db.challenges.where("dataset").equals("test").primaryKeys();
            for (const c of chs) await db.defense.where("challengeId").equals(c).delete();
            await db.challenges.bulkDelete(chs);
            await db.evaluations.where("dataset").equals("test").delete();
          }}>Clear test attempts</button>
        </div>
      )}
    </Section>
  );
}

function SampleData() {
  const count = useLiveQuery(() => db.concepts.where("dataset").equals("sample").count(), []) ?? 0;
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <Section id="sample" title="Sample data" desc="A labelled demo dataset — 10 concepts, 2 sessions, historical attempts with misconceptions and score changes — to explore the Library, the reel, Progress and evaluation reports. Sample assessments are illustrative, not AI output.">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="primary" disabled={busy} onClick={async () => { setBusy(true); const r = await loadSampleData(); setMsg(`Loaded ${r.concepts} concepts, ${r.sessions} sessions and ${r.evaluations} sample assessments.`); setBusy(false); }}>
          {count ? "Reload sample data" : "Load sample data"}
        </Button>
        {count > 0 && <Button variant="danger" disabled={busy} onClick={async () => { setBusy(true); await removeSampleData(); setMsg("Sample data removed. Your own data was not touched."); setBusy(false); }}>Remove sample data</Button>}
        {count > 0 && <Badge tone="sample">{count} sample concepts present</Badge>}
      </div>
      <p className="text-[12.5px] text-mute">Sample records are tagged and shown with a “sample” label. They never count toward your Knowledge Debt or progress, and removing them never deletes your own data.</p>
      {msg && <Notice tone="ok">{msg}</Notice>}
    </Section>
  );
}

function DataSection() {
  const [confirm, setConfirm] = useState(false);
  const [typed, setTyped] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const doImport = async (file: File, mode: "merge" | "replace") => {
    try {
      await importAll(JSON.parse(await file.text()), mode);
      setMsg(`Backup restored (${mode}).`);
    } catch (e: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
      setMsg(`Import failed: ${e?.message ?? e}`);
    }
  };
  const fileBtn = "inline-flex h-10 cursor-pointer items-center rounded-full bg-paper px-5 text-[14px] font-medium shadow-soft ring-1 ring-line transition hover:ring-[#d6cfc4]";
  return (
    <Section title="Your data" desc={`Stored in this browser (IndexedDB, schema v${DB_VERSION}). Text and metadata only — never audio.`}>
      <div className="flex flex-wrap gap-2">
        <Button onClick={async () => downloadText(`own-it-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(await exportAll()), "application/json")}>Export backup</Button>
        <label className="inline-flex"><input type="file" accept="application/json" className="hidden" onChange={(e) => e.target.files?.[0] && doImport(e.target.files[0], "merge")} /><span className={fileBtn}>Import (merge)</span></label>
        <label className="inline-flex"><input type="file" accept="application/json" className="hidden" onChange={(e) => e.target.files?.[0] && doImport(e.target.files[0], "replace")} /><span className={fileBtn}>Import (replace all)</span></label>
        <Button variant="danger" onClick={() => setConfirm(true)}>Delete all data</Button>
      </div>
      <p className="text-[12.5px] leading-relaxed text-mute">This browser keeps a separate library for every address. You are using <b className="text-ink-2">{location.origin}</b>. Use one address consistently (recommended: http://127.0.0.1:5173), or move data with Export / Import.</p>
      {msg && <Notice>{msg}</Notice>}
      <Dialog open={confirm} onClose={() => setConfirm(false)} title="Delete all data?"
        actions={<><Button variant="ghost" onClick={() => setConfirm(false)}>Cancel</Button><Button variant="danger" disabled={typed !== "DELETE"} onClick={async () => { await deleteAllData(); setConfirm(false); setTyped(""); setMsg("All data deleted."); }}>Delete permanently</Button></>}>
        <p>Sessions, transcripts, concepts, challenges and assessments in this browser will be permanently removed. Export a backup first if you might need them. Type DELETE to confirm.</p>
        <Input className="mt-4 w-full" value={typed} onChange={(e) => setTyped(e.target.value)} />
      </Dialog>
    </Section>
  );
}
