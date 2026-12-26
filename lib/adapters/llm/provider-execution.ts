import type { LLMOptions, Provider } from "../../ports/llm";
import type { ProviderCallEvidence, ProviderExecutionLedger, ProviderTokenUsage } from "../../domain/provider-execution";
import { ProviderResponseError } from "../../errors/provider-response-error";

const MAX_RETAINED_CALLS = 64;

function identifier(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-zA-Z0-9_./:\-]{1,160}$/.test(value) ? value : undefined;
}

function tokenCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000 ? value : null;
}

/** Request-scoped bounded ledger; snapshots cannot mutate its live records. */
export class ProviderExecutionRecorder {
  private calls: ProviderCallEvidence[] = [];
  private logicalCalls = 0;
  private httpAttempts = 0;

  begin(provider: Provider, model: string, options: LLMOptions): ProviderCallEvidence {
    const call: ProviderCallEvidence = {
      callId: ++this.logicalCalls,
      provider,
      operation: identifier(options.operation ?? options.responseFormat?.name) ?? "text-completion",
      configuredModel: identifier(model) ?? "unknown",
      durationMs: 0,
      outcome: "running",
      usage: { inputTokens: null, outputTokens: null, totalTokens: null },
      attempts: [],
      gatewayAttempts: provider === "openrouter" ? "not-observable" : "not-applicable",
    };
    if (this.calls.length < MAX_RETAINED_CALLS) this.calls.push(call);
    return call;
  }

  recordAttempt() { this.httpAttempts++; }

  snapshot(): ProviderExecutionLedger {
    return {
      schemaVersion: 1, sdkRetries: 0,
      logicalCalls: this.logicalCalls, httpAttempts: this.httpAttempts,
      truncated: this.logicalCalls > this.calls.length,
      calls: structuredClone(this.calls),
    };
  }
}

export type ProviderRuntime = {
  fetch?: typeof fetch;
  recorder?: ProviderExecutionRecorder;
  onResolvedModel?: (model: string) => void;
};

/** One operation deadline covers transport and body consumption, not each retry. */
export function beginProviderCall(
  runtime: ProviderRuntime,
  provider: Provider,
  model: string,
  options: LLMOptions,
  parentSignal: AbortSignal | undefined,
  defaultTimeoutMs: number,
) {
  const recorder = runtime.recorder ?? new ProviderExecutionRecorder();
  const evidence = recorder.begin(provider, model, options);
  const startedAt = Date.now();
  const timeoutController = new AbortController();
  const timeoutMs = Math.min(defaultTimeoutMs, Math.max(5_000, options.timeoutMs ?? defaultTimeoutMs));
  const timer = setTimeout(() => timeoutController.abort(new Error("Provider request timed out at operation deadline")), timeoutMs);
  const signal = parentSignal ? AbortSignal.any([parentSignal, timeoutController.signal]) : timeoutController.signal;
  const transport = runtime.fetch ?? globalThis.fetch;
  const abortedOutcome = () => signal.reason === timeoutController.signal.reason && timeoutController.signal.aborted
    ? "timed-out" as const : "cancelled" as const;

  const observedFetch: typeof fetch = async (input, init) => {
    signal.throwIfAborted();
    const attemptStartedAt = Date.now();
    recorder.recordAttempt();
    const attempt = { attempt: evidence.attempts.length + 1, durationMs: 0, outcome: "network-error" as const };
    // SDK retries are disabled; no shared mutable "active call" across parallel board passes.
    const signals = [signal, init?.signal, input instanceof Request ? input.signal : undefined]
      .filter((item): item is AbortSignal => Boolean(item));
    const requestSignal = signals.length === 1 ? signal : AbortSignal.any(signals);
    try {
      const response = await transport(input, { ...init, signal: requestSignal });
      const requestId = identifier(response.headers.get("x-request-id") ?? response.headers.get("request-id") ?? response.headers.get("x-goog-request-id"));
      if (requestId) evidence.requestId = requestId;
      evidence.attempts.push({ ...attempt, durationMs: Date.now() - attemptStartedAt, outcome: "response", status: response.status, ...(requestId ? { requestId } : {}) });
      return response;
    } catch (error) {
      evidence.attempts.push({ ...attempt, durationMs: Date.now() - attemptStartedAt, outcome: signal.aborted ? abortedOutcome() : "network-error" });
      throw error;
    }
  };

  return {
    signal,
    fetch: observedFetch,
    response(metadata: { model?: unknown; responseId?: unknown; requestId?: unknown; usage?: Partial<ProviderTokenUsage> }) {
      const reportedModel = identifier(metadata.model);
      if (reportedModel) {
        evidence.reportedModel = reportedModel;
        runtime.onResolvedModel?.(reportedModel);
      }
      evidence.responseId = identifier(metadata.responseId);
      evidence.requestId = identifier(metadata.requestId) ?? evidence.requestId;
      evidence.usage = {
        inputTokens: tokenCount(metadata.usage?.inputTokens),
        outputTokens: tokenCount(metadata.usage?.outputTokens),
        totalTokens: tokenCount(metadata.usage?.totalTokens),
      };
    },
    fail(error: unknown) {
      evidence.outcome = signal.aborted ? abortedOutcome() : "failed";
      evidence.failureKind = error instanceof ProviderResponseError ? "provider-response"
        : evidence.attempts.some((attempt) => (attempt.status ?? 0) >= 400) ? "http" : "network-or-client";
    },
    finish() {
      clearTimeout(timer);
      evidence.durationMs = Date.now() - startedAt;
      if (evidence.outcome === "running") evidence.outcome = "succeeded";
    },
  };
}
