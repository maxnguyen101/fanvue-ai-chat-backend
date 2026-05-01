export interface SocialHandoffReply {
  text: string;
  source: "instagram" | "tiktok" | "twitter" | "linktree" | "other";
}

export function getSocialHandoffReply(userMessage: string): SocialHandoffReply | null {
  const message = userMessage.toLowerCase();

  if (!hasHandoffCue(message)) {
    return null;
  }

  const source = detectSource(message);

  return {
    source,
    text: buildHandoffReply(source, message)
  };
}

function hasHandoffCue(message: string): boolean {
  return (
    /\b(insta|instagram|ig|tiktok|twitter|x\.com|linktree|link in bio)\b/i.test(message) ||
    /\b(came from|found you from|followed from|we talked on|talking on|from your page)\b/i.test(message) ||
    /\b(continue|pick up|where we left off|same person)\b/i.test(message)
  );
}

function detectSource(message: string): SocialHandoffReply["source"] {
  if (/\b(insta|instagram|ig)\b/i.test(message)) {
    return "instagram";
  }

  if (/\btiktok\b/i.test(message)) {
    return "tiktok";
  }

  if (/\b(twitter|x\.com)\b/i.test(message)) {
    return "twitter";
  }

  if (/\b(linktree|link in bio)\b/i.test(message)) {
    return "linktree";
  }

  return "other";
}

function buildHandoffReply(source: SocialHandoffReply["source"], message: string): string {
  if (/\b(continue|pick up|where we left off)\b/i.test(message)) {
    return "wait hii you made it over here lol, remind me what we were talking about and I’ll pick it back up.";
  }

  if (source === "instagram") {
    return "omg hii, you came from my IG. cute lol, tell me what we were talking about over there.";
  }

  if (source === "tiktok") {
    return "wait you found me from TikTok, that’s cute lol. tell me what made you come say hii.";
  }

  if (source === "twitter") {
    return "hii you found me from there lol. tell me what you were gonna say.";
  }

  if (source === "linktree") {
    return "hii lol you found the better place to talk to me. tell me what I should call you.";
  }

  return "hii you made it over here lol, remind me where we left off.";
}
