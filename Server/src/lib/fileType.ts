// Upload type checking. The declared MIME type and file name both come from the
// client, so neither is trusted on its own: the extension, the declared type and
// the file's leading bytes must all agree on one allowed type.

export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

type AllowedType = { mime: string; extensions: string[]; matches: (buf: Buffer) => boolean };

const startsWith = (buf: Buffer, bytes: number[], offset = 0) =>
  buf.length >= offset + bytes.length && bytes.every((b, i) => buf[offset + i] === b);

function looksLikeText(buf: Buffer): boolean {
  if (buf.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(buf);
    return true;
  } catch {
    return false;
  }
}

const ALLOWED: AllowedType[] = [
  { mime: "application/pdf", extensions: ["pdf"], matches: (b) => startsWith(b, [0x25, 0x50, 0x44, 0x46, 0x2d]) },
  { mime: "image/jpeg", extensions: ["jpg", "jpeg"], matches: (b) => startsWith(b, [0xff, 0xd8, 0xff]) },
  { mime: "image/png", extensions: ["png"], matches: (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  { mime: "image/gif", extensions: ["gif"], matches: (b) => startsWith(b, [0x47, 0x49, 0x46, 0x38]) },
  {
    mime: "image/webp",
    extensions: ["webp"],
    matches: (b) => startsWith(b, [0x52, 0x49, 0x46, 0x46]) && startsWith(b, [0x57, 0x45, 0x42, 0x50], 8),
  },
  { mime: "text/plain", extensions: ["txt"], matches: looksLikeText },
];

export const ALLOWED_UPLOAD_DESCRIPTION = "PDF, JPEG, PNG, GIF, WEBP or plain text";

function extensionOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i === -1 ? "" : name.slice(i + 1).toLowerCase();
}

/** Cheap pre-check on name + declared type, before the body is buffered. */
export function isAllowedDeclaredType(filename: string, mimetype: string): boolean {
  const ext = extensionOf(filename);
  const mime = (mimetype || "").toLowerCase().split(";")[0].trim();
  return ALLOWED.some((t) => t.extensions.includes(ext) && t.mime === mime);
}

/** Returns the verified MIME type, or null when name, declared type and content disagree. */
export function detectAllowedType(filename: string, mimetype: string, buf: Buffer): string | null {
  const ext = extensionOf(filename);
  const mime = (mimetype || "").toLowerCase().split(";")[0].trim();
  const type = ALLOWED.find((t) => t.extensions.includes(ext) && t.mime === mime);
  if (!type || !type.matches(buf)) return null;
  return type.mime;
}
