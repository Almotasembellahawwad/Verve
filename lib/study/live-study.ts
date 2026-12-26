import { z } from "zod";
import { OPENING_MODES } from "../domain/design-direction";
import { PROVIDER_MODELS } from "../llm-adapter/types";

const id = z.string().regex(/^[a-z][a-z0-9-]{1,59}$/);
const asset = z.object({
  id,
  path: z.string().regex(/^assets\/[a-z0-9][a-z0-9_./-]{0,180}\.(?:jpg|jpeg|png|webp|svg)$/)
    .refine((path) => !path.split("/").includes(".."), "Asset traversal is not allowed."),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  source: z.string().url().refine((url) => url.startsWith("https://"), "A secure source record is required."),
  license: z.string().min(2).max(120),
  rightsConfirmed: z.literal(true),
}).strict();

/** A study contract, not a prompt or a claim that the experiment has run. */
export const LiveStudyManifestSchema = z.object({
  schemaVersion: z.literal(1),
  studyId: id,
  purpose: z.literal("direction-realization-integration-pilot"),
  provider: z.enum(["openai", "anthropic", "gemini", "openrouter"]),
  model: z.string().min(1).max(100),
  framework: z.enum(["html", "react", "nextjs"]),
  mode: z.enum(["fast", "creative"]),
  viewports: z.tuple([z.literal(360), z.literal(768), z.literal(1440)]),
  boardPolicy: z.literal("freeze-one-real-board-per-brief"),
  approvedSpendingUsd: z.number().min(0).max(1000),
  briefs: z.array(z.object({
    id,
    language: z.enum(["ar", "en"]),
    text: z.string().min(10).max(5000),
    openingContrast: z.tuple([z.enum(OPENING_MODES), z.enum(OPENING_MODES)])
      .refine(([left, right]) => left !== right, "Choose two different opening intentions."),
    minimumLicensedImages: z.number().int().min(0).max(4),
    assets: z.array(asset).max(4),
    taskAssertions: z.array(z.string().min(10).max(500)).min(1).max(8),
  }).strict()).min(1).max(24),
}).strict().superRefine((manifest, context) => {
  if (!PROVIDER_MODELS[manifest.provider].some((model) => model.id === manifest.model)) {
    context.addIssue({ code: "custom", path: ["model"], message: "Study model must be registered; silent default fallback is not permitted." });
  }
  if (new Set(manifest.briefs.map((brief) => brief.id)).size !== manifest.briefs.length) {
    context.addIssue({ code: "custom", path: ["briefs"], message: "Study brief IDs must be unique." });
  }
  manifest.briefs.forEach((brief, index) => {
    if (new Set(brief.assets.map((item) => item.id)).size !== brief.assets.length
      || new Set(brief.assets.map((item) => item.path.toLowerCase())).size !== brief.assets.length) {
      context.addIssue({ code: "custom", path: ["briefs", index, "assets"], message: "Asset IDs and paths must be unique within a brief." });
    }
  });
});

export type LiveStudyManifest = z.infer<typeof LiveStudyManifestSchema>;

/** Deliberately no SDK, filesystem, secret access or live generation in this preflight. */
export function preflightLiveStudy(input: unknown) {
  const manifest = LiveStudyManifestSchema.parse(input);
  const blockers: string[] = [];
  if (!manifest.approvedSpendingUsd) blockers.push("A provider spending ceiling has not been approved.");
  for (const brief of manifest.briefs) {
    if (brief.assets.length < brief.minimumLicensedImages) blockers.push(`${brief.id}: licensed image records are missing.`);
  }
  return {
    schemaVersion: 1 as const,
    studyId: manifest.studyId,
    status: "preflight-only" as const,
    performedGenerations: 0 as const,
    briefCount: manifest.briefs.length,
    plannedProjects: manifest.briefs.length * 2,
    minimumViewportCaptures: manifest.briefs.length * 2 * 3,
    nominalLogicalCalls: manifest.briefs.length * (manifest.mode === "fast" ? 1 + 2 : 2 + 2 * 3),
    callEstimateAssumptions: "One frozen board per brief; no retries, diversity repair, parse repair, source repair or resumed calls. This is not an HTTP/cost ceiling.",
    provider: manifest.provider,
    model: manifest.model,
    blockers,
    unverified: ["Real boards and coherent candidate pairs", "Asset bytes, source rights and SHA-256 verification", "Provider availability and actual usage/cost", "Route/task/font/image/HTTP ZIP/browser evidence", "Human preference and scoped-edit acceptance"],
    limitations: ["Known development fixtures are not held-out validation.", "Viewport captures are repeated measurements, not independent briefs.", "This command cannot generate sites or authorize provider spending."],
  };
}
