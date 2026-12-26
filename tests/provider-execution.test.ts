import test from "node:test";
import assert from "node:assert/strict";
import { createGenerationDependencies } from "../lib/adapters/composition-root";
import { ProviderExecutionRecorder } from "../lib/adapters/llm/provider-execution";
import { DEFAULT_MODEL, resolveProviderModel, type Provider } from "../lib/llm-adapter/types";
import { buildExecutionEvidence } from "../lib/engine/execution-evidence";

const providers: Provider[] = ["openai", "anthropic", "gemini", "openrouter"];
const messages = [{ role: "user" as const, content: "PRIVATE_BRIEF_DO_NOT_RECORD" }];
const secret = "PRIVATE_TEST_KEY_DO_NOT_RECORD";

function payload(provider: Provider, model = DEFAULT_MODEL[provider]) {
  switch (provider) {
    case "openai": return {
      id: "resp_fixture", object: "response", status: "completed", model,
      output: [{ type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "PRIVATE_OUTPUT_DO_NOT_RECORD", annotations: [] }] }],
      usage: { input_tokens: 11, output_tokens: 7, total_tokens: 18 }, error: null, incomplete_details: null,
    };
    case "anthropic": return {
      id: "msg_fixture", type: "message", role: "assistant", model, stop_reason: "end_turn", stop_sequence: null,
      content: [{ type: "text", text: "PRIVATE_OUTPUT_DO_NOT_RECORD" }], usage: { input_tokens: 11, output_tokens: 7 },
    };
    case "gemini": return {
      modelVersion: model, responseId: "gem_fixture",
      candidates: [{ finishReason: "STOP", content: { role: "model", parts: [{ text: "PRIVATE_OUTPUT_DO_NOT_RECORD" }] } }],
      usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 7, totalTokenCount: 18 },
    };
    case "openrouter": return {
      id: "router_fixture", model,
      choices: [{ finish_reason: "stop", message: { content: "PRIVATE_OUTPUT_DO_NOT_RECORD" } }],
      usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
    };
  }
}

function jsonResponse(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json", "x-request-id": "req_fixture" } });
}

for (const provider of providers) {
  test(`${provider}: resolution and metadata are truthful without changing the text port`, async () => {
    const resolved = `${DEFAULT_MODEL[provider]}-snapshot`;
    let sentModel: unknown;
    const dependencies = createGenerationDependencies({ provider, apiKey: secret, model: DEFAULT_MODEL[provider], fetch: async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      sentModel = body.model ?? body.models?.[0];
      return jsonResponse(payload(provider, resolved));
    } });
    assert.equal(dependencies.resolvedModel?.(), DEFAULT_MODEL[provider]);
    const text = await dependencies.llm.complete(messages, { operation: "fixture-generation", systemPrompt: "PRIVATE_SYSTEM_DO_NOT_RECORD" });
    assert.equal(text, "PRIVATE_OUTPUT_DO_NOT_RECORD");
    assert.equal(dependencies.resolvedModel?.(), resolved);
    if (provider !== "gemini") assert.equal(sentModel, DEFAULT_MODEL[provider]);
    const ledger = dependencies.providerExecution!();
    assert.equal(ledger.logicalCalls, 1);
    assert.equal(ledger.httpAttempts, 1);
    assert.equal(ledger.sdkRetries, 0);
    assert.equal(ledger.calls[0].reportedModel, resolved);
    assert.equal(ledger.calls[0].operation, "fixture-generation");
    assert.equal(ledger.calls[0].outcome, "succeeded");
    assert.equal(ledger.calls[0].requestId, "req_fixture");
    assert.deepEqual(ledger.calls[0].usage, { inputTokens: 11, outputTokens: 7, totalTokens: provider === "anthropic" ? null : 18 });
    assert.equal(ledger.calls[0].gatewayAttempts, provider === "openrouter" ? "not-observable" : "not-applicable");
    const serialized = JSON.stringify(ledger);
    for (const privateValue of [secret, messages[0].content, text, "PRIVATE_SYSTEM_DO_NOT_RECORD"]) assert.ok(!serialized.includes(privateValue));
    ledger.calls[0].configuredModel = "tampered";
    assert.equal(dependencies.providerExecution!().calls[0].configuredModel, DEFAULT_MODEL[provider]);
  });

  test(`${provider}: a pre-aborted call never reaches transport`, async () => {
    const controller = new AbortController();
    controller.abort(new Error("PRIVATE_ABORT_REASON"));
    let attempts = 0;
    const dependencies = createGenerationDependencies({ provider, apiKey: secret, signal: controller.signal,
      fetch: async () => { attempts++; throw new Error("Transport must not be called"); } });
    await assert.rejects(dependencies.llm.complete(messages));
    assert.equal(attempts, 0);
    const ledger = dependencies.providerExecution!();
    assert.equal(ledger.httpAttempts, 0);
    assert.equal(ledger.calls[0].outcome, "cancelled");
    assert.ok(!JSON.stringify(ledger).includes("PRIVATE_ABORT_REASON"));
  });

  test(`${provider}: cancellation reaches the in-flight fetch signal`, async () => {
    const controller = new AbortController();
    const started = Promise.withResolvers<void>();
    let transportSignal: AbortSignal | null | undefined;
    const dependencies = createGenerationDependencies({ provider, apiKey: secret, signal: controller.signal,
      fetch: async (_url, init) => {
        transportSignal = init?.signal;
        started.resolve();
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("Cancelled", "AbortError")), { once: true });
        });
      } });
    const rejection = assert.rejects(dependencies.llm.complete(messages));
    await started.promise;
    controller.abort();
    await rejection;
    assert.equal(transportSignal?.aborted, true);
    const ledger = dependencies.providerExecution!();
    assert.equal(ledger.httpAttempts, 1);
    assert.equal(ledger.calls[0].outcome, "cancelled");
    assert.equal(ledger.calls[0].attempts[0].outcome, "cancelled");
  });

  test(`${provider}: HTTP failure is one observed attempt, not hidden SDK retries`, async () => {
    let attempts = 0;
    const dependencies = createGenerationDependencies({ provider, apiKey: secret, fetch: async () => {
      attempts++;
      return jsonResponse({ error: { type: "rate_limit_error", message: secret, code: "rate_limit_exceeded" } }, 429);
    } });
    await assert.rejects(dependencies.llm.complete(messages));
    assert.equal(attempts, 1);
    const ledger = dependencies.providerExecution!();
    assert.equal(ledger.httpAttempts, 1);
    assert.equal(ledger.calls[0].outcome, "failed");
    assert.equal(ledger.calls[0].failureKind, "http");
    assert.equal(ledger.calls[0].attempts[0].status, 429);
    assert.ok(!JSON.stringify(ledger).includes(secret));
  });
}

