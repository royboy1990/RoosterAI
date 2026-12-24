/**
 * Offline verification for Telegram delivery. fetch is stubbed — nothing is sent.
 * Run: npm run verify:telegram
 */
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { telegramDelivery } from "../src/core/delivery/telegram";
import {
  TELEGRAM_MAX_CHARS,
  telegramHtmlToPlain,
  toTelegramMessages,
} from "../src/core/delivery/telegram-format";
import type { BriefRecord, WakeMode } from "../src/core/types";

const BRIEF = `### Priority

!!! Check **Site B** landing page

* **Mail:** 2 < 3 & counting, see \`/\` and *best-games*
- Nothing else; 5 * 3 * 2 stays put

---

### Sites Overview

| Site | Sessions | Signal |
| --- | --- | --- |
| **Site A** | 37 (↓27%) | **Tension:** clicks up |
| **Site B** | 2 (→0%) | |

1. **Fix** the tag`;

const EXPECTED = `<b>Priority</b>
🚨 <b>Check Site B landing page</b>

• <b>Mail:</b> 2 &lt; 3 &amp; counting, see <code>/</code> and <i>best-games</i>
• Nothing else; 5 * 3 * 2 stays put

<b>Sites Overview</b>
<b>Site A</b>
Sessions: 37 (↓27%) · Signal: <b>Tension:</b> clicks up

<b>Site B</b>
Sessions: 2 (→0%)

1. <b>Fix</b> the tag`;

interface Call {
  method: string;
  json?: Record<string, unknown>;
  form?: FormData;
}

type Reply = { status: number; description: string } | Error | undefined;

async function deliver(options: {
  text?: string;
  audioPath?: string;
  wakeMode?: WakeMode;
  reply?: (call: Call) => Reply;
}): Promise<{ calls: Call[]; logs: string[] }> {
  const calls: Call[] = [];
  const logs: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    // Round-trip through Request so multipart bodies are really encoded.
    const req = new Request(input, init);
    const call: Call = { method: new URL(req.url).pathname.split("/").pop()! };
    if (req.headers.get("content-type")?.startsWith("multipart/")) {
      call.form = await req.formData();
    } else {
      call.json = (await req.json()) as Record<string, unknown>;
    }
    calls.push(call);
    const reply = options.reply?.(call);
    if (reply instanceof Error) {
      throw reply;
    }
    return reply
      ? Response.json({ ok: false, description: reply.description }, { status: reply.status })
      : Response.json({ ok: true });
  };
  const text = options.text ?? BRIEF;
  const brief: BriefRecord = {
    id: "test",
    createdAt: "2026-12-24T00:00:00.000Z",
    timezone: "UTC",
    demo: false,
    status: "Optimal",
    text,
    digest: "",
    outcomes: [],
    llmProviderId: "stub",
    deliveryChannelId: "telegram",
    wakeMode: options.wakeMode ?? "full",
  };
  try {
    await telegramDelivery.deliver(
      { text, brief, audioPath: options.audioPath },
      {
        signal: AbortSignal.timeout(10_000),
        timezone: "UTC",
        now: new Date(),
        log: (message) => logs.push(message),
      },
    );
  } finally {
    globalThis.fetch = realFetch;
  }
  return { calls, logs };
}

const methods = (calls: Call[]): string[] => calls.map((c) => c.method);

