export interface PrankScanResult {
  suspected: boolean;
  signals: string[];
}

interface PrankRule {
  signal: string;
  pattern: RegExp;
}

const PRANK_RULES: readonly PrankRule[] = [
  {
    signal: "laughing",
    pattern: /\b(?:lol|lmao|haha+|hehe+|jk|just kidding|majak|mazaak|moja kore)\b|[😂🤣😜]/iu
  },
  {
    signal: "for-fun",
    pattern: /\b(?:for fun|prank)\b/i
  },
  {
    signal: "absurd-offer",
    pattern: /\b(?:pizza|party|free\s+(?:food|pizza|beer|drinks|stuff|delivery))\b/i
  },
  {
    signal: "absurd-demand",
    pattern: /\b(?:100+\s+boats?|send\s+(?:the\s+)?army\s+to\s+my\s+house)\b/i
  }
];

export function scanPrank(text: string): PrankScanResult {
  const signals: string[] = [];
  const seen = new Set<string>();

  for (const rule of PRANK_RULES) {
    if (!seen.has(rule.signal) && rule.pattern.test(text)) {
      seen.add(rule.signal);
      signals.push(rule.signal);
    }
  }

  return {
    suspected: signals.length > 0,
    signals
  };
}
