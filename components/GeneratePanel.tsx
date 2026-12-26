"use client";

import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { useRouter } from "next/navigation";
import styles from "./GeneratePanel.module.css";
import { PROVIDER_MODELS, DEFAULT_MODEL, PROVIDER_KEY_LABELS } from "@/lib/llm-adapter/types";
import type { Provider } from "@/lib/llm-adapter/types";
import type { ProviderExecutionLedger } from "@/lib/domain/provider-execution";
import { addHistory, entryFromResult, updateHistoryRenderAudit } from "@/lib/history";
import type { HistoryEntry } from "@/lib/history";
import { downloadCSS, downloadFigmaTokens, downloadREADME } from "@/lib/export";
import HistoryDrawer from "./HistoryDrawer";
import Certificate  from "./Certificate";
import PatchPanel   from "./PatchPanel";
import { getLocalApiKey, LOCAL_KEYS_CHANGED_EVENT } from "@/lib/client/key-storage";
import ProjectWorkbench from "./ProjectWorkbench";
import VoiceBriefInput from "./VoiceBriefInput";
import type { GeneratedProject } from "@/lib/project/types";
import { buildRecoveryProject } from "@/lib/project/project-builder";
import { readWithInactivityTimeout, StreamInactivityError } from "@/lib/client/generation-stream";
import {
  checkpointMatchesInput,
  isPipelineCheckpoint,
  type PipelineCheckpoint,
} from "@/lib/engine/pipeline-checkpoint";
import ResultShareKit from "./ResultShareKit";
import BrandKitInput from "./BrandKitInput";
import DirectionStudyView from "./DirectionStudy";
import DirectionStudyDialog from "./DirectionStudyDialog";
import { buildDirectionStudy, buildDirectionStudyContext, directionStudyLabel } from "@/lib/engine/direction-study";
import { useProjectRevision } from "@/lib/client/use-project-revision";
import { receiptMatchesRevision } from "@/lib/domain/render-receipt";
import { launchProjectEditor } from "@/lib/client/editor-workspace";
import {
  attachOwnedAssets,
  ownedAssetManifest,
  stripBinaryAssetContent,
  type BrandProfile,
  type LocalOwnedAsset,
} from "@/lib/project/brand-kit";
import { DEFAULT_GENERATION_MODE, type GenerationMode } from "@/lib/domain/generation-mode";
import { analyzeBriefLocally } from "@/lib/engine/brief-analyzer";
import { assessMediaRequirement } from "@/lib/engine/media-requirement";
import type { DirectionBoard, DirectionCheckpoint, DirectionPortfolio } from "@/lib/domain/design-direction";
import type { VerveProjectSpec } from "@/lib/domain/project-spec";
import { fingerprintDirection } from "@/lib/engine/direction-portfolio";
import {
  getRecentLocalDesignFingerprints,
  rememberLocalDesignDirection,
} from "@/lib/client/design-memory";
import {
  applyRenderedEvaluationEvidence,
  prepareRestoredEvaluation,
  type RenderedEvaluationEvidence,
} from "@/lib/engine/evaluation-coherence";

const PROVIDERS: { id: Provider; label: string; icon: string }[] = [
  { id: "anthropic",  label: "Claude",     icon: "A" },
  { id: "openai",     label: "GPT",        icon: "O" },
  { id: "gemini",     label: "Gemini",     icon: "G" },
  { id: "openrouter", label: "OpenRouter", icon: "R" },
];

const CREATIVE_ENGINE_V3_ENABLED = process.env.NEXT_PUBLIC_CREATIVE_ENGINE_V3 !== "false";

// ─── Pipeline telemetry stages (SSE real events now power this) ───────────────
const PIPELINE_STAGES = [
  { id: "01",   name: "BRIEF ANALYZER",         module: "brief-analyzer.ts",   status: "EXTRACTING"  },
  { id: "02",   name: "ASSETS + BLOCKLIST + L",  module: "H+Blocklist+L",       status: "SCANNING"    },
  { id: "02.5", name: "BRAND ARCHETYPE",         module: "Module I",            status: "RESOLVING"   },
  { id: "02.6", name: "ANIMATION LANGUAGE",      module: "Module K",            status: "DERIVING"    },
  { id: "03",   name: "PLAN + ADVERSARIAL REVIEW", module: "PlanGenerator + G", status: "CRITIQUING"  },
  { id: "04",   name: "DESIGN CONTRACT GATES",   module: "contrast + spec + QD + asset intent", status: "VERIFYING"   },
  { id: "05",   name: "CODE GENERATION",         module: "code-generator.ts",   status: "COMPILING"   },
  { id: "05.5", name: "CODE VALIDATION",         module: "CodeQualityLoop",     status: "REPAIRING"    },
  { id: "06",   name: "EVALUATION EVIDENCE",     module: "quality + coherence", status: "RECONCILING" },
  { id: "07",   name: "PROJECT ASSEMBLY",        module: "ProjectEngine",       status: "PACKAGING"   },
] as const;

// ─── Sample Briefs ────────────────────────────────────────────────────────────
const SAMPLE_BRIEFS = [
  { label: "Interior Design",   brief: "Interior design company in Abu Dhabi. High-end residential and hospitality. Target: HNW individuals and hotel developers. Goal: consultation bookings." },
  { label: "Motion Portfolio",  brief: "Portfolio for a senior motion designer at a major studio. Title sequences and brand films. Must feel different from typical creative portfolios." },
  { label: "SaaS Analytics",    brief: "B2B analytics platform for e-commerce teams. Helps merchandisers understand product performance without SQL. Target: non-technical team leads." },
  { label: "Luxury Skincare",   brief: "Skincare brand launching in the UK. Ingredients from Norway. Clinical efficacy, but brand voice should be warm and accessible, not pharmaceutical." },
  { label: "Law Firm",          brief: "Employment law firm specializing in discrimination and unfair dismissal. Clients are individuals, not corporations. Must feel trustworthy and on their side." },
  { label: "Architecture",      brief: "Architecture practice in London specializing in adaptive reuse — converting industrial buildings into residential and cultural spaces. 40 completed projects." },
] as const;

const GENERATION_MODE_OPTIONS: ReadonlyArray<{
  id: GenerationMode;
  title: string;
  badge: string;
  budget: string;
  description: string;
}> = [
  {
    id: "fast",
    title: "Fast",
    badge: "Recommended",
    budget: "2 core model calls",
    description: "Local brief, archetype, and critique. Deterministic validation with resumable checkpoints.",
  },
  {
    id: "creative",
    title: "Creative",
    badge: "Divergent",
    budget: "5 core / 7 max calls",
    description: "Two independent ideation passes, adversarial review, and one bounded diversity repair.",
  },
];

type StageState = "waiting" | "running" | "done" | "flagged";

type PipelineResult = {
  demo?: true;
  mode: GenerationMode;
  briefAnalysis: {
    subject: string;
    audience: string;
    primaryJob: string;
    tone: string;
    industry: string;
  };
  assetBundle?: {
    photos: { url: string; alt: string; photographer: string; credit: string }[];
    mediaRequirement: {
      level: "required" | "recommended" | "optional" | "avoid";
      minimumAssets: number;
      reason: string;
      suggestedSubjects: string[];
    };
    warnings: string[];
    readinessWarnings: string[];
  };
  assetUsage?: {
    available: number;
    required: number;
    used: number;
    attributed: number;
    plannedScenePlacements: number;
    tracedScenePlacements: number;
    warnings: string[];
  };
  assetDelivery?: {
    version: 1;
    policy: "allowlisted-copy-with-integrity";
    status: "not-required" | "complete" | "partial" | "failed";
    requested: number;
    bundled: number;
    failed: number;
    totalBytes: number;
    items: {
      assetId: string;
      status: "bundled" | "skipped-unused" | "failed";
      projectPath?: string;
      byteSize?: number;
      sha256?: string;
      failureCode?: string;
    }[];
    warnings: string[];
  };
  typographyContract?: {
    version: 1;
    profileId: string;
    script: "latin" | "arabic" | "mixed";
    display: { family: string; stack: string; rationale: string };
    body: { family: string; stack: string; rationale: string };
    mono?: { family: string; stack: string; rationale: string };
    rationale: string;
    fallbackPolicy: string;
  };
  typographyDelivery?: {
    version: 1;
    status: "ready" | "failed";
    profileId: string;
    script: "latin" | "arabic" | "mixed";
    files: {
      id: string;
      family: string;
      projectPath: string;
      byteLength: number;
      sha256: string;
      license: "OFL-1.1";
    }[];
    warnings: string[];
  };
  visualIntentSource?: {
    status: "pass" | "review" | "fail";
    score: number;
    expectedScenes: number;
    markedScenes: number;
    expectedCompositions?: number;
    markedCompositions?: number;
    expectedLayers: string[];
    markedLayers: string[];
    requiredAssetPlacements: number;
    tracedAssetPlacements: number;
    warnings: string[];
  };
  execution?: {
    requestedMode: GenerationMode;
    effectiveMode: "fast" | "creative" | "creative-degraded";
    provider: Provider;
    requestedModel: string;
    resolvedModel: string;
    critiqueSource: "provider" | "local-preflight" | "local-fallback";
    scoreConfidence: "structural" | "adversarial";
    degraded: boolean;
    degradations: { stageId: string; reason: string; message: string }[];
    providerExecution?: ProviderExecutionLedger;
  };
  evaluationCoherence?: {
    version: 1;
    status: "coherent" | "review" | "incoherent";
    releaseDecision: "ready" | "review-required" | "blocked";
    creativeClaim: "eligible" | "provisional" | "withheld";
    signals: {
      id: string;
      label: string;
      authority: "release-gate" | "delivered-source" | "plan-diagnostic" | "provenance" | "render-evidence";
      stage: "plan" | "source" | "render" | "release";
      status: "pass" | "review" | "fail" | "unavailable";
      score: number | null;
      summary: string;
    }[];
    findings: {
      id: string;
      severity: "blocking" | "warning" | "explanation";
      signalIds: string[];
      message: string;
    }[];
    policy: string[];
  };
  renderAudit?: RenderedEvaluationEvidence;
  plan: {
    colorPalette: { name: string; hex: string; role: string }[];
    typePairing: { display: string; body: string; rationale: string };
    layoutConcept: string;
    signatureElement: { name: string; description: string; justification: string };
    referencesSampled: string[];
    directionPortfolio?: DirectionPortfolio;
  };
  directionDiversity?: {
    passed: boolean;
    diversityScore: number;
    historicalNoveltyScore: number | null;
    medianPairDistance: number;
    minimumPairDistance: number;
    distinctStructureCount: number;
    recommendedDirectionId: string;
    warnings: string[];
  };
  projectSpec?: VerveProjectSpec;
  critique: {
    passed: boolean;
    flaggedElements: { element: string; reason: string; severity: string }[];
    positiveElements: string[];
    verdict: string;
    transcript: string;
  };
  code: {
    code: string;
    framework: string;
    componentName: string;
    setupNotes: string;
  };
  // Module I
  archetype?: {
    id: string;
    name: string;
    secondaryId: string | null;
    confidence: number;
    reasoning: string;
    emotionalJob: string;
    archetypeConflict: string;
  };
  // Module K
  animationLanguage?: {
    archetypeId: string;
    codeGenHint: string;
    primaryEasing: { name: string; css: string; description: string };
    durations: { instant: number; fast: number; medium: number; slow: number; dramatic: number };
  };
  distinctivenessReport: {
    score: number;
    grade: string;
    clichesAvoided: string[];
    clichesDetected: string[];
    signatureElement: string;
    critiqueSummary: string;
    revisionCount: number;
    recommendations: string[];
    // Module I
    archetypeId?: string;
    archetypeCoherence?: number;
    // Module J — Don Norman 3-Level
    normanLevels?: {
      visceral:   { score: number; grade: string; rationale: string; improvements: string[] };
      behavioral: { score: number; grade: string; rationale: string; improvements: string[] };
      reflective: { score: number; grade: string; rationale: string; improvements: string[] };
    };
    normanSummary?: string;
  };
  // Module N -- Restraint Check (Dieter Rams)
  restraintResult?: {
    verdict: "disciplined" | "restrained-further" | "over-designed";
    boldestElement: string;
    reasoning: string;
    suggestion: string | null;
    restraintScore: number;
    richnessScore?: number;
    meaningfulLayers?: string[];
  };
  // Engineering Score -- Dual Scoring axis 2
  engineeringResult?: {
    compositeScore: number;
    grade: string;
    passed: boolean;
    dimensions: { id: string; name: string; score: number; weight: number; flags: string[]; passed: boolean }[];
    criticalFailures: string[];
    recommendations: string[];
  };
  diversityResult?: {
    passed: boolean;
    fingerprints: string[];
    scoreCap: number | null;
    warnings: string[];
    recommendation: string | null;
  };
  revisionCount: number;
  durationMs: number;
  project: GeneratedProject;
};

