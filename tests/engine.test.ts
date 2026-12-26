import test from "node:test";
import assert from "node:assert/strict";
import { RENDER_RECEIPT_PROBE_VERSION } from "../lib/domain/render-receipt";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { NextRequest } from "next/server";
import { getAllCliches, runBlocklistFilter } from "../lib/engine/blocklist-filter";
import { fixPaletteContrast } from "../lib/engine/contrast-fixer";
import { exportCSSVars } from "../lib/export";
import { extractJSON } from "../lib/engine/llm-utils";
import { inspectSupportingSource, runCodeQualityLoop } from "../lib/engine/code-quality-loop";
import { generatedSourceText } from "../lib/engine/code-generator";
import { DEFAULT_MODEL, PROVIDER_MODELS, isReasoningModel } from "../lib/llm-adapter/types";
import { FinishReason } from "@google/generative-ai";
import { buildAnthropicRequest, completedAnthropicResponseText } from "../lib/adapters/llm/anthropic";
import { buildGeminiGenerationConfig, completedGeminiResponseText } from "../lib/adapters/llm/gemini";
import { fetchPublicDesignSource, normalizeFetchedDesignSource } from "../lib/security/safe-url";
import type { LLMAdapter } from "../lib/llm-adapter/types";
import { buildGeneratedProject, buildRecoveryProject, inspectProductionRisks, splitHtmlEntry } from "../lib/project/project-builder";
import { analyzeBriefLocally, type BriefAnalysis } from "../lib/engine/brief-analyzer";
import { generateDesignPlan, type DesignPlan } from "../lib/engine/plan-generator";
import { validateGeneratedProject } from "../lib/project/project-validator";
import { mergeEditorFiles } from "../lib/project/editor-project";
import { runOptionalProviderStep } from "../lib/engine/provider-resilience";
import { readWithInactivityTimeout, StreamInactivityError } from "../lib/client/generation-stream";
import { runSelfCritique } from "../lib/engine/critique-loop";
import type { CritiqueResult } from "../lib/engine/critique-loop";
import { generateDistinctivenessReport } from "../lib/engine/scorer";
import { scoreEngineering } from "../lib/engine/engineering-score";
import { critiquePlanLocally, generateDesignPlanLocally, resolveArchetypeLocally } from "../lib/engine/fast-path";
import { buildOpenRouterModelChain, openRouterDeadline } from "../lib/llm-adapter/openrouter";
import { createAdapter } from "../lib/llm-adapter";
import { runRestraintCheck } from "../lib/engine/restraint-check";
import { analyzeCompetitiveField } from "../lib/engine/competitive-field";
import { findUnsupportedQuantifiedClaims } from "../lib/engine/content-safety";
import { liveSandboxTemplate, supportsLiveSandbox } from "../lib/project/live-sandbox";
import {
  createRenderEvidenceMatrix,
  createRenderProbeSource,
  instrumentSandboxFiles,
  isRenderGateReport,
  recordRenderEvidence,
  visualFingerprintDistance,
  type RenderGateReport,
} from "../lib/project/render-gate";
import { buildHtmlPreviewDocument } from "../lib/project/html-preview";
import { buildFeedbackUrl, buildResultCardFilename, buildResultShareText, normalizeResultShareInput } from "../lib/share/result-share";
import {
  runGenerationUseCase,
  type PipelineEvent,
  type PipelineInput,
} from "../lib/application/run-generation-use-case";
import { createGenerationDependencies } from "../lib/adapters/composition-root";
import { CallbackProgressPublisher } from "../lib/adapters/progress/callback-progress-publisher";
import { assessMediaRequirement, buildMediaReadinessWarnings } from "../lib/engine/media-requirement";
import { sourceAssets } from "../lib/engine/asset-sourcer";
import { inspectDesignDiversity } from "../lib/engine/design-diversity";
import { attachOwnedAssets, replaceOwnedAssetReferences, stripBinaryAssetContent, type LocalOwnedAsset } from "../lib/project/brand-kit";
import { PUBLIC_DEMOS } from "../lib/demo/public-demo-gallery";
import {
  checkpointMatchesInput,
  createPipelineCheckpoint,
  isPipelineCheckpoint,
  type PipelineCheckpoint,
} from "../lib/engine/pipeline-checkpoint";
import { CircuitBreaker, CircuitOpenError } from "../lib/application/circuit-breaker";
import { createGenerationStrategy } from "../lib/application/generation-strategy";
import { executePipelineStages } from "../lib/application/pipeline-stage";
import type { BlocklistRepositoryPort } from "../lib/ports/repositories";
import { InMemoryRateLimitStore } from "../lib/adapters/rate-limit/in-memory-rate-limit-store";
import { UpstashRateLimitStore } from "../lib/adapters/rate-limit/upstash-rate-limit-store";
import { readHealthUseCase } from "../lib/application/read-health-use-case";
import { StructuredLogProgressPublisher } from "../lib/adapters/observability/structured-log-progress-publisher";
import { checkRateLimit } from "../lib/middleware/rate-limit";
import { createEditorProjectRecord } from "../lib/client/editor-workspace";
import { DEFAULT_GENERATION_MODE } from "../lib/domain/generation-mode";
import { GenerationRequestSchema } from "../lib/api/generation-request";
import JSZip from "jszip";
import { createProjectArchive, referencedLocalAssetPaths } from "../lib/client/project-archive";
import { runProjectPatchUseCase } from "../lib/application/run-project-patch-use-case";
import { applyProjectPatchProposal, projectPatchContext } from "../lib/project/ai-patch";
import { buildVerveProjectSpec, formatVerveProjectSpecForGeneration } from "../lib/engine/project-spec-builder";
import { validateVerveProjectSpec } from "../lib/domain/project-spec";
import { buildBriefEvidenceContract, validateBriefEvidenceContract } from "../lib/engine/brief-evidence";
import { inspectBriefEvidenceRealization } from "../lib/engine/brief-evidence-realization";
import {
  applyTypographyContract,
  buildTypographyContract,
} from "../lib/engine/typography-contract";
import { deliverTypographyContract } from "../lib/engine/typography-delivery";
import {
  assessDirectionPortfolio,
  createFallbackDirectionPortfolio,
  enforceRecommendedDirection,
  fingerprintDirection,
} from "../lib/engine/direction-portfolio";
import { recentDesignFingerprints, rememberDesignDirection } from "../lib/domain/design-memory";
import { runGenerationFoundationStages } from "../lib/application/generation-foundation-stages";
import {
  buildOpenAIChatResponseFormat,
  buildOpenAIResponseParams,
  completedOpenAIResponseText,
} from "../lib/adapters/llm/openai";
import { ProviderResponseError } from "../lib/errors/provider-response-error";
import { classifyError } from "../lib/middleware/error-handler";
import { inferDesignStructure } from "../lib/engine/structural-fingerprint";
import type { DirectionPortfolio } from "../lib/domain/design-direction";
import { StaticReferenceLibraryRepository } from "../lib/adapters/storage/static-content-repositories";
import { classifyReferenceDomain, selectReferencePatterns } from "../lib/engine/reference-retrieval";
import { createDirectionCheckpoint, directionCheckpointMatches, generateDirectionBoard, selectDirectionCells } from "../lib/engine/direction-board";
import { calculateFirstViewportEffectiveness, firstViewportNeedsReview } from "../lib/domain/first-viewport";
import { harmonicCoverage, inspectVisualIntentSource } from "../lib/engine/visual-intent";
import { buildCompositionGenome, compositionGenomeDistance, inspectCompositionGenomeSource } from "../lib/engine/composition-genome";
import type { StoryScene } from "../lib/domain/project-spec";
import { inspectAssetUsage, type AssetUsageEvidence } from "../lib/engine/asset-usage";
import { deliverGeneratedAssets, type AssetDeliveryReceipt } from "../lib/engine/asset-delivery";
import { MAX_DELIVERED_ASSET_BYTES, PexelsAssetDeliveryAdapter } from "../lib/adapters/assets/pexels-asset-delivery";
import { buildQualityReport } from "../lib/engine/quality-report";
import { applyRenderedEvaluationEvidence, buildEvaluationCoherence } from "../lib/engine/evaluation-coherence";
import type { GeneratedProject } from "../lib/project/types";

async function runPipeline(
  input: PipelineInput & {
    apiKey: string;
    pexelsKey?: string;
    onEvent?: (event: PipelineEvent) => void;
  }
) {
  const { apiKey, pexelsKey, onEvent, ...pipelineInput } = input;
  const provider = pipelineInput.provider ?? "anthropic";
  const progress = onEvent
    ? new CallbackProgressPublisher((event) => onEvent(event as PipelineEvent))
    : undefined;
  return runGenerationUseCase(
    { ...pipelineInput, provider },
    createGenerationDependencies({
      provider,
      apiKey,
      model: pipelineInput.model,
      pexelsKey,
      signal: pipelineInput.signal,
      progress,
    })
  );
}

