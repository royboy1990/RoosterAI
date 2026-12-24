/**
 * Brief markdown → Telegram HTML messages.
 * Telegram has no headings, lists or tables, so headings become bold lines and
 * each table row becomes a short labelled block that reads well on a phone.
 */

/** Telegram hard-caps message text at 4096 characters. */
export const TELEGRAM_MAX_CHARS = 4096;

/** Longest entity we emit for one source character is `&amp;`. */
const MAX_ESCAPE_GROWTH = 5;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

const INLINE_RE = /\*\*(.+?)\*\*|`([^`]+)`|\*(?![\s*])([^*]*[^\s*])\*/g;

function stripInlines(text: string): string {
  return text.replace(
    INLINE_RE,
    (_match, bold?: string, code?: string, italic?: string) =>
      bold !== undefined ? stripInlines(bold) : (code ?? italic ?? ""),
  );
}

/** Tags never nest, so every rendered line is valid HTML on its own. */
function renderInlines(text: string): string {
  let out = "";
  let last = 0;
  for (const match of text.matchAll(INLINE_RE)) {
    out += escapeHtml(text.slice(last, match.index));
    const [whole, bold, code, italic] = match;
    if (bold !== undefined) {
      out += `<b>${escapeHtml(stripInlines(bold))}</b>`;
    } else if (code !== undefined) {
      out += `<code>${escapeHtml(code)}</code>`;
    } else {
      out += `<i>${escapeHtml(italic!)}</i>`;
    }
    last = match.index + whole.length;
  }
  return out + escapeHtml(text.slice(last));
}

function boldLine(text: string): string {
  return `<b>${escapeHtml(stripInlines(text))}</b>`;
}

function isTableRow(line: string): boolean {
  return line.startsWith("|") && line.includes("|", 1);
}

function splitCells(line: string): string[] {
  return line
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function isSeparatorRow(line: string): boolean {
  return (
    isTableRow(line) && splitCells(line).every((cell) => /^:?-+:?$/.test(cell))
  );
}

/** First cell is the row title; the rest read as "Header: value". */
function renderTableRow(headers: string[], cells: string[]): string[] {
  const lines: string[] = [];
  if (cells[0]) {
    lines.push(boldLine(cells[0]));
  }
  const values = cells.slice(1).flatMap((cell, index) => {
    if (!cell) {
      return [];
    }
    const header = stripInlines(headers[index + 1] ?? "");
    return header ? `${escapeHtml(header)}: ${renderInlines(cell)}` : renderInlines(cell);
  });
  if (values.length > 0) {
    lines.push(values.join(" · "));
  }
  return lines;
}

/** A line too long for one message loses its styling but keeps every word. */
function splitLongLine(source: string, maxChars: number): string[] {
  const size = Math.max(1, Math.floor(maxChars / MAX_ESCAPE_GROWTH));
  const pieces: string[] = [];
  let rest = stripInlines(source);
  while (rest.length > size) {
    const space = rest.lastIndexOf(" ", size);
    let cut = space > 0 ? space : size;
    // Never cut an emoji (surrogate pair) in half.
    if (/[\uD800-\uDBFF]/.test(rest[cut - 1]!)) {
      cut = cut > 1 ? cut - 1 : cut + 1;
    }
    pieces.push(escapeHtml(rest.slice(0, cut).trimEnd()));
    rest = rest.slice(cut).trimStart();
  }
  if (rest) {
    pieces.push(escapeHtml(rest));
  }
  return pieces;
}

/** Group lines into blocks: a block is kept in one message when it fits. */
function renderBlocks(text: string, maxChars: number): string[][] {
  const lines = text.replace(/\r\n/g, "\n").split("\n").map((l) => l.trim());
  const blocks: string[][] = [];
  let current: string[] = [];

  const flush = (): void => {
    if (current.length > 0) {
      blocks.push(current);
      current = [];
    }
  };
  const push = (html: string, source: string): void => {
    if (html.length <= maxChars) {
      current.push(html);
    } else {
      current.push(...splitLongLine(source, maxChars));
    }
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    i += 1;

    if (!line || /^(-{3,}|\*{3,}|_{3,})$/.test(line)) {
      // Keep a heading attached to the content that follows it.
      const onlyHeading = current.length === 1 && /^<b>.*<\/b>$/.test(current[0]!);
      if (line || !onlyHeading) {
        flush();
      }
      continue;
    }

    const heading = /^#{1,6}\s+(.+)$/.exec(line);
    if (heading) {
      flush();
      push(boldLine(heading[1]!), heading[1]!);
      continue;
    }

    const urgent = /^!!!\s+(.+)$/.exec(line);
    if (urgent) {
      push(`🚨 ${boldLine(urgent[1]!)}`, `🚨 ${urgent[1]!}`);
      continue;
    }

    if (isTableRow(line) && i < lines.length && isSeparatorRow(lines[i]!)) {
      const headers = splitCells(line);
      i += 1;
      while (i < lines.length && isTableRow(lines[i]!)) {
        const row = lines[i]!;
        i += 1;
        const [title, ...details] = renderTableRow(headers, splitCells(row));
        if (title) {
          push(title, splitCells(row)[0] || row);
        }
        for (const detail of details) {
          push(detail, splitCells(row).slice(1).join(" · "));
        }
        flush();
      }
      continue;
    }

    const bullet = /^[-*]\s+(.+)$/.exec(line);
    if (bullet) {
      push(`• ${renderInlines(bullet[1]!)}`, `• ${bullet[1]!}`);
      continue;
    }

    push(renderInlines(line), line);
  }
  flush();
  return blocks;
}

/** Render a brief as one or more HTML messages, each within Telegram's cap. */
export function toTelegramMessages(
  text: string,
  maxChars: number = TELEGRAM_MAX_CHARS,
): string[] {
  const messages: string[] = [];
  let current = "";

  const append = (chunk: string, separator: string): void => {
    if (!current) {
      current = chunk;
    } else if (current.length + separator.length + chunk.length <= maxChars) {
      current += separator + chunk;
    } else {
      messages.push(current);
      current = chunk;
    }
  };

  for (const block of renderBlocks(text, maxChars)) {
    const whole = block.join("\n");
    if (whole.length <= maxChars) {
      append(whole, "\n\n");
      continue;
    }
    block.forEach((line, index) => append(line, index === 0 ? "\n\n" : "\n"));
  }
  if (current) {
    messages.push(current);
  }
  return messages;
}

/** Undo our own HTML — used when Telegram rejects the formatted version. */
export function telegramHtmlToPlain(html: string): string {
  return html
    .replace(/<\/?(?:b|i|code)>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}