function rememberResultDirection(result: PipelineResult, outcome: "generated" | "accepted"): void {
  const portfolio = result.plan.directionPortfolio;
  const selected = portfolio?.candidates.find((candidate) => candidate.id === portfolio.selectedDirectionId);
  if (selected) {
    const deliveredCode = result.project.files
      .filter((file) => file.role === "source" && file.encoding !== "base64")
      .map((file) => file.content)
      .join("\n");
    rememberLocalDesignDirection(fingerprintDirection(selected, deliveredCode), outcome);
  }
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- used as type source below
const FRAMEWORKS = ["nextjs", "react", "html"] as const;
type Framework = (typeof FRAMEWORKS)[number];

// ─── Telemetry Log Component ──────────────────────────────────────────────────
function TelemetryLog({ stages, extras = {} }: { stages: StageState[]; extras?: Record<string, string> }) {
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [stages]);

  return (
    <div className={styles.telemetry} ref={logRef} aria-live="polite" aria-label="Pipeline progress">
      <div className={styles.telemetryHeader}>
        <span className={styles.telemetryTitle}>{"// VERVE PIPELINE — RUNNING"}</span>
        <span className={styles.telemetryDot} aria-hidden="true" />
      </div>
      {PIPELINE_STAGES.map((stage, i) => {
        const state = stages[i] ?? "waiting";
        return (
          <div key={stage.id} className={`${styles.telemetryLine} ${styles[`tl-${state}`]}`}>
            <span className={styles.tlStageId}>[{stage.id}]</span>
            <span className={styles.tlName}>{stage.name}</span>
            <span className={styles.tlModule}>{stage.module}</span>
            <span className={styles.tlStatus}>
              {state === "waiting" && <span className={styles.tlWaiting}>waiting...</span>}
              {state === "running" && <span className={styles.tlRunning}>{stage.status}<span className={styles.tlDots} /></span>}
              {state === "done" && <span className={styles.tlDone}>✓ DONE{extras[stage.id] ? ` · ${extras[stage.id]}` : ""}</span>}
              {state === "flagged" && <span className={styles.tlFlagged}>⚑ FLAGGED → RETRY</span>}
            </span>
          </div>
        );
      })}
    </div>
  );
}

