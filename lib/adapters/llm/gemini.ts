// =========================================================
// lib/adapters/llm/gemini.ts
// Google Gemini adapter — with AbortSignal + timeout support
// =========================================================

import type { EnhancedGenerateContentResponse, GenerateContentResponse } from "@google/generative-ai";
import type { LLMAdapter, LLMMessage, LLMOptions } from "../../ports/llm";
import { ProviderResponseError } from "../../errors/provider-response-error";
import { beginProviderCall, type ProviderRuntime } from "./provider-execution";

const LLM_TIMEOUT_MS = 90_000; // 90s timeout per call

const MODEL_MAX_TOKENS: Record<string, number> = {
  "gemini-3.8-flash":       24_000,
  "gemini-3.7-flash":       16_000,
  "gemini-3.5-flash":       16_000,
  "gemini-3.1-pro-preview": 16_000,
};

export function buildGeminiGenerationConfig(model: string, options: LLMOptions = {}) {
  const modelCap = MODEL_MAX_TOKENS[model] ?? 8192;
  return {
    maxOutputTokens: Math.min(options.maxTokens ?? modelCap, modelCap),
    // Gemini 3.8 Flash rejects custom sampling parameters. Preserve the old-model behavior.
    ...(!model.startsWith("gemini-3.8") && !model.startsWith("gemini-3.7")
      ? { temperature: options.temperature ?? 0.7 }
      : {}),
  };
}

export function completedGeminiResponseText(
  response: Pick<EnhancedGenerateContentResponse, "candidates" | "text">,
  model: string
): string {
  if (response.candidates?.[0]?.finishReason === "MAX_TOKENS") {
    throw new ProviderResponseError(`Gemini returned an incomplete response (${model}, reason: max output tokens).`, "incomplete");
  }
  const text = response.text().trim();
  if (!text) {
    throw new ProviderResponseError(`Gemini returned no output text (${model}).`, "empty_output");
  }
  return text;
}

export class GeminiAdapter implements LLMAdapter {
  private model: string;
  private signal?: AbortSignal;

  constructor(private apiKey: string, model = "gemini-3.7-flash", signal?: AbortSignal, private runtime: ProviderRuntime = {}) {
    this.model  = model;
    this.signal = signal;
  }

  async complete(messages: LLMMessage[], options: LLMOptions = {}): Promise<string> {
    const call = beginProviderCall(this.runtime, "gemini", this.model, options, this.signal, LLM_TIMEOUT_MS);

    try {
      call.signal.throwIfAborted();
      if (!messages.length) throw new Error("No messages provided to GeminiAdapter");
      // A single REST transport is injectable and observes the same deadline through
      // fetch/body consumption. Client abort does not guarantee server cancellation/billing.
      const response = await call.fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:generateContent`, {
        method: "POST", signal: call.signal,
        headers: { "Content-Type": "application/json", "x-goog-api-key": this.apiKey },
        body: JSON.stringify({
          contents: messages.map((message) => ({ role: message.role === "assistant" ? "model" : "user", parts: [{ text: message.content }] })),
          ...(options.systemPrompt ? { systemInstruction: { parts: [{ text: options.systemPrompt }] } } : {}),
          generationConfig: buildGeminiGenerationConfig(this.model, options),
        }),
      });
      if (!response.ok) throw Object.assign(new Error(response.status === 401
        ? "Gemini provider authentication failed" : `Gemini provider request failed with HTTP ${response.status}`), { status: response.status });
      const payload = await response.json() as GenerateContentResponse & { modelVersion?: string; responseId?: string };
      call.response({ model: payload.modelVersion, responseId: payload.responseId,
        usage: { inputTokens: payload.usageMetadata?.promptTokenCount, outputTokens: payload.usageMetadata?.candidatesTokenCount, totalTokens: payload.usageMetadata?.totalTokenCount } });
      call.signal.throwIfAborted();
      return completedGeminiResponseText({
        candidates: payload.candidates,
        text: () => (payload.candidates?.[0]?.content?.parts ?? [])
          .filter((part) => !(part as { thought?: boolean }).thought)
          .map((part) => "text" in part ? part.text ?? "" : "").join(""),
      }, this.model);
    } catch (error) {
      call.fail(error);
      throw error;
    } finally {
      call.finish();
    }
  }
}
