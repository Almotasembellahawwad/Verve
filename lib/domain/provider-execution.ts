export type Provider = "anthropic" | "openai" | "gemini" | "openrouter";

export type ProviderTokenUsage = {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
};

export type ProviderHttpAttempt = {
  attempt: number;
  durationMs: number;
  outcome: "response" | "network-error" | "cancelled" | "timed-out";
  status?: number;
  requestId?: string;
};

/** Numeric/identifier evidence only: never prompts, response text, keys or headers. */
export type ProviderCallEvidence = {
  callId: number;
  provider: Provider;
  operation: string;
  configuredModel: string;
  reportedModel?: string;
  responseId?: string;
  requestId?: string;
  durationMs: number;
  outcome: "running" | "succeeded" | "failed" | "cancelled" | "timed-out";
  failureKind?: "provider-response" | "http" | "network-or-client";
  usage: ProviderTokenUsage;
  attempts: ProviderHttpAttempt[];
  gatewayAttempts: "not-applicable" | "not-observable";
};

export type ProviderExecutionLedger = {
  schemaVersion: 1;
  sdkRetries: 0;
  logicalCalls: number;
  httpAttempts: number;
  truncated: boolean;
  calls: ProviderCallEvidence[];
};
