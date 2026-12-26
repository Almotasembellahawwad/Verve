import type { GenerationMode } from "../domain/generation-mode";
import { directionBrandContext, type BrandProfile, type OwnedAssetManifest } from "../project/brand-kit";
import type { DesignDirectionFingerprint, DirectionBoard, DirectionCheckpoint } from "../domain/design-direction";
import type { LLMPort } from "../ports/llm";
import type { ProviderExecutionLedger } from "../domain/provider-execution";
import type { ReferenceLibraryRepositoryPort } from "../ports/repositories";
import { analyzeBriefLocally } from "../engine/brief-analyzer";
import { createDirectionCheckpoint, generateDirectionBoard } from "../engine/direction-board";

export type DirectionExplorationInput = {
  brief: string;
  framework: string;
  mode: GenerationMode;
  brandProfile?: BrandProfile;
  ownedAssets?: OwnedAssetManifest[];
  recentDirectionFingerprints?: DesignDirectionFingerprint[];
};

export async function runDirectionExplorationUseCase(
  input: DirectionExplorationInput,
  dependencies: { llm: LLMPort; referenceLibraryRepository: ReferenceLibraryRepositoryPort; providerExecution?: () => ProviderExecutionLedger }
): Promise<{ board: DirectionBoard; checkpoint: DirectionCheckpoint; providerExecution?: ProviderExecutionLedger }> {
  const analysis = analyzeBriefLocally(input.brief);
  const board = await generateDirectionBoard({
    llm: dependencies.llm,
    analysis,
    mode: input.mode,
    framework: input.framework,
    referenceRepository: dependencies.referenceLibraryRepository,
    recentDirectionFingerprints: input.recentDirectionFingerprints,
    brandContext: directionBrandContext(input.brandProfile, input.ownedAssets),
  });
  return { board, checkpoint: createDirectionCheckpoint(board),
    ...(dependencies.providerExecution ? { providerExecution: dependencies.providerExecution() } : {}) };
}