function verifyFormatting(): void {
  assert.deepEqual(toTelegramMessages(BRIEF), [EXPECTED]);
  assert.deepEqual(toTelegramMessages("  \n\n"), []);
  assert.equal(telegramHtmlToPlain("<b>a &amp;lt; b</b>"), "a &lt; b");

  // Splitting: within the cap, balanced tags, and no words lost.
  const words = Array.from({ length: 3000 }, (_, i) => `w${i}&`);
  const long = [
    "### Head",
    ...words.slice(0, 1000).map((w) => `- **${w}** item`),
    words.slice(1000).join(" "),
  ].join("\n");
  const parts = toTelegramMessages(long);
  assert.ok(parts.length > 1);
  for (const part of parts) {
    assert.ok(part.length <= TELEGRAM_MAX_CHARS, `part is ${part.length} chars`);
    assert.equal(part.match(/<b>/g)?.length, part.match(/<\/b>/g)?.length);
  }
  const seen = new Set(telegramHtmlToPlain(parts.join("\n")).split(/\s+/));
  assert.deepEqual(words.filter((w) => !seen.has(w)), []);

  // No spaces to break on, made of surrogate pairs.
  const emoji = toTelegramMessages("🐓".repeat(5000));
  assert.equal(emoji.join("").replace(/\n/g, ""), "🐓".repeat(5000));
  assert.ok(emoji.every((part) => part.length <= TELEGRAM_MAX_CHARS));
  assert.ok(emoji.every((part) => part.isWellFormed()));
}

async function verifyDelivery(audioPath: string, bytes: Buffer): Promise<void> {
  const ok = await deliver({ audioPath });
  assert.deepEqual(methods(ok.calls), ["sendMessage", "sendVoice"]);
  assert.equal(ok.calls[0]!.json!.text, EXPECTED);
  assert.equal(ok.calls[0]!.json!.parse_mode, "HTML");
  const voice = ok.calls[1]!.form!;
  assert.equal(voice.get("chat_id"), "42");
  assert.deepEqual(
    Buffer.from(await (voice.get("voice") as File).arrayBuffer()),
    bytes,
  );
  assert.ok(ok.logs.every((l) => !l.includes("test-token") && !l.includes("chat=")));

  assert.deepEqual(methods((await deliver({})).calls), ["sendMessage"]);
  assert.deepEqual(
    methods((await deliver({ audioPath, wakeMode: "unchanged" })).calls),
    ["sendMessage"],
  );

  // Formatting rejected → same message again as plain text.
  const plain = await deliver({
    reply: (c) =>
      c.json?.parse_mode
        ? { status: 400, description: "Bad Request: can't parse entities" }
        : undefined,
  });
  assert.equal(plain.calls.length, 2);
  assert.equal(plain.calls[1]!.json!.text, telegramHtmlToPlain(EXPECTED));

  // Any other text failure is a failed delivery, with no resend or voice.
  let attempts = 0;
  await assert.rejects(
    deliver({
      audioPath,
      reply: () => {
        attempts += 1;
        return { status: 400, description: "Bad Request: chat not found" };
      },
    }),
    /chat not found/,
  );
  assert.equal(attempts, 1);

  // Voice refused → audio file. Both refused → still delivered.
  const refused = { status: 400, description: "VOICE_MESSAGES_FORBIDDEN" };
  const audio = await deliver({
    audioPath,
    reply: (c) => (c.method === "sendVoice" ? refused : undefined),
  });
  assert.deepEqual(methods(audio.calls), ["sendMessage", "sendVoice", "sendAudio"]);
  const neither = await deliver({
    audioPath,
    reply: (c) => (c.form ? refused : undefined),
  });
  assert.ok(neither.logs.some((l) => l.includes("spoken brief failed")));

  // A timeout may have gone through, so don't send a second copy.
  const timedOut = await deliver({
    audioPath,
    reply: (c) => (c.form ? new Error("timed out") : undefined),
  });
  assert.deepEqual(methods(timedOut.calls), ["sendMessage", "sendVoice"]);

  const missing = await deliver({ audioPath: `${audioPath}.nope` });
  assert.deepEqual(methods(missing.calls), ["sendMessage"]);
}

async function main(): Promise<void> {
  process.env.TELEGRAM_BOT_TOKEN = "test-token";
  process.env.TELEGRAM_CHAT_ID = "42";
  verifyFormatting();
  const dir = await mkdtemp(path.join(tmpdir(), "rooster-telegram-"));
  try {
    const bytes = Buffer.from([0x49, 0x44, 0x33, 0x00, 0xff, 0xfb]);
    const audioPath = path.join(dir, "brief.mp3");
    await writeFile(audioPath, bytes);
    await verifyDelivery(audioPath, bytes);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  console.log("verify-telegram: ok");
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
