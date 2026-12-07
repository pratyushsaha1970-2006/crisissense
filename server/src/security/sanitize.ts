const ZERO_WIDTH_AND_BIDI_REGEX = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;

function stripDisallowedControlChars(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    // Keep \t (0x09) and \n (0x0A); drop ASCII/C1 control characters.
    if (code !== 0x09 && code !== 0x0a && (code <= 0x1f || (code >= 0x7f && code <= 0x9f))) {
      continue;
    }
    out += value[i]!;
  }
  return out;
}

export function sanitizeInput(text: string): string {
  return stripDisallowedControlChars(text.normalize("NFC").replace(ZERO_WIDTH_AND_BIDI_REGEX, ""))
    .replace(/\s+/g, " ")
    .trim();
}
