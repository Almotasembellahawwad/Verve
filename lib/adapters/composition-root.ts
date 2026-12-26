import { createAdapter } from "./llm/factory";
import { DEFAULT_MODEL, resolveProviderModel, type Provider } from "../llm-adapter/types";
import { ProviderExecutionRecorder } from "./llm/provider-execution";
import type { GenerationDependencies } from "../application/run-generation-use-case";
import type { ProgressPublisherPort } from "../ports/progress";
import { PexelsAssetSourceAdapter } from "./assets/pexels-asset-source";
import { PexelsAssetDeliveryAdapter } from "./assets/pexels-asset-delivery";
import {
  staticBlocklistRepository,
  staticReferenceLibraryRepository,
} from "./storage/static-content-repositories";

export type GenerationCompositionConfig = {
  provider: Provider;
  apiKey: string;
  model?: string;
  pexelsKey?: string;
  signal?: AbortSignal;
  progress?: ProgressPublisherPort;
  /** Injectable transport for offline QA; production uses native fetch. */
  fetch?: typeof fetch;
};

/** The single request-scoped composition root for the generation use case. */
export function createGenerationDependencies(config: GenerationCompositionConfig): GenerationDependencies {
  let resolvedModel = resolveProviderModel(config.provider, config.model);
  const recorder = new ProviderExecutionRecorder();
  const llm = createAdapter(
    config.provider,
    config.apiKey,
    config.model,
    config.signal,
    (attempt, waitMs, retryModel) => {
      resolvedModel = retryModel.replace(/^fallback:\s*/i, "");
      config.progress?.publish({
        event: "stage_retry",
        stageId: "provider-retry",
        data: { attempt, waitMs, model: retryModel },
      });
    },
    undefined,
    { fetch: config.fetch, recorder, onResolvedModel: (model) => { resolvedModel = model; } },
  );

  return {
    llm,
    assetSource: new PexelsAssetSourceAdapter(config.pexelsKey),
    assetDelivery: new PexelsAssetDeliveryAdapter(config.signal),
    blocklistRepository: staticBlocklistRepository,
    referenceLibraryRepository: staticReferenceLibraryRepository,
    defaultModel: DEFAULT_MODEL[config.provider],
    progress: config.progress,
    resolvedModel: () => resolvedModel,
    providerExecution: () => recorder.snapshot(),
  };
}
