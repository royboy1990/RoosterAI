import { readFile } from "node:fs/promises";
import type { DeliveryChannel, DeliveryPayload, RunContext } from "../types";
import { telegramHtmlToPlain, toTelegramMessages } from "./telegram-format";

interface TelegramSendResponse {
  ok?: boolean;
  description?: string;
}

/** Telegram answered and said no — as opposed to a timeout or network error. */
class TelegramApiError extends Error {
  constructor(
    readonly status: number,
    detail: string,
  ) {
    super(`Telegram ${status}: ${detail}`);
  }
}

type TelegramCall = (
  method: string,
  body: Record<string, unknown> | FormData,
) => Promise<void>;

function telegramClient(token: string, signal: AbortSignal): TelegramCall {
  return async (method, body) => {
    const isForm = body instanceof FormData;
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      // fetch sets the multipart boundary itself for FormData.
      headers: isForm ? undefined : { "Content-Type": "application/json" },
      body: isForm ? body : JSON.stringify(body),
      signal,
    });
    const raw = (await res
      .json()
      .catch(() => ({}))) as TelegramSendResponse;
    if (!res.ok || raw.ok === false) {
      throw new TelegramApiError(res.status, raw.description ?? res.statusText);
    }
  };
}

async function sendText(
  call: TelegramCall,
  chatId: string,
  html: string,
  ctx: RunContext,
): Promise<void> {
  const base = {
    chat_id: chatId,
    link_preview_options: { is_disabled: true },
  };
  try {
    await call("sendMessage", { ...base, text: html, parse_mode: "HTML" });
  } catch (err) {
    // Only a formatting rejection is safe to resend; anything else would fail
    // again or risk a duplicate.
    if (
      !(err instanceof TelegramApiError) ||
      err.status !== 400 ||
      !err.message.includes("parse entities")
    ) {
      throw err;
    }
    ctx.log(`telegram: formatting rejected, resending as plain text (${err.message})`);
    await call("sendMessage", { ...base, text: telegramHtmlToPlain(html) });
  }
}

/** Voice message first; a regular audio file if Telegram refuses the voice. */
async function sendSpokenBrief(
  call: TelegramCall,
  chatId: string,
  audioPath: string,
  ctx: RunContext,
): Promise<void> {
  const mp3 = new Blob([await readFile(audioPath)], { type: "audio/mpeg" });
  const form = (field: "voice" | "audio"): FormData => {
    const data = new FormData();
    data.set("chat_id", chatId);
    data.set(field, mp3, "morning-brief.mp3");
    if (field === "audio") {
      data.set("title", "Morning brief");
      data.set("performer", "RoosterAI");
    }
    return data;
  };

  ctx.log(`telegram: sendVoice bytes=${mp3.size}`);
  try {
    await call("sendVoice", form("voice"));
  } catch (err) {
    if (!(err instanceof TelegramApiError)) {
      throw err;
    }
    ctx.log(`telegram: voice refused, sending as audio file (${err.message})`);
    await call("sendAudio", form("audio"));
  }
}

/**
 * Telegram Bot API via plain fetch: formatted text, then the spoken brief when
 * this wake produced one. Env: TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID.
 */
export const telegramDelivery: DeliveryChannel = {
  id: "telegram",
  label: "Telegram",
  description: "Send the brief (and its voice version) to a Telegram chat.",
  tags: ["delivery"],
  setupDocs: ".env.example",
  requiredEnv: ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"],
  async deliver(payload: DeliveryPayload, ctx: RunContext): Promise<void> {
    const token = process.env.TELEGRAM_BOT_TOKEN!.trim();
    const chatId = process.env.TELEGRAM_CHAT_ID!.trim();
    const call = telegramClient(token, ctx.signal);

    const messages = toTelegramMessages(payload.text);
    ctx.log(
      `telegram: sendMessage messages=${messages.length} chars=${payload.text.length}`,
    );
    for (const html of messages) {
      await sendText(call, chatId, html, ctx);
    }

    // An unchanged wake is a one-line pointer — not worth a voice message.
    if (!payload.audioPath || payload.brief.wakeMode === "unchanged") {
      return;
    }
    try {
      await sendSpokenBrief(call, chatId, payload.audioPath, ctx);
    } catch (err) {
      // The text already landed, so the wake counts as delivered.
      const message = err instanceof Error ? err.message : String(err);
      ctx.log(`telegram: spoken brief failed (text delivered): ${message}`);
    }
  },
};