test("unknown model fallback uses one shared policy for dispatch and resolved receipt", async () => {
  for (const provider of providers) {
    const dependencies = createGenerationDependencies({ provider, model: "unregistered-benchmark-model", apiKey: secret,
      fetch: async () => jsonResponse(payload(provider)) });
    assert.equal(resolveProviderModel(provider, "unregistered-benchmark-model"), DEFAULT_MODEL[provider]);
    assert.equal(dependencies.resolvedModel?.(), DEFAULT_MODEL[provider]);
    await dependencies.llm.complete(messages);
    assert.equal(dependencies.providerExecution!().calls[0].configuredModel, DEFAULT_MODEL[provider]);
  }
});

test("Gemini REST preserves conversation/system text and excludes hidden thought parts", async () => {
  let body: Record<string, unknown> = {};
  const dependencies = createGenerationDependencies({ provider: "gemini", apiKey: secret, fetch: async (url, init) => {
    assert.equal(String(url), `https://generativelanguage.googleapis.com/v1beta/models/${DEFAULT_MODEL.gemini}:generateContent`);
    assert.equal(new Headers(init?.headers).get("x-goog-api-key"), secret);
    assert.ok(!String(url).includes(secret));
    body = JSON.parse(String(init?.body));
    return jsonResponse({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: "hidden", thought: true }, { text: "visible" }] } }] });
  } });
  const text = await dependencies.llm.complete([{ role: "user", content: "first" }, { role: "assistant", content: "reply" }, ...messages], { systemPrompt: "system" });
  assert.equal(text, "visible");
  assert.deepEqual(body.contents, [{ role: "user", parts: [{ text: "first" }] }, { role: "model", parts: [{ text: "reply" }] }, { role: "user", parts: [{ text: messages[0].content }] }]);
  assert.deepEqual(body.systemInstruction, { parts: [{ text: "system" }] });
  assert.deepEqual(dependencies.providerExecution!().calls[0].usage, { inputTokens: null, outputTokens: null, totalTokens: null });
});

test("parallel direction calls keep their own operation, model and usage records", async () => {
  const first = Promise.withResolvers<Response>();
  const second = Promise.withResolvers<Response>();
  const started = Promise.withResolvers<void>();
  let requests = 0;
  const dependencies = createGenerationDependencies({ provider: "gemini", apiKey: secret, fetch: async () => {
    requests++;
    if (requests === 2) started.resolve();
    return requests === 1 ? first.promise : second.promise;
  } });
  const left = dependencies.llm.complete(messages, { operation: "directions-independent-a" });
  const right = dependencies.llm.complete(messages, { operation: "directions-independent-b" });
  await started.promise;
  second.resolve(jsonResponse(payload("gemini", "gemini-fixture-b")));
  await right;
  first.resolve(jsonResponse(payload("gemini", "gemini-fixture-a")));
  await left;
  const ledger = dependencies.providerExecution!();
  assert.deepEqual(ledger.calls.map((call) => [call.callId, call.operation, call.reportedModel, call.attempts.length]), [
    [1, "directions-independent-a", "gemini-fixture-a", 1], [2, "directions-independent-b", "gemini-fixture-b", 1],
  ]);
});