// ─── Main Component ───────────────────────────────────────────────────────────
export default function GeneratePanel() {
  const [hydrated, setHydrated] = useState(false);
  const router = useRouter();
  const [brief, setBrief] = useState("");
  const [existingCode, setExistingCode] = useState("");
  const [brandProfile, setBrandProfile] = useState<BrandProfile>({ colors: [] });
  const [ownedAssets, setOwnedAssets] = useState<LocalOwnedAsset[]>([]);
  const [framework, setFramework] = useState<Framework>("nextjs");
  const [mode, setMode] = useState<GenerationMode>(DEFAULT_GENERATION_MODE);
  const [showCode, setShowCode] = useState(false);
  const [loading, setLoading] = useState(false);
  const [directionLoading, setDirectionLoading] = useState(false);
  const [directionBoard, setDirectionBoard] = useState<DirectionBoard | null>(null);
  const [inspectedDirectionId, setInspectedDirectionId] = useState<string | null>(null);
  const [directionCheckpoint, setDirectionCheckpoint] = useState<DirectionCheckpoint | null>(null);
  const [selectedDirectionId, setSelectedDirectionId] = useState<string | null>(null);
  const [directionSnapshot, setDirectionSnapshot] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<PipelineResult | null>(null);
  const [patchedCode, setPatchedCode] = useState<string | null>(null);
  const [activeView, setActiveView] = useState<"project" | "plan" | "code" | "report">("project");
  const [provider, setProvider] = useState<Provider>("anthropic");
  const [model, setModel] = useState<string>(DEFAULT_MODEL.anthropic);
  const [apiKey, setApiKey] = useState("");
  const [pexelsReady, setPexelsReady] = useState(false);
  const [missingKey, setMissingKey] = useState(false);
  const [stageStates, setStageStates] = useState<StageState[]>([]);
  const [stageExtras, setStageExtras] = useState<Record<string, string>>({});
  const [retryMessage, setRetryMessage] = useState<string | null>(null);
  const [recoveryProject, setRecoveryProject] = useState<GeneratedProject | null>(null);
  const [recoveryMessage, setRecoveryMessage] = useState<string | null>(null);
  const [recoveryCheckpoint, setRecoveryCheckpoint] = useState<PipelineCheckpoint | null>(null);
  const [historyOpen,  setHistoryOpen]  = useState(false);
  const [certOpen,     setCertOpen]     = useState(false);
  const telemetryTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const latestCheckpointRef = useRef<PipelineCheckpoint | null>(null);
  const creativeVisualRetryRef = useRef(0);
  const activeHistoryIdRef = useRef<string | null>(null);
  const [activeHistoryId, setActiveHistoryId] = useState<string | null>(null);

  const directionAssets = useMemo(() => ownedAssets.map((asset) => ownedAssetManifest(asset, framework)), [ownedAssets, framework]);
  const currentDirectionSnapshot = JSON.stringify({ brief: brief.trim(), framework, mode, provider, model, brandProfile, ownedAssets: directionAssets });
  const activeDirectionBoard = directionSnapshot === currentDirectionSnapshot ? directionBoard : null;
  const activeDirectionCheckpoint = activeDirectionBoard ? directionCheckpoint : null;
  const studyContext = useMemo(() => buildDirectionStudyContext(brief, brandProfile.name), [brief, brandProfile.name]);
  const studies = useMemo(() => new Map(activeDirectionBoard?.portfolio.candidates.map((candidate) => [candidate.id,
    buildDirectionStudy(candidate, studyContext, ownedAssets.filter((asset) => asset.kind === "image" && asset.mediaType !== "image/svg+xml").length),
  ]) ?? []), [activeDirectionBoard, studyContext, ownedAssets]);
  const inspectedDirection = activeDirectionBoard?.portfolio.candidates.find((candidate) => candidate.id === inspectedDirectionId);
  const busy = loading || directionLoading;

  useEffect(() => {
    setHydrated(true); // eslint-disable-line react-hooks/set-state-in-effect -- prevent native details toggles before hydration
  }, []);

  // Reload apiKey when provider changes — reads from localStorage (external system)
  useEffect(() => {
    setApiKey( // eslint-disable-line react-hooks/set-state-in-effect
      getLocalApiKey(provider)
    );
  }, [provider]);

  // Read browser-only route state after hydration so SSR and the first client
  // render stay identical, then remove it from the address bar.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const routeBrief = params.get("brief");
    if (routeBrief !== null) {
      setBrief(routeBrief); // eslint-disable-line react-hooks/set-state-in-effect
      const url = new URL(window.location.href);
      url.searchParams.delete("brief");
      window.history.replaceState({}, "", url.toString());
    }
  }, []);

  useEffect(() => {
    const onStorageChange = () => {
      const stored = getLocalApiKey(provider);
      setApiKey(stored);
      setPexelsReady(Boolean(getLocalApiKey("pexels")));
      if (stored) setMissingKey(false);
    };
    onStorageChange();
    window.addEventListener("storage", onStorageChange);
    window.addEventListener(LOCAL_KEYS_CHANGED_EVENT, onStorageChange);
    return () => {
      window.removeEventListener("storage", onStorageChange);
      window.removeEventListener(LOCAL_KEYS_CHANGED_EVENT, onStorageChange);
    };
  }, [provider]);

  const handleProviderChange = (p: Provider) => {
    setProvider(p);
    setModel(DEFAULT_MODEL[p]);
    const stored = getLocalApiKey(p);
    setApiKey(stored);
    setMissingKey(false);
  };

  const openApiKeyModal = () => {
    window.dispatchEvent(new CustomEvent("verve:open-api-key-modal"));
  };

  // ── SSE-based telemetry: update stage from real events ──────────────────
  const updateStage = (stageId: string, state: StageState, extra?: string) => {
    const normalizedStageId = stageId.startsWith("03.r")
      ? "03"
      : stageId.startsWith("04.")
        ? "04"
        : stageId;
    setStageStates((prev) => {
      const idx = PIPELINE_STAGES.findIndex((s) => s.id === normalizedStageId);
      if (idx < 0) return prev;
      const next = [...prev];
      next[idx] = state;
      return next;
    });
    if (extra) {
      setStageExtras((prev) => ({ ...prev, [normalizedStageId]: extra }));
    }
  };

  const stopTelemetry = (completed = true) => {
    telemetryTimers.current.forEach(clearTimeout);
    if (completed) setStageStates(PIPELINE_STAGES.map(() => "done"));
  };

  const handleExploreDirections = async () => {
    if (!brief.trim() || brief.length < 10) {
      setError("Please enter a design brief (at least 10 characters).");
      return;
    }
    const currentKey = getLocalApiKey(provider) || apiKey;
    if (!currentKey) {
      setMissingKey(true);
      setError(null);
      return;
    }
    const requestController = new AbortController();
    abortRef.current = requestController;
    setDirectionLoading(true);
    setInspectedDirectionId(null);
    setError(null);
    setMissingKey(false);
    activeHistoryIdRef.current = null;
    setActiveHistoryId(null);
    setResult(null);
    try {
      const response = await fetch("/api/directions/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: requestController.signal,
        body: JSON.stringify({
          brief,
          framework,
          apiKey: currentKey,
          provider,
          model,
          mode,
          brandProfile,
          ownedAssets: directionAssets,
          recentDirectionFingerprints: getRecentLocalDesignFingerprints(24),
        }),
      });
      if (!response.ok || !response.body) throw new Error("Direction exploration failed.");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let completed = false;
      while (true) {
        const { done, value } = await readWithInactivityTimeout(reader);
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split("\n\n");
        buffer = parts.pop() ?? "";
        for (const part of parts) {
          const event = part.split("\n").find((line) => line.startsWith("event: "))?.slice(7).trim();
          const data = part.split("\n").find((line) => line.startsWith("data: "))?.slice(6).trim();
          if (!data) continue;
          const payload = JSON.parse(data) as { board?: DirectionBoard; checkpoint?: DirectionCheckpoint; message?: string };
          if (event === "directions:complete" && payload.board && payload.checkpoint) {
            setDirectionBoard(payload.board);
            setDirectionCheckpoint(payload.checkpoint);
            setSelectedDirectionId(payload.board.portfolio.selectedDirectionId);
            setDirectionSnapshot(currentDirectionSnapshot);
            completed = true;
          } else if (event === "error") {
            throw new Error(payload.message ?? "Direction exploration failed.");
          }
        }
      }
      if (!completed) throw new Error("Direction exploration ended before a board was delivered.");
    } catch (error) {
      if (requestController.signal.aborted) setError("Direction exploration cancelled.");
      else setError(error instanceof Error ? error.message : "Direction exploration failed.");
    } finally {
      setDirectionLoading(false);
      if (abortRef.current === requestController) abortRef.current = null;
    }
  };

  const handleGenerate = async (
    requestedMode: GenerationMode = mode,
    resumeCheckpoint?: PipelineCheckpoint,
    visualRetry = false
  ) => {
    if (!brief.trim() || brief.length < 10) {
      setError("Please enter a design brief (at least 10 characters).");
      return;
    }

    const currentKey = getLocalApiKey(provider) || apiKey;
    if (!currentKey) {
      setMissingKey(true);
      setError(null);
      return;
    }

    if (!visualRetry) creativeVisualRetryRef.current = 0;
    setLoading(true);
    setError(null);
    setMissingKey(false);
    activeHistoryIdRef.current = null;
    setActiveHistoryId(null);
    setResult(null);
    setRecoveryProject(null);
    setRecoveryMessage(null);
    setRecoveryCheckpoint(null);
    latestCheckpointRef.current = resumeCheckpoint ?? null;
    setPatchedCode(null); // reset patched code on new generation
    setRetryMessage(null);
    setStageExtras({});
    setStageStates(PIPELINE_STAGES.map(() => "waiting"));

    // ── SSE streaming via fetch + ReadableStream ─────────────────────────
    const requestController = new AbortController();
    abortRef.current = requestController;
    const assetManifest = ownedAssets.map((asset) => ownedAssetManifest(asset, framework));
    const brandContext = JSON.stringify({ brandProfile, ownedAssets: assetManifest });

    try {
      const res = await fetch("/api/generate/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: requestController.signal,
        body: JSON.stringify({
          brief,
          existingCode: existingCode || undefined,
          framework,
          apiKey: currentKey,
          provider,
          model,
          mode: requestedMode,
          pexelsKey: getLocalApiKey("pexels") || undefined,
          brandProfile,
          ownedAssets: assetManifest,
          recentDirectionFingerprints: getRecentLocalDesignFingerprints(),
          directionCheckpoint: activeDirectionCheckpoint ?? undefined,
          selectedDirectionId: activeDirectionCheckpoint ? selectedDirectionId ?? undefined : undefined,
          checkpoint: resumeCheckpoint && checkpointMatchesInput(resumeCheckpoint, {
            brief,
            existingCode: existingCode || undefined,
            framework,
            mode: requestedMode,
            brandContext,
          }) ? resumeCheckpoint : undefined,
        }),
      });

      if (!res.ok || !res.body) {
        const data = await res.json().catch(() => ({}));
        if ((data as Record<string, string>).code === "NO_API_KEY") { setMissingKey(true); return; }
        throw new Error((data as Record<string, string>).error ?? "Generation failed");
      }

      const reader  = res.body.getReader();
      const decoder = new TextDecoder();
      let   buffer  = "";
      let receivedTerminalEvent = false;

      while (true) {
        const { done, value } = await readWithInactivityTimeout(reader);
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split("\n\n");
        buffer = parts.pop() ?? "";

        for (const part of parts) {
          if (!part.trim()) continue;
          const lines = part.split("\n");
          let eventType = "message";
          let dataStr   = "";
          for (const line of lines) {
            if (line.startsWith("event: ")) eventType = line.slice(7).trim();
            if (line.startsWith("data: "))  dataStr   = line.slice(6).trim();
          }
          if (!dataStr) continue;

          let payload: Record<string, unknown>;
          try { payload = JSON.parse(dataStr); } catch { continue; }

          if (eventType === "stage_start") {
            updateStage(payload.id as string, "running");
            setRetryMessage(null); // clear retry banner when next stage begins
          } else if (eventType === "stage_done") {
            const extra = payload.extra as Record<string, unknown> | undefined;
            const hint  = extra ? Object.entries(extra).map(([k,v]) => `${k}: ${v}`).join(" · ") : undefined;
            updateStage(payload.id as string, "done", hint);
            setRetryMessage(null);
          } else if (eventType === "stage_retry") {
            const attempt = String(payload.attempt ?? "");
            const retryModel = String(payload.model ?? "provider");
            const waitSeconds = Math.ceil(Number(payload.waitMs ?? 0) / 1000);
            setRetryMessage(`Attempt ${attempt} · ${retryModel} · retrying in ${waitSeconds}s`);
          } else if (eventType === "stage_flag") {
            updateStage(payload.id as string, "flagged", payload.reason as string);
          } else if (eventType === "stage_degraded") {
            updateStage(String(payload.id ?? ""), "running", "local fallback");
            setRetryMessage(String(payload.message ?? "Optional provider review was replaced by the local preflight."));
          } else if (eventType === "diversity:retry") {
            setRetryMessage("Creative diversity gate found a repeated composition · generating one structural alternative");
          } else if (eventType === "diversity:check") {
            const passed = Boolean(payload.passed);
            const attempt = Number(payload.attempt ?? 1);
            setRetryMessage(passed ? `Diversity gate passed · attempt ${attempt}` : `Diversity gate needs more distance · attempt ${attempt}`);
          } else if (eventType === "checkpoint") {
            if (isPipelineCheckpoint(payload.checkpoint)) {
              latestCheckpointRef.current = payload.checkpoint;
            }
          } else if (eventType === "result") {
            receivedTerminalEvent = true;
            setRetryMessage(null);
            stopTelemetry();
            const data = payload as PipelineResult;
            const enriched = ownedAssets.length > 0
              ? { ...data, project: attachOwnedAssets(data.project, ownedAssets) }
              : data;
            rememberResultDirection(enriched, "generated");
            setResult(enriched);
            latestCheckpointRef.current = null;
            setActiveView("project");
            // ── Save to history ──────────────────────────────────────────
            try {
              const historyResult = { ...enriched, project: stripBinaryAssetContent(enriched.project) };
              const historyEntry = addHistory(entryFromResult(brief, historyResult));
              activeHistoryIdRef.current = historyEntry.id;
              setActiveHistoryId(historyEntry.id);
            } catch {}
          } else if (eventType === "heartbeat") {
            const stageElapsed = Math.max(1, Math.round(Number(payload.stageElapsedMs ?? 0) / 1000));
            const totalElapsed = Math.max(stageElapsed, Math.round(Number(payload.totalElapsedMs ?? 0) / 1000));
            setRetryMessage(`Provider is working · stage ${String(payload.stageId ?? "")} ${stageElapsed}s · total ${totalElapsed}s`);
          } else if (eventType === "stage_error") {
            setRecoveryMessage(String(payload.message ?? "The provider stopped before completing this stage."));
          } else if (eventType === "recovery") {
            receivedTerminalEvent = true;
            stopTelemetry(false);
            setRecoveryMessage(String(payload.message ?? "A recovery draft was preserved."));
            setRecoveryProject(payload.project as GeneratedProject);
            const checkpoint = isPipelineCheckpoint(payload.checkpoint)
              ? payload.checkpoint
              : latestCheckpointRef.current;
            setRecoveryCheckpoint(checkpoint);
          } else if (eventType === "error") {
            const errPayload = payload as Record<string, string>;
            const msg = errPayload.message || errPayload.error || errPayload.code || "Pipeline error";
            throw new Error(msg);
          }
        }
      }

      if (!receivedTerminalEvent) {
        throw new Error("Pipeline stream ended before delivering a result.");
      }

    } catch (err) {
      const wasCancelled = err instanceof DOMException && err.name === "AbortError";
      const streamStalled = err instanceof StreamInactivityError;
      if (streamStalled) {
        requestController.abort(err);
        setRecoveryMessage("The live connection stopped receiving heartbeats. A local recovery checkpoint was created immediately.");
        setRecoveryProject(buildRecoveryProject(brief, framework, "stream"));
        setRecoveryCheckpoint(latestCheckpointRef.current);
      }
      if (!wasCancelled) stopTelemetry(false);
      const raw = err instanceof Error ? err.message : "Something went wrong";
      // Translate technical errors to user-friendly messages
      let friendly = wasCancelled ? "Generation cancelled." : streamStalled ? "The provider stream stalled; your recovery checkpoint is ready below." : raw;
      if (raw.includes("rate limit") || raw.includes("429") || raw.includes("Too Many Requests") || raw === "RATE_LIMITED") {
        friendly = "Rate limit reached. Please wait a moment and try again, or switch to a model with higher limits.";
      } else if (raw.includes("No API key") || raw.includes("ANTHROPIC_API_KEY") || raw === "NO_API_KEY") {
        friendly = "No API key set. Click \"Key set\" or \"Add key\" above to add your API key.";
      } else if (raw.includes("401") || raw.includes("Unauthorized") || raw.includes("Invalid API key") || raw.includes("incorrect API key")) {
        friendly = "Invalid API key. Please check your key in the settings and try again.";
      } else if (raw.includes("insufficient_quota") || raw.includes("quota") || raw.includes("billing")) {
        friendly = "Account quota/billing limit exceeded on your AI provider. Please check your API credits/billing.";
      } else if (raw.includes("timed out") || raw.includes("timeout") || raw.includes("AbortError") || raw === "TIMEOUT") {
        friendly = "Request timed out while generating. Reasoning models can take longer — try GPT-5.6 Luna or Claude Sonnet 4.6.";
      } else if (raw.includes("reasoning") || raw.includes("reasoning_content") || raw.includes("token budget")) {
        friendly = "The reasoning model consumed its token budget before completing output. Try GPT-5.6 Luna or Claude Sonnet 4.6.";
      } else if (raw.includes("does not exist") || raw.includes("model_not_found") || raw.includes("unknown model")) {
        friendly = "Selected model is unavailable. Please select a supported model in the settings panel.";
      } else if (raw.includes("context_length") || raw.includes("maximum context") || raw.includes("prompt is too long") || raw.includes("too many tokens")) {
        friendly = "Input too long for this model. Try a shorter design brief or switch to a model with a larger context window.";
      }
      setError(friendly);
    } finally {
      setLoading(false);
      if (abortRef.current === requestController) abortRef.current = null;
    }
  };

  const handleVisualDiversity = (distance: number | null) => {
    if (
      distance === null
      || distance >= 0.45
      || loading
      || !result?.execution?.effectiveMode.startsWith("creative")
      || !activeDirectionCheckpoint
      || creativeVisualRetryRef.current >= 1
    ) return;
    creativeVisualRetryRef.current += 1;
    setRetryMessage(`Rendered diversity distance ${distance.toFixed(2)} is below 0.45 · retrying Creative once`);
    void handleGenerate("creative", undefined, true);
  };

  const auditedProject = result?.project;
  const auditedSpec = result?.projectSpec;
  const auditedRevision = useProjectRevision(auditedProject, auditedSpec);
  const handleRenderAudit = useCallback((audit: RenderedEvaluationEvidence) => {
    setResult((current) => {
      if (!current || current.project !== auditedProject || current.projectSpec !== auditedSpec) return current;
      const threshold = current.execution?.effectiveMode.startsWith("creative") ? 0.45 : 0.35;
      return {
        ...current,
        renderAudit: receiptMatchesRevision(audit.binding, auditedRevision, audit.covered) ? audit : undefined,
        evaluationCoherence: current.evaluationCoherence
          ? applyRenderedEvaluationEvidence(current.evaluationCoherence, audit, threshold, auditedRevision)
          : current.evaluationCoherence,
      };
    });
    if (activeHistoryIdRef.current && receiptMatchesRevision(audit.binding, auditedRevision, audit.covered)) updateHistoryRenderAudit(activeHistoryIdRef.current, audit);
  }, [auditedProject, auditedRevision, auditedSpec]);

  const handleRestoreHistory = (entry: HistoryEntry) => {
    setHistoryOpen(false);
    setBrief(entry.brief);
    activeHistoryIdRef.current = entry.id;
    setActiveHistoryId(entry.id);
    if (entry.fullResult) {
      const restored = entry.fullResult as PipelineResult;
      const assetsOmitted = restored.project.warnings.some((warning) => warning.startsWith("Binary image bytes are omitted from lightweight localStorage history."));
      setResult({
        ...restored,
        renderAudit: undefined,
        evaluationCoherence: restored.evaluationCoherence
          ? prepareRestoredEvaluation(restored.evaluationCoherence, assetsOmitted)
          : restored.evaluationCoherence,
      });
      setActiveView("project");
    }
  };

  const gradeColor = (grade: string) => {
    switch (grade) {
      case "S": return "var(--brand)";
      case "A": return "var(--status-success)";
      case "B": return "var(--status-warning)";
      case "C": return "var(--status-info)";
      case "D": return "var(--status-danger)";
      default: return "var(--text-muted)";
    }
  };

  const canClaimDistinctiveness = result?.evaluationCoherence?.creativeClaim === "eligible"
    && result.project.readiness.status === "ready";
  const mediaPreflight = useMemo(() => brief.trim().length > 8
    ? assessMediaRequirement(analyzeBriefLocally(brief))
    : null, [brief]);
  const ownedPhotoCount = ownedAssets.filter((asset) => asset.kind === "image" && asset.mediaType !== "image/svg+xml").length;
  const missingRequiredMedia = hydrated && mediaPreflight?.level === "required"
    && ownedPhotoCount < mediaPreflight.minimumAssets && !pexelsReady;

  return (
    <>
      {/* ── History Drawer ────────────────────────────────────────────── */}
      <HistoryDrawer open={historyOpen} onClose={() => setHistoryOpen(false)} onRestore={handleRestoreHistory} />

      {/* ── Certificate ─────────────────────────────────────────── */}
      {certOpen && result && canClaimDistinctiveness && (
        <Certificate
          onClose={() => setCertOpen(false)}
          data={{
            score:              result.distinctivenessReport.score,
            grade:              result.distinctivenessReport.grade,
            normanLevels:       result.distinctivenessReport.normanLevels,
            archetypeId:        result.distinctivenessReport.archetypeId,
            archetypeCoherence: result.distinctivenessReport.archetypeCoherence,
            signatureElement:   result.distinctivenessReport.signatureElement,
            brief,
            durationMs:         result.durationMs,
            revisionCount:      result.revisionCount,
          }}
        />
      )}

      <div className={styles.panel}>
        <div className={styles.workbenchHeader}>
          <div>
            <span>CREATE / BRIEF</span>
            <h3>Begin with the intent.</h3>
          </div>
          <p>Fast is ready by default. Provider, framework, brand, and media controls stay available when you need them.</p>
        </div>
        {/* ── Top toolbar ─────────────────────────────────────────── */}
        <div className={styles.panelToolbar}>
          <button
            className={styles.toolbarBtn}
            onClick={() => setHistoryOpen(true)}
            id="history-btn"
            title="View past generations"
          >
            ◱ History
          </button>
        </div>
      {/* -- Provider Row -------------------------------------------------------- */}
      <details className={styles.advancedSettings} inert={hydrated ? undefined : true}>
        <summary><span>Provider settings</span><b>{PROVIDERS.find((item) => item.id === provider)?.label} · {apiKey ? "key ready" : "key needed"}</b><i>+</i></summary>
      <div className={styles.providerRow}>
        <div className={styles.providerGroup}>
          <span className={styles.label}>AI provider</span>
          <div className={styles.providerTabs} role="group" aria-label="Select AI provider">
            {PROVIDERS.map((p) => (
              <button
                key={p.id}
                className={`${styles.providerTab} ${provider === p.id ? styles.providerTabActive : ""}`}
                onClick={() => handleProviderChange(p.id)}
                type="button"
                disabled={busy}
              >
                <span aria-hidden="true">{p.icon}</span>
                {p.label}
                {p.id === "openrouter" && <span className={styles.freeTag}>FREE</span>}
              </button>
            ))}
          </div>
        </div>
        <div className={styles.inputGroup} style={{ flex: 1, minWidth: 220 }}>
          <label htmlFor="model-select" className={styles.label}>Model</label>
          <select
            id="model-select"
            className={styles.select}
            value={model}
            onChange={(e) => setModel(e.target.value)}
            disabled={busy}
          >
            {PROVIDER_MODELS[provider].map((m) => (
              <option key={m.id} value={m.id}>
                {m.label} &mdash; {m.description}
              </option>
            ))}
          </select>
        </div>
        {/* Key status badge -- opens modal instead of inline input */}
        <div className={styles.inputGroup}>
          <span className={styles.label}>{PROVIDER_KEY_LABELS[provider].label}</span>
          <button
            type="button"
            className={apiKey ? styles.keySetBadge : styles.keyMissingBadge}
            onClick={openApiKeyModal}
            title={apiKey ? "Click to manage API keys" : "Click to add API key"}
          >
            {apiKey
              ? <><span className={styles.keySetDot} />Key set &#10003;<span className={styles.keyManageHint}>Manage &#8599;</span></>
              : <>Add key &#8599;</>}
          </button>
        </div>
      </div>

      <button
        type="button"
        className={styles.assetSourceStatus}
        onClick={openApiKeyModal}
        aria-label="Manage the optional Pexels visual asset source"
      >
        <span>VISUAL SOURCE</span>
        <strong>{pexelsReady ? "Pexels connected" : "Pexels not connected"}</strong>
        <small>
          {pexelsReady
            ? "Media Gate can source approved photography."
            : "Image-dependent launches will be blocked until approved media is added."}
        </small>
        <b aria-hidden="true">Manage ↗</b>
      </button>
      </details>

      {/* ── Input ─────────────────────────────────────────────────────────── */}
      <div className={styles.inputSection}>
        <div className={styles.inputGroup}>
          <label htmlFor="brief-input" className={styles.label}>
            Design brief
          </label>

          {/* Sample Briefs quick-fill */}
          <div className={styles.sampleBriefs} role="group" aria-label="Sample briefs">
            {SAMPLE_BRIEFS.map((s) => (
              <button
                key={s.label}
                className={styles.sampleChip}
                onClick={() => setBrief(s.brief)}
                disabled={busy}
                title={s.brief}
                type="button"
              >
                {s.label}
              </button>
            ))}
          </div>

          <VoiceBriefInput
            disabled={busy}
            onTranscript={(transcript) => setBrief((current) => `${current}${current.trim() ? " " : ""}${transcript}`)}
          />

          <textarea
            id="brief-input"
            className={styles.textarea}
            value={brief}
            onChange={(e) => setBrief(e.target.value)}
            placeholder="Describe what you're building. Be specific: who uses it, what it must accomplish, what tone is appropriate. Generic briefs produce generic plans — that's the problem Verve solves."
            rows={6}
            disabled={busy}
            aria-describedby="brief-hint"
          />
          <p id="brief-hint" className={styles.hint}>
            Example: &ldquo;A landing page for a carbon accounting SaaS for manufacturing CFOs. Must communicate precision and credibility, not environmentalism.&rdquo;
          </p>
        </div>

        <details className={styles.advancedSettings} inert={hydrated ? undefined : true}>
          <summary><span>Project options</span><b>{mode === "fast" ? "Fast" : "Creative"} · {framework}</b><i>+</i></summary>
          <div className={styles.advancedBody}>
        <div className={styles.optionsRow}>
          <fieldset className={styles.modeFieldset} disabled={busy}>
            <legend className={styles.label}>Generation mode</legend>
            <div className={styles.modeGrid}>
              {GENERATION_MODE_OPTIONS.filter((option) => option.id === "fast" || CREATIVE_ENGINE_V3_ENABLED).map((option) => (
                <label
                  key={option.id}
                  className={`${styles.modeCard} ${mode === option.id ? styles.modeCardActive : ""}`}
                >
                  <input
                    className={styles.modeInput}
                    type="radio"
                    name="generation-mode"
                    value={option.id}
                    checked={mode === option.id}
                    onChange={() => setMode(option.id)}
                    aria-describedby={`generation-mode-${option.id}-description`}
                  />
                  <span className={styles.modeCardHead}>
                    <strong>{option.title}</strong>
                    <b>{option.badge}</b>
                  </span>
                  <span className={styles.modeBudget}>{option.budget}</span>
                  <small id={`generation-mode-${option.id}-description`}>{option.description}</small>
                </label>
              ))}
            </div>
            {provider === "openrouter" && mode === "creative" && (
              <span className={styles.modeNotice} role="status">
                Free OpenRouter capacity is more reliable in Fast. Creative remains available and may use local fallbacks.
              </span>
            )}
          </fieldset>
          <div className={styles.inputGroup}>
            <label htmlFor="framework-select" className={styles.label}>
              Framework
            </label>
            <select
              id="framework-select"
              className={styles.select}
              value={framework}
              onChange={(e) => setFramework(e.target.value as Framework)}
              disabled={busy}
            >
              <option value="nextjs">Next.js 16</option>
              <option value="react">React 19</option>
              <option value="html">HTML + CSS</option>
            </select>
          </div>

          <button
            className={styles.toggleCode}
            onClick={() => setShowCode((v) => !v)}
            aria-expanded={showCode}
            type="button"
          >
            {showCode ? "Hide existing code" : "Paste existing code (optional)"}
          </button>
        </div>

        {showCode && (
          <div className={styles.inputGroup}>
            <label htmlFor="existing-code" className={styles.label}>
              Existing code to redesign
            </label>
            <textarea
              id="existing-code"
              className={styles.textarea}
              value={existingCode}
              onChange={(e) => setExistingCode(e.target.value)}
              placeholder="Paste existing HTML, JSX, or CSS here..."
              rows={8}
              disabled={busy}
            />
          </div>
        )}

        <BrandKitInput
          profile={brandProfile}
          assets={ownedAssets}
          disabled={busy}
          onProfileChange={setBrandProfile}
          onAssetsChange={setOwnedAssets}
        />
          </div>
        </details>

        {/* Missing API Key Banner */}
        {missingKey && (
          <div className={styles.apiKeyBanner} role="alert">
            <div className={styles.apiKeyBannerIcon} aria-hidden="true">⚿</div>
            <div className={styles.apiKeyBannerText}>
              <strong>API key required.</strong> Verve runs on your own {PROVIDERS.find((item) => item.id === provider)?.label} API key —
              it&apos;s never stored server-side.
              <br />
              <a
                href="https://console.anthropic.com/account/keys"
                target="_blank"
                rel="noopener noreferrer"
                className={styles.apiKeyBannerGetLink}
              >
                Manage API keys at console.anthropic.com ↗
              </a>
            </div>
            <button
              className={styles.apiKeyBannerBtn}
              onClick={openApiKeyModal}
              type="button"
            >
              Set API key
            </button>
          </div>
        )}

        {missingRequiredMedia && (
          <div className={styles.apiKeyBanner} role="status" data-testid="media-preflight">
            <div className={styles.apiKeyBannerText}>
              <strong>Approved photography needed before launch.</strong> This brief requires at least {mediaPreflight.minimumAssets} distinct images; {ownedPhotoCount} owned photo{ownedPhotoCount === 1 ? " is" : "s are"} attached and Pexels is not connected. You can still explore directions, but the draft will remain blocked. Upload real project or product imagery for proof; stock may illustrate context but cannot verify your work.
            </div>
            <button className={styles.apiKeyBannerBtn} type="button" onClick={openApiKeyModal}>Connect Pexels</button>
          </div>
        )}

        {error && (
          <div
            className={styles.error}
            role="alert"
            style={error.toLowerCase().includes("rate limit")
              ? { borderColor: "rgba(251,191,36,0.4)", background: "rgba(251,191,36,0.05)", color: "rgba(251,191,36,0.85)" }
              : undefined}
          >
            <span aria-hidden="true">
              {error.toLowerCase().includes("rate limit") ? "⏳" : "⚠"}
            </span>
            {" "}{error}
          </div>
        )}

        {activeDirectionBoard && (
          <section className={styles.directionBoard} aria-labelledby="direction-board-title">
            <div className={styles.directionBoardHeader}>
              <div><span>DIRECTION BOARD / 6 CONTENT-AWARE STUDIES</span><h3 id="direction-board-title">Choose the experience before Verve writes code.</h3></div>
              <button type="button" onClick={() => setSelectedDirectionId(activeDirectionBoard.diversity.recommendedDirectionId)} disabled={busy}>Use Verve&apos;s most novel</button>
            </div>
            <p className={styles.directionDisclosure}>Studies use your brief, bundled typefaces and supplied images. They are structural interpretations, not final-site screenshots. Inspect one to try its local interaction; only the chosen direction becomes code.</p>
            {activeDirectionBoard.portfolio.source === "local-fallback" && <p className={styles.directionDisclosure}>Provider exploration was unavailable or invalid. These are local starting points, not six freshly model-authored directions.</p>}
            <div className={styles.directionGrid}>
              {activeDirectionBoard.portfolio.candidates.map((candidate) => (
                <article key={candidate.id} className={`${styles.directionCard} ${selectedDirectionId === candidate.id ? styles.directionCardActive : ""}`}>
                  <span className={styles.directionMeta}>{candidate.descriptors.creativityClass} / {candidate.descriptors.experienceModel}</span>
                  <label className={styles.directionChoice}><input type="radio" name="selected-direction" value={candidate.id} checked={selectedDirectionId === candidate.id} onChange={() => setSelectedDirectionId(candidate.id)} disabled={busy} /><strong style={{ fontFamily: candidate.identity.displayTypeface }} title={candidate.concept}>{directionStudyLabel(candidate)}</strong></label><p>{candidate.distinction}</p>
                  <DirectionStudyView candidate={candidate} study={studies.get(candidate.id)!} assets={ownedAssets} />
                  {studies.get(candidate.id)!.media === "not-supplied" && <span className={styles.studyAssetNote}>No approved images supplied for this study</span>}
                  <button type="button" className={styles.inspectDirection} onClick={() => setInspectedDirectionId(candidate.id)} disabled={busy} aria-label={`Inspect study: ${candidate.concept}`}>Inspect study ↗</button>
                  <dl><div><dt>Opening</dt><dd>{candidate.descriptors.openingMode}</dd></div><div><dt>Navigation</dt><dd>{candidate.descriptors.navigationModel}</dd></div><div><dt>Media</dt><dd>{candidate.descriptors.mediaRole}</dd></div><div><dt>Typeface</dt><dd>{candidate.identity.displayTypeface.match(/^"([^"]+)"/)?.[1] ?? candidate.identity.displayTypeface}</dd></div></dl>
                  <div className={styles.directionPalette} aria-label="Direction palette">{candidate.identity.palette.map((color) => <i key={`${candidate.id}-${color.hex}`} style={{ background: color.hex }} title={`${color.name}: ${color.role}`} />)}</div>
                  <small>{candidate.quality.passed ? "Plan quality floor passed · delivery unverified" : "Plan needs review"}</small>
                </article>
              ))}
            </div>
            <p className={styles.directionEvidence}>{activeDirectionBoard.diversity.distinctStructureCount}/6 structural cells · median distance {activeDirectionBoard.diversity.medianPairDistance.toFixed(2)} · minimum {activeDirectionBoard.diversity.minimumPairDistance.toFixed(2)}</p>
          </section>
        )}
        {inspectedDirection && <DirectionStudyDialog key={`${currentDirectionSnapshot}:${inspectedDirection.id}`} candidate={inspectedDirection} study={studies.get(inspectedDirection.id)!} assets={ownedAssets} disabled={busy}
          onClose={() => setInspectedDirectionId(null)} onChoose={() => { setSelectedDirectionId(inspectedDirection.id); setInspectedDirectionId(null); }} />}

        <button
          className={`${styles.generateBtn} ${busy ? styles.cancelBtn : ""}`}
          onClick={busy ? () => abortRef.current?.abort() : activeDirectionBoard ? () => void handleGenerate() : () => void handleExploreDirections()}
          disabled={!busy && !brief.trim()}
          id="generate-submit"
          aria-busy={busy}
        >
          {busy ? (
            <>
              <span aria-hidden="true">■</span>
              Cancel {directionLoading ? "direction exploration" : "generation"}
            </>
          ) : (
            <>
              <span aria-hidden="true">▶</span>
              {activeDirectionBoard ? `Generate ${mode === "fast" ? "Fast" : "Creative"} result` : "Explore 6 directions"}
            </>
          )}
        </button>
      </div>

      {/* -- Live Telemetry Log (visible while loading) -------------------- */}
      {loading && stageStates.length > 0 && (
        <>
          {retryMessage && (
            <div style={{
              fontSize: "11px",
              color: "rgba(251,191,36,0.85)",
              background: "rgba(251,191,36,0.07)",
              border: "0.5px solid rgba(251,191,36,0.25)",
              padding: "8px 14px",
              marginBottom: 4,
              display: "flex",
              alignItems: "center",
              gap: 8,
              animation: "pulse 1.5s ease-in-out infinite",
            }}>
              <span>&#9201;</span>
              {retryMessage}
            </div>
          )}
          <TelemetryLog stages={stageStates} extras={stageExtras} />
        </>
      )}

      {/* ── Results ───────────────────────────────────────────────────────── */}
      {recoveryProject && (
        <div className={styles.recoveryResult}>
          <div className={styles.recoveryHeader} role="alert">
            <div>
              <span>RECOVERY CHECKPOINT</span>
              <strong>The run stopped, but Verve did not discard your work.</strong>
              <p>{recoveryMessage}</p>
              {recoveryCheckpoint?.completedStage === "04" && (
                <p className={styles.checkpointNote}>Plan and contrast are saved locally. Resume spends only the code-generation call.</p>
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                setMode("fast");
                const matchingCheckpoint = recoveryCheckpoint && checkpointMatchesInput(recoveryCheckpoint, {
                  brief,
                  existingCode: existingCode || undefined,
                  framework,
                  mode: "fast",
                  brandContext: JSON.stringify({ brandProfile, ownedAssets: ownedAssets.map((asset) => ownedAssetManifest(asset, framework)) }),
                }) ? recoveryCheckpoint : undefined;
                void handleGenerate("fast", matchingCheckpoint);
              }}
            >
              {recoveryCheckpoint?.completedStage === "04" ? "Resume code generation" : "Retry in Fast mode"}
            </button>
          </div>
          <ProjectWorkbench project={recoveryProject} />
        </div>
      )}

      {result && (
        <div className={styles.results} id="generation-result">
          {activeView === "project" && result.project && (
            <>
              <header className={styles.resultPreviewBar}>
                <div><span>VERVE / GENERATED PROJECT</span><strong>{result.project.name}</strong></div>
                <b>{result.project.framework} · {result.projectSpec?.narrative.structure ?? "brief-derived"} experience</b>
              </header>
              <div role="tabpanel" className={styles.projectView}>
                <ProjectWorkbench
                  project={result.project}
                  projectSpec={result.projectSpec}
                  memoryProjectId={activeHistoryId ?? undefined}
                  visualDiversityThreshold={result.execution?.effectiveMode.startsWith("creative") ? 0.45 : 0.35}
                  onVisualDiversity={handleVisualDiversity}
                  onRenderAudit={handleRenderAudit}
                />
              </div>
            </>
          )}
          {/* Score Banner */}
          <div className={styles.scoreBanner}>
            <div className={styles.scoreMain}>
              {canClaimDistinctiveness ? <>
                <span
                  className={styles.grade}
                  style={{ color: gradeColor(result.distinctivenessReport.grade) }}
                  aria-label={`Grade ${result.distinctivenessReport.grade}`}
                >{result.distinctivenessReport.grade}</span>
                <div><div className={styles.scoreNum}>{result.distinctivenessReport.score}<span className={styles.scoreOutOf}>/100</span></div><div className={styles.scoreLabel}>distinctiveness score</div></div>
              </> : <div>
                <div className={styles.scoreNum}>{result.project.readiness.status === "blocked" ? "Blocked draft" : "Review required"}</div>
                <div className={styles.scoreLabel}>Plan diagnostic {result.distinctivenessReport.score}/100 · not a release verdict</div>
              </div>}
            </div>
            <div className={styles.scoreMeta}>
              {result.revisionCount > 0 && (
                <span className={styles.badge} title="Plan was revised after failing self-critique">
                  {result.revisionCount} revision{result.revisionCount > 1 ? "s" : ""}
                </span>
              )}
              {result.demo ? (
                <span className={styles.demoBadge}>CURATED DEMO · NO MODEL CALL</span>
              ) : (
                <span className={styles.duration}>{(result.durationMs / 1000).toFixed(1)}s</span>
              )}
              {result.execution && (
                <span className={result.execution.degraded ? styles.degradedBadge : styles.evidenceBadge}>
                  {result.execution.effectiveMode.replace("-", " ")} · {result.execution.scoreConfidence}
                </span>
              )}
              {canClaimDistinctiveness && <button
                className={styles.certBtn}
                onClick={() => setCertOpen(true)}
                id="open-certificate"
                title="View shareable score certificate"
              >
                ▤ Certificate
              </button>}
              <button
                className={styles.editorLaunchBtn}
                type="button"
                onClick={() => {
                  rememberResultDirection(result, "accepted");
                  void launchProjectEditor(result.project, result.demo ? "demo" : "generation").then((href) => router.push(href));
                }}
              >
                Open in Editor ↗
              </button>
            </div>
          </div>

          {canClaimDistinctiveness && <ResultShareKit
            projectName={result.project.name}
            framework={result.project.framework}
            score={result.distinctivenessReport.score}
            grade={result.distinctivenessReport.grade}
            engineeringScore={result.engineeringResult?.compositeScore}
          />}

          {/* View Tabs */}
          <div className={styles.viewTabs} role="tablist">
            {(["project", "plan", "code", "report"] as const).map((v) => (
              <button
                key={v}
                role="tab"
                aria-selected={activeView === v}
                className={`${styles.viewTab} ${activeView === v ? styles.viewTabActive : ""}`}
                onClick={() => setActiveView(v)}
              >
                {v === "project" && "Live Project"}
                {v === "plan" && "Design Plan"}
                {v === "code" && (patchedCode ? "Code ✎" : "Code")}
                {v === "report" && "Critique Report"}
              </button>
            ))}
          </div>

          {/* Plan View */}
          {activeView === "plan" && (
            <div className={styles.planView} role="tabpanel">
              <div className={styles.planCard}>
                <h3 className={styles.planCardTitle}>Brief Analysis</h3>
                <div className={styles.metaGrid}>
                  <div><span className={styles.metaKey}>Subject</span><span className={styles.metaVal}>{result.briefAnalysis.subject}</span></div>
                  <div><span className={styles.metaKey}>Audience</span><span className={styles.metaVal}>{result.briefAnalysis.audience}</span></div>
                  <div><span className={styles.metaKey}>Primary Job</span><span className={styles.metaVal}>{result.briefAnalysis.primaryJob}</span></div>
                  <div><span className={styles.metaKey}>Tone</span><span className={styles.metaVal}>{result.briefAnalysis.tone}</span></div>
                </div>
              </div>

              {result.projectSpec?.narrative && (
                <div className={styles.planCard}>
                  <div className={styles.narrativeHead}>
                    <div>
                      <span className={styles.metaKey}>Visual Narrative / Story Graph</span>
                      <h3>{result.projectSpec.narrative.thesis}</h3>
                    </div>
                    <b>{result.projectSpec.narrative.structure} · {result.projectSpec.narrative.scenes.length} scenes</b>
                  </div>
                  <p className={styles.narrativeTension}>{result.projectSpec.narrative.emotionalTension}</p>
                  <div className={styles.sceneGrid}>
                    {result.projectSpec.narrative.scenes.map((scene, index) => (
                      <article key={scene.id}>
                        <span>{String(index + 1).padStart(2, "0")} / {scene.narrativeRole} / {scene.medium}</span>
                        <strong>{scene.audienceQuestion}</strong>
                        <p>{scene.focalObject}</p>
                        {scene.visibleConsequence && <small>{scene.visibleConsequence}</small>}
                      </article>
                    ))}
                  </div>
                  <dl className={styles.richnessReceipt}>
                    <div><dt>Functional layers</dt><dd>{result.projectSpec.narrative.richness.requiredLayers.join(" · ")}</dd></div>
                    <div><dt>Meaningful states</dt><dd>{result.projectSpec.narrative.richness.minimumMeaningfulStates} minimum</dd></div>
                    <div><dt>Detail strategy</dt><dd>{result.projectSpec.narrative.richness.strategy.replaceAll("-", " ")}</dd></div>
                    <div><dt>Art direction</dt><dd>{result.projectSpec.narrative.artDirection.detailDensity} · {result.projectSpec.narrative.artDirection.interactionMetaphor}</dd></div>
                  </dl>
                  <div className={styles.narrativeHead}>
                    <div>
                      <span className={styles.metaKey}>Scene Asset Director</span>
                      <h3>Every visual source has a task, framing rule, and fallback.</h3>
                    </div>
                    <b>{result.projectSpec.assetDirection.catalog.length} approved · {result.projectSpec.assetDirection.unusedAssetIds.length} intentionally unused</b>
                  </div>
                  <div className={styles.sceneGrid}>
                    {result.projectSpec.assetDirection.sceneDirections.map((direction) => {
                      const assigned = direction.selectedAssetIds
                        .map((id) => result.projectSpec?.assetDirection.catalog.find((asset) => asset.id === id)?.source ?? id)
                        .join(" · ");
                      return (
                        <article key={`asset-${direction.sceneId}`}>
                          <span>{direction.narrativeFunction} / {direction.requirement}</span>
                          <strong>{direction.visualPurpose}</strong>
                          <p>{assigned || direction.sourcePolicy.replaceAll("-", " ")}</p>
                          <small>{direction.framing.scale} · {direction.framing.aspectRatio} · {direction.preferredMedium}</small>
                        </article>
                      );
                    })}
                  </div>
                  {result.assetDelivery && (
                    <>
                      <div className={styles.narrativeHead}>
                        <div>
                          <span className={styles.metaKey}>Licensed Asset Delivery</span>
                          <h3>Selected stock bytes are local, bounded, and integrity-addressed.</h3>
                        </div>
                        <b>{result.assetDelivery.status} · {result.assetDelivery.bundled}/{result.assetDelivery.requested} bundled</b>
                      </div>
                      <dl className={styles.richnessReceipt}>
                        <div><dt>Policy</dt><dd>{result.assetDelivery.policy.replaceAll("-", " ")}</dd></div>
                        <div><dt>Payload</dt><dd>{Math.round(result.assetDelivery.totalBytes / 1024)} KB local bytes</dd></div>
                        <div><dt>Integrity</dt><dd>{result.assetDelivery.bundled ? "SHA-256 recorded per binary" : "No external binary copied"}</dd></div>
                        <div><dt>Failures</dt><dd>{result.assetDelivery.failed || "none"}</dd></div>
                      </dl>
                      {result.assetDelivery.items.some((item) => item.status !== "skipped-unused") && (
                        <div className={styles.sceneGrid}>
                          {result.assetDelivery.items.filter((item) => item.status !== "skipped-unused").map((item) => (
                            <article key={`delivery-${item.assetId}`}>
                              <span>{item.status}</span>
                              <strong>{item.assetId}</strong>
                              <p>{item.projectPath ?? item.failureCode ?? "remote preview dependency"}</p>
                              <small>{item.sha256 ? `sha256 ${item.sha256.slice(0, 16)}…` : "not integrity-addressed"}</small>
                            </article>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                  {result.typographyContract && result.typographyDelivery && (
                    <>
                      <div className={styles.narrativeHead}>
                        <div>
                          <span className={styles.metaKey}>Typography Contract</span>
                          <h3>Selected after the direction, bundled locally, and applied by the assembler.</h3>
                        </div>
                        <b>{result.typographyDelivery.status} · {result.typographyContract.script}</b>
                      </div>
                      <dl className={styles.richnessReceipt}>
                        <div><dt>Profile</dt><dd>{result.typographyContract.profileId.replaceAll("-", " ")}</dd></div>
                        <div><dt>Display</dt><dd>{result.typographyContract.display.family}</dd></div>
                        <div><dt>Body</dt><dd>{result.typographyContract.body.family}</dd></div>
                        <div><dt>Delivery</dt><dd>{result.typographyDelivery.files.length} local OFL files · {Math.round(result.typographyDelivery.files.reduce((sum, file) => sum + file.byteLength, 0) / 1024)} KB</dd></div>
                      </dl>
                      <div className={styles.sceneGrid}>
                        {result.typographyDelivery.files.map((file) => (
                          <article key={`font-${file.id}`}>
                            <span>{file.license} · local WOFF2</span>
                            <strong>{file.family}</strong>
                            <p>{file.projectPath}</p>
                            <small>sha256 {file.sha256.slice(0, 16)}…</small>
                          </article>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )}

              {result.plan.directionPortfolio && (
                <div className={styles.planCard}>
                  <h3 className={styles.planCardTitle}>Direction Portfolio</h3>
                  <div className={styles.metaGrid}>
                    <div>
                      <span className={styles.metaKey}>Structural diversity</span>
                      <span className={styles.metaVal}>{result.directionDiversity?.diversityScore ?? 0}/100</span>
                    </div>
                    <div>
                      <span className={styles.metaKey}>Recent-result novelty</span>
                      <span className={styles.metaVal}>
                        {result.directionDiversity?.historicalNoveltyScore == null
                          ? "New memory"
                          : `${result.directionDiversity.historicalNoveltyScore}/100`}
                      </span>
                    </div>
                    {result.plan.directionPortfolio.candidates.map((candidate) => (
                      <div key={candidate.id} style={{ gridColumn: "1/-1" }}>
                        <span className={styles.metaKey}>
                          {candidate.id === result.plan.directionPortfolio?.selectedDirectionId ? "Selected direction" : "Alternative direction"}
                        </span>
                        <span className={styles.metaVal}>{candidate.concept} / fit {candidate.briefFit}/100</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Module I: Archetype Card */}
              {result.archetype && (
                <div className={styles.planCard}>
                  <h3 className={styles.planCardTitle}>Brand Archetype — Module I</h3>
                  <div className={styles.metaGrid}>
                    <div>
                      <span className={styles.metaKey}>Primary</span>
                      <span className={styles.metaVal} style={{ color: "var(--signal)" }}>
                        {result.archetype.name} ({result.archetype.id})
                      </span>
                    </div>
                    {result.archetype.secondaryId && (
                      <div>
                        <span className={styles.metaKey}>Secondary</span>
                        <span className={styles.metaVal}>{result.archetype.secondaryId}</span>
                      </div>
                    )}
                    <div>
                      <span className={styles.metaKey}>Confidence</span>
                      <span className={styles.metaVal}>{Math.round((result.archetype.confidence ?? 0) * 100)}%</span>
                    </div>
                    <div>
                      <span className={styles.metaKey}>Emotional Job (JTBD)</span>
                      <span className={styles.metaVal}>{result.archetype.emotionalJob}</span>
                    </div>
                    <div style={{ gridColumn: "1/-1" }}>
                      <span className={styles.metaKey}>Reasoning</span>
                      <span className={styles.metaVal}>{result.archetype.reasoning}</span>
                    </div>
                    <div style={{ gridColumn: "1/-1" }}>
                      <span className={styles.metaKey} style={{ color: "#FF5050" }}>Archetype Conflict (avoid)</span>
                      <span className={styles.metaVal}>{result.archetype.archetypeConflict}</span>
                    </div>
                  </div>
                </div>
              )}

              <div className={styles.planCard}>
                <h3 className={styles.planCardTitle}>Color Palette</h3>
                <div className={styles.palette}>
                  {result.plan.colorPalette.map((c) => (
                    <div key={c.name} className={styles.swatch}>
                      <div className={styles.swatchColor} style={{ background: c.hex }} title={c.hex} />
                      <code className={styles.swatchHex}>{c.hex}</code>
                      <span className={styles.swatchName}>{c.name}</span>
                      <span className={styles.swatchRole}>{c.role}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className={styles.planCard}>
                <h3 className={styles.planCardTitle}>Type Pairing</h3>
                <div className={styles.typeInfo}>
                  <div><span className={styles.metaKey}>Display</span><span className={styles.metaVal}>{result.plan.typePairing.display}</span></div>
                  <div><span className={styles.metaKey}>Body</span><span className={styles.metaVal}>{result.plan.typePairing.body}</span></div>
                  <div><span className={styles.metaKey}>Rationale</span><span className={styles.metaVal}>{result.plan.typePairing.rationale}</span></div>
                </div>
              </div>

              <div className={`${styles.planCard} ${styles.signatureCard}`}>
                <div className={styles.signatureBadge}>signature element</div>
                <h3 className={styles.planCardTitle}>{result.plan.signatureElement.name}</h3>
                <p className={styles.signatureDesc}>{result.plan.signatureElement.description}</p>
                <p className={styles.signatureJustification}>
                  <span className={styles.metaKey}>Why this works for this brief: </span>
                  {result.plan.signatureElement.justification}
                </p>
              </div>

              <div className={styles.planCard}>
                <h3 className={styles.planCardTitle}>Layout Concept</h3>
                <pre className={styles.layoutPre}>{result.plan.layoutConcept}</pre>
              </div>

              {result.plan.referencesSampled.length > 0 && (
                <div className={styles.planCard}>
                  <h3 className={styles.planCardTitle}>References sampled</h3>
                  <div className={styles.refs}>
                    {result.plan.referencesSampled.map((r) => (
                      <span key={r} className={styles.ref}>{r}</span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Code View */}
          {activeView === "code" && (
            <div className={styles.codeView} role="tabpanel">
              <div className={styles.codeHeader}>
                <code className={styles.componentName}>{result.code.componentName}</code>
                <span className={styles.frameworkBadge}>{result.code.framework}</span>
                {patchedCode && (
                  <span style={{ fontSize: "0.7rem", color: "var(--signal)", marginRight: "auto", marginLeft: 8 }}>✎ Edited</span>
                )}
                <button
                  className={styles.copyBtn}
                  onClick={() => navigator.clipboard.writeText(patchedCode ?? result.code.code)}
                  aria-label="Copy code to clipboard"
                >
                  Copy
                </button>
                {patchedCode && (
                  <button
                    className={styles.copyBtn}
                    onClick={() => setPatchedCode(null)}
                    title="Revert to original generated code"
                    style={{ marginLeft: 4, opacity: 0.6 }}
                  >
                    ↩ Revert
                  </button>
                )}
              </div>
              <pre className={styles.codePre}>
                <code>{patchedCode ?? result.code.code}</code>
              </pre>
              {result.code.setupNotes && (
                <p className={styles.setupNotes}>{result.code.setupNotes}</p>
              )}

              {/* Patch / Refine Panel */}
              <PatchPanel
                currentCode={patchedCode ?? result.code.code}
                framework={result.code.framework}
                brief={brief}
                designPlan={JSON.stringify({
                  colors:    (result.plan.colorPalette ?? []).map((c) => `${c.name}: ${c.hex} (${c.role})`),
                  fonts:     result.plan.typePairing,
                  signature: result.plan.signatureElement?.name,
                  layout:    result.plan.layoutConcept?.slice(0, 200),
                })}
                provider={provider}
                model={model}
                apiKey={apiKey}
                onCodePatched={setPatchedCode}
              />

              {/* Export Panel */}
              <div className={styles.exportPanel}>
                <div className={styles.exportTitle}>Export Design Tokens</div>
                <div className={styles.exportBtns}>
                  <button
                    className={styles.exportBtn}
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any
                    onClick={() => downloadCSS(result.plan as any, result.briefAnalysis.subject.slice(0, 20).toLowerCase().replace(/\s+/g, "-"))}
                    title="Download CSS custom properties file"
                  >
                    ⇩ CSS Variables
                  </button>
                  <button
                    className={styles.exportBtn}
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any
                    onClick={() => downloadFigmaTokens(result.plan as any, result.briefAnalysis.subject.slice(0, 20).toLowerCase().replace(/\s+/g, "-"))}
                    title="Download Style Dictionary JSON for Figma"
                  >
                    ⇩ Figma Tokens
                  </button>
                  <button
                    className={styles.exportBtn}
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any
                    onClick={() => downloadREADME(result.plan as any, brief, result.briefAnalysis.subject.slice(0, 20).toLowerCase().replace(/\s+/g, "-"))}
                    title="Download setup guide with font imports and editing instructions"
                  >
                    ⇩ README.md
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Critique Report */}
          {activeView === "report" && (
            <div className={styles.reportView} role="tabpanel">
              <div className={styles.reportSummary}>
                <p className={styles.verdict}>{result.critique.verdict}</p>
              </div>

              {result.execution && (
                <section className={styles.evidenceCard} aria-label="Generation evidence">
                  <div className={styles.evidenceHead}>
                    <div><span>EXECUTION RECEIPT</span><strong>{result.execution.effectiveMode.replace("-", " ")}</strong></div>
                    <b>{result.execution.scoreConfidence} evidence</b>
                  </div>
                  <dl className={styles.evidenceGrid}>
                    <div><dt>Requested</dt><dd>{result.execution.requestedMode}</dd></div>
                    <div><dt>Critique</dt><dd>{result.execution.critiqueSource.replace("-", " ")}</dd></div>
                    <div><dt>Provider</dt><dd>{result.execution.provider}</dd></div>
                    <div><dt>Resolved model</dt><dd>{result.execution.resolvedModel}</dd></div>
                    {result.execution.providerExecution && <>
                      <div><dt>Logical calls (this request)</dt><dd>{result.execution.providerExecution.logicalCalls}</dd></div>
                      <div><dt>Observed HTTP attempts</dt><dd>{result.execution.providerExecution.httpAttempts}</dd></div>
                    </>}
                  </dl>
                  {result.execution.providerExecution && (
                    <details>
                      <summary>Provider call evidence</summary>
                      <p>SDK retries are disabled. A resumed request excludes earlier calls; gateway-internal attempts and billable cost are not observable here.</p>
                      <ul className={styles.evidenceWarnings}>
                        {result.execution.providerExecution.calls.map((call) => (
                          <li key={call.callId}>
                            {call.operation} · {call.reportedModel ?? call.configuredModel} · {call.outcome} · {call.attempts.length} HTTP · {call.durationMs}ms · input {call.usage.inputTokens ?? "unknown"} / output {call.usage.outputTokens ?? "unknown"} tokens
                          </li>
                        ))}
                        {result.execution.providerExecution.truncated && <li>Call detail limit reached; totals include omitted calls.</li>}
                      </ul>
                    </details>
                  )}
                  {result.execution.degradations.length > 0 && (
                    <ul className={styles.evidenceWarnings}>
                      {result.execution.degradations.map((item, index) => (
                        <li key={`${item.stageId}-${index}`}>Stage {item.stageId}: {item.message} ({item.reason})</li>
                      ))}
                    </ul>
                  )}
                </section>
              )}

              {result.project.readiness.axes && (
                <section className={styles.evidenceCard} aria-label="Project readiness evidence">
                  <div className={styles.evidenceHead}>
                    <div><span>PROJECT READINESS</span><strong>{result.project.readiness.status.replace("-", " ")}</strong></div>
                    <b>{result.project.readiness.score}/100 launch</b>
                  </div>
                  <dl className={styles.evidenceGrid}>
                    {Object.entries(result.project.readiness.axes).map(([name, value]) => (
                      <div key={name}><dt>{name}</dt><dd>{value.score}/100 · {value.status.replace("-", " ")}</dd></div>
                    ))}
                  </dl>
                </section>
              )}

              {result.evaluationCoherence && (
                <section className={styles.evidenceCard} aria-label="Evaluation coherence report">
                  <div className={styles.evidenceHead}>
                    <div><span>EVALUATION COHERENCE</span><strong>{result.evaluationCoherence.status}</strong></div>
                    <b>Creative claim: {result.evaluationCoherence.creativeClaim}</b>
                  </div>
                  <dl className={styles.evidenceGrid}>
                    <div><dt>Release decision</dt><dd>{result.evaluationCoherence.releaseDecision.replace("-", " ")}</dd></div>
                    <div><dt>Release gates</dt><dd>{result.evaluationCoherence.signals.filter((signal) => signal.authority === "release-gate").map((signal) => signal.status).join(" / ")}</dd></div>
                    <div><dt>Render evidence</dt><dd>{result.evaluationCoherence.signals.find((signal) => signal.id === "render-evidence")?.status ?? "unavailable"}</dd></div>
                  </dl>
                  <p>There is deliberately no composite score: release gates can veto plan diagnostics, and browser evidence belongs to a later measured stage.</p>
                  {result.evaluationCoherence.findings.length > 0 && (
                    <ul className={styles.evidenceWarnings}>
                      {result.evaluationCoherence.findings.map((finding) => (
                        <li key={finding.id}>[{finding.severity}] {finding.message}</li>
                      ))}
                    </ul>
                  )}
                </section>
              )}

              {result.distinctivenessReport.clichesDetected.length > 0 && (
                <div className={styles.reportSection}>
                  <h3 className={styles.reportSectionTitle}>
                    <span style={{ color: "#FF5050" }}>✕</span> Patterns flagged
                  </h3>
                  <ul className={styles.reportList}>
                    {result.distinctivenessReport.clichesDetected.map((c) => (
                      <li key={c} className={styles.reportItem}>{c}</li>
                    ))}
                  </ul>
                </div>
              )}

              {result.distinctivenessReport.clichesAvoided.length > 0 && (
                <div className={styles.reportSection}>
                  <h3 className={styles.reportSectionTitle}>
                    <span className="signal-text">✓</span> Specific strengths
                  </h3>
                  <ul className={styles.reportList}>
                    {result.distinctivenessReport.clichesAvoided.map((c) => (
                      <li key={c} className={styles.reportItem}>{c}</li>
                    ))}
                  </ul>
                </div>
              )}

              {result.critique.flaggedElements.length > 0 && (
                <div className={styles.reportSection}>
                  <h3 className={styles.reportSectionTitle}>Critique flags</h3>
                  {result.critique.flaggedElements.map((f, i) => (
                    <div key={i} className={`${styles.critiqueFlag} ${styles[`flag-${f.severity}`]}`}>
                      <div className={styles.flagHeader}>
                        <span className={styles.flagSeverity}>{f.severity}</span>
                        <span className={styles.flagElement}>{f.element}</span>
                      </div>
                      <p className={styles.flagReason}>{f.reason}</p>
                    </div>
                  ))}
                </div>
              )}

              {result.assetBundle?.mediaRequirement && (
                <div className={styles.mediaGate} data-level={result.assetBundle.mediaRequirement.level}>
                  <div className={styles.mediaGateHead}>
                    <div>
                      <span>MEDIA GATE</span>
                      <strong>{result.assetBundle.mediaRequirement.level}</strong>
                    </div>
                    <b>
                      {result.assetUsage
                        ? `${result.assetUsage.available} found · ${result.assetUsage.used} used · ${result.assetUsage.required} required`
                        : `${result.assetBundle.photos.length} found · ${result.assetBundle.mediaRequirement.minimumAssets} required`}
                    </b>
                  </div>
                  <p>{result.assetBundle.mediaRequirement.reason}</p>
                  {result.assetBundle.readinessWarnings.length > 0 ? (
                    <ul>
                      {result.assetBundle.readinessWarnings.map((warning) => <li key={warning}>{warning}</li>)}
                    </ul>
                  ) : (
                    <small>{result.assetUsage?.used
                      ? `${result.assetUsage.used} asset(s) are present in the delivered code.`
                      : "Available assets were not automatically treated as selected or used."}</small>
                  )}
                  {result.assetUsage && result.assetUsage.warnings.length > 0 && (
                    <ul>{result.assetUsage.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
                  )}
                </div>
              )}

              {result.visualIntentSource && (
                <div className={styles.mediaGate} data-level={result.visualIntentSource.status === "pass" ? "optional" : "required"}>
                  <div className={styles.mediaGateHead}>
                    <div><span>FUNCTIONAL VISUAL FULFILLMENT / SOURCE</span><strong>{result.visualIntentSource.status}</strong></div>
                    <b>{result.visualIntentSource.score}/100 · {result.visualIntentSource.markedScenes}/{result.visualIntentSource.expectedScenes} scenes{result.visualIntentSource.expectedCompositions == null ? "" : ` · ${result.visualIntentSource.markedCompositions ?? 0}/${result.visualIntentSource.expectedCompositions} genomes`}</b>
                  </div>
                  <p>The score is a harmonic coverage measure: a polished hero cannot compensate for missing scene, composition genome, layer, purpose, or required-asset evidence. The live Render Gate measures the functional contract against the DOM at 360/768/1440.</p>
                  <small>{result.visualIntentSource.markedLayers.join(" · ") || "No functional layer markers delivered"}</small>
                  {result.visualIntentSource.warnings.length > 0 && (
                    <ul>{result.visualIntentSource.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
                  )}
                </div>
              )}

              {result.diversityResult && (
                <div className={styles.mediaGate} data-level={result.diversityResult.passed ? "optional" : "required"}>
                  <div className={styles.mediaGateHead}>
                    <div><span>TEMPLATE DIVERSITY GATE</span><strong>{result.diversityResult.passed ? "pass" : "review"}</strong></div>
                    <b>{result.diversityResult.passed ? "No configured house fingerprint detected" : `Score capped at ${result.diversityResult.scoreCap}`}</b>
                  </div>
                  {result.diversityResult.fingerprints.length > 0 ? (
                    <ul>{result.diversityResult.fingerprints.map((fingerprint) => <li key={fingerprint}>{fingerprint}</li>)}</ul>
                  ) : <small>The deterministic fingerprints did not match. This is structural evidence, not proof of visual uniqueness.</small>}
                  {result.diversityResult.recommendation && <p>{result.diversityResult.recommendation}</p>}
                </div>
              )}

              {result.distinctivenessReport.recommendations.length > 0 && (
                <div className={styles.reportSection}>
                  <h3 className={styles.reportSectionTitle}>Recommendations</h3>
                  <ul className={styles.reportList}>
                    {result.distinctivenessReport.recommendations.map((r, i) => (
                      <li key={i} className={styles.reportItem}>{r}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Module J — descriptive plan-level lenses */}
              {result.distinctivenessReport.normanLevels && (
                <div className={styles.reportSection}>
                  <h3 className={styles.reportSectionTitle}>Don Norman 3-Level Reading — Plan Diagnostic</h3>
                  {result.distinctivenessReport.normanSummary && (
                    <p style={{ fontSize: "12px", color: "var(--text-muted)", marginBottom: "12px", lineHeight: 1.6 }}>
                      {result.distinctivenessReport.normanSummary}
                    </p>
                  )}
                  {([
                    { key: "visceral",   label: "Visceral",   desc: "First impression — visual boldness", color: "var(--brand)" },
                    { key: "behavioral", label: "Behavioral", desc: "Plan-level usability hypothesis; source and render gates remain authoritative", color: "var(--status-success)" },
                    { key: "reflective", label: "Reflective", desc: "Shareability — would someone be proud to show this?", color: "var(--status-info)" },
                  ] as const).map(({ key, label, desc, color }) => {
                    const level = result.distinctivenessReport.normanLevels![key];
                    return (
                      <div key={key} style={{ marginBottom: "16px" }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "4px" }}>
                          <span style={{ fontSize: "11px", fontWeight: 600, color, letterSpacing: "0.08em", textTransform: "uppercase" }}>
                            {label} — Grade {level.grade}
                          </span>
                          <span style={{ fontSize: "13px", fontWeight: 700, color }}>{level.score}/100</span>
                        </div>
                        <div style={{ height: "4px", background: "rgba(255,255,255,0.06)", borderRadius: "2px", overflow: "hidden", marginBottom: "4px" }}>
                          <div style={{ height: "100%", width: `${level.score}%`, background: color, borderRadius: "2px", transition: "width 0.6s ease" }} />
                        </div>
                        <div style={{ fontSize: "10px", color: "var(--text-dim)", marginBottom: "4px" }}>{desc}</div>
                        {level.improvements.length > 0 && (
                          <ul style={{ margin: 0, paddingLeft: "14px" }}>
                            {level.improvements.slice(0, 2).map((imp, i) => (
                              <li key={i} style={{ fontSize: "11px", color: "rgba(255,255,255,0.45)", lineHeight: 1.6 }}>{imp}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                    );
                  })}
                  {result.distinctivenessReport.archetypeCoherence !== undefined && (
                    <div style={{ borderTop: "0.5px solid rgba(255,255,255,0.06)", paddingTop: "10px", marginTop: "4px", fontSize: "11px", color: "var(--text-dim)" }}>
                      Archetype coherence ({result.distinctivenessReport.archetypeId}): <strong style={{ color: "var(--signal)" }}>{result.distinctivenessReport.archetypeCoherence}%</strong>
                    </div>
                  )}
                </div>
              )}

              {/* Module N -- plan restraint heuristic */}
              {result.restraintResult && (
                <div className={styles.reportSection}>
                  <h3 className={styles.reportSectionTitle}>
                    Plan Restraint Heuristic &mdash; Diagnostic Only
                    <span style={{
                      fontSize: "10px", letterSpacing: "0.1em", marginLeft: 8,
                      color: result.restraintResult.verdict === "disciplined" ? "#34D399"
                        : result.restraintResult.verdict === "restrained-further" ? "#FBBF24"
                        : "#FF5050"
                    }}>
                      {result.restraintResult.verdict.toUpperCase().replace(/-/g, " ")}
                    </span>
                  </h3>

                  <p style={{ fontSize: "10px", color: "var(--text-dim)", lineHeight: 1.6, marginBottom: 10 }}>
                    This tests whether the proposed signature earns its prominence. It is not a creativity or launch-readiness score.
                  </p>

                  {/* Score bar */}
                  <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
                    <div style={{ flex: 1, height: "3px", background: "rgba(255,255,255,0.06)", borderRadius: 2, overflow: "hidden" }}>
                      <div style={{
                        height: "100%",
                        width: `${result.restraintResult.restraintScore}%`,
                        background: result.restraintResult.verdict === "disciplined" ? "#34D399"
                          : result.restraintResult.verdict === "restrained-further" ? "#FBBF24" : "#FF5050",
                        transition: "width 0.7s ease"
                      }} />
                    </div>
                    <span style={{ fontSize: "11px", color: "rgba(255,255,255,0.5)", width: 36, textAlign: "right" }}>
                      {result.restraintResult.restraintScore}/100
                    </span>
                  </div>

                  <p style={{ fontSize: "11px", color: "rgba(255,255,255,0.45)", lineHeight: 1.7, marginBottom: 8 }}>
                    <strong style={{ color: "rgba(255,255,255,0.6)", fontWeight: 600 }}>
                      Boldest element:
                    </strong>{" "}{result.restraintResult.boldestElement}
                  </p>
                  <p style={{ fontSize: "11px", color: "rgba(255,255,255,0.4)", lineHeight: 1.7, marginBottom: 8 }}>
                    {result.restraintResult.reasoning}
                  </p>
                  {result.restraintResult.suggestion && (
                    <div style={{
                      fontSize: "11px", lineHeight: 1.7,
                      borderLeft: "2px solid rgba(251,191,36,0.4)",
                      paddingLeft: 10, color: "rgba(251,191,36,0.7)"
                    }}>
                      <strong style={{ color: "rgba(251,191,36,0.9)" }}>Suggestion:</strong>{" "}
                      {result.restraintResult.suggestion}
                    </div>
                  )}
                </div>
              )}

              {/* Engineering Score -- Dual Scoring axis 2 */}
              {result.engineeringResult && (
                <div className={styles.reportSection}>
                  <h3 className={styles.reportSectionTitle}>
                    Engineering Score &mdash; Dual Scoring
                    <span style={{
                      fontSize: "10px", letterSpacing: "0.1em", marginLeft: 8,
                      color: result.engineeringResult.passed ? "#34D399" : "#FF5050"
                    }}>
                      Grade {result.engineeringResult.grade}
                      {result.engineeringResult.passed ? " \u2713 PASS" : " \u2715 FAIL"}
                    </span>
                  </h3>

                  {/* Composite bar */}
                  <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14 }}>
                    <div style={{ flex: 1, height: "3px", background: "rgba(255,255,255,0.06)", borderRadius: 2, overflow: "hidden" }}>
                      <div style={{
                        height: "100%",
                        width: `${result.engineeringResult.compositeScore}%`,
                        background: result.engineeringResult.compositeScore >= 75 ? "#34D399"
                          : result.engineeringResult.compositeScore >= 55 ? "#FBBF24" : "#FF5050",
                        transition: "width 0.7s ease"
                      }} />
                    </div>
                    <span style={{ fontSize: "11px", color: "rgba(255,255,255,0.5)", width: 36, textAlign: "right" }}>
                      {result.engineeringResult.compositeScore}/100
                    </span>
                  </div>

                  {/* Dimension bars */}
                  {result.engineeringResult.dimensions.map((dim) => (
                    <div key={dim.id} style={{ marginBottom: 10 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 3 }}>
                        <span style={{ fontSize: "10px", letterSpacing: "0.07em", textTransform: "uppercase", color: dim.passed ? "rgba(255,255,255,0.5)" : "#FF5050" }}>
                          {dim.name}
                        </span>
                        <span style={{ fontSize: "10px", color: dim.passed ? "rgba(255,255,255,0.4)" : "#FF5050", fontWeight: 600 }}>
                          {dim.score}
                        </span>
                      </div>
                      <div style={{ height: "2px", background: "rgba(255,255,255,0.05)", borderRadius: 1, overflow: "hidden", marginBottom: 3 }}>
                        <div style={{
                          height: "100%", width: `${dim.score}%`,
                          background: dim.passed ? "rgba(255,255,255,0.2)" : "rgba(255,80,80,0.5)",
                          transition: "width 0.6s ease"
                        }} />
                      </div>
                      {dim.flags.length > 0 && (
                        <p style={{ fontSize: "10px", color: "rgba(255,80,80,0.6)", margin: 0 }}>
                          &#9651; {dim.flags[0]}
                        </p>
                      )}
                    </div>
                  ))}

                  {result.engineeringResult.recommendations.length > 0 && (
                    <div style={{ marginTop: 10, borderTop: "0.5px solid rgba(255,255,255,0.06)", paddingTop: 10 }}>
                      <div style={{ fontSize: "10px", letterSpacing: "0.1em", color: "rgba(255,255,255,0.25)", marginBottom: 6, textTransform: "uppercase" }}>
                        Top fixes
                      </div>
                      {result.engineeringResult.recommendations.map((rec, i) => (
                        <p key={i} style={{ fontSize: "11px", color: "rgba(255,255,255,0.4)", lineHeight: 1.7, margin: "0 0 4px" }}>
                          {i + 1}. {rec}
                        </p>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Competitive Field -- Module L */}
              {(() => {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                const cf = (result as any).competitiveField;
                if (!cf?.matched) return null;
                return (
                  <div className={styles.reportSection}>
                    <h3 className={styles.reportSectionTitle}>
                      Competitive Field &mdash; Module L
                      <span style={{ fontSize: "10px", letterSpacing: "0.1em", marginLeft: 8, color: cf.temperature === "hot" ? "#FF5050" : cf.temperature === "warm" ? "#FBBF24" : "#34D399" }}>
                        {cf.temperature?.toUpperCase()} MARKET
                      </span>
                    </h3>
                    <p style={{ fontSize: "11px", color: "rgba(255,255,255,0.4)", marginBottom: "10px", lineHeight: 1.7 }}>{cf.opportunity}</p>
                    <div className={styles.detailLabel} style={{ marginBottom: 6 }}>Patterns avoided in this design ({cf.industry})</div>
                    {(cf.patterns as string[])?.map((p, i) => (
                      <div key={i} className={styles.avoidChip}><span style={{ color: "#FF5050", marginRight: 6 }}>&#10005;</span>{p}</div>
                    ))}
                  </div>
                );
              })()}

              <details className={styles.transcriptDetails}>
                <summary className={styles.transcriptSummary}>
                  Full critique transcript
                </summary>
                <pre className={styles.transcript}>{result.critique.transcript}</pre>
              </details>
            </div>
          )}
        </div>
      )}
    </div>
  </>
  );
}
