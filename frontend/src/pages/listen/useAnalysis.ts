// Batched, incremental background analysis of FINALIZED segments only.
// Runs every `intervalMin` minutes when at least `minNewWords` new words exist, or on explicit "Analyze now".
// Obsolete requests are aborted; results are cached in IndexedDB; failures never affect transcription.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { db, type SegmentRec } from "../../db/db";
import { llm, type Analysis, type KeywordSuggestion } from "../../llm/api";

export interface AnalysisState {
  analysis: Analysis | null;
  suggestions: KeywordSuggestion[];
  local: KeywordSuggestion[];
  running: boolean;
  error: string | null;
  lastRunAt: number | null;
  nextRunAt: number | null;
  provider: string | null;
}

const words = (segs: SegmentRec[]) => segs.reduce((n, s) => n + s.text.split(/\s+/).length, 0);
const toIn = (s: SegmentRec) => ({ id: s.segId, text: s.text, start: s.start, language: s.language });

export function useAnalysis(sessionId: string | null, segments: SegmentRec[], opts: { enabled: boolean; intervalMin: number; minNewWords: number; savedKeywords: string[] }) {
  const [st, setSt] = useState<AnalysisState>({ analysis: null, suggestions: [], local: [], running: false, error: null, lastRunAt: null, nextRunAt: null, provider: null });
  const covered = useRef(-1);
  const abort = useRef<AbortController | null>(null);
  const segRef = useRef(segments);
  segRef.current = segments;
  const optRef = useRef(opts);
  optRef.current = opts;

  // restore cached results when reopening a session
  useEffect(() => {
    covered.current = -1;
    if (!sessionId) return;
    let alive = true;
    (async () => {
      const a = await db.analyses.where("[sessionId+kind]").equals([sessionId, "analysis"]).last();
      const k = await db.analyses.where("[sessionId+kind]").equals([sessionId, "keywords"]).last();
      if (!alive) return;
      if (a) covered.current = a.coveredSegId;
      setSt((s) => ({ ...s, analysis: (a?.data as Analysis) ?? null, suggestions: ((k?.data as { keywords: KeywordSuggestion[] })?.keywords) ?? [], lastRunAt: a?.createdAt ?? null, provider: a?.provider ?? null }));
    })();
    return () => { alive = false; };
  }, [sessionId]);

  // local (model-free) term detection, cheap: refresh when segments change
  useEffect(() => {
    if (!sessionId || !segments.length) return;
    const t = setTimeout(async () => {
      const r = await llm.localKeywords(sessionId, segments.slice(-120).map(toIn), optRef.current.savedKeywords);
      if (r.ok && r.data) setSt((s) => ({ ...s, local: r.data!.keywords }));
    }, 1500);
    return () => clearTimeout(t);
  }, [sessionId, segments.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = useCallback(async (manual = false) => {
    if (!sessionId) return;
    const all = segRef.current;
    const fresh = all.filter((s) => s.segId > covered.current);
    if (!fresh.length || (!manual && words(fresh) < optRef.current.minNewWords)) return;
    abort.current?.abort(); // cancel an obsolete in-flight request
    const ac = new AbortController();
    abort.current = ac;
    setSt((s) => ({ ...s, running: true, error: null }));
    // incremental context: new segments + a short tail of earlier ones, plus the previous analysis
    const startIdx = Math.max(0, all.indexOf(fresh[0]) - 4);
    const batch = all.slice(startIdx).map(toIn);
    const prev = st.analysis;
    const a = await llm.analyze(sessionId, batch, prev, ac.signal);
    if (ac.signal.aborted) return;
    if (!a.ok || !a.data) {
      setSt((s) => ({ ...s, running: false, error: a.error ?? "Analysis failed" }));
      return;
    }
    const last = fresh[fresh.length - 1].segId;
    covered.current = last;
    await db.analyses.add({ sessionId, kind: "analysis", createdAt: Date.now(), provider: a.meta?.provider ?? "", model: a.meta?.model ?? "", coveredSegId: last, data: a.data });
    setSt((s) => ({ ...s, analysis: a.data!, provider: a.meta?.provider ?? null, lastRunAt: Date.now() }));
    const k = await llm.keywords(sessionId, batch, optRef.current.savedKeywords);
    if (k.ok && k.data) {
      const merged = [...k.data.keywords, ...st.suggestions].filter((x, i, arr) => arr.findIndex((y) => y.keyword.toLowerCase() === x.keyword.toLowerCase()) === i).slice(0, 24);
      await db.analyses.add({ sessionId, kind: "keywords", createdAt: Date.now(), provider: k.meta?.provider ?? "", model: k.meta?.model ?? "", coveredSegId: last, data: { keywords: merged } });
      setSt((s) => ({ ...s, suggestions: merged }));
    } else if (!k.ok) {
      setSt((s) => ({ ...s, error: `Keywords: ${k.error}` }));
    }
    setSt((s) => ({ ...s, running: false }));
  }, [sessionId, st.analysis, st.suggestions]);

  // periodic scheduler (wall-clock based, robust to tab throttling)
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    if (!opts.enabled || !sessionId) {
      setSt((s) => ({ ...s, nextRunAt: null }));
      return;
    }
    let next = Date.now() + opts.intervalMin * 60_000;
    setSt((s) => ({ ...s, nextRunAt: next }));
    const id = setInterval(() => {
      if (Date.now() >= next) {
        next = Date.now() + optRef.current.intervalMin * 60_000;
        setSt((s) => ({ ...s, nextRunAt: next }));
        void runRef.current(false);
      }
    }, 5000);
    return () => clearInterval(id);
  }, [opts.enabled, opts.intervalMin, sessionId]);

  useEffect(() => () => abort.current?.abort(), []);

  // stable identity between renders unless the analysis state changes (keeps the memoised AI panel from
  // re-rendering on every live transcript update)
  return useMemo(() => ({
    ...st,
    analyzeNow: () => runRef.current(true),
    dismiss: (kw: string) => setSt((s) => ({ ...s, suggestions: s.suggestions.filter((x) => x.keyword !== kw), local: s.local.filter((x) => x.keyword !== kw) })),
  }), [st]);
}
