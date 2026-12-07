const ZERO_WIDTH_AND_BIDI_REGEX = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;
const DISALLOWED_CONTROL_CHARS_REGEX = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;

export function sanitizeInput(text: string): string {
  return text
    .normalize("NFC")
    .replace(ZERO_WIDTH_AND_BIDI_REGEX, "")
    .replace(DISALLOWED_CONTROL_CHARS_REGEX, "")
    .replace(/\s+/g, " ")
    .trim();
}
