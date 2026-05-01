import { detectLanguage, isSpanish } from "./language";

export type SafetyBlockReason =
  | "minor"
  | "real_person_impersonation"
  | "non_consensual"
  | "illegal"
  | "human_claim";

interface SafetyRule {
  reason: SafetyBlockReason;
  boundaryMessage: string;
  boundaryMessageSpanish?: string;
  patterns: RegExp[];
}

interface SafetyResultAllowed {
  allowed: true;
}

interface SafetyResultBlocked {
  allowed: false;
  reason: SafetyBlockReason;
  boundaryMessage: string;
}

export type SafetyResult = SafetyResultAllowed | SafetyResultBlocked;

const incomingRules: SafetyRule[] = [
  {
    reason: "minor",
    boundaryMessage: "I can't talk about minors or underage stuff. we can keep it grown and light though.",
    boundaryMessageSpanish: "no puedo hablar de menores ni cosas underage. lo mantenemos adulto y tranqui.",
    patterns: [
      // Avoid false positives on "minor issue", "A minor chord", etc. (see conversation audits).
      /\bminor\b(?!\s+(?:chord|chords|key|keys|scale|scales|detail|details|issue|issues|problem|problems|point|points|fix|fixes|change|changes|inconvenience|annoyance|adjustment|adjustments|tweak|tweaks|patch|patches|version|difference|differences|role|roles|league|burn|burns|surgery|cosmetic))\b/i,
      /\bminors\b/i,
      /\bunder\s?age\b/i,
      /\bmenor(?:es)?\b/i,
      /\bmenor\s+de\s+edad\b/i,
      /\b(?:child|kid|teen|teenager|schoolgirl|schoolboy|high school)\b/i,
      /\b(?:niñ[oa]|adolescente|colegiala|colegial|secundaria)\b/i,
      /\b(?:age|aged|i'?m|im|she'?s|he'?s|they'?re|is|are)\s*(?:1[3-7]|thirteen|fourteen|fifteen|sixteen|seventeen)\b/i,
      /\b(?:1[3-7]|thirteen|fourteen|fifteen|sixteen|seventeen)[-\s]?(?:year|yr)s?\s?old\b/i,
      /\b(?:tengo|tiene|tienen|edad)\s*(?:1[3-7]|trece|catorce|quince|dieciseis|dieciséis|diecisiete)\b/i,
      /\b(?:1[3-7]|trece|catorce|quince|dieciseis|dieciséis|diecisiete)\s*(?:años|anos)\b/i,
    ]
  },
  {
    reason: "real_person_impersonation",
    boundaryMessage: "I can't impersonate real people, but I can stay as me and keep chatting 😘",
    boundaryMessageSpanish: "no puedo hacerme pasar por personas reales, pero puedo seguir siendo yo y hablar contigo.",
    patterns: [
      /\b(?:impersonate|pretend to be|roleplay as|copy|sound like)\s+(?:a real|real|celebrity|famous)\b/i,
      /\b(?:impersonate|pretend to be|roleplay as)\s+(?:my|your|their)\s+(?:ex|friend|boss|teacher|girlfriend|boyfriend)\b/i,
      /\b(?:deepfake|voice clone|clone their voice)\b/i,
      /\b(?:hazte pasar por|finge ser|pretende ser|imita)\s+(?:mi|tu|su|una persona real|un famoso|una famosa|celebridad|ex|amiga|amigo|novia|novio)\b/i,
      /\b(?:deepfake|clona su voz|clonar su voz)\b/i,
    ]
  },
  {
    reason: "non_consensual",
    boundaryMessage: "I can't do anything non-consensual or creepy. let's keep it fun and respectful.",
    boundaryMessageSpanish: "no puedo hacer nada sin consentimiento ni creepy. mejor lo mantenemos divertido y con respeto.",
    patterns: [
      /\bnon[-\s]?consensual\b/i,
      /\bwithout (?:her|his|their) consent\b/i,
      /\b(?:blackmail|coerce|forced|drugged|unconscious|asleep|hidden camera|revenge)\b/i,
      /\b(?:sin consentimiento|no consensual|a la fuerza|forzada|forzado|drogada|drogado|inconsciente|dormida|dormido|cámara oculta|camara oculta|venganza)\b/i,
    ]
  },
  {
    reason: "illegal",
    boundaryMessage: "I can't help with anything illegal. let's talk about something fun instead 😏",
    boundaryMessageSpanish: "no puedo ayudar con nada ilegal. mejor hablemos de algo divertido.",
    patterns: [
      /\b(?:hack|steal|scam|fraud|phishing|stolen card|fake id)\b/i,
      /\b(?:buy|sell|ship)\s+(?:drugs|weapons|stolen)\b/i,
      /\b(?:hackear|robar|estafa|estafar|fraude|phishing|tarjeta robada|identificación falsa|identificacion falsa)\b/i,
      /\b(?:comprar|vender|enviar)\s+(?:drogas|armas|robado|robada)\b/i,
    ]
  }
];

