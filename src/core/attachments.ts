import type { Attachment, Message } from "./types.ts";

/** Most files sent with one Copilot message; older ones are mentioned by name only. */
export const MAX_ATTACHMENTS = 5;

const EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
  "image/svg+xml": "svg",
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/csv": "csv",
  "text/html": "html",
  "application/json": "json",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
};

/**
 * Build an attachment with a stable, unique name: the same bytes always get the same name, so a
 * harness resending its history produces identical transcripts (and chat continuation still matches).
 */
export function makeAttachment(mimeType: string, data: Uint8Array, filename?: string): Attachment {
  const mime = mimeType.toLowerCase().split(";")[0]!.trim() || "application/octet-stream";
  const id = Bun.hash(data).toString(36).slice(0, 8);
  const given = filename?.split(/[\\/]/).pop()?.trim();
  const extMatch = given?.match(/\.([A-Za-z0-9]{1,8})$/);
  const ext = extMatch?.[1]?.toLowerCase() ?? EXT[mime] ?? "bin";
  const stem =
    (given ? given.slice(0, given.length - (extMatch?.[0].length ?? 0)) : "")
      .replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || (mime.startsWith("image/") ? "image" : "document");
  return { name: `${stem}-${id}.${ext}`, mimeType: mime, data };
}

export function fromBase64(mimeType: string, b64: string, filename?: string): Attachment {
  return makeAttachment(mimeType, Buffer.from(b64, "base64"), filename);
}

/** `data:<mime>;base64,<data>` → attachment; null for anything else (e.g. http URLs). */
export function fromDataUrl(url: string, filename?: string): Attachment | null {
  const m = url.match(/^data:([^;,]*)((?:;[^;,]*)*?),(.*)$/s);
  if (!m) return null;
  const isB64 = /;base64/i.test(m[2]!);
  const data = isB64 ? Buffer.from(m[3]!, "base64") : Buffer.from(decodeURIComponent(m[3]!), "utf8");
  return makeAttachment(m[1] || "application/octet-stream", data, filename);
}

/** Attachments to upload with a message: the most recent ones, oldest first, deduplicated by name. */
export function pickAttachments(messages: Message[], max = MAX_ATTACHMENTS): Attachment[] {
  const seen = new Set<string>();
  const out: Attachment[] = [];
  for (let i = messages.length - 1; i >= 0 && out.length < max; i--) {
    const m = messages[i]!;
    if (m.role === "assistant") continue;
    const list = m.attachments ?? [];
    for (let j = list.length - 1; j >= 0 && out.length < max; j--) {
      const a = list[j]!;
      if (seen.has(a.name)) continue;
      seen.add(a.name);
      out.unshift(a);
    }
  }
  return out;
}
