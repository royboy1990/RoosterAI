import type {
  LlmCompleteInput,
  LlmCompletion,
  LlmProvider,
  RunContext,
} from "../types";

interface OpenAiChatResponse {
  choices?: Array<{
    message?: { content?: string | null };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
  error?: { message?: string };
}

/**
 * OpenAI-compatible chat completions via plain fetch.
 * Covers OpenAI, Groq, OpenRouter, Ollama, and LM Studio through OPENAI_BASE_URL.
 */
export const openaiCompatibleProvider: LlmProvider = {
  id: "openai-compatible",
  label: "OpenAI-compatible",
  description:
    "OpenAI, Groq, OpenRouter, Ollama, or LM Studio via chat completions.",
  tags: ["llm"],
  setupDocs: ".env.example",
  defaultModel: "gpt-6.1-terra",
  optionalEnv: ["OPENAI_BASE_URL"],
  requiredEnv: ["OPENAI_API_KEY"],
  async complete(
    input: LlmCompleteInput,
    ctx: RunContext,
  ): Promise<LlmCompletion> {
    const apiKey = process.env.OPENAI_API_KEY!.trim();
    const baseUrl = (
      process.env.OPENAI_BASE_URL?.trim() || "https://api.openai.com/v1"
    ).replace(/\/$/, "");

    const url = `${baseUrl}/chat/completions`;
    ctx.log(`llm openai-compatible: POST ${url} model=${input.model}`);

    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      // Omit temperature: GPT-5 / o-series (and some compatible hosts) reject
      // any value other than the model default. Older chat models use their
      // API default, which is fine for a morning brief.
      body: JSON.stringify({
        model: input.model,
        messages: [
          { role: "system", content: input.system },
          { role: "user", content: input.user },
        ],
        // Reasoning models only; other models and compatible hosts reject it.
        ...(input.effort && /^gpt-[5-9]/.test(input.model)
          ? { reasoning_effort: input.effort }
          : {}),
      }),
      signal: ctx.signal,
    });

    const raw = (await res.json()) as OpenAiChatResponse;
    if (!res.ok) {
      const detail = raw.error?.message ?? res.statusText;
      throw new Error(`OpenAI-compatible ${res.status}: ${detail}`);
    }

    const text = raw.choices?.[0]?.message?.content?.trim();
    if (!text) {
      throw new Error("OpenAI-compatible response missing choices[0].message.content");
    }

    const inputTokens = raw.usage?.prompt_tokens;
    const outputTokens = raw.usage?.completion_tokens;
    const usage =
      typeof inputTokens === "number" && typeof outputTokens === "number"
        ? { inputTokens, outputTokens }
        : undefined;

    return { text, usage };
  },
};
