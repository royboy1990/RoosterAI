/**
 * Local public list prices for cost estimates on briefs.
 * Not a billing API — freeze estimatedUsd onto BriefRecord.usage at write time.
 *
 * Sources (pricedAt 2026-12-24):
 * - OpenAI chat / TTS: https://developers.openai.com/api/docs/pricing
 * - Anthropic Claude: https://platform.claude.com/docs/en/about-claude/pricing
 * - Google Gemini: https://aistudio.google.com/docs/pricing
 *
 * TTS estimate uses input characters only (plan: per 1M chars). OpenAI also
 * bills audio output tokens; we omit that so the local estimate stays
 * character-driven and slightly under real invoice cost.
 */

export const PRICED_AT = "2026-12-24";

/** USD per 1M input / output tokens. */
export interface ChatModelPrice {
  inputPer1M: number;
  outputPer1M: number;
  /** Introductory rate that applies before `before` (ISO date, UTC). */
  intro?: { before: string; inputPer1M: number; outputPer1M: number };
}

/** USD per 1M input characters (TTS). */
export interface TtsModelPrice {
  inputCharsPer1M: number;
}

export const CHAT_PRICES: Readonly<Record<string, ChatModelPrice>> = {
  // Offline / local — always $0
  stub: { inputPer1M: 0, outputPer1M: 0 },
  local: { inputPer1M: 0, outputPer1M: 0 },

  // OpenAI defaults + common ids
  "gpt-6.1-terra": { inputPer1M: 1.0, outputPer1M: 5.0 },
  "gpt-6.2-sol": { inputPer1M: 2.0, outputPer1M: 10.0 },
  "gpt-6-luna": { inputPer1M: 0.1, outputPer1M: 0.5 },
  "gpt-5.6-terra": { inputPer1M: 2.0, outputPer1M: 12.0 },
  "gpt-4o": { inputPer1M: 2.5, outputPer1M: 10.0 },
  "gpt-4o-mini": { inputPer1M: 0.15, outputPer1M: 0.6 },

  // Anthropic
  "claude-sonnet-5-6": { inputPer1M: 2.0, outputPer1M: 10.0 },
  "claude-opus-5-6": { inputPer1M: 4.0, outputPer1M: 20.0 },

  // Google — output price includes thinking tokens
  "gemini-3.8-flash": {
    inputPer1M: 1.5,
    outputPer1M: 7.5,
    intro: { before: "2027-01-01", inputPer1M: 0.75, outputPer1M: 3.75 },
  },
  "gemini-3.6-flash": {
    inputPer1M: 1.5,
    outputPer1M: 7.5,
    intro: { before: "2027-01-01", inputPer1M: 0.75, outputPer1M: 3.75 },
  },
  "gemini-3.5-flash-lite": { inputPer1M: 0.3, outputPer1M: 2.5 },
};

export const TTS_PRICES: Readonly<Record<string, TtsModelPrice>> = {
  // Community / docs historically framed input as ~$0.60 / 1M characters.
  "gpt-4o-mini-tts": { inputCharsPer1M: 0.6 },
};