function sourceFiles(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const path = join(root, entry.name);
    return entry.isDirectory() ? sourceFiles(path) : /\.(?:ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

test("the public blocklist has truthful family and signal counts", () => {
  const data = getAllCliches();
  assert.equal(data.cliches.length, 21);
  assert.equal(data.cliches.reduce((sum, entry) => sum + entry.example_values.length, 0), 67);
});

test("blocklist scans the delivered code content", () => {
  const result = runBlocklistFilter('<section style="background: linear-gradient(#6366F1, #8B5CF6)">');
  assert.ok(result.matches.length > 0);
});

test("JSON extraction skips an earlier malformed brace pair", () => {
  assert.deepEqual(extractJSON<{ ok: boolean }>('noise {not-json} then {"ok":true}'), { ok: true });
});

test("JSON extraction preserves authored code comments inside string values", () => {
  const content = "const endpoint = 'https://example.com'; // keep this\n/* keep CSS/JS comments too */";
  const fenced = `\`\`\`json\n${JSON.stringify({ content })}\n\`\`\``;
  assert.equal(extractJSON<{ content: string }>(fenced).content, content);
});

test("equal HEX values in different roles retain both contrast checks and independent tokens", () => {
  const result = fixPaletteContrast([
    { name: "Paper", hex: "#ffffff", role: "background" },
    { name: "Paper", hex: "#ffffff", role: "text" },
    { name: "Panel", hex: "#000000", role: "surface" },
  ]);
  assert.equal(result.report.checked.length, 2);
  assert.equal(result.fixedPalette[0].hex, "#ffffff");
  assert.notEqual(result.fixedPalette[1].hex, "#ffffff");
  assert.equal(result.report.allPass, true);
});

test("CSS aliases preserve architecture roles across palette ordering", () => {
  const plan = generateDesignPlanLocally(analyzeBriefLocally("Architecture portfolio in London"));
  for (const colorPalette of [plan.colorPalette, [...plan.colorPalette].reverse()]) {
    const css = exportCSSVars({ ...plan, colorPalette }, "test");
    assert.match(css, /--color-bg: #121313;/i);
    assert.match(css, /--color-text: #F2EFE8;/i);
    assert.match(css, /@supports[^]+--color-text: oklch\(/);
  }
});

test("editor preserves unresolved media requirements and literal replacement strings", () => {
  const project = PUBLIC_DEMOS[0].result.project!;
  const warnings = ["BLOCKING: Media Gate missing photography"];
  const result = applyProjectPatchProposal({ ...project, warnings }, {
    summary: "Change title", rationale: "Update copy",
    changes: [{ path: "index.html", operation: "replace_text", content: "", reason: "Update title",
      search: "</title>", replacement: "$& $$</title>" }],
  }).project;
  assert.ok(result.files.find(file => file.path === "index.html")?.content.includes("$& $$</title>"));
  assert.ok(result.warnings.includes(warnings[0]));
  assert.equal(result.readiness.status, "blocked");
});

test("palette correction applies one stable text token across dark surfaces", () => {
  const result = fixPaletteContrast([
    { name: "Void", hex: "#080808", role: "background" },
    { name: "Panel", hex: "#202020", role: "surface" },
    { name: "Copy", hex: "#555555", role: "text" },
  ]);
  const copy = result.fixedPalette.find((color) => color.name === "Copy");
  assert.notEqual(copy?.hex.toLowerCase(), "#555555");
  assert.equal(result.report.fixesApplied, 1);
  assert.equal(result.report.allPass, true);
  assert.ok(result.report.checked.every((check) => check.ratio >= 4.5 && check.passesAA));
});

test("VerveProjectSpec creates a bounded, executable experience contract before code generation", () => {
  const analysis = analyzeBriefLocally("A Cairo architecture practice needs consultation bookings for adaptive reuse projects.");
  const plan = generateDesignPlanLocally(analysis);
  const spec = buildVerveProjectSpec({
    analysis,
    plan,
    framework: "nextjs",
    assetBundle: {
      photos: [],
      icons: [],
      font: { family: "Arial", weights: [400, 700], cssImport: "none", isGoogleFont: false, source: "fallback" },
      extractedPalette: [],
      mediaRequirement: { level: "recommended", minimumAssets: 0, reason: "Optional evidence", suggestedSubjects: [] },
      assetSummary: "No approved media.",
      warnings: [],
      readinessWarnings: [],
    },
  });

  assert.equal(validateVerveProjectSpec(spec).valid, true);
  assert.deepEqual(spec.responsive.viewports.map((viewport) => viewport.width), [360, 768, 1440]);
  assert.equal(spec.experience.firstViewport.policy, "task-bearing-opening");
  assert.equal(spec.experience.firstViewport.presentation, "any-scale");
  assert.deepEqual(spec.experience.firstViewport.requiredSignals, ["primary-object", "decision-evidence", "primary-action"]);
  assert.ok(spec.experience.sections.length >= 3);
  assert.ok(spec.interactions.some((interaction) => interaction.requiresExternalAdapter));
  assert.ok((spec.narrative.compositionGenome?.distinctStructures ?? 0) >= 3);
  assert.ok((spec.narrative.compositionGenome?.minimumAdjacentDistance ?? 0) >= 0.3);
  assert.doesNotMatch(JSON.stringify(spec), /rawBrief|apiKey/);
  const falsifiedGenome = structuredClone(spec);
  falsifiedGenome.narrative.compositionGenome!.distinctStructures += 1;
  assert.equal(validateVerveProjectSpec(falsifiedGenome).valid, false);
  const falsifiedWeights = structuredClone(spec);
  const runtimeWeights = falsifiedWeights.narrative.compositionGenome!.axisWeights as unknown as Record<string, number>;
  runtimeWeights.notARealAxis = runtimeWeights.structure;
  delete runtimeWeights.structure;
  assert.equal(validateVerveProjectSpec(falsifiedWeights).valid, false);
});

test("Composition Genome deterministically maximizes local spatial distance without ignoring scene fit", () => {
  const scenes: StoryScene[] = [
    { id: "opening", routeId: "primary", narrativeRole: "hook", regionRole: "orientation", audienceQuestion: "What is this?", purpose: "Orient", focalObject: "Collection", evidence: [], informationShape: "orientation-signal", medium: "photography", nextSceneIds: ["browse"] },
    { id: "browse", routeId: "primary", narrativeRole: "discovery", regionRole: "collection", audienceQuestion: "What is available?", purpose: "Browse", focalObject: "Records", evidence: [], informationShape: "record-browser", medium: "photography", nextSceneIds: ["compare"] },
    { id: "compare", routeId: "primary", narrativeRole: "choice", regionRole: "comparison", audienceQuestion: "How do they differ?", purpose: "Compare", focalObject: "Matrix", evidence: [], informationShape: "comparison-matrix", medium: "data", nextSceneIds: ["proof"] },
    { id: "proof", routeId: "primary", narrativeRole: "proof", regionRole: "evidence", audienceQuestion: "What supports this?", purpose: "Prove", focalObject: "Ledger", evidence: [], informationShape: "evidence-ledger", medium: "diagram", nextSceneIds: ["finish"] },
    { id: "finish", routeId: "primary", narrativeRole: "payoff", regionRole: "action", audienceQuestion: "What next?", purpose: "Act", focalObject: "Outcome", evidence: [], informationShape: "action-outcome", medium: "interface", action: "Choose", visibleConsequence: "Selection appears", nextSceneIds: [] },
  ];
  const first = buildCompositionGenome({ scenes, model: "collection-browser", density: "dense", seed: "cairo-print" });
  const repeated = buildCompositionGenome({ scenes, model: "collection-browser", density: "dense", seed: "cairo-print" });
  const spatial = buildCompositionGenome({ scenes, model: "spatial-map", density: "dense", seed: "cairo-print" });

  assert.deepEqual(first, repeated);
  assert.ok(first.distinctStructures >= 4);
  assert.ok(first.minimumAdjacentDistance >= 0.3);
  assert.ok(first.meanPairDistance >= 0.35);
  assert.notDeepEqual(first.assignments.map((assignment) => assignment.genes.structure), spatial.assignments.map((assignment) => assignment.genes.structure));
  for (let index = 1; index < first.assignments.length; index++) {
    assert.equal(first.assignments[index].distanceFromPrevious, compositionGenomeDistance(first.assignments[index - 1].genes, first.assignments[index].genes));
  }
  const traced = first.assignments.map((assignment) => `<section data-verve-scene="${assignment.sceneId}" data-verve-composition="${assignment.genes.structure}" data-verve-flow="${assignment.genes.flow}" data-verve-depth="${assignment.genes.depth}"></section>`).join("\n");
  assert.equal(inspectCompositionGenomeSource(traced, first).passed, true);
  const partiallySwitched = traced.replace(`data-verve-depth="${first.assignments[1].genes.depth}"`, "data-verve-depth=\"flat-wrong\"");
  assert.equal(inspectCompositionGenomeSource(partiallySwitched, first).passed, false);
});

test("First Viewport Effectiveness rewards task utility without using hero scale", () => {
  const functionalOpening = {
    taskSignalCount: 2,
    taskCoverage: 1,
    informationSalience: 0.8,
    primaryActionVisible: true,
    actionClarity: 1,
    scrollCost: 0,
  };
  const emptyAtmosphere = {
    taskSignalCount: 0,
    taskCoverage: 0,
    informationSalience: 0.15,
    primaryActionVisible: false,
    actionClarity: 0,
    scrollCost: 1,
  };

  const functionalScore = calculateFirstViewportEffectiveness(functionalOpening);
  const atmosphericScore = calculateFirstViewportEffectiveness(emptyAtmosphere);
  assert.equal(functionalScore, 0.95);
  assert.equal(firstViewportNeedsReview({ ...functionalOpening, score: functionalScore }), false);
  assert.equal(firstViewportNeedsReview({ ...emptyAtmosphere, score: atmosphericScore }), true);
  assert.ok(functionalScore > atmosphericScore);
});

test("material-commerce brief receives a task-bearing opening without banning a cinematic hero", () => {
  const analysis = analyzeBriefLocally("A Cairo print studio has five notebook lines. Wholesale bookshops must compare paper weight, binding, batch size, and price before ordering. Avoid gift-shop language and beige craft styling.");
  const plan = generateDesignPlanLocally(analysis);
  const spec = buildVerveProjectSpec({
    analysis,
    plan,
    framework: "html",
    assetBundle: {
      photos: [], icons: [], extractedPalette: [], warnings: [], readinessWarnings: [],
      font: { family: "Arial", weights: [400, 700], cssImport: "none", isGoogleFont: false, source: "fallback" },
      mediaRequirement: { level: "recommended", minimumAssets: 0, reason: "Material evidence is useful when supplied.", suggestedSubjects: ["paper grain", "binding edge"] },
      assetSummary: "No approved media.",
    },
  });

  assert.match(spec.experience.firstViewport.primaryAction, /compare/i);
  assert.match(spec.experience.firstViewport.rationale, /scale is unrestricted/i);
  assert.equal(validateVerveProjectSpec(spec).valid, true);
});

test("Brief Evidence Ledger preserves product specifications, exclusions, and missing records without invention", () => {
  const brief = `A small independent print studio in Cairo that hand-binds notebooks and letterpress-prints stationery in batches of 50-100 units. The studio currently has 5 finished product lines in active production, each with a real specification: "Riso Notebook — A5, 80 pages, 3 available cover colors (terracotta, olive, charcoal), 120gsm recycled paper, EGP 450." Audience: independent bookshops in Cairo/Alexandria considering wholesale stocking, and individual buyers who care about paper weight, binding method, and batch size. Primary job: let a wholesale buyer compare the 5 product lines by real spec (paper weight, binding type, batch size, price). Explicitly avoid: kraft-paper and twine aesthetics, "made with love" or "handcrafted" language, Pinterest-style flat-lay photography, and beige/cream default palettes.`;
  const ledger = buildBriefEvidenceContract(brief);

  assert.equal(validateBriefEvidenceContract(ledger, brief).valid, true);
  assert.equal(ledger.density, "rich");
  assert.equal(ledger.collectionExpectation?.expectedCount, 5);
  assert.equal(ledger.collectionExpectation?.knownRecordCount, 1);
  assert.equal(ledger.records[0]?.label, "Riso Notebook");
  assert.deepEqual(ledger.records[0]?.attributes.map((attribute) => attribute.value), [
    "A5",
    "80 pages",
    "3 available cover colors (terracotta, olive, charcoal)",
    "120gsm recycled paper",
    "EGP 450.",
  ]);
  assert.deepEqual(ledger.comparisonDimensions.map((dimension) => dimension.label), ["Paper weight", "Binding type", "Batch size", "Price"]);
  assert.ok(ledger.prohibitedPatterns.some((pattern) => /made with love/i.test(pattern.text)));
  assert.ok(ledger.prohibitedPatterns.some((pattern) => /beige\/cream/i.test(pattern.text)));
  assert.deepEqual(ledger.gaps.map((gap) => [gap.kind, gap.expected, gap.known]), [
    ["missing-records", 5, 1],
    ["missing-comparison-values", 4, 2],
  ]);
  assert.doesNotMatch(JSON.stringify(ledger), /Notebook 2|Notebook 3|Notebook 4|Notebook 5/);

  const changedSource = brief.replace("EGP 450", "EGP 900");
  assert.equal(validateBriefEvidenceContract(ledger, changedSource).valid, false);
});

test("Brief Evidence Realization Gate distinguishes a specification experience from generic marketing copy", async () => {
  const brief = `A Cairo print studio has 5 product lines. "Riso Notebook — A5, 80 pages, 3 available cover colors (terracotta, olive, charcoal), 120gsm recycled paper, EGP 450." Wholesale buyers compare paper weight, binding type, batch size, and price. Explicitly avoid: "made with love" or "handcrafted" language, beige/cream default palettes.`;
  const ledger = buildBriefEvidenceContract(brief);
  const realized = inspectBriefEvidenceRealization(`
    <main><h1>Riso Notebook</h1>
      <dl><dt>Format</dt><dd>A5</dd><dt>Page count</dt><dd>80 pages</dd>
      <dt>Cover colors</dt><dd>3 available: terracotta, olive, charcoal</dd>
      <dt>Paper weight</dt><dd>120gsm recycled paper</dd><dt>Price</dt><dd>EGP 450</dd></dl>
      <table><thead><tr><th>Paper weight</th><th>Binding type</th><th>Batch size</th><th>Price</th></tr></thead></table>
      <p>Four remaining product-line specifications are pending and are not invented here.</p>
    </main>
  `, ledger);
  assert.equal(realized.passed, true);
  assert.equal(realized.positiveCoverage, 1);

  const generic = inspectBriefEvidenceRealization(
    "<main><h1>Objects made slowly</h1><p>Beautiful stationery for meaningful moments.</p></main>",
    ledger
  );
  assert.equal(generic.passed, false);
  assert.ok(generic.issues.some((issue) => /known record/i.test(issue)));
  assert.ok(generic.issues.some((issue) => /comparison dimensions/i.test(issue)));
  assert.ok(generic.issues.some((issue) => /does not disclose/i.test(issue)));
  const requiredEvidenceId = ledger.records[0].evidenceId;
  const unmarked = inspectBriefEvidenceRealization(`
    <main><h1>Riso Notebook</h1><p>A5 · 80 pages · 3 available cover colors: terracotta, olive, charcoal · 120gsm recycled paper · EGP 450</p>
    <p>Paper weight · Binding type · Batch size · Price</p><p>Four product-line specifications are pending; comparison values are not provided.</p></main>
  `, ledger, [requiredEvidenceId]);
  assert.equal(unmarked.passed, false);
  assert.ok(unmarked.issues.some((issue) => /evidence marker/i.test(issue)));

  const fakeAdapter: LLMAdapter = { async complete() { throw new Error("repair must remain disabled"); } };
  const quality = await runCodeQualityLoop(
    fakeAdapter,
    "<!doctype html><html><body><main><h1>Objects made slowly</h1></main></body></html>",
    "",
    "html",
    false,
    brief,
    [],
    { briefEvidence: ledger, requiredEvidenceIds: [requiredEvidenceId] }
  );
  assert.equal(quality.evidenceRealization?.passed, false);
  assert.ok(quality.issues.some((issue) => /Brief Evidence Gate/i.test(issue)));

  let repairPrompt = "";
  const repairAdapter: LLMAdapter = {
    async complete(messages) {
      repairPrompt = messages[0]?.content ?? "";
      return `<!doctype html><html><head><meta charset="utf-8"><style>
        body{margin:0;font:16px Arial,sans-serif}.spec{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1rem}
        @media(max-width:700px){.spec{grid-template-columns:1fr}}
      </style></head><body><main><h1>Riso Notebook</h1><section class="spec" data-verve-evidence-id="${requiredEvidenceId}"><p>A5</p><p>80 pages</p><p>3 available cover colors: terracotta, olive, charcoal</p><p>120gsm recycled paper</p><p>EGP 450</p></section><table><thead><tr><th>Paper weight</th><th>Binding type</th><th>Batch size</th><th>Price</th></tr></thead></table><p>Four remaining product-line specifications are pending; comparison values are not provided.</p></main></body></html>`;
    },
  };
  const repaired = await runCodeQualityLoop(
    repairAdapter,
    "<!doctype html><html><body><main><h1>Objects made slowly</h1></main></body></html>",
    "",
    "html",
    true,
    brief,
    [],
    { briefEvidence: ledger, requiredEvidenceIds: [requiredEvidenceId] }
  );
  assert.match(repairPrompt, /Brief Evidence Gate/i);
  assert.equal(repaired.wasRepaired, true);
  assert.equal(repaired.evidenceRealization?.passed, true);
});

test("Brief Evidence Ledger extracts unquoted bilingual product rows without treating the declared total as invented records", () => {
  const brief = `لدى الاستوديو 3 منتجات بمواصفات حقيقية. يجب مقارنة وزن الورق، نوع التجليد، حجم الدفعة، والسعر.
- دفتر ريزو — A5، 80 صفحات، 120gsm ورق معاد التدوير، EGP 450
- دفتر جيب — A6، 48 صفحات، 100gsm، EGP 250
تجنب: اللغة الدعائية العامة، واللوحات البيج.`;
  const ledger = buildBriefEvidenceContract(brief);

  assert.equal(validateBriefEvidenceContract(ledger, brief).valid, true);
  assert.equal(ledger.collectionExpectation?.expectedCount, 3);
  assert.equal(ledger.collectionExpectation?.knownRecordCount, 2);
  assert.deepEqual(ledger.records.map((record) => record.label), ["دفتر ريزو", "دفتر جيب"]);
  assert.ok(ledger.records[0].attributes.some((attribute) => attribute.value === "120gsm ورق معاد التدوير"));
  assert.deepEqual(ledger.comparisonDimensions.map((dimension) => dimension.label), ["Paper weight", "Binding type", "Batch size", "Price"]);
  assert.deepEqual(ledger.gaps.find((gap) => gap.kind === "missing-records"), {
    id: "gap-missing-records",
    kind: "missing-records",
    message: "ينقص البريف مواصفات موثقة على مستوى السجل لعدد 1 من منتجات.",
    expected: 3,
    known: 2,
  });
});

test("ProjectSpec turns exact brief evidence into scene information shapes and code-generation constraints", () => {
  const brief = `A Cairo print studio has 5 product lines. "Riso Notebook — A5, 80 pages, 120gsm recycled paper, EGP 450". Wholesale buyers compare paper weight, binding type, batch size, and price. Explicitly avoid: gift-shop language, beige craft styling.`;
  const analysis = analyzeBriefLocally(brief);
  const plan = generateDesignPlanLocally(analysis);
  const spec = buildVerveProjectSpec({
    analysis,
    plan,
    framework: "html",
    mode: "creative",
    assetBundle: {
      photos: [], icons: [], extractedPalette: [], warnings: [], readinessWarnings: [],
      font: { family: "Arial", weights: [400, 700], cssImport: "none", isGoogleFont: false, source: "fallback" },
      mediaRequirement: { level: "recommended", minimumAssets: 0, reason: "Material evidence is useful when supplied.", suggestedSubjects: ["paper edge"] },
      assetSummary: "No approved media.",
    },
  });

  assert.equal(validateVerveProjectSpec(spec).valid, true);
  assert.equal(spec.briefEvidence?.records[0]?.label, "Riso Notebook");
  assert.ok(spec.facts.items.some((fact) => /120gsm recycled paper/i.test(fact.value)));
  assert.ok(spec.narrative.scenes.some((scene) => scene.informationShape === "comparison-matrix" && scene.evidence.some((value) => /Paper weight/i.test(value))));
  assert.ok(spec.narrative.artDirection.materialVocabulary.some((value) => /120gsm recycled paper/i.test(value)));
  assert.ok(spec.narrative.artDirection.forbiddenFallbacks.some((value) => /gift-shop language/i.test(value)));
  const generationContract = formatVerveProjectSpecForGeneration(spec);
  assert.match(generationContract, /Riso Notebook/);
  assert.match(generationContract, /knownRecordCount/);
  assert.match(generationContract, /informationShape/);
  assert.match(generationContract, /not permission to invent missing records/i);
});

test("Visual Narrative compiles brief questions into connected scenes and functional richness", () => {
  const analysis = analyzeBriefLocally("A Cairo print studio has five notebook lines. Wholesale bookshops compare paper weight, binding, batch size, price, and provenance before ordering. Avoid beige gift-shop styling.");
  const plan = generateDesignPlanLocally(analysis);
  const spec = buildVerveProjectSpec({
    analysis,
    plan,
    framework: "nextjs",
    mode: "creative",
    assetBundle: {
      photos: [], icons: [], extractedPalette: [], warnings: [], readinessWarnings: [],
      font: { family: "Arial", weights: [400, 700], cssImport: "none", isGoogleFont: false, source: "fallback" },
      mediaRequirement: { level: "recommended", minimumAssets: 0, reason: "Material evidence is useful when supplied.", suggestedSubjects: ["paper edge", "binding construction"] },
      assetSummary: "No approved media.",
    },
  });

  assert.equal(spec.narrative.scenes.length, spec.experience.regions.length);
  assert.ok(spec.narrative.scenes.every((scene) => scene.audienceQuestion && scene.focalObject));
  assert.ok(spec.narrative.scenes.some((scene) => scene.narrativeRole === "choice" && scene.medium === "interface"));
  assert.ok(spec.narrative.scenes.some((scene) => scene.narrativeRole === "proof"));
  assert.ok(spec.narrative.scenes.some((scene) => scene.nextSceneIds.length > 1));
  assert.ok(spec.narrative.richness.requiredLayers.includes("type"));
  assert.ok(spec.narrative.richness.requiredLayers.includes("interaction"));
  assert.ok(spec.components.length > spec.experience.regions.length);
  assert.equal(validateVerveProjectSpec(spec).valid, true);
});

test("Scene Asset Director assigns licensed evidence and the fulfillment metric cannot hide a missing scene", () => {
  const analysis = analyzeBriefLocally("A Cairo print studio has five notebook lines. Wholesale bookshops compare paper weight, binding, batch size, price, and provenance before ordering.");
  const plan = generateDesignPlanLocally(analysis);
  const assetBundle = {
    photos: [
      { id: "owned:assets/paper.webp", url: "./assets/paper.webp", alt: "Notebook paper edge", photographer: "User supplied", credit: "User-owned asset", source: "owned" as const, dominant_hex: "#884422" },
      { id: "owned:assets/binding.webp", url: "./assets/binding.webp", alt: "Notebook binding detail", photographer: "User supplied", credit: "User-owned asset", source: "owned" as const, dominant_hex: "#445533" },
    ],
    icons: [], extractedPalette: [], warnings: [], readinessWarnings: [],
    font: { family: "Arial", weights: [400, 700], cssImport: "none", isGoogleFont: false, source: "fallback" as const },
    mediaRequirement: { level: "required" as const, minimumAssets: 2, reason: "Material proof is essential.", suggestedSubjects: ["paper edge", "binding detail"] },
    assetSummary: "Two approved owned photographs.",
  };
  const spec = buildVerveProjectSpec({ analysis, plan, framework: "html", mode: "creative", assetBundle });

  assert.equal(spec.assetDirection.sceneDirections.length, spec.narrative.scenes.length);
  assert.ok(spec.assetDirection.catalog.every((asset) => asset.license === "user-owned"));
  const assigned = spec.assetDirection.sceneDirections.filter((direction) => direction.selectedAssetIds.length > 0);
  assert.ok(assigned.length >= 2);
  assert.equal(new Set(assigned.slice(0, 2).flatMap((direction) => direction.selectedAssetIds)).size, 2);
  assert.equal(validateVerveProjectSpec(spec).valid, true);

  const source = spec.assetDirection.sceneDirections.map((direction) => {
    const composition = spec.narrative.compositionGenome!.assignments.find((assignment) => assignment.sceneId === direction.sceneId)!;
    const layers = direction.expectedLayers.filter((layer) => layer !== "type")
      .map((layer) => `<div data-verve-layer="${layer}" data-verve-visual-purpose="${direction.narrativeFunction}"></div>`)
      .join("");
    const assets = direction.selectedAssetIds.map((assetId) => {
      const asset = spec.assetDirection.catalog.find((candidate) => candidate.id === assetId)!;
      return `<img src="${asset.url}" alt="${asset.alt}" data-verve-asset-id="${asset.id}" data-verve-layer="media" data-verve-visual-purpose="${direction.narrativeFunction}">`;
    }).join("");
    return `<section data-verve-scene="${direction.sceneId}" data-verve-composition="${composition.genes.structure}" data-verve-flow="${composition.genes.flow}" data-verve-depth="${composition.genes.depth}"><h2>${direction.narrativeFunction}</h2>${layers}${assets}</section>`;
  }).join("\n");
  const evidence = inspectVisualIntentSource(spec, source);
  assert.equal(evidence.score, 100);
  assert.equal(evidence.status, "pass");
  assert.equal(evidence.coverage.compositions, 1);
  const incomplete = inspectVisualIntentSource(spec, source.replace(`data-verve-scene="${spec.assetDirection.sceneDirections.at(-1)!.sceneId}"`, "data-scene-removed"));
  assert.ok(incomplete.score < evidence.score);
  const wrongFlow = inspectVisualIntentSource(spec, source.replace(`data-verve-flow="${spec.narrative.compositionGenome!.assignments[0].genes.flow}"`, "data-verve-flow=\"wrong\""));
  assert.ok(wrongFlow.markedCompositions < wrongFlow.expectedCompositions);
  assert.equal(harmonicCoverage([1, 1, 0.25]) < (1 + 1 + 0.25) / 3, true);

  const usage = inspectAssetUsage(assetBundle, source, spec.assetDirection);
  assert.equal(usage.plannedScenePlacements, usage.tracedScenePlacements);
  const project = buildGeneratedProject(
    { code: `<!doctype html><html><body>${source}</body></html>`, framework: "html", componentName: "AssetFixture", imports: [], setupNotes: "test" },
    analysis,
    plan,
    [],
    [],
    spec.assetDirection
  );
  const manifest = project.files.find((file) => file.path === "ASSETS.md")?.content ?? "";
  assert.match(manifest, /Directed asset catalog/);
  assert.match(manifest, /Scene assignments/);
  assert.match(manifest, /user-owned/);
  const directedPreview = buildHtmlPreviewDocument(project, "asset-intent-probe", spec);
  assert.match(directedPreview, /functional-visual-fulfillment/);
  assert.match(directedPreview, new RegExp(spec.assetDirection.sceneDirections[0].sceneId));
  assert.doesNotThrow(() => new Function(createRenderProbeSource("asset-intent-probe", spec)));
});

test("required media policy is compiled into distinct scene assignments before code generation", () => {
  const analysis = analyzeBriefLocally("A UK skincare launch must compare ingredients, texture, packaging, and clinical routine with real product photography.");
  const plan = generateDesignPlanLocally(analysis);
  const photos = ["formula", "texture", "packaging", "routine"].map((subject, index) => ({
    id: `owned:assets/${subject}.webp`,
    url: `./assets/${subject}.webp`,
    alt: `${subject} evidence`,
    photographer: "User supplied",
    credit: "User-owned asset",
    source: "owned" as const,
    dominant_hex: `#${index + 4}${index + 4}${index + 4}${index + 4}${index + 4}${index + 4}`,
  }));
  const assetBundle = {
    photos,
    icons: [], extractedPalette: [], warnings: [], readinessWarnings: [],
    font: { family: "Arial", weights: [400, 700], cssImport: "none", isGoogleFont: false, source: "fallback" as const },
    mediaRequirement: { level: "required" as const, minimumAssets: 3, reason: "Product evidence is essential.", suggestedSubjects: ["formula", "texture", "packaging"] },
    assetSummary: "Four approved owned photographs.",
  };
  const spec = buildVerveProjectSpec({ analysis, plan, framework: "html", mode: "creative", assetBundle });
  const assigned = spec.assetDirection.sceneDirections.filter((direction) => direction.selectedAssetIds.length > 0);
  const assignedIds = new Set(assigned.flatMap((direction) => direction.selectedAssetIds));
  assert.ok(assigned.length >= 3);
  assert.ok(assignedIds.size >= 3);
  assert.ok(assigned.every((direction) => direction.requirement === "required" && direction.expectedLayers.includes("media")));

  const unplanned = photos.find((photo) => !assignedIds.has(photo.id));
  assert.ok(unplanned);
  const deliveredReferences = [
    ...assignedIds,
    unplanned!.id,
  ].map((id) => {
    const photo = photos.find((candidate) => candidate.id === id)!;
    return `<img src="${photo.url}" alt="${photo.alt}" data-verve-asset-id="${photo.id}">`;
  }).join("");
  const usage = inspectAssetUsage(assetBundle, deliveredReferences, spec.assetDirection);
  assert.ok(usage.used >= assetBundle.mediaRequirement.minimumAssets);
  assert.ok(usage.warnings.some((warning) => warning.startsWith("BLOCKING: Asset direction mismatch:")));
});

test("Licensed Asset Delivery allowlists origins, localizes used Pexels bytes, and records integrity", async () => {
  const analysis = analyzeBriefLocally("Architecture portfolio with material photography and project evidence.");
  const plan = generateDesignPlanLocally(analysis);
  const remoteUrl = "https://images.pexels.com/photos/42/pexels-photo-42.jpeg?auto=compress&w=940";
  const assetBundle = {
    photos: [{
      id: "pexels:42",
      url: remoteUrl,
      alt: "Reused brick facade",
      photographer: "Example Photographer",
      credit: "Photo by Example Photographer on Pexels",
      source: "pexels" as const,
      sourcePageUrl: "https://www.pexels.com/photo/42/",
      photographerUrl: "https://www.pexels.com/@example/",
      dominant_hex: "#67594d",
    }],
    icons: [], extractedPalette: [], warnings: [], readinessWarnings: [],
    font: { family: "Arial", weights: [400, 700], cssImport: "none", isGoogleFont: false, source: "fallback" as const },
    mediaRequirement: { level: "required" as const, minimumAssets: 1, reason: "Built work requires visual evidence.", suggestedSubjects: ["facade"] },
    assetSummary: "One approved Pexels photograph.",
  };
  const spec = buildVerveProjectSpec({ analysis, plan, framework: "html", mode: "creative", assetBundle });
  const htmlEncodedUrl = remoteUrl.replaceAll("&", "&amp;");
  const source = `<!doctype html><html><body><section data-verve-scene="${spec.narrative.scenes[0].id}"><img src="${htmlEncodedUrl}" alt="Reused brick facade" data-verve-asset-id="pexels:42" data-verve-layer="media" data-verve-visual-purpose="evidence"><a href="https://www.pexels.com/photo/42/">Photo by Example Photographer on Pexels</a></section></body></html>`;
  const generated = { code: source, framework: "html", componentName: "DeliveryFixture", imports: [], setupNotes: "test" };
  const delivery = await deliverGeneratedAssets({
    generatedCode: generated,
    projectSpec: spec,
    assetBundle,
    sourceBeforeDelivery: source,
    deliveryPort: {
      async fetchApprovedAsset() {
        return {
          ok: true as const,
          content: "/9j/",
          encoding: "base64" as const,
          mediaType: "image/jpeg" as const,
          extension: "jpg" as const,
          byteSize: 3,
          sha256: "a".repeat(64),
        };
      },
    },
  });

  assert.equal(delivery.receipt.status, "complete");
  assert.equal(delivery.receipt.bundled, 1);
  assert.equal(delivery.files[0]?.encoding, "base64");
  assert.match(delivery.files[0]?.path ?? "", /^assets\/pexels-42-a{12}\.jpg$/);
  assert.doesNotMatch(delivery.generatedCode.code, /images\.pexels\.com/);
  assert.match(delivery.generatedCode.code, /\.\/assets\/pexels-42-a{12}\.jpg/);
  assert.match(delivery.projectSpec.assetDirection.catalog[0]?.url ?? "", /\.\/assets\/pexels-42-a{12}\.jpg/);

  const usage = inspectAssetUsage(assetBundle, source, spec.assetDirection, delivery.receipt);
  assert.equal(usage.items[0]?.deliveryStatus, "bundled");
  assert.equal(usage.warnings.some((warning) => /remote preview dependencies/i.test(warning)), false);
  const project = buildGeneratedProject(
    delivery.generatedCode,
    analysis,
    plan,
    [],
    [],
    delivery.projectSpec.assetDirection,
    delivery.receipt,
    delivery.files
  );
  const manifest = project.files.find((file) => file.path === "ASSETS.md")?.content ?? "";
  assert.match(manifest, /Licensed asset delivery receipt/);
  assert.match(manifest, /SHA-256 `a{64}`/);
  assert.match(manifest, /https:\/\/www\.pexels\.com\/license\//);
  assert.match(manifest, /standalone basis/);
  assert.match(manifest, /separate Media Usage Gate verifies the brief-level minimum/);
  assert.ok(project.files.some((file) => file.path === delivery.files[0]?.path && file.role === "asset"));
  const archive = await JSZip.loadAsync(await (await createProjectArchive(project)).arrayBuffer());
  assert.ok(archive.file(delivery.files[0]!.path));
  const lightweightHistoryProject = stripBinaryAssetContent(project);
  assert.equal(lightweightHistoryProject.files.some((file) => file.encoding === "base64"), false);
  assert.match(lightweightHistoryProject.warnings.at(-1) ?? "", /lightweight localStorage history/);
  const withFont = { ...project, files: [...project.files, {
    path: "assets/fonts/test.woff2", content: "Zm9udA==", encoding: "base64" as const,
    mediaType: "font/woff2", language: "binary", role: "asset" as const,
  }] };
  const restoredFontProject = stripBinaryAssetContent(withFont);
  assert.ok(restoredFontProject.files.some((file) => file.path === "assets/fonts/test.woff2"));
  assert.equal(restoredFontProject.files.some((file) => file.path === delivery.files[0]?.path), false);

  const rejected = await new PexelsAssetDeliveryAdapter().fetchApprovedAsset({
    assetId: "pexels:evil",
    url: "https://images.pexels.com.evil.example/photo.jpg",
  });
  assert.deepEqual(rejected, { ok: false, code: "origin-not-approved" });

  const verified = await new PexelsAssetDeliveryAdapter(undefined, async (_url, init) => {
    assert.equal(init.redirect, "manual");
    return new Response(Uint8Array.from([0xff, 0xd8, 0xff, 0x00]), { headers: { "Content-Type": "image/jpeg" } });
  }).fetchApprovedAsset({ assetId: "pexels:42", url: remoteUrl });
  assert.equal(verified.ok, true);
  if (verified.ok) {
    assert.equal(verified.byteSize, 4);
    assert.match(verified.sha256, /^[a-f0-9]{64}$/);
  }

  const spoofedMedia = await new PexelsAssetDeliveryAdapter(undefined, async () =>
    new Response("not an image", { headers: { "Content-Type": "image/jpeg" } })
  ).fetchApprovedAsset({ assetId: "pexels:42", url: remoteUrl });
  assert.deepEqual(spoofedMedia, { ok: false, code: "signature-mismatch" });

  const oversized = await new PexelsAssetDeliveryAdapter(undefined, async () =>
    new Response(Uint8Array.from([0xff, 0xd8, 0xff]), { headers: { "Content-Type": "image/jpeg", "Content-Length": String(MAX_DELIVERED_ASSET_BYTES + 1) } })
  ).fetchApprovedAsset({ assetId: "pexels:42", url: remoteUrl });
  assert.deepEqual(oversized, { ok: false, code: "body-too-large" });

  const cancellation = new AbortController();
  const cancelledDelivery = new PexelsAssetDeliveryAdapter(undefined, async (_url, init) =>
    new Promise<Response>((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true }))
  ).fetchApprovedAsset({ assetId: "pexels:42", url: remoteUrl, signal: cancellation.signal });
  cancellation.abort(new Error("user cancelled asset delivery"));
  await assert.rejects(cancelledDelivery, /user cancelled asset delivery/);
});

test("Typography Contract selects a local legal-services profile and bundles executable OFL files", async () => {
  const analysis = analyzeBriefLocally("Employment law firm for individuals seeking a discreet discrimination consultation.");
  const initialPlan = generateDesignPlanLocally(analysis);
  const contract = buildTypographyContract(analysis, initialPlan);
  const plan = applyTypographyContract(initialPlan, contract);
  assert.equal(contract.profileId, "civic-editorial");
  assert.equal(contract.display.family, "Newsreader Variable");
  assert.equal(contract.body.family, "Manrope Variable");
  assert.doesNotMatch(plan.typePairing.display.split(",")[0], /Georgia|Times New Roman|Arial|Verdana/);

  const delivery = await deliverTypographyContract(contract, "html", async (_packageName, packagePath) =>
    Buffer.from(`wOF2:${packagePath}`)
  );
  assert.equal(delivery.receipt.status, "ready");
  assert.equal(delivery.files.length, contract.files.length);
  assert.match(delivery.css, /--verve-font-display/);
  assert.match(delivery.css, /\.\/assets\/fonts\/newsreader-latin-wght-normal\.woff2/);
  assert.equal((delivery.css.match(/\{/g) ?? []).length, (delivery.css.match(/\}/g) ?? []).length);
  assert.ok(delivery.receipt.files.every((file) => /^[a-f0-9]{64}$/.test(file.sha256)));

  const packageDelivery = await deliverTypographyContract(contract, "html");
  assert.equal(packageDelivery.receipt.status, "ready");
  assert.ok(packageDelivery.files.every((file) => Buffer.from(file.content, "base64").subarray(0, 4).toString("ascii") === "wOF2"));
  assert.match(packageDelivery.licenseFile?.content ?? "", /SIL OPEN FONT LICENSE Version 1\.1/);
  assert.match(packageDelivery.licenseFile?.content ?? "", /Newsreader Project Authors/);

  const source = `<!doctype html><html><head><style>body{font-family:var(--verve-font-body)}h1{font-family:var(--verve-font-display)}</style></head><body><main><h1 data-verve-task="primary-object">Private guidance</h1><p data-verve-task="decision-evidence">For individuals</p><a href="#start" data-verve-primary-action>Start</a><section id="start">Consultation</section></main></body></html>`;
  const generated = { code: source, framework: "html", componentName: "TypographyFixture", imports: [], setupNotes: "test" };
  const project = buildGeneratedProject(
    generated,
    analysis,
    plan,
    [],
    [],
    undefined,
    undefined,
    [],
    contract,
    delivery.receipt,
    delivery.files,
    delivery.css,
    delivery.licenseFile
  );
  const manifest = project.files.find((file) => file.path === "ASSETS.md")?.content ?? "";
  assert.match(manifest, /## Typography contract/);
  assert.match(manifest, /Profile: civic-editorial/);
  assert.match(manifest, /SHA-256 `[a-f0-9]{64}`/);
  assert.ok(project.files.some((file) => file.path === "FONT-LICENSES.md"));
  for (const id of ["font-delivery", "font-license", "font-contract"]) {
    assert.equal(project.validation.checks.find((item) => item.id === id)?.status, "pass");
  }
  const preview = buildHtmlPreviewDocument(project, "typography-fixture");
  assert.match(preview, /data:font\/woff2;base64/);
});

test("Typography Contract includes Arabic and Latin subsets for mixed-script output", () => {
  const analysis = analyzeBriefLocally("منصة قانونية عربية في القاهرة with bilingual case comparison");
  const contract = buildTypographyContract(analysis, generateDesignPlanLocally(analysis));
  assert.equal(contract.script, "mixed");
  assert.match(contract.display.family, /Noto Kufi Arabic/);
  assert.ok(contract.files.some((file) => file.subset === "arabic"));
  assert.ok(contract.files.some((file) => file.subset === "latin"));
});

test("scene asset requirements distinguish external-media avoidance from programmatic richness", () => {
  const analysis = analyzeBriefLocally("Employment law consultation with a question-led comparison.");
  const plan = generateDesignPlanLocally(analysis);
  const assetBundle = {
    photos: [], icons: [], extractedPalette: [], warnings: [], readinessWarnings: [],
    font: { family: "Arial", weights: [400, 700], cssImport: "none", isGoogleFont: false, source: "fallback" as const },
    mediaRequirement: { level: "recommended" as const, minimumAssets: 1, reason: "One authentic image can support trust.", suggestedSubjects: ["consultation"] },
    assetSummary: "No approved photo.",
  };
  const spec = buildVerveProjectSpec({ analysis, plan, framework: "html", assetBundle });
  const notApplicable = spec.assetDirection.sceneDirections.filter((direction) => direction.requirement === "not-applicable");
  assert.ok(notApplicable.length > 0);
  assert.ok(notApplicable.every((direction) => direction.selectedAssetIds.length === 0));
  assert.ok(notApplicable.some((direction) => direction.expectedLayers.some((layer) => layer !== "type")));
});

test("project validation flags ARIA tabs that omit roving tabindex", () => {
  const analysis = analyzeBriefLocally("Simple comparison tool");
  const plan = generateDesignPlanLocally(analysis);
  const source = `<!doctype html><html><body><main><h1 data-verve-task="primary-object">Compare</h1><p data-verve-task="decision-evidence">Two paths</p><div role="tablist"><button type="button" role="tab" aria-selected="true">One</button><button type="button" role="tab" aria-selected="false">Two</button></div><section id="go"><a href="#go" data-verve-primary-action>Continue</a></section><script>document.addEventListener('keydown',event=>{if(event.key==='ArrowRight')document.querySelector('[role=tab]').setAttribute('aria-selected','true')})</script></main></body></html>`;
  const project = buildGeneratedProject({ code: source, framework: "html", componentName: "TabsFixture", imports: [], setupNotes: "test" }, analysis, plan);
  assert.equal(project.validation.checks.find((item) => item.id === "tabs-keyboard")?.status, "warning");
});

test("Licensed Asset Delivery enforces the aggregate response budget without hiding the remaining remote dependency", async () => {
  const analysis = analyzeBriefLocally("Architecture collection with three photographed material studies.");
  const plan = generateDesignPlanLocally(analysis);
  const photos = [1, 2, 3].map((id) => ({
    id: `pexels:${id}`,
    url: `https://images.pexels.com/photos/${id}/pexels-photo-${id}.jpeg?auto=compress&w=940`,
    alt: `Material study ${id}`,
    photographer: `Photographer ${id}`,
    credit: `Photo by Photographer ${id} on Pexels`,
    source: "pexels" as const,
    sourcePageUrl: `https://www.pexels.com/photo/${id}/`,
    dominant_hex: "#555555",
  }));
  const assetBundle = {
    photos,
    icons: [], extractedPalette: [], warnings: [], readinessWarnings: [],
    font: { family: "Arial", weights: [400, 700], cssImport: "none", isGoogleFont: false, source: "fallback" as const },
    mediaRequirement: { level: "required" as const, minimumAssets: 3, reason: "Three studies are required.", suggestedSubjects: ["materials"] },
    assetSummary: "Three approved Pexels photographs.",
  };
  const spec = buildVerveProjectSpec({ analysis, plan, framework: "html", mode: "creative", assetBundle });
  const source = photos.map((photo) => `<img src="${photo.url}" alt="${photo.alt}" data-verve-asset-id="${photo.id}">`).join("\n");
  const delivery = await deliverGeneratedAssets({
    generatedCode: { code: source, framework: "html", componentName: "BudgetFixture", imports: [], setupNotes: "test" },
    projectSpec: spec,
    assetBundle,
    sourceBeforeDelivery: source,
    deliveryPort: {
      async fetchApprovedAsset({ assetId }) {
        return {
          ok: true as const,
          content: "/9j/",
          encoding: "base64" as const,
          mediaType: "image/jpeg" as const,
          extension: "jpg" as const,
          byteSize: 1_000_000,
          sha256: assetId.endsWith("1") ? "1".repeat(64) : assetId.endsWith("2") ? "2".repeat(64) : "3".repeat(64),
        };
      },
    },
  });

  assert.equal(delivery.receipt.status, "partial");
  assert.equal(delivery.receipt.bundled, 2);
  assert.equal(delivery.receipt.failed, 1);
  assert.equal(delivery.receipt.totalBytes, 2_000_000);
  assert.equal(delivery.receipt.items[2]?.failureCode, "body-too-large");
  assert.match(delivery.receipt.warnings[0] ?? "", /^BLOCKING:/);
  assert.match(delivery.generatedCode.code, /images\.pexels\.com\/photos\/3/);
});

test("systemic briefs can use five semantic routes without repeating one region sequence", () => {
  const analysis = analyzeBriefLocally("A multi-page operations analytics workspace. Required routes: /compare, /collection, /evidence, /workflow. Teams compare suppliers, monitor a workflow, inspect evidence and provenance, then request a quote.");
  const plan = generateDesignPlanLocally(analysis);
  const spec = buildVerveProjectSpec({
    analysis,
    plan,
    framework: "nextjs",
    mode: "creative",
    assetBundle: {
      photos: [], icons: [], extractedPalette: [], warnings: [], readinessWarnings: [],
      font: { family: "Arial", weights: [400, 700], cssImport: "none", isGoogleFont: false, source: "fallback" },
      mediaRequirement: { level: "avoid", minimumAssets: 0, reason: "Operational evidence is primary.", suggestedSubjects: [] },
      assetSummary: "No approved media.",
    },
  });

  assert.equal(spec.complexity.profile, "systemic");
  assert.equal(spec.experience.routes.length, 5);
  assert.deepEqual(spec.experience.routes.map((route) => route.path), ["/", "/compare", "/collection", "/evidence", "/workflow"]);
  const roleSequences = spec.experience.routes.map((route) => route.regionIds.map((id) => spec.narrative.scenes.find((scene) => scene.id === id)?.narrativeRole).join("/"));
  assert.ok(new Set(roleSequences).size >= 4);
  assert.ok(spec.interactions.reduce((sum, interaction) => sum + interaction.states.length, 0) >= spec.narrative.richness.minimumMeaningfulStates);
  assert.equal(validateVerveProjectSpec(spec).valid, true);
});

test("Direction Portfolio balances quality and structural diversity without extra project generations", () => {
  const analysis = analyzeBriefLocally("An Arabic analytics product for operations teams that need a clear daily decision surface.");
  const plan = generateDesignPlanLocally(analysis);
  const portfolio = createFallbackDirectionPortfolio(plan, analysis);
  const assessment = assessDirectionPortfolio(portfolio);

  assert.equal(portfolio.candidates.length, 6);
  assert.ok(portfolio.candidates.every((candidate) => candidate.quality.passed));
  assert.equal(assessment.passed, true);
  assert.ok(assessment.diversityScore >= 52);

  const repeated = { ...portfolio, candidates: portfolio.candidates.map((candidate, index) => ({
    ...portfolio.candidates[0],
    id: `repeat-${index}`,
  })), selectedDirectionId: "repeat-0" };
  const collapsed = assessDirectionPortfolio(repeated);
  assert.equal(collapsed.passed, false);
  assert.ok(collapsed.warnings.some((warning) => /near-duplicates|distinct experience structures/i.test(warning)));
});

test("reference library v2 expands to 72 abstract patterns without first-row fallback", () => {
  const repository = new StaticReferenceLibraryRepository();
  const entries = repository.list();
  assert.equal(entries.length, 72);
  assert.equal(new Set(entries.map((entry) => entry.industry)).size, 12);
  assert.equal(new Set(entries.flatMap((entry) => entry.experienceModels ?? [])).size, 6);
  assert.ok(entries.every((entry) => entry.color_palette.length === 0));
  assert.ok(entries.every((entry) => entry.source?.license === "reference-only"));

  const architecture = analyzeBriefLocally("An architecture practice needs a spatial map of retained structures.");
  const legal = analyzeBriefLocally("A legal service needs a guided employment-rights triage.");
  const first = selectReferencePatterns(architecture, repository);
  const second = selectReferencePatterns(legal, repository);
  assert.equal(classifyReferenceDomain(architecture), "architecture");
  assert.equal(classifyReferenceDomain(legal), "legal");
  assert.notEqual(first.near.id, second.near.id);
  assert.equal(new Set([first.near.id, ...first.far.map((entry) => entry.id)]).size, 3);
  assert.notEqual(first.far[0].industry, first.far[1].industry);
});

test("estimated likelihood cannot influence quality-diversity selection", () => {
  const analysis = analyzeBriefLocally("A civic eligibility service with a guided decision route.");
  const portfolio = createFallbackDirectionPortfolio(generateDesignPlanLocally(analysis), analysis);
  const highFirst = { ...portfolio, candidates: portfolio.candidates.map((candidate, index) => ({ ...candidate, estimatedLikelihood: index === 0 ? 1 : 0 })) };
  const highLast = { ...portfolio, candidates: portfolio.candidates.map((candidate, index) => ({ ...candidate, estimatedLikelihood: index === portfolio.candidates.length - 1 ? 1 : 0 })) };
  assert.equal(assessDirectionPortfolio(highFirst).recommendedDirectionId, assessDirectionPortfolio(highLast).recommendedDirectionId);
});

test("Direction Board selects six brief-sensitive creative cells and binds its checkpoint to the exact input", async () => {
  const analysis = analyzeBriefLocally("A playful learning lab where students manipulate a visible physics model.");
  const repository = new StaticReferenceLibraryRepository();
  let directionCalls = 0;
  const failingAdapter: LLMAdapter = { async complete() { directionCalls++; throw new Error("offline fixture"); } };
  const board = await generateDirectionBoard({ llm: failingAdapter, analysis, mode: "creative", framework: "html", referenceRepository: repository });
  const checkpoint = createDirectionCheckpoint(board);
  assert.equal(directionCalls, 2, "Creative exploration must use exactly two independent direction batches");
  assert.equal(board.portfolio.candidates.length, 6);
  assert.equal(board.diversity.distinctStructureCount, 6);
  assert.equal(board.portfolio.candidates.filter((candidate) => candidate.descriptors.creativityClass === "combinational").length, 2);
  assert.equal(board.portfolio.candidates.filter((candidate) => candidate.descriptors.creativityClass === "exploratory").length, 2);
  assert.equal(board.portfolio.candidates.filter((candidate) => candidate.descriptors.creativityClass === "transformational").length, 2);
  assert.equal(new Set(board.portfolio.candidates.map((candidate) => candidate.descriptors.experienceModel)).size, 6);
  const operationsCells = selectDirectionCells(analyzeBriefLocally("A factory operations dashboard for monitoring workflow exceptions and analytics."));
  const exhibitionCells = selectDirectionCells(analyzeBriefLocally("A cultural exhibition tells a documentary story through place, archive, and history."));
  assert.notDeepEqual(operationsCells, exhibitionCells);
  assert.equal(selectDirectionCells(analysis).length, 6);
  assert.equal(directionCheckpointMatches(checkpoint, { brief: analysis.rawBrief, framework: "html", mode: "creative" }), true);
  assert.equal(directionCheckpointMatches(checkpoint, { brief: `${analysis.rawBrief} changed`, framework: "html", mode: "creative" }), false);

  const legacyCheckpoint = structuredClone(checkpoint) as typeof checkpoint & {
    board: typeof checkpoint.board & { portfolio: typeof checkpoint.board.portfolio & { candidates: Array<Record<string, unknown>> } };
  };
  legacyCheckpoint.board.portfolio.candidates[0].estimatedLikelihood = 1;
  const parsedRequest = GenerationRequestSchema.parse({
    brief: analysis.rawBrief,
    framework: "html",
    mode: "creative",
    apiKey: "test-key",
    selectedDirectionId: board.portfolio.candidates[0].id,
    directionCheckpoint: legacyCheckpoint,
  });
  assert.equal(Object.hasOwn(parsedRequest.directionCheckpoint!.board.portfolio.candidates[0], "estimatedLikelihood"), false);
  assert.equal(GenerationRequestSchema.safeParse({
    brief: analysis.rawBrief,
    framework: "html",
    mode: "creative",
    apiKey: "test-key",
    selectedDirectionId: "direction-not-on-board",
    directionCheckpoint: checkpoint,
  }).success, false);
});

test("a selected Direction Board is expanded once without regenerating the portfolio", async () => {
  const analysis = analyzeBriefLocally("A carbon operations workbench for factory teams to resolve weekly exceptions.");
  const seed = generateDesignPlanLocally(analysis);
  const portfolio = createFallbackDirectionPortfolio(seed, analysis);
  const board = {
    schemaVersion: 1 as const,
    engineVersion: "creative-engine-v3" as const,
    inputHash: "a1b2c3d4",
    requestedMode: "creative" as const,
    effectiveMode: "creative" as const,
    portfolio,
    diversity: assessDirectionPortfolio(portfolio),
    referencePatternIds: ["near", "far-a", "far-b"],
    createdAt: new Date(0).toISOString(),
  };
  let calls = 0;
  let systemPrompt = "";
  let userContent = "";
  let responseSchema: Record<string, unknown> = {};
  const fakeAdapter: LLMAdapter = {
    async complete(_messages, options) {
      calls++;
      systemPrompt = options?.systemPrompt ?? "";
      userContent = _messages.filter(m => m.role === "user").map(m => m.content).join("\n");
      responseSchema = options?.responseFormat?.schema ?? {};
      return JSON.stringify({
        colorPalette: [
          { name: "Machine", hex: "#11181A", role: "work surface" },
          { name: "Paper", hex: "#E9F0EE", role: "text" },
          { name: "Signal", hex: "#D7FF3F", role: "active exception" },
        ],
        typePairing: { display: "Arial, sans-serif", body: "Arial, sans-serif", rationale: "Compact system typography keeps operational evidence readable." },
        layoutConcept: "A task-first workbench keeps the exception queue, evidence drawer, and resolution state in one persistent operating surface.",
        signatureElement: { name: "Exception lens", description: "The active exception opens its evidence in place.", implementation: "Use a persistent table and adjacent evidence drawer.", justification: "It turns traceability into the main interaction." },
        referencesSampled: ["abstract near principle", "remote operational analogy"],
        cognitiveGrounding: { vonRestorffCompliance: "One active state.", gutenbergCompliance: "Queue to evidence drawer.", signalNoiseRatio: 0.82, peakEndDesign: "End at a resolved exception state.", usabilityBaseline: "AA contrast and 44px controls." },
      });
    },
  };

  const plan = await generateDesignPlan(fakeAdapter, analysis, "", undefined, undefined, undefined, {
    directionBoard: board,
    selectedDirectionId: portfolio.selectedDirectionId,
    referenceRepository: new StaticReferenceLibraryRepository(),
    allowSchemaRetry: false,
  });
  assert.equal(calls, 1);
  assert.match(systemPrompt, /Expand ONLY the authoritative selected direction/);
  assert.doesNotMatch(systemPrompt, /First explore EXACTLY SIX/);
  assert.doesNotMatch(systemPrompt, /remoteAnalogies/);
  assert.match(userContent, /remoteAnalogies/);
  assert.equal((responseSchema.required as string[]).includes("directionPortfolio"), false);
  assert.equal(plan.directionPortfolio?.candidates.length, 6);
  assert.equal(plan.directionPortfolio?.selectedDirectionId, portfolio.selectedDirectionId);
});

test("the creative benchmark covers 24 bilingual briefs and every rotating local board clears the structural floors", async () => {
  const corpus = JSON.parse(readFileSync(join(process.cwd(), "data", "creative-benchmark.json"), "utf8")) as { briefs: Array<{ brief: string; industry: string; language: string; expectedDepth: string; media: string }> };
  assert.equal(corpus.briefs.length, 24);
  assert.equal(new Set(corpus.briefs.map((brief) => brief.industry)).size, 12);
  assert.equal(corpus.briefs.filter((brief) => brief.language === "ar").length, 12);
  assert.equal(corpus.briefs.filter((brief) => brief.language === "en").length, 12);
  assert.deepEqual(new Set(corpus.briefs.map((brief) => brief.expectedDepth)), new Set(["focused", "balanced", "systemic"]));
  assert.deepEqual(new Set(corpus.briefs.map((brief) => brief.media)), new Set(["required", "optional", "avoid"]));

  const repository = new StaticReferenceLibraryRepository();
  const offlineAdapter: LLMAdapter = { async complete() { throw new Error("offline benchmark"); } };
  const boards = await Promise.all(corpus.briefs.map((fixture) => generateDirectionBoard({
    llm: offlineAdapter,
    analysis: analyzeBriefLocally(fixture.brief),
    mode: "creative",
    framework: "html",
    referenceRepository: repository,
  })));
  assert.ok(boards.every((board) => board.portfolio.candidates.length === 6));
  assert.ok(boards.every((board) => board.diversity.distinctStructureCount >= 5));
  assert.ok(boards.every((board) => board.diversity.medianPairDistance >= 0.55));
  assert.ok(boards.every((board) => board.diversity.minimumPairDistance >= 0.3));

  const specs = corpus.briefs.map((fixture) => {
    const analysis = analyzeBriefLocally(fixture.brief);
    return buildVerveProjectSpec({
      analysis,
      plan: generateDesignPlanLocally(analysis),
      framework: "html",
      mode: "creative",
      assetBundle: {
        photos: [], icons: [], extractedPalette: [], warnings: [], readinessWarnings: [],
        font: { family: "Arial", weights: [400, 700], cssImport: "none", isGoogleFont: false, source: "fallback" },
        mediaRequirement: { level: fixture.media === "required" ? "required" : fixture.media === "avoid" ? "avoid" : "optional", minimumAssets: fixture.media === "required" ? 1 : 0, reason: "Benchmark fixture", suggestedSubjects: [] },
        assetSummary: "No benchmark media bytes.",
      },
    });
  });
  assert.ok(specs.every((spec) => validateVerveProjectSpec(spec).valid));
  assert.ok(specs.every((spec) => (spec.narrative.compositionGenome?.distinctStructures ?? 0) >= 3));
  assert.ok(specs.every((spec) => (spec.narrative.compositionGenome?.minimumAdjacentDistance ?? 0) >= 0.3));
  assert.ok(specs.every((spec) => (spec.narrative.compositionGenome?.meanPairDistance ?? 0) >= 0.35));
});

test("quality-diversity selection overrides a renamed editorial-register house direction", () => {
  const basePlan = generateDesignPlanLocally(analyzeBriefLocally("An employment law firm for individuals seeking a confidential consultation."));
  const defaults = createFallbackDirectionPortfolio(basePlan, analyzeBriefLocally("An employment law firm for individuals seeking a confidential consultation."));
  const dimensions = (topology: string, interaction: string, signature: string) => ({
    topology,
    hierarchy: `${topology} hierarchy`,
    spatialRhythm: `${topology} rhythm`,
    typographyRole: `${topology} typography`,
    mediaStrategy: `${topology} media`,
    interactionMetaphor: interaction,
    signatureMechanism: signature,
  });
  const portfolio: DirectionPortfolio = {
    source: "provider",
    selectedDirectionId: "case-file",
    selectionRationale: "Provider choice",
    candidates: [
      {
        ...defaults.candidates[0],
        id: "case-file",
        concept: "A confidential case path",
        justification: "Fits the legal brief.",
        distinction: "A case margin labels the path.",
        briefFit: 90,
        feasibility: 90,
        estimatedLikelihood: 0.4,
        dimensions: dimensions(
          "Split opening with a vertical case margin, numbered evidence register, and dark closing folio",
          "inspect a numbered dossier",
          "vertical datum beside a twelve-column opening"
        ),
      },
      {
        ...defaults.candidates[1],
        id: "guided-intake",
        concept: "A calm guided intake",
        justification: "Lets an individual disclose only what is necessary.",
        distinction: "Progressive questions replace the document-like page.",
        briefFit: 88,
        feasibility: 88,
        estimatedLikelihood: 0.35,
        dimensions: dimensions(
          "Compact task-led consultation flow with progressive disclosure",
          "answer and reveal",
          "one privacy control that changes the visible guidance"
        ),
      },
      {
        ...defaults.candidates[2],
        id: "plain-language-map",
        concept: "A plain-language issue map",
        justification: "Supports orientation before contact.",
        distinction: "A comparison surface replaces a linear path.",
        briefFit: 80,
        feasibility: 86,
        estimatedLikelihood: 0.25,
        dimensions: dimensions(
          "Comparison field connecting situations to possible next steps",
          "compare and choose",
          "one responsive issue map"
        ),
      },
    ],
  };
  const assessment = assessDirectionPortfolio(portfolio);
  assert.notEqual(assessment.recommendedDirectionId, "case-file");

  const enforced = enforceRecommendedDirection({ ...basePlan, directionPortfolio: portfolio }, assessment);
  assert.equal(enforced.directionPortfolio?.selectedDirectionId, assessment.recommendedDirectionId);
  assert.match(enforced.layoutConcept, /ENFORCED DIRECTION/);
});

test("delivered design fingerprints capture structure without retaining project copy", () => {
  const analysis = analyzeBriefLocally("A product workspace for a daily operational decision.");
  const portfolio = createFallbackDirectionPortfolio(generateDesignPlanLocally(analysis), analysis);
  const selected = portfolio.candidates[0];
  const code = `.hero-grid{display:grid;grid-template-columns:repeat(12,minmax(0,1fr))}.case-margin{writing-mode:vertical-rl}.path-row{border-top:1px solid} .private-folio{background:#101010}<span>01</span><span>02</span>`;
  const fingerprint = fingerprintDirection(selected, code);
  assert.equal(fingerprint.structure?.topologyFamily, "editorial-register");
  assert.ok(fingerprint.structure?.traits.includes("vertical-rail"));
  assert.doesNotMatch(JSON.stringify(fingerprint.structure), /daily operational decision/i);
});

test("local design memory stores fingerprints without private briefs and penalizes recent repetition", () => {
  const analysis = analyzeBriefLocally("A decision workspace for a logistics operations team.");
  const plan = generateDesignPlanLocally(analysis);
  const portfolio = createFallbackDirectionPortfolio(plan, analysis);
  const selected = portfolio.candidates.find((candidate) => candidate.id === portfolio.selectedDirectionId)!;
  const fingerprint = fingerprintDirection(selected);
  const generated = rememberDesignDirection([], fingerprint, "generated", 100);
  const accepted = rememberDesignDirection(generated, fingerprint, "accepted", 200);

  assert.equal(accepted.length, 1);
  assert.equal(accepted[0]?.outcome, "accepted");
  assert.equal(accepted[0]?.uses, 2);
  assert.doesNotMatch(JSON.stringify(accepted), /brief|apiKey|logistics/i);
  assert.deepEqual(recentDesignFingerprints(accepted), [fingerprint]);

  const repeated = assessDirectionPortfolio(portfolio, [fingerprint]);
  assert.equal(repeated.historicalNoveltyScore, 0);
  assert.ok(repeated.warnings.some((warning) => /recent local result/i.test(warning)));
});

test("generation foundation runs as ordered, deterministic stages", async () => {
  const analysis = analyzeBriefLocally("A public evidence catalog for an adaptive reuse architecture practice.");
  const designPlan = generateDesignPlanLocally(analysis);
  const result = await runGenerationFoundationStages({
    analysis,
    designPlan,
    framework: "html",
    assetBundle: {
      photos: [],
      icons: [],
      font: { family: "Arial", weights: [400, 700], cssImport: "none", isGoogleFont: false, source: "fallback" },
      extractedPalette: [],
      mediaRequirement: { level: "recommended", minimumAssets: 0, reason: "Optional evidence", suggestedSubjects: [] },
      assetSummary: "No approved media.",
      warnings: [],
      readinessWarnings: [],
    },
    ownedAssets: [],
    recentDirectionFingerprints: [],
  });

  assert.equal(result.projectSpec.framework, "html");
  assert.equal(result.designPlan.directionPortfolio?.candidates.length, 6);
  assert.equal(result.directionDiversity.passed, true);
});

test("code quality loop uses syntax diagnostics and accepts a valid repair", async () => {
  const fakeAdapter: LLMAdapter = {
    async complete() {
      return "export default function Demo() { return <main>Repaired</main>; }";
    },
  };
  const result = await runCodeQualityLoop(
    fakeAdapter,
    "export default function Demo() { return <main><div>Broken</main>; }",
    "",
    "react"
  );
  assert.equal(result.wasRepaired, true);
  assert.match(result.code, /<main>Repaired<\/main>/);
  assert.deepEqual(result.issues, [], "accepted repairs report remaining issues, not errors from the discarded source");
});

test("provider registry contains no retired model IDs", () => {
  const ids = Object.values(PROVIDER_MODELS).flat().map((model) => model.id);
  for (const retired of [
    "claude-3-5-sonnet-20241022",
    "claude-3-5-haiku-20241022",
    "claude-3-opus-20240229",
    "gemini-2.0-flash",
    "gemini-1.5-pro",
  ]) {
    assert.equal(ids.includes(retired), false);
  }
  assert.ok(ids.includes("openrouter/free"));
});

test("URL critic rejects insecure and private-network targets before fetching", async () => {
  for (const host of ["[::1]", "[::ffff:127.0.0.1]", "169.254.1.2", "192.168.0.1", "10.0.0.1", "100.64.0.1"]) {
    await assert.rejects(() => fetchPublicDesignSource("https://" + host), /private network/);
  }
  await assert.rejects(() => fetchPublicDesignSource("http://example.com"), /public HTTPS/);
  await assert.rejects(() => fetchPublicDesignSource("https://127.0.0.1"), /private network/);
});

test("URL critic structurally removes active HTML without creating new tags", () => {
  const normalized = normalizeFetchedDesignSource(`<!doctype html>
    <html><head><title> Verve &amp; Co </title><style>.secret { display: none }</style></head>
    <body>
      <!-- <script>commented()</script> -->
      <<script data-note=">">blocked()</script\t\n ignored>script>
      <iframe src="https://example.com"><p>Hidden frame copy</p></iframe >
      <p>Visible&nbsp;text &#38; detail</p>
    </body></html>`);

  assert.equal(normalized.title, "Verve & Co");
  assert.doesNotMatch(normalized.source, /<!--/);
  assert.doesNotMatch(normalized.source, /<script/i);
  assert.doesNotMatch(normalized.source, /blocked\(\)|Hidden frame copy/);
  assert.doesNotMatch(normalized.visibleText, /blocked\(\)|Hidden frame copy/);
  assert.match(normalized.visibleText, /Visible text & detail$/);

  const unterminated = normalizeFetchedDesignSource("<p>Before</p><script>blocked forever");
  assert.equal(unterminated.visibleText, "Before");
});

test("blocklist rules can be supplied through a repository port", () => {
  const repository: BlocklistRepositoryPort = {
    get: () => ({
      version: "test",
      cliches: [{
        id: "custom-1",
        category: "layout",
        pattern: "Injected repository pattern",
        description: "Test rule",
        example_values: ["exact-custom-signal"],
        severity: "high",
        date_observed: "2026-08-28",
        tags: ["test"],
      }],
    }),
  };
  assert.equal(runBlocklistFilter("exact-custom-signal", undefined, repository).matches[0]?.id, "custom-1");
});

test("Fast and Creative behavior is selected by one strategy factory", () => {
  const fast = createGenerationStrategy("fast");
  const studio = createGenerationStrategy("studio");
  assert.equal(fast.emitsCheckpoints(), true);
  assert.equal(fast.allowsRevision(), false);
  assert.equal(fast.allowsCodeRepair("anthropic"), false);
  assert.equal(studio.emitsCheckpoints(), false);
  assert.equal(studio.allowsRevision(), true);
  assert.equal(studio.allowsCodeRepair("anthropic"), true);
  assert.equal(studio.allowsCodeRepair("openrouter"), false);
});

test("Fast is the shared default for application and API generation requests", () => {
  assert.equal(DEFAULT_GENERATION_MODE, "fast");
  const request = GenerationRequestSchema.parse({
    brief: "A focused product page for an operations team.",
    apiKey: "test-key",
  });
  assert.equal(request.mode, DEFAULT_GENERATION_MODE);
});

test("circuit breaker opens, fails fast, and recovers through half-open", async () => {
  let now = 0;
  let attempts = 0;
  const breaker = new CircuitBreaker("test-provider", {
    failureThreshold: 2,
    failureWindowMs: 100,
    cooldownMs: 50,
    now: () => now,
  });
  const fail = () => breaker.execute(async () => {
    attempts++;
    throw new Error("provider down");
  });
  await assert.rejects(fail, /provider down/);
  await assert.rejects(fail, /provider down/);
  await assert.rejects(fail, (error: unknown) => error instanceof CircuitOpenError);
  assert.equal(attempts, 2, "open circuit must not call the dependency");
  now = 51;
  assert.equal(await breaker.execute(async () => "recovered"), "recovered");
  assert.equal(breaker.state, "closed");
});

test("pipeline stages receive immutable snapshots and can be reordered", async () => {
  type Context = { value: number; trace: string[] };
  const increment = {
    id: "increment",
    async execute(context: Readonly<Context>) { return { value: context.value + 1, trace: [...context.trace, "increment"] }; },
  };
  const double = {
    id: "double",
    async execute(context: Readonly<Context>) { return { value: context.value * 2, trace: [...context.trace, "double"] }; },
  };
  const first = await executePipelineStages([increment, double], { value: 2, trace: [] });
  const second = await executePipelineStages([double, increment], { value: 2, trace: [] });
  assert.deepEqual(first, { value: 6, trace: ["increment", "double"] });
  assert.deepEqual(second, { value: 5, trace: ["double", "increment"] });
});

test("hexagonal dependency boundaries are mechanically enforced", () => {
  const projectRoot = process.cwd();
  for (const file of sourceFiles(join(projectRoot, "lib", "domain"))) {
    assert.doesNotMatch(readFileSync(file, "utf8"), /\bfrom\s+["']/, `${file} must be dependency-free`);
  }
  for (const file of sourceFiles(join(projectRoot, "lib", "application"))) {
    const source = readFileSync(file, "utf8");
    assert.doesNotMatch(source, /\bfrom\s+["'][^"']*(?:\/adapters\/|\/llm-adapter\/|next\/)/, `${file} imports infrastructure`);
    assert.doesNotMatch(source, /process\.env/, `${file} reads runtime configuration`);
  }
  for (const file of sourceFiles(join(projectRoot, "app", "api"))) {
    assert.doesNotMatch(readFileSync(file, "utf8"), /@\/lib\/(?:engine|project)\//, `${file} bypasses application boundaries`);
  }
  const concreteConstruction = sourceFiles(join(projectRoot, "lib"))
    .filter((file) => /new\s+(?:AnthropicAdapter|OpenAIAdapter|GeminiAdapter|OpenRouterAdapter)\b/.test(readFileSync(file, "utf8")));
  const portablePaths = concreteConstruction.map((file) => relative(projectRoot, file).replaceAll("\\", "/"));
  assert.deepEqual(portablePaths, ["lib/adapters/llm/factory.ts"]);
});

test("rate-limit store enforces windows and concurrent leases", async () => {
  const store = new InMemoryRateLimitStore();
  assert.equal((await store.consume("rate", 2, 60_000)).allowed, true);
  assert.equal((await store.consume("rate", 2, 60_000)).allowed, true);
  assert.equal((await store.consume("rate", 2, 60_000)).allowed, false);
  const first = await store.acquire("slots", 1, 60_000);
  assert.equal(first.acquired, true);
  assert.equal((await store.acquire("slots", 1, 60_000)).acquired, false);
  await store.release("slots", first.slotId);
  assert.equal((await store.acquire("slots", 1, 60_000)).acquired, true);
});

test("Upstash adapter sends an atomic EVAL command through the REST API", async () => {
  const originalFetch = globalThis.fetch;
  let command: unknown[] = [];
  globalThis.fetch = async (_input, init) => {
    command = JSON.parse(String(init?.body)) as unknown[];
    return new Response(JSON.stringify({ result: [1, 4, 0] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  try {
    const decision = await new UpstashRateLimitStore("https://redis.example", "token").consume("key", 5, 60_000);
    assert.equal(decision.allowed, true);
    assert.equal(command[0], "EVAL");
    assert.equal(command[2], 1);
    assert.equal(command[3], "key");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("managed deployment health fails closed without distributed admission control", () => {
  const health = readHealthUseCase({
    snapshot: () => ({
      environment: "production",
      commitSha: "abc123",
      rateLimitConfigured: false,
      rateLimitFailClosed: true,
      isManagedDeployment: true,
    }),
  });
  assert.equal(health.status, "not-ready");
  assert.equal(health.checks.distributedRateLimit, "missing");
});

test("managed deployment remains available in explicit memory fallback mode", () => {
  const health = readHealthUseCase({
    snapshot: () => ({
      environment: "production",
      commitSha: "abc123",
      rateLimitConfigured: false,
      rateLimitFailClosed: false,
      isManagedDeployment: true,
    }),
  });
  assert.equal(health.status, "degraded");
  assert.equal(health.checks.distributedRateLimit, "memory-fallback");
});

test("production health fails closed when bundled typography assets are unavailable", () => {
  const health = readHealthUseCase({
    snapshot: () => ({
      environment: "production",
      commitSha: "abc123",
      rateLimitConfigured: true,
      rateLimitFailClosed: true,
      isManagedDeployment: true,
    }),
  }, { typographyAssets: "missing" });
  assert.equal(health.status, "not-ready");
  assert.equal(health.checks.typographyAssets, "missing");
  assert.equal(health.checks.distributedRateLimit, "ok");
});

test("managed route admission remains usable with memory fallback", async () => {
  const previous = {
    vercelEnvironment: process.env.VERCEL_ENV,
    upstashUrl: process.env.UPSTASH_REDIS_REST_URL,
    upstashToken: process.env.UPSTASH_REDIS_REST_TOKEN,
    failClosed: process.env.RATE_LIMIT_FAIL_CLOSED,
  };
  try {
    process.env.VERCEL_ENV = "production";
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    process.env.RATE_LIMIT_FAIL_CLOSED = "false";

    const request = new NextRequest("https://verve.example/api/test", {
      headers: { "x-forwarded-for": "203.0.113.10" },
    });
    const config = { routeKey: "fallback-test", maxRequests: 5, windowMs: 60_000, maxConcurrent: 1 };
    assert.equal(await checkRateLimit(request, config), null);

    process.env.RATE_LIMIT_FAIL_CLOSED = "true";
    assert.equal(await checkRateLimit(request, config), null);
  } finally {
    for (const [name, value] of Object.entries({
      VERCEL_ENV: previous.vercelEnvironment,
      UPSTASH_REDIS_REST_URL: previous.upstashUrl,
      UPSTASH_REDIS_REST_TOKEN: previous.upstashToken,
      RATE_LIMIT_FAIL_CLOSED: previous.failClosed,
    })) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("structured progress logs keep metrics and redact untrusted payload fields", () => {
  const originalInfo = console.info;
  let logged = "";
  console.info = (message?: unknown) => { logged = String(message); };
  try {
    new StructuredLogProgressPublisher("request-123").publish({
      event: "stage_done",
      stageId: "03",
      data: {
        id: "03",
        name: "Design Plan",
        reason: "private provider response",
        brief: "confidential launch",
        apiKey: "sk-secret",
        code: "<secret />",
        checkpoint: { private: true },
        extra: { signature: "Confidential Brand", score: 84, readiness: 91 },
      },
    });
  } finally {
    console.info = originalInfo;
  }
  assert.match(logged, /request-123/);
  assert.match(logged, /\"score\":84/);
  assert.match(logged, /\"readiness\":91/);
  assert.doesNotMatch(logged, /confidential|sk-secret|secret|checkpoint|signature/i);
});

test("every public demo is a complete, runnable native project", () => {
  assert.equal(PUBLIC_DEMOS.length, 6);
  const structuralCells = new Set<string>();
  for (const demo of PUBLIC_DEMOS) {
    assert.equal(demo.result.project.framework, "html", demo.id);
    assert.ok(demo.result.project.files.length >= 5, demo.id);
    assert.ok(demo.result.project.files.some((file) => file.path === "ASSETS.md"), demo.id);
    assert.equal(demo.receipt.tests.criticalAccessibility, 0, demo.id);
    assert.equal(demo.receipt.tests.horizontalOverflow, 0, demo.id);
    assert.equal(demo.meetsMeasuredDiversityFloor, demo.receipt.nearestExampleDistance >= 0.5, demo.id);
    assert.equal(demo.receipt.nearestExampleDistance, demo.receipt.measurement.nearestMeasuredExampleDistance, demo.id);
    assert.equal(demo.receipt.nearestExampleDistance, Math.min(...Object.values(demo.receipt.measurement.platformDistances).filter((distance): distance is number => typeof distance === "number")), demo.id);
    structuralCells.add(`${demo.receipt.direction.topology}/${demo.receipt.direction.opening}/${demo.receipt.direction.navigation}`);
    const validation = validateGeneratedProject(demo.result.project);
    assert.equal(validation.failed, 0, `${demo.id}: ${JSON.stringify(validation.checks)}`);
    assert.equal(validation.checks.find((item) => item.id === "first-viewport-contract")?.status, "pass", demo.id);
    assert.match(buildHtmlPreviewDocument(demo.result.project, `${demo.id}-probe`), new RegExp(`${demo.id}-probe`));
    assert.ok(statSync(join(process.cwd(), "public", "demo-assets", "screenshots", `${demo.id}.jpg`)).size > 20_000, `${demo.id} requires a real frozen gallery screenshot`);
  }
  assert.equal(structuralCells.size, 6);
});

test("result sharing publishes bounded evidence without the private brief", () => {
  const input = normalizeResultShareInput({
    projectName: "Cairo restaurant\nprivate direction",
    framework: "html",
    score: 145,
    grade: "a",
    engineeringScore: -4,
  });
  const text = buildResultShareText(input);
  assert.equal(input.score, 100);
  assert.equal(input.engineeringScore, 0);
  assert.doesNotMatch(text, /API key|Design brief/i);
  assert.match(text, /Cairo restaurant private direction/);
  assert.match(text, /verve-dev\.vercel\.app/);
  assert.equal(buildResultCardFilename("Cairo Restaurant"), "cairo-restaurant-verve-score.png");
  assert.match(buildFeedbackUrl(), /github\.com\/Almotasembellahawwad\/Verve\/issues\/new/);
});

test("OpenRouter uses one gateway-managed free fallback chain", () => {
  assert.deepEqual(buildOpenRouterModelChain("openai/gpt-oss-20b:free"), [
    "openai/gpt-oss-20b:free",
    "openrouter/free",
  ]);
  assert.deepEqual(buildOpenRouterModelChain("openrouter/free"), [
    "openrouter/free",
    "openai/gpt-oss-20b:free",
  ]);
  assert.deepEqual(buildOpenRouterModelChain("paid/model"), ["paid/model"]);
  assert.equal(openRouterDeadline(35_000), 35_000);
  assert.equal(openRouterDeadline(5_000), 15_000);
  assert.equal(openRouterDeadline(120_000), 90_000);
});

test("OpenRouter sends modern completion, fallback, reasoning, and structured-output controls", async () => {
  const originalFetch = globalThis.fetch;
  let body: Record<string, unknown> = {};
  globalThis.fetch = async (_input, init) => {
    body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({
      model: "openai/gpt-oss-20b:free",
      choices: [{ finish_reason: "stop", message: { content: '{"ok":true}' } }],
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };

  try {
    const adapter = createAdapter("openrouter", "test-key", "openai/gpt-oss-20b:free");
    const output = await adapter.complete([{ role: "user", content: "Return JSON" }], {
      maxTokens: 1000,
      reasoningEffort: "low",
      responseFormat: {
        name: "fixture",
        schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
      },
    });
    assert.equal(output, '{"ok":true}');
    assert.deepEqual(body.models, ["openai/gpt-oss-20b:free", "openrouter/free"]);
    assert.equal(body.max_tokens, undefined);
    assert.equal(body.max_completion_tokens, 3000);
    assert.deepEqual(body.reasoning, { effort: "low", exclude: true });
    assert.equal((body.response_format as { type?: string }).type, "json_schema");
    assert.equal((body.provider as { require_parameters?: boolean }).require_parameters, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("new provider models are opt-in and older defaults stay available", () => {
  assert.equal(DEFAULT_MODEL.anthropic, "claude-sonnet-4-6");
  assert.equal(DEFAULT_MODEL.openai, "gpt-5.6-terra");
  assert.equal(DEFAULT_MODEL.gemini, "gemini-3.7-flash");
  for (const [provider, model] of [
    ["anthropic", "claude-opus-5-5"],
    ["openai", "gpt-6-astra"],
    ["openai", "gpt-6-sol"],
    ["openai", "gpt-6-luna"],
    ["gemini", "gemini-3.8-flash"],
  ] as const) {
    assert.ok(PROVIDER_MODELS[provider].some((entry) => entry.id === model));
    assert.notEqual(DEFAULT_MODEL[provider], model);
  }
  assert.equal(isReasoningModel("gpt-6-astra"), true);
  assert.equal(isReasoningModel("gpt-6-sol"), true);
  assert.equal(isReasoningModel("gpt-6-luna"), true);
  assert.equal(isReasoningModel("gpt-5.6-terra"), true);
  assert.equal(isReasoningModel("gpt-4o-mini"), false);
  const astra = buildOpenAIResponseParams("gpt-6-astra", [{ role: "user", content: "Build a site" }], {
    maxTokens: 16_000,
    reasoningEffort: "none",
  });
  assert.equal(astra.max_output_tokens, 24_000);
  assert.deepEqual(astra.reasoning, { effort: "low" });
  const sol = buildOpenAIResponseParams("gpt-6-sol", [{ role: "user", content: "Build a site" }], { maxTokens: 16_000, reasoningEffort: "none" });
  const luna = buildOpenAIResponseParams("gpt-6-luna", [{ role: "user", content: "Build a site" }], { maxTokens: 16_000, reasoningEffort: "none" });
  assert.equal(sol.max_output_tokens, 24_000);
  assert.equal(luna.max_output_tokens, 20_000);
  assert.deepEqual(sol.reasoning, { effort: "none" });
  assert.deepEqual(luna.reasoning, { effort: "none" });
});

test("Claude Opus 5.5 omits sampling, budgets thinking, and never accepts partial output", () => {
  const request = buildAnthropicRequest("claude-opus-5-5", [{ role: "user", content: "Build a site" }], {
    maxTokens: 16_000,
    reasoningEffort: "none",
    temperature: 0.35,
  });
  assert.equal(request.max_tokens, 24_000);
  assert.deepEqual(request.output_config, { effort: "low" });
  assert.equal(request.temperature, undefined);
  const legacy = buildAnthropicRequest("claude-sonnet-4-6", [{ role: "user", content: "Build a site" }], {
    maxTokens: 4000,
    temperature: 0.35,
  });
  assert.equal(legacy.max_tokens, 4000);
  assert.equal(legacy.temperature, 0.35);
  const response = {
    stop_reason: "end_turn",
    content: [
      { type: "thinking", thinking: "", signature: "test" },
      { type: "text", text: "Complete result", citations: null },
    ],
  } as unknown as Parameters<typeof completedAnthropicResponseText>[0];
  assert.equal(completedAnthropicResponseText(response, "claude-opus-5-5"), "Complete result");
  assert.throws(() => completedAnthropicResponseText({ ...response, stop_reason: "max_tokens" }, "claude-opus-5-5"), /incomplete response/i);
});

test("Gemini 3.8 Flash drops unsupported sampling without changing older models", () => {
  assert.deepEqual(buildGeminiGenerationConfig("gemini-3.8-flash", { maxTokens: 12_000, temperature: 0.5 }), {
    maxOutputTokens: 12_000,
  });
  assert.deepEqual(buildGeminiGenerationConfig("gemini-3.7-flash", { maxTokens: 12_000, temperature: 0.5 }), {
    maxOutputTokens: 12_000,
  });
  assert.deepEqual(buildGeminiGenerationConfig("gemini-3.5-flash", { maxTokens: 12_000, temperature: 0.5 }), {
    maxOutputTokens: 12_000,
    temperature: 0.5,
  });
  const response = {
    candidates: [{ finishReason: "STOP" }],
    text: () => "Complete result",
  } as unknown as Parameters<typeof completedGeminiResponseText>[0];
  assert.equal(completedGeminiResponseText(response, "gemini-3.8-flash"), "Complete result");
  assert.throws(() => completedGeminiResponseText({
    ...response,
    candidates: [{ ...response.candidates![0], finishReason: FinishReason.MAX_TOKENS }],
  }, "gemini-3.8-flash"), /incomplete response/i);
});

test("OpenAI Responses requests activate strict structured outputs", () => {
  const params = buildOpenAIResponseParams("gpt-5.6-terra", [{ role: "user", content: "Return JSON" }], {
    maxTokens: 14_000,
    reasoningEffort: "low",
    responseFormat: {
      name: "fixture",
      schema: {
        type: "object",
        additionalProperties: false,
        properties: { ok: { type: "boolean" } },
        required: ["ok"],
      },
    },
  });

  assert.equal(params.max_output_tokens, 21_000);
  assert.deepEqual(params.reasoning, { effort: "low" });
  assert.deepEqual(params.text, {
    verbosity: "low",
    format: {
      type: "json_schema",
      name: "fixture",
      schema: {
        type: "object",
        additionalProperties: false,
        properties: { ok: { type: "boolean" } },
        required: ["ok"],
      },
      strict: true,
    },
  });
});

test("OpenAI Responses never accepts partial output as a completed artifact", () => {
  assert.throws(() => completedOpenAIResponseText({
    status: "incomplete",
    incomplete_details: { reason: "max_output_tokens" },
    error: null,
    output: [],
    output_text: '{"partial":',
  }, "gpt-5.6-terra"), /incomplete response/i);

  const classified = classifyError(new ProviderResponseError("partial", "incomplete"));
  assert.deepEqual(classified, { code: "PROVIDER_ERROR", status: 502 });
});

test("OpenAI Chat Completions requests use the same strict JSON contract", () => {
  assert.deepEqual(buildOpenAIChatResponseFormat({
    name: "fixture",
    schema: {
      type: "object",
      additionalProperties: false,
      properties: { ok: { type: "boolean" } },
      required: ["ok"],
    },
  }), {
    type: "json_schema",
    json_schema: {
      name: "fixture",
      schema: {
        type: "object",
        additionalProperties: false,
        properties: { ok: { type: "boolean" } },
        required: ["ok"],
      },
      strict: true,
    },
  });
});

test("Fast local analysis preserves an Arabic Cairo restaurant brief", () => {
  const analysis = analyzeBriefLocally("اريد موقع لمطعم في القاهرة");
  assert.equal(analysis.industry, "Food & Hospitality");
  assert.equal(analysis.rawBrief, "اريد موقع لمطعم في القاهرة");
  assert.ok(analysis.constraints.includes("Arabic-first content with correct RTL behavior"));
  assert.ok(analysis.constraints.includes("Cairo context supplied by the brief"));

  const plan = generateDesignPlanLocally(analysis);
  assert.equal(plan.signatureElement.name, "The Table Route");
  assert.ok(plan.layoutConcept.length > 80);
  assert.ok(plan.colorPalette.length >= 3);
  assert.deepEqual(plan.referencesSampled, []);
});

test("Media Gate distinguishes image-dependent briefs from interface-led products", () => {
  const restaurant = assessMediaRequirement(analyzeBriefLocally("اريد موقع لمطعم في القاهرة"));
  assert.equal(restaurant.level, "required");
  assert.equal(restaurant.minimumAssets, 3);
  assert.match(buildMediaReadinessWarnings(restaurant, 0)[0], /^BLOCKING: Media Gate/);

  const analytics = assessMediaRequirement(analyzeBriefLocally("Analytics dashboard for engineering teams"));
  assert.equal(analytics.level, "avoid");
  assert.equal(analytics.minimumAssets, 0);
  assert.deepEqual(buildMediaReadinessWarnings(analytics, 0), []);
});

test("asset sourcing exposes a readiness gate without requiring a Pexels key", async () => {
  const assets = await sourceAssets(analyzeBriefLocally("Architecture portfolio in London"));
  assert.equal(assets.mediaRequirement.level, "required");
  assert.equal(assets.photos.length, 0);
  assert.equal(assets.readinessWarnings.length, 1);
  assert.match(assets.assetSummary, /MEDIA POLICY: REQUIRED/);
});

test("owned media satisfies the deterministic asset contract without sending binary data to the provider", async () => {
  const manifest = [{ path: "assets/dining-room.webp", url: "./assets/dining-room.webp", kind: "image" as const, mediaType: "image/webp" as const, alt: "Dining room at dusk" }];
  const assets = await sourceAssets(analyzeBriefLocally("Restaurant website in Cairo"), undefined, { name: "Maeda", colors: ["#14130F"] }, manifest);
  assert.equal(assets.photos[0]?.url, "./assets/dining-room.webp");
  assert.match(assets.assetSummary, /Brand name: Maeda/);
  assert.match(assets.assetSummary, /\.\/assets\/dining-room\.webp/);
});

test("local binary assets are attached to projects and hydrated only inside previews", () => {
  const project = buildRecoveryProject("Owned media fixture", "html", "test");
  const asset: LocalOwnedAsset = { path: "assets/room.webp", kind: "image", mediaType: "image/webp", alt: "Room", content: "AAAA", encoding: "base64", byteSize: 3 };
  const attached = attachOwnedAssets(project, [asset]);
  assert.equal(attached.files.at(-1)?.encoding, "base64");
  assert.match(replaceOwnedAssetReferences('<img src="./assets/room.webp">', attached.files), /^<img src="data:image\/webp;base64,AAAA">$/);

  const reactProject = { ...project, framework: "react" as const, files: [] };
  const reactAttached = attachOwnedAssets(reactProject, [asset]);
  assert.equal(reactAttached.files[0]?.path, "public/assets/room.webp");
  assert.match(replaceOwnedAssetReferences('<img src="/assets/room.webp">', reactAttached.files), /^<img src="data:image\/webp;base64,AAAA">$/);
});

test("Template Diversity Gate rejects Verve's repeated editorial house recipe", () => {
  const repeated = inspectDesignDiversity(`<style>.hero{min-height:100vh}.hero h1{font-size:clamp(5rem,11vw,12rem)}.hero h1 em{font-family:Georgia,serif;font-style:italic}.one{min-height:90vh}.two{min-height:90vh}.three{min-height:90vh}</style><section class="hero"><h1>One <em>phrase</em></h1></section>`);
  assert.equal(repeated.passed, false);
  assert.equal(repeated.scoreCap, 84);
  assert.ok(repeated.fingerprints.length >= 1);

  const ledger = inspectDesignDiversity(`<main class="ledger"><table><tbody><tr><td>Source</td></tr></tbody></table></main>`);
  assert.equal(ledger.passed, true);

  const renamedRegister = `<style>
    .hero-grid{display:grid;grid-template-columns:repeat(12,minmax(0,1fr))}
    .hero h1{font-size:clamp(3rem,6vw,5rem)}
    .case-margin{writing-mode:vertical-rl}
    .path-row{border-top:1px solid #777}
    .process-image{width:100vw}
    .private-folio{background:#101214}
  </style><main><section class="hero"><div class="hero-grid"><h1>Clear next step</h1><aside class="case-margin">Case path</aside></div></section><ol><li class="path-row"><span>01</span></li><li class="path-row"><span>02</span></li></ol><figure class="process-image"></figure><section class="private-folio">Close</section></main>`;
  const structure = inferDesignStructure(renamedRegister);
  assert.equal(structure.topologyFamily, "editorial-register");
  const detectedRegister = inspectDesignDiversity(renamedRegister);
  assert.equal(detectedRegister.passed, false);
  assert.equal(detectedRegister.scoreCap, 78);
  assert.ok(detectedRegister.fingerprints.some((item) => /editorial register/i.test(item)));
});

test("Creative quality repair can replace a repeated structural recipe", async () => {
  let repairPrompt = "";
  const fakeAdapter: LLMAdapter = {
    async complete(messages) {
      repairPrompt = messages[0]?.content ?? "";
      return `<!doctype html><html><head><meta charset="utf-8"><style>
        body{margin:0;font:16px Arial,sans-serif;color:#171717;background:#f4f1e9}
        main{max-width:72rem;margin:auto;padding:3rem}.catalog{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:2rem}
        @media(max-width:700px){.catalog{grid-template-columns:1fr}}
        @media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
      </style></head><body><main><h1>Employment guidance</h1><div class="catalog"><article><h2>Understand the issue</h2></article><article><h2>Choose a next step</h2></article></div></main></body></html>`;
    },
  };
  const repeated = `<!doctype html><html><head><style>
    .hero-grid{display:grid;grid-template-columns:repeat(12,minmax(0,1fr))}
    .hero h1{font-size:clamp(3rem,6vw,5rem)}.case-margin{writing-mode:vertical-rl}
    .path-row{border-top:1px solid #777}.process-image{width:100vw}.private-folio{background:#101214}
  </style></head><body><main><section class="hero"><div class="hero-grid"><h1>Clear next step</h1><aside class="case-margin">Case path</aside></div></section><ol><li class="path-row"><span>01</span></li><li class="path-row"><span>02</span></li></ol><figure class="process-image"></figure><section class="private-folio">Close</section></main></body></html>`;

  const quality = await runCodeQualityLoop(fakeAdapter, repeated, "", "html", true);
  assert.equal(quality.wasRepaired, true);
  assert.match(repairPrompt, /Template Diversity Gate/i);
  assert.match(quality.code, /class="catalog"/);
});

test("Fast archetype scoring treats an individual employment law firm as authority with care", () => {
  const analysis = analyzeBriefLocally("Employment law firm for individual clients facing discrimination or unfair dismissal. Must feel trustworthy, confidential, and on their side.");
  const archetype = resolveArchetypeLocally(analysis);
  assert.equal(archetype.primaryArchetype, "ruler");
  assert.equal(archetype.secondaryArchetype, "caregiver");
  assert.match(archetype.designConstraints, /SECONDARY TENSION: (?:The )?Caregiver/);
});

test("OpenRouter Fast mode survives a failed Direction Board call and still assembles the project", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    if (calls === 1) {
      return new Response(JSON.stringify({ error: { code: 503, message: "Provider unavailable" } }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({
      model: "openai/gpt-oss-20b:free",
      choices: [{
        finish_reason: "stop",
        message: {
          content: `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>مطعم في القاهرة</title><style>body{margin:0;background:#17100d;color:#fff2d8;font:16px Arial,sans-serif}main{padding:clamp(24px,8vw,96px)}a{color:#fff2d8}@media(prefers-reduced-motion:reduce){*{animation:none!important}}</style></head><body><main><h1>مطعم في القاهرة</h1><p>تفاصيل القائمة والحجز قريباً.</p><a href="#contact">استفسر عن الحجز</a><section id="contact"><h2>الحجز</h2><p>بيانات التواصل قيد التحقق.</p></section></main></body></html>`,
        },
      }],
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };

  try {
    const result = await runPipeline({
      brief: "اريد موقع لمطعم في القاهرة",
      framework: "html",
      mode: "fast",
      provider: "openrouter",
      model: "openai/gpt-oss-20b:free",
      apiKey: "test-key",
    });
    assert.equal(calls, 2, "local brief analysis must not spend an OpenRouter request");
    assert.equal(result.briefAnalysis.industry, "Food & Hospitality");
    assert.match(result.designPlan.rawPlan, /Creative Engine v3 plan derived from direction board/);
    assert.equal(result.project.framework, "html");
    assert.equal(result.project.readiness.status, "blocked");
    assert.ok(result.project.warnings.some((warning) => warning.includes("Media Gate requires")));
    assert.match(result.project.files.find((file) => file.path === "index.html")?.content ?? "", /مطعم في القاهرة/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("pipeline checkpoints are bounded and tied to the exact local input", () => {
  const input = {
    brief: "A Cairo restaurant with Arabic-first reservations",
    framework: "html",
    mode: "fast" as const,
  };
  const analysis = analyzeBriefLocally(input.brief);
  const plan = generateDesignPlanLocally(analysis);
  const checkpoint = createPipelineCheckpoint(input, "04", analysis, plan);

  assert.equal(isPipelineCheckpoint(checkpoint), true);
  assert.equal(checkpointMatchesInput(checkpoint, input), true);
  assert.equal(checkpointMatchesInput(checkpoint, { ...input, brief: `${input.brief} changed` }), false);
  assert.equal(isPipelineCheckpoint({ ...checkpoint, completedStage: "04", designPlan: undefined }), false);
  assert.equal(isPipelineCheckpoint({ ...checkpoint, briefAnalysis: { ...analysis, subject: "x".repeat(501) } }), false);
});

test("stage 04 resume retries code generation without another model plan call", async () => {
  const originalFetch = globalThis.fetch;
  const baseInput = {
    brief: "اريد موقع لمطعم في القاهرة مع حجز واضح",
    framework: "html",
    mode: "fast" as const,
    provider: "openrouter" as const,
    model: "openai/gpt-oss-20b:free",
    apiKey: "test-key",
  };
  let calls = 0;
  let savedCheckpoint: PipelineCheckpoint | undefined;
  globalThis.fetch = async () => {
    calls++;
    return new Response(JSON.stringify({ error: { code: 503, message: "Provider unavailable" } }), {
      status: 503,
      headers: { "Content-Type": "application/json" },
    });
  };

  try {
    await assert.rejects(
      () => runPipeline({
        ...baseInput,
        onEvent(event) {
          if (event.event === "checkpoint" && isPipelineCheckpoint(event.data.checkpoint)) {
            savedCheckpoint = event.data.checkpoint;
          }
        },
      }),
      /Provider unavailable/
    );
    assert.equal(calls, 2, "the first run attempted plan and code");
    assert.equal(savedCheckpoint?.completedStage, "04");

    calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return new Response(JSON.stringify({
        model: "openai/gpt-oss-20b:free",
        choices: [{
          finish_reason: "stop",
          message: {
            content: `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>مطعم القاهرة</title><style>body{font:16px Arial;background:#17100d;color:#fff2d8}@media(prefers-reduced-motion:reduce){*{animation:none!important}}</style></head><body><main><h1>مطعم القاهرة</h1></main></body></html>`,
          },
        }],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    };

    const resumed = await runPipeline({ ...baseInput, checkpoint: savedCheckpoint });
    assert.equal(calls, 1, "resume must spend only the code-generation call");
    assert.equal(resumed.project.framework, "html");
    assert.match(resumed.generatedCode.code, /مطعم القاهرة/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("blocklist does not infer a compound visual cliché from two generic CSS words", () => {
  const result = runBlocklistFilter(".hero-heading { font-weight: 700; }");
  assert.equal(result.matches.some((match) => match.id === "type-002"), false);
});

test("project engine assembles a runnable Next.js file contract", () => {
  const analysis = {
    subject: "Precision Architecture Studio",
    audience: "Property developers",
    primaryJob: "Book a consultation",
    tone: "measured and architectural",
    industry: "Architecture",
    constraints: [],
    rawBrief: "Architecture studio",
  } as BriefAnalysis;
  const plan = {
    colorPalette: [
      { name: "Ink", hex: "#111111", role: "background" },
      { name: "Paper", hex: "#f5f2ea", role: "text" },
      { name: "Signal", hex: "#ff5a36", role: "accent" },
    ],
    typePairing: { display: "Arial", body: "Arial", rationale: "System reliability" },
    layoutConcept: "A clear editorial sequence with an intentional closing consultation section.",
    signatureElement: { name: "Measured edge", description: "A single calibrated edge.", implementation: "CSS border", justification: "Fits architectural precision." },
    referencesSampled: [],
  } as unknown as DesignPlan;
  const project = buildGeneratedProject(
    {
      framework: "nextjs",
      componentName: "StudioPage",
      imports: [],
      setupNotes: "",
      code: "export default function StudioPage() { return <main><h1>Studio</h1></main>; }",
    },
    analysis,
    plan
  );

  const paths = project.files.map((entry) => entry.path);
  assert.ok(paths.includes("app/page.tsx"));
  assert.ok(paths.includes("app/layout.tsx"));
  assert.ok(paths.includes("package.json"));
  assert.ok(paths.includes("tsconfig.json"));
  assert.ok(paths.includes("README.md"));
  assert.equal(project.entryFile, "app/page.tsx");
  assert.equal(project.readiness.status, "review-required");
  assert.ok(project.warnings.some((warning) => warning.includes("Reduced-motion")));
});

test("multi-file delivery is assembled once and evaluated as one source surface", () => {
  const analysis = {
    subject: "Multi-route tool",
    audience: "Operators",
    primaryJob: "Inspect a work queue",
    tone: "direct",
    industry: "Operations",
    constraints: [],
    rawBrief: "A multi-route operations tool",
  } as BriefAnalysis;
  const plan = {
    colorPalette: [{ name: "Ink", hex: "#111111", role: "text" }],
    typePairing: { display: "Arial", body: "Arial", rationale: "Local system typography." },
    layoutConcept: "A compact task surface with one inspection route.",
    signatureElement: { name: "Task lens", description: "A focused task lens.", implementation: "Semantic region", justification: "Keeps the operation visible." },
    referencesSampled: [],
  } as unknown as DesignPlan;
  const generated = {
    framework: "react",
    componentName: "App",
    imports: [],
    setupNotes: "",
    entryPath: "src/App.tsx",
    code: "export default function App(){return <main><h1>Task lens</h1></main>}",
    files: [
      { path: "src/App.tsx", language: "tsx", content: "export default function App(){return <main><h1>Task lens</h1></main>}" },
      { path: "src/index.css", language: "css", content: "main{display:grid}@media(prefers-reduced-motion:reduce){*{animation:none}}" },
      { path: "index.html", language: "html", content: '<!doctype html><html><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>' },
    ],
  };

  const delivered = generatedSourceText(generated);
  assert.match(delivered, /src\/index\.css/);
  assert.match(delivered, /prefers-reduced-motion/);
  const project = buildGeneratedProject(generated, analysis, plan);
  assert.equal(project.files.filter((entry) => entry.path === "index.html").length, 1);
  assert.equal(project.files.filter((entry) => entry.path === "src/index.css").length, 1);
  assert.ok(project.files.some((entry) => entry.path === "ASSETS.md"));
});

test("supporting source validation cannot hide unsafe policy violations", () => {
  const issues = inspectSupportingSource(
    'export function Widget(){return <section dangerouslySetInnerHTML={{__html:"<b>unsafe</b>"}} />}',
    "src/components/Widget.tsx",
    "react",
    "A safe component"
  );
  assert.ok(issues.some((issue) => issue.includes("src/components/Widget.tsx")));
  assert.ok(issues.some((issue) => issue.includes("Unsafe HTML injection")));
});

test("project risk scan rejects deceptive form behavior", () => {
  const warnings = inspectProductionRisks(`<form><button>Send</button></form><script>alert('Success — sent')</script>`);
  assert.ok(warnings.some((warning) => warning.includes("submission contract")));
  assert.ok(warnings.some((warning) => warning.includes("simulated")));
});

test("Live Sandbox is limited to HTML and lightweight React", () => {
  assert.equal(supportsLiveSandbox("html"), true);
  assert.equal(supportsLiveSandbox("react"), true);
  assert.equal(supportsLiveSandbox("nextjs"), false);
  assert.equal(liveSandboxTemplate("html"), "static");
  assert.equal(liveSandboxTemplate("react"), "react");
  assert.throws(() => liveSandboxTemplate("nextjs"), /does not run full nextjs/);
});

test("native HTML preview inlines local files without mutating the exported project", () => {
  const base = buildRecoveryProject("Native HTML preview fixture", "html", "test");
  const project = {
    ...base,
    files: [
      {
        ...base.files[0],
        content: '<!doctype html><html><head><link rel="stylesheet" href="./styles.css"></head><body><main>Preview</main><script src="script.js"></script></body></html>',
      },
      { path: "styles.css", content: "main { color: tomato; }", language: "css", role: "source" as const },
      { path: "script.js", content: "window.previewReady = true;", language: "javascript", role: "source" as const },
    ],
  };
  const originalHtml = project.files[0].content;
  const preview = buildHtmlPreviewDocument(project, "native-probe");

  assert.match(preview, /data-verve-source="styles\.css"/);
  assert.match(preview, /main \{ color: tomato; \}/);
  assert.match(preview, /data-verve-source="script\.js"/);
  assert.match(preview, /window\.previewReady = true/);
  assert.match(preview, /data-verve-render-probe/);
  assert.match(preview, /native-probe/);
  assert.doesNotMatch(preview, /href="\.\/styles\.css"/);
  assert.equal(project.files[0].content, originalHtml);
});

test("HTML project splitting accepts irregular end tags without regex filtering", () => {
  const split = splitHtmlEntry(`<!doctype html><html><head>
    <style data-note="a>b">main { color: tomato; }</style\t\n ignored>
    <script type="application/ld+json">{"name":"Verve"}</script>
  </head><body><main>Safe structure</main>
    <script data-note="a>b">window.ready = true;</script \t\n ignored>
    <script src="./vendor.js"></script>
  </body></html>`);

  assert.match(split.css, /main \{ color: tomato; \}/);
  assert.match(split.javascript, /window\.ready = true/);
  assert.match(split.html, /href="\.\/styles\.css"/);
  assert.match(split.html, /src="\.\/script\.js"/);
  assert.match(split.html, /type="application\/ld\+json"/);
  assert.match(split.html, /src="\.\/vendor\.js"/);
  assert.doesNotMatch(split.html, /data-note="a>b">window\.ready/);

  const joinedBoundary = splitHtmlEntry("<scr<style>.x{color:red}</style>ipt>not a script</scr" + "ipt>");
  assert.doesNotMatch(joinedBoundary.html, /<script>not a script/i);
});

test("native HTML preview handles quoted brackets and escapes raw-text end tags", () => {
  const base = buildRecoveryProject("Structural preview fixture", "html", "test");
  const project = {
    ...base,
    files: [
      {
        ...base.files[0],
        content: '<!doctype html><html><head><link data-note="a>b" href="./styles.css" rel="preload stylesheet"></head><body><main>Preview</main><script data-note="a>b" type="module" src="script.js"></script\t\n ignored></body></html>',
      },
      { path: "styles.css", content: 'main::after { content: "</STYLE >"; }', language: "css", role: "source" as const },
      { path: "script.js", content: 'window.closingTag = "</ScRiPt >";', language: "javascript", role: "source" as const },
    ],
  };

  const preview = buildHtmlPreviewDocument(project, "structural-probe");
  assert.match(preview, /data-verve-source="styles\.css"/);
  assert.match(preview, /data-verve-source="script\.js"/);
  assert.match(preview, /<\\\/STYLE >/);
  // The module source now lives inside an encoded import-map data URL, not a
  // second inline module identity. Its raw closing tag cannot terminate HTML.
  assert.ok(preview.includes(encodeURIComponent('window.closingTag = "</ScRiPt >";')));
  assert.doesNotMatch(preview, /window\.closingTag = "<\/ScRiPt >"/);
  assert.doesNotMatch(preview, /href="\.\/styles\.css"/);
  assert.doesNotMatch(preview, /src="script\.js"/);
});

test("Render Gate instrumentation stays ephemeral and supports HTML and React previews", () => {
  const htmlProject = buildRecoveryProject("Render probe fixture", "html", "test");
  const originalHtml = htmlProject.files[0].content;
  const htmlFiles = instrumentSandboxFiles(htmlProject, "probe-html");
  assert.match(htmlFiles["/index.html"].code, /__verve_render_probe\.js/);
  assert.match(htmlFiles["/__verve_render_probe.js"].code, /parent\.postMessage/);
  assert.match(htmlFiles["/__verve_render_probe.js"].code, /data-verve-primary-action/);
  assert.match(htmlFiles["/__verve_render_probe.js"].code, /functional-visual-fulfillment/);
  assert.match(htmlFiles["/__verve_render_probe.js"].code, /rendered-composition-realization/);
  assert.match(htmlFiles["/__verve_render_probe.js"].code, /Opening size is not scored/);
  assert.equal(htmlProject.files[0].content, originalHtml);

  const reactProject = {
    ...htmlProject,
    framework: "react" as const,
    entryFile: "src/App.tsx",
    files: [
      { path: "src/main.tsx", content: "import App from './App';", language: "tsx", role: "source" as const },
      { path: "src/App.tsx", content: "export default function App(){ return <main />; }", language: "tsx", role: "source" as const },
    ],
  };
  const reactFiles = instrumentSandboxFiles(reactProject, "probe-react");
  assert.match(reactFiles["/src/main.tsx"].code, /import "\.\/__verve_render_probe"/);
  assert.match(reactFiles["/src/__verve_render_probe.js"].code, /horizontal-overflow/);
});

test("Render Gate accepts only reports for the active probe", () => {
  const fingerprint = { occupancyGrid: Array(144).fill(0), typographyScale: [0, 0, 1, 0, 0, 0], colorHistogram: [], mediaCoverage: 0, interactionDensity: 0, roundedness: 0, sectionRhythm: [], routeCount: 1 };
  const report = {
    source: "verve-render-gate",
    probeId: "active",
    sequence: 1,
    viewport: { width: 360, height: 640, documentWidth: 420 },
    checks: [{ id: "horizontal-overflow", title: "Rendered mobile width", status: "fail", message: "Overflow" }],
    fingerprint,
  };
  assert.equal(isRenderGateReport(report, "active"), true);
  assert.equal(isRenderGateReport(report, "other"), false);
  assert.equal(isRenderGateReport({ ...report, checks: [{ ...report.checks[0], status: "unknown" }] }, "active"), false);
  const withFirstViewport = { ...report, firstViewport: { taskSignalCount: 2, taskCoverage: 1, informationSalience: 0.8, primaryActionVisible: true, actionClarity: 1, scrollCost: 0, score: 0.95 } };
  assert.equal(isRenderGateReport(withFirstViewport, "active"), true);
  assert.equal(isRenderGateReport({ ...withFirstViewport, firstViewport: { ...withFirstViewport.firstViewport, score: 4 } }, "active"), false);
  const withFunctionalVisual = { ...withFirstViewport, functionalVisual: { score: 0.78, expectedScenes: 4, renderedScenes: 4, fulfilledScenes: 3, requiredLayers: ["type", "media"], observedLayers: ["type", "media"], missingLayers: [], orphanVisualRatio: 0.1, missingAssetSceneIds: [] } };
  assert.equal(isRenderGateReport(withFunctionalVisual, "active"), true);
  assert.equal(isRenderGateReport({ ...withFunctionalVisual, functionalVisual: { ...withFunctionalVisual.functionalVisual, score: 3 } }, "active"), false);
  const withRenderedEvidence = { ...withFunctionalVisual, renderedEvidence: { score: 0.82, coverage: 1, prominence: 0.68, firstViewportCoverage: 1, expected: 4, observed: 4, prominent: 3, missingEvidenceKeys: [], missingCriticalKeys: [], privacy: "numeric-and-hashed-evidence-only" } };
  assert.equal(isRenderGateReport(withRenderedEvidence, "active"), true);
  assert.equal(isRenderGateReport({ ...withRenderedEvidence, renderedEvidence: { ...withRenderedEvidence.renderedEvidence, score: 2 } }, "active"), false);
  assert.equal(isRenderGateReport({ ...withRenderedEvidence, renderedEvidence: { ...withRenderedEvidence.renderedEvidence, missingEvidenceKeys: ["evidence-1"] } }, "active"), false);
  const geometry = { itemCount: 4, columnBands: 2, rowBands: 2, horizontalSpread: 0.7, verticalSpread: 0.6, overlapRatio: 0, boundaryCrossing: 0, dominance: 0.3, depthDensity: 0.2, edgeBias: 0.5, sizeVariation: 0.4, angularCoverage: 1, alignmentConcentration: 0.5, occupiedArea: 0.7, mediaCoverage: 0.3, mediaFragments: 2, internalPan: false };
  const withRenderedComposition = { ...withRenderedEvidence, renderedComposition: { score: 0.76, expectedScenes: 1, observedScenes: 1, realizedScenes: 1, minimumAdjacentDistance: 1, repeatedAdjacentPairs: 0, scenes: [{ sceneKey: "surface-abc123", structure: "modular-matrix", mobileTransform: "focus-and-drawer", markerMatch: true, score: 0.76, geometry }], missingSceneKeys: [], weakSceneKeys: [], privacy: "numeric-and-hashed-composition-only" } };
  assert.equal(isRenderGateReport(withRenderedComposition, "active"), true);
  assert.equal(isRenderGateReport({ ...withRenderedComposition, renderedComposition: { ...withRenderedComposition.renderedComposition, scenes: [{ ...withRenderedComposition.renderedComposition.scenes[0], geometry: { ...geometry, columnBands: 9 } }] } }, "active"), false);
  assert.equal(isRenderGateReport({ ...withRenderedComposition, renderedComposition: { ...withRenderedComposition.renderedComposition, missingSceneKeys: ["private-scene-id"] } }, "active"), false);
});

test("Render Gate requires evidence at 360, 768, and 1440 before passing", () => {
  const fingerprint = { occupancyGrid: Array(144).fill(0), typographyScale: [0, 0, 1, 0, 0, 0], colorHistogram: [], mediaCoverage: 0, interactionDensity: 0, roundedness: 0, sectionRhythm: [], routeCount: 1 };
  const report = (width: number, status: "pass" | "warning" | "fail" = "pass"): RenderGateReport => ({
    source: "verve-render-gate",
    probeId: "matrix",
    sequence: width,
    viewport: { width, height: 900, documentWidth: width },
    checks: [{ id: "horizontal-overflow", title: "Responsive width", status, message: "Measured" }],
    fingerprint,
    firstViewport: { taskSignalCount: 2, taskCoverage: 1, informationSalience: 0.8, primaryActionVisible: true, actionClarity: 1, scrollCost: 0, score: width === 360 ? 0.72 : 0.95 },
    functionalVisual: { score: width === 360 ? 0.68 : 0.9, expectedScenes: 4, renderedScenes: 4, fulfilledScenes: 3, requiredLayers: ["type", "interaction"], observedLayers: ["type", "interaction"], missingLayers: [], orphanVisualRatio: 0.1, missingAssetSceneIds: [] },
    renderedEvidence: { score: width === 360 ? 0.66 : 0.88, coverage: 1, prominence: width === 360 ? 0.44 : 0.78, firstViewportCoverage: 1, expected: 3, observed: 3, prominent: 2, missingEvidenceKeys: [], missingCriticalKeys: [], privacy: "numeric-and-hashed-evidence-only" },
    renderedComposition: { score: width === 360 ? 0.64 : 0.86, expectedScenes: 1, observedScenes: 1, realizedScenes: 1, minimumAdjacentDistance: 1, repeatedAdjacentPairs: 0, scenes: [{ sceneKey: "surface-scene", structure: "split-stage", mobileTransform: "single-column-reorder", markerMatch: true, score: 0.8, geometry: { itemCount: 2, columnBands: width === 360 ? 1 : 2, rowBands: width === 360 ? 2 : 1, horizontalSpread: width === 360 ? 0 : 0.5, verticalSpread: width === 360 ? 0.5 : 0, overlapRatio: 0, boundaryCrossing: 0, dominance: 0.5, depthDensity: 0.2, edgeBias: 0.4, sizeVariation: 0, angularCoverage: 0.5, alignmentConcentration: 0.5, occupiedArea: 0.8, mediaCoverage: 0.4, mediaFragments: 1, internalPan: false } }], missingSceneKeys: [], weakSceneKeys: [], privacy: "numeric-and-hashed-composition-only" },
  });
  let matrix = createRenderEvidenceMatrix();
  matrix = recordRenderEvidence(matrix, report(360));
  matrix = recordRenderEvidence(matrix, report(768));
  assert.equal(matrix.complete, false);
  assert.equal(matrix.status, "collecting");
  matrix = recordRenderEvidence(matrix, report(1440));
  assert.equal(matrix.complete, true);
  assert.equal(matrix.status, "pass");
  assert.equal(matrix.firstViewportScore, 0.72);
  assert.equal(matrix.functionalVisualScore, 0.68);
  assert.equal(matrix.renderedEvidenceScore, 0.66);
  assert.equal(matrix.renderedCompositionScore, 0.64);
  matrix = recordRenderEvidence(matrix, report(768, "fail"));
  assert.equal(matrix.status, "fail");
  assert.equal(matrix.failures, 1);
});

test("visual fingerprint distance includes project route topology", () => {
  const base = { occupancyGrid: Array(144).fill(0), typographyScale: [0, 0, 1, 0, 0, 0], colorHistogram: [], mediaCoverage: 0, interactionDensity: 0, roundedness: 0, sectionRhythm: [1], routeCount: 1 };
  assert.equal(visualFingerprintDistance(base, base), 0);
  assert.ok(visualFingerprintDistance(base, { ...base, routeCount: 5 }) > 0);
});

test("skincare subject evidence overrides a broad Personal Brand classification", () => {
  const result = analyzeCompetitiveField({
    subject: "UK skincare brand launch identity",
    audience: "UK skincare customers",
    primaryJob: "Explain product evidence",
    tone: "Warm and science-informed",
    industry: "Personal Brand",
    constraints: [],
    rawBrief: "A skincare website featuring Norwegian ingredients.",
  });
  assert.equal(result.industry, "Beauty / Skincare");
  assert.equal(result.matched, true);
  assert.ok(result.patterns.some((pattern) => pattern.pattern.includes("percentage result")));
});

test("unsupported quantified claims are blocked without treating CSS percentages as claims", async () => {
  const code = `export default function Page() { return <main><p>87% improvement in 28 days</p><style>{\`.meter { width: 92%; }\`}</style></main>; }`;
  assert.deepEqual(findUnsupportedQuantifiedClaims(code, "A clinically demonstrated skincare launch"), ["87%", "28 days"]);
  assert.deepEqual(findUnsupportedQuantifiedClaims(code, "87% improvement measured in 28 days"), []);

  const fakeAdapter: LLMAdapter = { async complete() { throw new Error("repair disabled"); } };
  const quality = await runCodeQualityLoop(fakeAdapter, code, "", "nextjs", false, "A clinically demonstrated skincare launch");
  assert.ok(quality.issues.some((issue) => issue.includes('Unsupported quantified claim "87%"')));
  assert.equal(quality.issues.some((issue) => issue.includes("92%")), false);

  const warnings = inspectProductionRisks(code, "A clinically demonstrated skincare launch");
  assert.ok(warnings.some((warning) => warning.startsWith("BLOCKING:") && warning.includes("28 days")));
  assert.deepEqual(inspectSupportingSource(".orbit{left:50%;inset:18%}", "styles.css", "html", "A skincare launch"), []);

  const project = buildGeneratedProject(
    { framework: "nextjs", componentName: "Page", imports: [], setupNotes: "", code },
    {
      subject: "Skincare launch",
      audience: "Customers",
      primaryJob: "Explain verified evidence",
      tone: "Warm and precise",
      industry: "Beauty / Skincare",
      constraints: [],
      rawBrief: "A clinically demonstrated skincare launch",
    },
    {
      colorPalette: [{ name: "Ink", hex: "#111111", role: "text" }],
      typePairing: { display: "ui-serif, Georgia, serif", body: "ui-sans-serif, sans-serif", rationale: "Local system stacks" },
      layoutConcept: "An evidence-led page using only verified material.",
      signatureElement: { name: "Evidence line", description: "A verified evidence line.", implementation: "CSS rule", justification: "Keeps proof explicit." },
      referencesSampled: [],
    } as unknown as DesignPlan
  );
  assert.equal(project.readiness.status, "blocked");
  assert.ok(project.readiness.score <= 45);
  const splitProject = buildGeneratedProject(
    {
      framework: "html", componentName: "Site", imports: [], setupNotes: "",
      code: "<!doctype html><html><body><p>Verified context</p></body></html>",
      files: [
        { path: "index.html", language: "html", content: "<!doctype html><html><head><link rel=\"stylesheet\" href=\"styles.css\"></head><body><p>Verified context</p></body></html>" },
        { path: "styles.css", language: "css", content: ".orbit{left:50%;inset:18%;width:100%}" },
      ],
    },
    analyzeBriefLocally("An interior design studio in Abu Dhabi needs a consultation page."),
    { colorPalette: [], typePairing: { display: "Georgia", body: "Arial", rationale: "System fonts" }, layoutConcept: "Consultation page", signatureElement: { name: "Route", description: "A choice", implementation: "Choice", justification: "Helps decisions" }, referencesSampled: [] } as unknown as DesignPlan
  );
  assert.equal(splitProject.warnings.some((warning) => warning.includes('Unsupported quantified claim')), false);
});

test("project validation detects clipping, weak React keys, tiny text and missing font assets", () => {
  const recovery = buildRecoveryProject("Inspection fixture", "html", "test");
  const project = {
    ...recovery,
    framework: "react" as const,
    entryFile: "src/App.tsx",
    files: [{
      path: "src/App.tsx",
      content: `export default function App(){ const rows=[{label:"Same"},{label:"Same"}]; return <main className="app-shell">{rows.map((row)=><span key={row.label}>{row.label}</span>)}<style>{\`.app-shell{overflow:hidden;font-family:"Satoshi"}.note{font-size:9px}\`}</style></main> }`,
      language: "tsx",
      role: "source" as const,
    }],
  };
  const validation = validateGeneratedProject(project);
  for (const id of ["mobile-clipping", "react-keys", "tiny-text", "font-assets"]) {
    assert.ok(validation.checks.some((item) => item.id === id && item.status === "warning"), id);
  }
});

test("static project validation blocks missing local scripts and stylesheets", () => {
  const project = buildRecoveryProject("Missing static resources", "html", "test");
  const validation = validateGeneratedProject({
    ...project,
    files: [{
      path: "index.html", language: "html", role: "source",
      content: '<!doctype html><html><head><link rel="stylesheet" href="styles.css"></head><body><script src="app.js"></script></body></html>',
    }],
  });
  const resources = validation.checks.find((item) => item.id === "local-resources");
  assert.equal(resources?.status, "fail");
  assert.match(resources?.message ?? "", /app\.js/);
  assert.match(resources?.message ?? "", /styles\.css/);
});

test("project validation distinguishes a task-bearing hero from an empty atmospheric opening", () => {
  const recovery = buildRecoveryProject("Opening fixture", "html", "test");
  const functional = {
    ...recovery,
    files: recovery.files.map((file) => file.path === "index.html" ? {
      ...file,
      content: `<!doctype html><html><body><main><section style="min-height:100vh"><h1 data-verve-task="primary-object">Riso Notebook</h1><dl data-verve-task="decision-evidence"><dt>Paper</dt><dd>120gsm recycled</dd></dl><a href="#compare" data-verve-primary-action>Compare all lines</a></section><section id="compare">Comparison</section></main></body></html>`,
    } : file),
  };
  const atmospheric = {
    ...recovery,
    files: recovery.files.map((file) => file.path === "index.html" ? {
      ...file,
      content: `<!doctype html><html><body><main><section style="min-height:100vh"><h1>Objects made slowly</h1><p>Discover our story.</p></section></main></body></html>`,
    } : file),
  };

  const functionalCheck = validateGeneratedProject(functional).checks.find((item) => item.id === "first-viewport-contract");
  const atmosphericCheck = validateGeneratedProject(atmospheric).checks.find((item) => item.id === "first-viewport-contract");
  assert.equal(functionalCheck?.status, "pass");
  assert.equal(atmosphericCheck?.status, "warning");
});

test("static HTML projects ship truthful no-build instructions", () => {
  const analysis = {
    subject: "Static studio",
    audience: "Clients",
    primaryJob: "Review work",
    tone: "Measured",
    industry: "Architecture",
    constraints: [],
    rawBrief: "Static architecture portfolio",
  } as BriefAnalysis;
  const plan = {
    colorPalette: [{ name: "Ink", hex: "#111111", role: "background" }],
    typePairing: { display: "Arial", body: "Arial", rationale: "Reliable system typography." },
    layoutConcept: "A measured portfolio register with a direct closing contact path.",
    signatureElement: { name: "Register", description: "A project register.", implementation: "Semantic list.", justification: "Connects work to evidence." },
    referencesSampled: [],
  } as unknown as DesignPlan;
  const project = buildGeneratedProject(
    {
      framework: "html",
      componentName: "StaticPage",
      imports: [],
      setupNotes: "",
      code: "<!doctype html><html><body><main><h1>Studio</h1></main><style>@media (prefers-reduced-motion: reduce) { * { animation: none; } }</style></body></html>",
    },
    analysis,
    plan
  );
  const readme = project.files.find((entry) => entry.path === "README.md")?.content ?? "";
  assert.equal(Object.keys(project.scripts).length, 0);
  assert.doesNotMatch(readme, /npm install|npm run dev/);
  assert.match(readme, /Open `index\.html` directly/);
  assert.match(readme, /npx --yes serve \./);
});

test("engineering checks distinguish fluid CSS and accessibility policy from real debt", () => {
  const code = `<main><h1>Fluid</h1></main><style>
    .shell { width: min(1440px, calc(100% - 48px)); max-width: 780px; }
    @media (max-width: 700px) { .shell { width: 100%; } }
    @media (prefers-reduced-motion: reduce) { * { animation: none !important; transition: none !important; } }
  </style>`;
  const result = scoreEngineering(code, "html");
  const responsive = result.dimensions.find((dimension) => dimension.id === "responsive");
  const css = result.dimensions.find((dimension) => dimension.id === "css");
  assert.equal(responsive?.flags.includes("fixed large pixel width (breaks mobile)"), false);
  assert.equal(css?.flags.includes("!important overrides outside reduced-motion policy"), false);

  const fixed = scoreEngineering("<style>.shell { width: 1200px; }</style>", "html");
  assert.ok(fixed.dimensions.find((dimension) => dimension.id === "responsive")?.flags.includes("fixed large pixel width (breaks mobile)"));

  const replacedFocus = scoreEngineering("<button>Open</button><style>button { outline: none; } button:focus-visible { outline: 2px solid currentColor; }</style>", "html");
  assert.equal(replacedFocus.dimensions.find((dimension) => dimension.id === "a11y")?.flags.includes("focus outline removed without a visible replacement"), false);

  const missingFocus = scoreEngineering("<button>Open</button><style>button { outline: 0; }</style>", "html");
  assert.ok(missingFocus.dimensions.find((dimension) => dimension.id === "a11y")?.flags.includes("focus outline removed without a visible replacement"));
});

test("evaluation coherence gives release gates veto authority without inventing another composite score", () => {
  const analysis = analyzeBriefLocally("A skincare product launch needs real formula, texture, and packaging evidence.");
  const plan = generateDesignPlanLocally(analysis);
  const critique: CritiqueResult = critiquePlanLocally(plan);
  const distinctiveness = generateDistinctivenessReport(
    runBlocklistFilter(""),
    plan,
    critique,
    0,
    resolveArchetypeLocally(analysis)
  );
  const project: GeneratedProject = {
    ...PUBLIC_DEMOS[0].result.project,
    readiness: { status: "blocked", score: 0 },
  };
  const assetUsage = {
    available: 3,
    required: 3,
    used: 2,
    attributed: 2,
    plannedScenePlacements: 3,
    tracedScenePlacements: 2,
    items: [],
    warnings: ["BLOCKING: Media usage gate: 2/3 required assets are present in the delivered code."],
  } satisfies AssetUsageEvidence;
  const assetDelivery = {
    version: 1,
    policy: "allowlisted-copy-with-integrity",
    status: "complete",
    requested: 2,
    bundled: 2,
    failed: 0,
    totalBytes: 4,
    items: [],
    warnings: [],
  } satisfies AssetDeliveryReceipt;
  const qualityReport = buildQualityReport(project, assetUsage, critique, assetDelivery);
  const empty = buildQualityReport({ ...project, validation: { ...project.validation, checks: [] } }, assetUsage, critique, assetDelivery);
  assert.equal(empty.firstViewport.score, null);
  assert.equal(empty.firstViewport.status, "review");
  assert.equal(buildQualityReport(project, assetUsage, critique, assetDelivery, { allPass: false }).accessibility.status, "fail");
  assert.equal(qualityReport.assets.status, "fail");
  assert.equal(qualityReport.status, "blocked");

  const coherenceInput: Parameters<typeof buildEvaluationCoherence>[0] = {
    project,
    qualityReport,
    assetUsage,
    assetDelivery,
    typographyDelivery: { version: 1, status: "ready", profileId: "material-character", script: "latin", files: [], warnings: [] },
    visualIntentSource: {
      version: 1,
      metric: "functional-visual-fulfillment",
      status: "review",
      score: 70,
      coverage: { scenes: 1, compositions: 1, layers: 1, purposes: 1, assets: 2 / 3 },
      expectedScenes: 6,
      markedScenes: 6,
      expectedCompositions: 6,
      markedCompositions: 6,
      expectedLayers: ["media"],
      markedLayers: ["media"],
      requiredAssetPlacements: 3,
      tracedAssetPlacements: 2,
      warnings: [],
    },
    directionDiversity: { passed: true, diversityScore: 72, medianPairDistance: 0.6, minimumPairDistance: 0.35, distinctStructureCount: 5, historicalNoveltyScore: 68, recommendedDirectionId: "direction-1", warnings: [] },
    diversityResult: { passed: true, fingerprints: [], scoreCap: null, warnings: [], recommendation: null },
    execution: { requestedMode: "creative", effectiveMode: "creative", provider: "openai", requestedModel: "gpt-5.6-sol", resolvedModel: "gpt-5.6-sol", critiqueSource: "provider", scoreConfidence: "adversarial", degraded: false, degradations: [] },
    critique,
    restraint: runRestraintCheck(plan),
    distinctiveness,
  };
  const coherent = buildEvaluationCoherence(coherenceInput);
  assert.equal(coherent.creativeClaim, "withheld");
  assert.equal(coherent.findings.some((finding) => finding.id === "asset-denominator-explanation"), true);
  assert.equal(coherent.findings.some((finding) => finding.id === "media-quality-mismatch"), false);
  assert.equal(coherent.signals.find((signal) => signal.id === "render-evidence")?.status, "unavailable");
  assert.equal(Object.prototype.hasOwnProperty.call(coherent, "score"), false);
  const revision = { version: 1 as const, algorithm: "sha256" as const, sourceDigest: "a".repeat(64), assetDigest: "b".repeat(64), designDigest: "c".repeat(64) };
  const rendered = applyRenderedEvaluationEvidence(coherent, {
    version: 1,
    capturedAt: 1,
    status: "pass",
    covered: 3,
    complete: true,
    score: 100,
    failures: 0,
    warnings: 0,
    firstViewportScore: 0.82,
    functionalVisualScore: 0.9,
    renderedEvidenceScore: 0.86,
    renderedCompositionScore: 0.8,
    directionFidelity: 0.88,
    directionStatus: "pass",
    visualArchiveDistance: 0.58,
    binding: { version: 1, revision, probeVersion: RENDER_RECEIPT_PROBE_VERSION, testedSurfaces: ([360, 768, 1440] as const).map((width) => ({ width, routeKey: "surface-root", stateKey: "surface-default" })) },
    privacy: "numeric-and-hashed-render-summary-only",
  }, 0.45, revision);
  assert.equal(rendered.signals.find((signal) => signal.id === "render-evidence")?.status, "pass");
  assert.equal(rendered.findings.some((finding) => finding.id === "render-evidence-pending"), false);
  assert.equal(rendered.creativeClaim, "withheld");

  const incoherent = buildEvaluationCoherence({
    ...coherenceInput,
    qualityReport: {
      ...qualityReport,
      assets: { ...qualityReport.assets, status: "review" },
    },
  });
  assert.equal(incoherent.status, "incoherent");
  assert.equal(incoherent.findings.some((finding) => finding.id === "media-quality-mismatch"), true);
});

test("Fast evidence cannot turn a blocked visual result into an S grade", () => {
  const analysis = {
    subject: "Luxury interior design studio",
    audience: "Hotel developers",
    primaryJob: "Book a consultation",
    tone: "Quiet and exacting",
    industry: "Interior Design",
    constraints: [],
    rawBrief: "Abu Dhabi luxury interiors",
  } as BriefAnalysis;
  const plan = {
    colorPalette: [
      { name: "Cream", hex: "#F4F1EA", role: "background" },
      { name: "Ink", hex: "#111111", role: "text" },
      { name: "Stone", hex: "#665f55", role: "accent" },
    ],
    typePairing: { display: "Georgia", body: "Arial", rationale: "Editorial contrast for hospitality decision makers." },
    layoutConcept: "A long material register connects residential and hospitality evidence to one consultation threshold at the end of the page.",
    signatureElement: {
      name: "The Material Datum",
      description: "A single measured line joining project evidence.",
      implementation: "One semantic list with a responsive CSS rule.",
      justification: "It turns the studio's material decisions into a navigable project argument instead of a decorative gallery motif.",
    },
    referencesSampled: [],
    cognitiveGrounding: {
      vonRestorffCompliance: "The datum is isolated through spacing and one contrasting rule while all other sections remain quiet.",
      gutenbergCompliance: "The consultation action closes the reading path.",
      signalNoiseRatio: 0.8,
      peakEndDesign: "The material line resolves into the consultation action.",
      usabilityBaseline: "AA contrast and 44px controls.",
    },
    rawPlan: "fixture",
  } as DesignPlan;
  const critique = critiquePlanLocally(plan);
  const archetype = resolveArchetypeLocally(analysis);
  const report = generateDistinctivenessReport(runBlocklistFilter("#F4F1EA"), plan, critique, 0, archetype);
  assert.ok(report.score <= 84);
  assert.notEqual(report.grade, "S");
  assert.ok(report.normanLevels.reflective.score <= 84);
  assert.equal(report.archetypeCoherence, 68);
  assert.deepEqual(report.clichesAvoided, []);
  assert.match(report.critiqueSummary, /blocked visual pattern/);

  const restraint = runRestraintCheck(plan);
  assert.doesNotMatch(restraint.reasoning, /The The Material Datum/);
  assert.match(restraint.reasoning, /functional role|visually described/);
});

test("a rejected adversarial review cannot produce a 100 distinctiveness score", () => {
  const plan = {
    colorPalette: [{ name: "Zinc", hex: "#777777", role: "background" }],
    typePairing: { display: "Clash Display", body: "Arial", rationale: "Common editorial pairing." },
    layoutConcept: "A conventional editorial portfolio sequence.",
    signatureElement: {
      name: "Occupation Hinge",
      description: "An interactive project index.",
      implementation: "SVG and CSS.",
      justification: "A long explanation that exceeds eighty characters but should not earn credit after the critic explicitly rejects the signature element as generic.",
    },
    referencesSampled: [],
    cognitiveGrounding: {
      vonRestorffCompliance: "The hinge is isolated in a long, detailed visual explanation that is not evidence of originality.",
      gutenbergCompliance: "Primary and terminal areas are clear.",
      signalNoiseRatio: 0.8,
      peakEndDesign: "A direct ending.",
      usabilityBaseline: "AA contrast and usable controls.",
    },
    rawPlan: "fixture",
  } as DesignPlan;
  const critique = {
    passed: false,
    genericElementCount: 5,
    flaggedElements: [
      { element: "Weathered Zinc", reason: "Common material cue", severity: "high" },
      { element: "Clash Display", reason: "Common type choice", severity: "high" },
      { element: "Horizontal reading plan", reason: "Conventional", severity: "high" },
      { element: "Occupation Hinge", reason: "Generic signature", severity: "high" },
      { element: "Conventional hero", reason: "Expected", severity: "high" },
    ],
    positiveElements: ["Clear hierarchy", "Usable controls"],
    overallVerdict: "A generic model could produce most of this plan.",
    endingCheck: { quality: "strong", description: "Clear ending", recommendation: "Keep" },
    usabilityFloor: { passed: true, contrastOk: true, touchTargetsOk: true, bodyTextOk: true, issues: [] },
    cognitiveScore: 25,
    cognitiveFailures: [],
    rawCritique: "Rejected for generic visual decisions.",
  } as CritiqueResult;
  const report = generateDistinctivenessReport(runBlocklistFilter(""), plan, critique, 2);
  assert.ok(report.score <= 49);
  assert.ok(report.normanLevels.visceral.score <= 44);
  assert.notEqual(report.normanLevels.reflective.score, 100);
  assert.match(report.normanSummary, /Weakest level/);
});

test("Fast mode validation never spends an extra repair call", async () => {
  let calls = 0;
  const fakeAdapter: LLMAdapter = { async complete() { calls++; return "export default function App() { return <main />; }"; } };
  const result = await runCodeQualityLoop(fakeAdapter, "function App() { return <main />; }", "", "react", false);
  assert.equal(calls, 0);
  assert.equal(result.wasRepaired, false);
  assert.ok(result.issues.some((issue) => issue.includes("default export")));
});

test("code validation reports unsafe DOM APIs and runtime font imports", async () => {
  const fakeAdapter: LLMAdapter = { async complete() { throw new Error("repair must remain disabled"); } };
  const result = await runCodeQualityLoop(
    fakeAdapter,
    `<!doctype html><html><body><main id="app"></main><style>@import url('https://api.fontshare.com/v2/css?family=test');</style><script>document.querySelector('#app').innerHTML = '<p>Unsafe</p>';</script></body></html>`,
    "",
    "html",
    false
  );
  assert.ok(result.issues.some((issue) => issue.includes("Unsafe HTML injection")));
  assert.ok(result.issues.some((issue) => issue.includes("runtime font import")));
});

test("project validation blocks internal design-director language from visitor copy", () => {
  const recovery = buildRecoveryProject("Skincare launch", "html", "fixture");
  const project = {
    ...recovery,
    files: recovery.files.map((file) => file.path === "index.html"
      ? {
          ...file,
          content: `<!doctype html><html><body><main><h1>Care</h1><p>A spatial narrative follows the product truth. The source brief names Norway and the page topology mutates as meaning changes.</p></main></body></html>`,
        }
      : file),
  };
  const validation = validateGeneratedProject(project);
  const boundary = validation.checks.find((item) => item.id === "content-boundary");
  assert.equal(boundary?.status, "fail");
  assert.equal(validation.status, "blocked");
});

test("provider recovery always yields a previewable project", () => {
  const project = buildRecoveryProject("A studio portfolio with a real contact path", "nextjs", "05");
  assert.equal(project.framework, "html");
  assert.equal(project.entryFile, "index.html");
  assert.equal(project.readiness.status, "review-required");
  assert.match(project.files[0].content, /Generation can resume/);
});

test("project validator blocks broken imports, anchors, and forms", () => {
  const recovery = buildRecoveryProject("Validation fixture project", "html", "test");
  const project = {
    ...recovery,
    files: [{
      ...recovery.files[0],
      content: `<!doctype html><html><body><a href="#missing">Go</a><form><button>Send</button></form><script type="module">import x from './missing.js'; import route from 'react-router-dom'; console.log(x, route)</script></body></html>`,
    }],
  };
  const validation = validateGeneratedProject(project);
  assert.equal(validation.status, "blocked");
  assert.ok(validation.checks.some((item) => item.id === "relative-imports" && item.status === "fail"));
  assert.ok(validation.checks.some((item) => item.id === "dependencies" && item.status === "fail"));
  assert.ok(validation.checks.some((item) => item.id === "anchors" && item.status === "fail"));
  assert.ok(validation.checks.some((item) => item.id === "forms" && item.status === "fail"));
});

test("project validator reads reduced-motion policy from stylesheet files", () => {
  const recovery = buildRecoveryProject("Motion policy project", "html", "test");
  const project = {
    ...recovery,
    files: [
      recovery.files[0],
      { path: "styles.css", content: "@media (prefers-reduced-motion: reduce) { * { animation: none; } }", language: "css" as const, role: "source" as const },
    ],
  };
  const validation = validateGeneratedProject(project);
  assert.ok(validation.checks.some((item) => item.id === "reduced-motion" && item.status === "pass"));
});

test("project validator blocks motion without opt-out and placeholder form behavior", () => {
  const recovery = buildRecoveryProject("Interactive contract project", "html", "test");
  const project = {
    ...recovery,
    files: [{
      ...recovery.files[0],
      content: `<!doctype html><html><head><style>button { transition: transform .3s ease; }</style></head><body><form action="#"><button type="submit">Send</button></form></body></html>`,
    }],
  };
  const validation = validateGeneratedProject(project);
  assert.ok(validation.checks.some((item) => item.id === "reduced-motion" && item.status === "fail"));
  assert.ok(validation.checks.some((item) => item.id === "forms" && item.status === "fail"));
});

test("ZIP project source follows the live editor state", () => {
  const project = buildRecoveryProject("Editable recovery project", "html", "test");
  const edited = mergeEditorFiles(project, {
    "/index.html": { code: "<!doctype html><html><body>Edited and exported</body></html>" },
  });
  assert.match(edited.files.find((file) => file.path === "index.html")?.content ?? "", /Edited and exported/);
  assert.notEqual(edited.files[0].content, project.files[0].content);
});

test("project ZIPs copy referenced local public assets instead of exporting broken links", async () => {
  const project = buildRecoveryProject("Local asset package", "html", "test");
  project.files[0] = {
    ...project.files[0],
    content: '<!doctype html><html><body><img src="/demo-assets/retention-study.webp" alt="Retained structure"></body></html>',
  };
  assert.deepEqual(referencedLocalAssetPaths(project.files), ["/demo-assets/retention-study.webp"]);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    assert.equal(String(input), "/demo-assets/retention-study.webp");
    return new Response(new Uint8Array([82, 73, 70, 70]), { status: 200 });
  };
  try {
    const blob = await createProjectArchive(project);
    const archive = await JSZip.loadAsync(await blob.arrayBuffer());
    assert.ok(archive.file("demo-assets/retention-study.webp"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("editor persistence strips preview probes and restores owned-asset paths", () => {
  const project = {
    ...buildRecoveryProject("React editor fixture", "react", "test"),
    entryFile: "src/App.tsx",
    files: [
      { path: "src/main.tsx", content: "import App from './App';", language: "tsx", role: "source" as const },
      { path: "src/App.tsx", content: 'export default function App(){ return <img src="/assets/mark.svg" alt="Mark" />; }', language: "tsx", role: "source" as const },
      { path: "public/assets/mark.svg", content: "PHN2Zy8+", encoding: "base64" as const, mediaType: "image/svg+xml", language: "binary", role: "asset" as const },
    ],
  };
  const instrumented = instrumentSandboxFiles(project, "editor-probe");
  const merged = mergeEditorFiles(project, instrumented);
  assert.doesNotMatch(merged.files[0].content, /__verve_render_probe/);
  assert.match(merged.files[1].content, /src="\/assets\/mark\.svg"/);
  assert.doesNotMatch(merged.files[1].content, /data:image/);
});

test("editor records preserve the runnable project contract without account state", () => {
  const project = buildRecoveryProject("Local editor project", "html", "test");
  const record = createEditorProjectRecord(project, "generation", 1_000, "editor-record");
  assert.equal(record.id, "editor-record");
  assert.equal(record.origin, "generation");
  assert.equal(record.project.files.length, project.files.length);
  assert.equal(record.project.validation.status, validateGeneratedProject(project).status);
  assert.deepEqual(record.snapshots, []);
  assert.deepEqual(record.iterations, []);
});

test("AI Studio stages a multi-file proposal without mutating the accepted project", async () => {
  const accepted = PUBLIC_DEMOS[0].result.project;
  const originalHtml = accepted.files.find((file) => file.path === "index.html")!.content;
  const fakeAdapter: LLMAdapter = {
    async complete() {
      return JSON.stringify({
        summary: "Clarify the opening position",
        rationale: "The requested copy change is isolated to the document entry.",
        changes: [{
          path: "index.html",
          content: originalHtml.replace("The building", "This building"),
          reason: "Makes the thesis point to the building already in view.",
        }],
      });
    },
  };
  const result = await runProjectPatchUseCase(fakeAdapter, {
    project: projectPatchContext(accepted),
    instruction: "Make the opening more immediate.",
    mode: "fast",
  });
  assert.equal(result.callCount, 1);
  assert.equal(result.proposal.changes.length, 1);
  const staged = applyProjectPatchProposal(accepted, result.proposal);
  assert.match(staged.project.files.find((file) => file.path === "index.html")!.content, /This building/);
  assert.deepEqual(
    staged.project.files.filter((file) => file.role === "asset"),
    accepted.files.filter((file) => file.role === "asset")
  );
  assert.equal(accepted.files.find((file) => file.path === "index.html")!.content, originalHtml);
});

test("AI Studio applies a bounded exact replacement without returning a whole file", () => {
  const accepted = PUBLIC_DEMOS[0].result.project;
  const originalHtml = accepted.files.find((file) => file.path === "index.html")!.content;
  const staged = applyProjectPatchProposal(accepted, {
    summary: "Clarify the opening position",
    rationale: "A bounded replacement is sufficient for this copy edit.",
    changes: [{
      path: "index.html",
      operation: "replace_text",
      content: "",
      search: "The building",
      replacement: "This building",
      reason: "Makes the opening point to the building in view.",
    }],
  });

  assert.match(staged.project.files.find((file) => file.path === "index.html")!.content, /This building/);
  assert.ok(staged.files[0].addedLines <= 1);
  assert.equal(accepted.files.find((file) => file.path === "index.html")!.content, originalHtml);
  assert.throws(() => applyProjectPatchProposal(accepted, {
    summary: "Ambiguous replacement",
    rationale: "The engine must reject non-unique search values.",
    changes: [{
      path: "index.html",
      operation: "replace_text",
      content: "",
      search: "section",
      replacement: "article",
      reason: "This search is intentionally ambiguous.",
    }],
  }), /match exactly once/i);
});

test("AI Studio skips provider work when the route has no usable time left", async () => {
  let calls = 0;
  await assert.rejects(runProjectPatchUseCase({
    async complete() { calls++; return ""; },
  }, {
    project: projectPatchContext(PUBLIC_DEMOS[0].result.project),
    instruction: "Clarify the title",
    mode: "studio",
  }, Date.now() + 1000), /timed out/);
  assert.equal(calls, 0);
});

test("AI Studio retries one malformed provider artifact and reports the real call count", async () => {
  const accepted = PUBLIC_DEMOS[0].result.project;
  const originalHtml = accepted.files.find((file) => file.path === "index.html")!.content;
  let calls = 0;
  const fakeAdapter: LLMAdapter = {
    async complete() {
      calls++;
      if (calls === 1) return '{"summary":"truncated"';
      return JSON.stringify({
        summary: "Repair the document entry",
        rationale: "The retry returns a complete, bounded proposal.",
        changes: [{
          path: "index.html",
          content: originalHtml.replace("The building", "This building"),
          reason: "Makes the opening immediate.",
        }],
      });
    },
  };

  const result = await runProjectPatchUseCase(fakeAdapter, {
    project: projectPatchContext(accepted),
    instruction: "Make the opening more immediate.",
    mode: "fast",
  });
  assert.equal(calls, 2);
  assert.equal(result.callCount, 2);
  assert.equal(result.proposal.changes[0].path, "index.html");
});

test("AI Studio rejects unsafe patch paths before a proposal can be previewed", () => {
  const project = PUBLIC_DEMOS[0].result.project;
  assert.throws(() => applyProjectPatchProposal(project, {
    summary: "Unsafe file",
    rationale: "This must never leave the project boundary.",
    changes: [{ path: "../outside.ts", content: "export {};", reason: "Invalid path" }],
  }), /unsupported new file|unsafe/i);
});

test("optional provider intelligence falls back instead of stopping delivery", async () => {
  const result = await runOptionalProviderStep(
    async () => { throw new Error("Provider request timed out"); },
    () => "deterministic review"
  );
  assert.equal(result.value, "deterministic review");
  assert.equal(result.degraded, true);
  assert.equal(result.reason, "timeout");
});

test("optional provider fallback never swallows user cancellation", async () => {
  const controller = new AbortController();
  controller.abort(new Error("cancelled by user"));
  await assert.rejects(
    () => runOptionalProviderStep(
      async () => { throw new Error("request aborted"); },
      () => "must not run",
      controller.signal
    ),
    /cancelled by user/
  );
});

test("Creative critique uses one bounded provider call", async () => {
  let calls = 0;
  let observedTimeout = 0;
  let observedOptions: Parameters<LLMAdapter["complete"]>[1];
  const fakeAdapter: LLMAdapter = {
    async complete(_messages, options) {
      calls++;
      observedTimeout = options?.timeoutMs ?? 0;
      observedOptions = options;
      return JSON.stringify({
        critique: { genericElementCount: 0, flaggedElements: [], positiveElements: ["Specific"], overallVerdict: "Distinct." },
        endingCheck: { quality: "intentional", description: "Purposeful close", recommendation: "Keep it." },
        usabilityFloor: { contrastOk: true, touchTargetsOk: true, bodyTextOk: true, issues: [], passed: true },
      });
    },
  };
  const plan = {
    colorPalette: [{ name: "Ink", hex: "#111111", role: "background" }],
    typePairing: { display: "Arial", body: "Arial", rationale: "Legible system typography." },
    layoutConcept: "An asymmetrical editorial path ending with one clear consultation action.",
    signatureElement: { name: "Measured edge", description: "One calibrated edge.", implementation: "CSS border", justification: "Specific to precision." },
  } as DesignPlan;
  const analysis = { subject: "Studio", primaryJob: "Book", tone: "Measured", audience: "Clients", industry: "Design", constraints: [], rawBrief: "Studio" } as BriefAnalysis;
  const result = await runSelfCritique(fakeAdapter, plan, analysis, 12_345);
  assert.equal(result.passed, true);
  assert.equal(calls, 1);
  assert.equal(observedTimeout, 12_345);
  assert.equal(observedOptions?.reasoningEffort, "none");
  assert.equal(observedOptions?.maxTokens, 1600);
  assert.equal(observedOptions?.responseFormat?.name, "verve_plan_critique");
  assert.deepEqual(observedOptions?.responseFormat?.schema.required, ["critique", "endingCheck", "usabilityFloor"]);
});

test("generation stream watchdog detects missed heartbeats", async () => {
  const stream = new ReadableStream<Uint8Array>({ start() {} });
  const reader = stream.getReader();
  await assert.rejects(
    () => readWithInactivityTimeout(reader, 10),
    (error: unknown) => error instanceof StreamInactivityError
  );
  await reader.cancel();
});
