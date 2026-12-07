const EMAIL_REGEX = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

// Matches phone-like digit sequences (optional +country code, spaces, dashes, or parens)
// without trailing ":" (to avoid timestamps like "2026-12-07 13:55") or preceding decimal points.
const PHONE_CANDIDATE_REGEX =
  /(?<![\dA-Za-z.])(?:\+\d{1,3}[\s-]?)?(?:\(\d{1,5}\)[\s-]?)*\d+(?:[\s-](?:\(\d{1,5}\)|\d+))*(?![\dA-Za-z:])/g;

export function maskPII(text: string): string {
  const withoutEmails = text.replace(EMAIL_REGEX, "[EMAIL]");

  return withoutEmails.replace(PHONE_CANDIDATE_REGEX, (match) => {
    const digitsOnly = match.replace(/\D/g, "");
    return digitsOnly.length >= 10 ? "[PHONE]" : match;
  });
}