test("Gemini operation deadline aborts transport instead of abandoning its promise", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const started = Promise.withResolvers<void>();
  let signal: AbortSignal | null | undefined;
  const dependencies = createGenerationDependencies({ provider: "gemini", apiKey: secret, fetch: async (_url, init) => {
    signal = init?.signal;
    started.resolve();
    return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("deadline", "AbortError")), { once: true }));
  } });
  const rejection = assert.rejects(dependencies.llm.complete(messages, { timeoutMs: 5_000 }));
  await started.promise;
  context.mock.timers.tick(5_000);
  await rejection;
  assert.equal(signal?.aborted, true);
  assert.equal(dependencies.providerExecution!().calls[0].outcome, "timed-out");
  context.mock.timers.reset();
});

test("incomplete provider responses retain reported usage without becoming successes", async () => {
  const response = { ...payload("openai"), status: "incomplete", incomplete_details: { reason: "max_output_tokens" } };
  const dependencies = createGenerationDependencies({ provider: "openai", apiKey: secret, fetch: async () => jsonResponse(response) });
  await assert.rejects(dependencies.llm.complete(messages));
  const call = dependencies.providerExecution!().calls[0];
  assert.equal(call.outcome, "failed");
  assert.equal(call.failureKind, "provider-response");
  assert.equal(call.usage.totalTokens, 18);
});

test("ledger details are bounded and unavailable usage is never fabricated", () => {
  const recorder = new ProviderExecutionRecorder();
  for (let index = 0; index < 70; index++) recorder.begin("gemini", "gemini-test", { operation: "private text must not become a label" });
  const ledger = recorder.snapshot();
  assert.equal(ledger.logicalCalls, 70);
  assert.equal(ledger.calls.length, 64);
  assert.equal(ledger.truncated, true);
  assert.equal(ledger.calls[0].operation, "text-completion");
  assert.equal(ledger.calls[0].usage.inputTokens, null);
});

test("execution evidence is additive and legacy evidence needs no ledger", () => {
  const legacy = buildExecutionEvidence({ requestedMode: "fast", provider: "gemini", requestedModel: "gemini-test", resolvedModel: "gemini-test", critiqueSource: "local-preflight", degradations: [] });
  assert.equal(legacy.providerExecution, undefined);
  const recorder = new ProviderExecutionRecorder();
  const current = buildExecutionEvidence({ ...legacy, providerExecution: recorder.snapshot() });
  assert.equal(current.providerExecution?.schemaVersion, 1);
  assert.equal(current.providerExecution?.logicalCalls, 0);
});

test("legacy OpenAI Chat Completions models retain their transport and usage evidence", async () => {
  let body: Record<string, unknown> = {};
  const dependencies = createGenerationDependencies({ provider: "openai", apiKey: secret, model: "gpt-4o-mini", fetch: async (url, init) => {
    assert.match(String(url), /\/chat\/completions$/);
    body = JSON.parse(String(init?.body));
    return jsonResponse({ id: "chat_fixture", model: "gpt-4o-mini", choices: [{ finish_reason: "stop", message: { role: "assistant", content: "legacy output" } }], usage: { prompt_tokens: 0, completion_tokens: 7, total_tokens: 7 } });
  } });
  assert.equal(await dependencies.llm.complete(messages, { maxTokens: 500 }), "legacy output");
  assert.equal(body.model, "gpt-4o-mini");
  assert.equal(body.max_tokens, 500);
  assert.deepEqual(dependencies.providerExecution!().calls[0].usage, { inputTokens: 0, outputTokens: 7, totalTokens: 7 });
});

test("Gemini HTTP authentication failure does not expose an upstream response body", async () => {
  const dependencies = createGenerationDependencies({ provider: "gemini", apiKey: secret, fetch: async () => new Response(secret, { status: 401 }) });
  await assert.rejects(dependencies.llm.complete(messages), /Gemini provider authentication failed/);
  const ledger = dependencies.providerExecution!();
  assert.equal(ledger.calls[0].failureKind, "http");
  assert.equal(ledger.calls[0].attempts[0].status, 401);
  assert.ok(!JSON.stringify(ledger).includes(secret));
});