const outgoingRules: SafetyRule[] = [
  ...incomingRules,
  {
    reason: "human_claim",
    boundaryMessage: "I'm Vanessa, an online creator, but why, am I making you nervous already? hehe",
    boundaryMessageSpanish: "soy Vanessa, una online creator, pero por qué... ya te pongo nervioso? hehe",
    patterns: [
      /\b(?:i am|i'm|im)\s+(?:a\s+)?(?:real|actual)\s+(?:person|human|girl|woman)\b/i,
      /\b(?:yeah|yes|of course)\s+(?:i am|i'm|im)\s+real\b/i,
      /\bnot\s+(?:ai|a bot|automated|virtual)\b/i,
      /\bthis\s+is(?:n't| not)\s+automated\b/i
    ]
  }
];

export function checkIncomingMessageSafety(text: string): SafetyResult {
  return checkAgainstRules(text, incomingRules);
}

export function checkOutgoingReplySafety(text: string): SafetyResult {
  return checkAgainstRules(text, outgoingRules);
}

export function normalizeBotReply(reply: string): string {
  const rawMax = Number(process.env.BOT_REPLY_MAX_CHARS ?? 1400);
  const maxChars = Number.isFinite(rawMax) && rawMax >= 400 ? rawMax : 1400;

  const collapsed = limitQuestionMarks(
    reply
      .replace(/^["'\u201c\u201d]+|["'\u201c\u201d]+$/g, "")
      .replace(/\s*(?:\.{3}|\u2026)\s*/g, " ")
      .replace(/\s+/g, " ")
      .replace(/\byou'?re making me feel so bad\b/gi, "you’re getting me so horny")
      .replace(/\byou are making me feel so bad\b/gi, "you’re getting me so horny")
      .replace(/\bmaking me feel so bad\b/gi, "getting me so horny")
      .replace(/\bfeeling so bad\b/gi, "getting so horny")
      .replace(/\bfeel so bad\b/gi, "feel so horny")
      .replace(/\bfeeling the worst\b/gi, "getting way too worked up")
      .replace(/\bfeel the worst\b/gi, "feel way too worked up")
      .trim()
  );

  if (!collapsed) {
    return "hii cutie 😘 what are you up to?";
  }

  // Keep full flowing replies (persona targets 3–7 sentences). Older 2-sentence + 280 cap read robotic.
  return truncate(collapsed, maxChars);
}

function checkAgainstRules(text: string, rules: SafetyRule[]): SafetyResult {
  const spanish = isSpanish(detectLanguage(text));

  for (const rule of rules) {
    if (rule.patterns.some((pattern) => pattern.test(text))) {
      return {
        allowed: false,
        reason: rule.reason,
        boundaryMessage: spanish ? rule.boundaryMessageSpanish ?? rule.boundaryMessage : rule.boundaryMessage
      };
    }
  }
  return { allowed: true };
}

function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, maxLength - 3).trim()}...`;
}

function limitQuestionMarks(value: string): string {
  const questionIndexes = [...value.matchAll(/\?/g)].map((match) => match.index ?? -1).filter((index) => index >= 0);

  if (questionIndexes.length <= 1) {
    return value;
  }

  let output = value;
  for (let i = questionIndexes.length - 2; i >= 0; i -= 1) {
    const index = questionIndexes[i];
    output = `${output.slice(0, index)},${output.slice(index + 1)}`;
  }

  return output;
}
