export type DetectedLanguage = "english" | "spanish";

const spanishSignalPatterns = [
  /\b(hola|buenas|buenos dias|buenos días|buenas tardes|buenas noches|que haces|qué haces|como estas|cómo estás)\b/i,
  /\b(quiero|puedo|mandame|mándame|envia|envía|foto|fotos|video|vídeo|precio|cuanto|cuánto|pagar|pago)\b/i,
  /\b(desnuda|desnudo|caliente|cachondo|cachonda|mojado|mojada|duro|dura|cama|espejo|lenceria|lencería)\b/i,
  /\b(soy de|donde|dónde|recuerdas|novia|beb[eé]|lindo|guapo|preciosa|mami)\b/i,
  // Unaccented everyday Spanish (fans often skip accents on mobile) — avoids mis-routing as English.
  /\b(amor|mi amor|mí amor|beb[eé]|reina|princesa|guap[oa]|hermos[oa]|lind[oa]|corazon|corazón)\b/i,
  /\b(me gusta|te gusta|le gusta|gusta|gustan|cocino|cocinar|comer|comi|cenar|planch|plancha|lav[oé]|ropa)\b/i,
  /\b(mucho|muchas|siempre|tambien|también|estuve|estaba|estoy|acost|levant[eé]|dormi|dormí)\b/i,
  /\b(vos|decime|cuentame|cuéntame|demostr|harías|harias|verdad|cierto|a ver|por que|porque)\b/i,
  /\b(extrañ|extran|besos|gracias|perdona|disculpa|listo|lista|bueno|buena|mal|mala)\b/i
];

const englishSignalPatterns = [
  /\b(hey|hi|hello|what|where|how|can|could|would|send|show|picture|photo|price|pay|custom|naked|nude)\b/i
];

export function detectLanguage(text: string): DetectedLanguage {
  const normalized = text.toLowerCase().normalize("NFC");
  const spanishSignals = spanishSignalPatterns.filter((pattern) => pattern.test(normalized)).length;
  const englishSignals = englishSignalPatterns.filter((pattern) => pattern.test(normalized)).length;
  const spanishChars = /[áéíóúñü¿¡]/i.test(normalized) ? 1 : 0;

  return spanishSignals + spanishChars > englishSignals ? "spanish" : "english";
}

export function isSpanish(language: DetectedLanguage): boolean {
  return language === "spanish";
}
