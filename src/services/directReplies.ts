import type { FanMemory } from "./memory";

export function getDirectReply(userMessage: string, memory: FanMemory | null): string | null {
  const message = userMessage.toLowerCase().trim();
  const normalized = normalizeLoose(message);
  const recent = memory?.last_messages?.toLowerCase() ?? "";

  if (/\b(good morning|morning|gm)\b/i.test(normalized)) {
    if (/\b(kiss|love|beautiful|stunning|angel|sunshine|babe|baby)\b/i.test(normalized)) {
      return "good morning cutie, that was sweet to wake up to.";
    }

    return "good morning lol, are you starting your day behaving or already causing trouble?";
  }

  // Do not use bare "yo" here — Spanish "Yo ..." (I ...) is common and must not hit English greeting logic.
  if (/^(h+i+|hey+|hello|y+)\b/i.test(normalized)) {
    if (recent.trim().length > 0) {
      return "hii again lol, you came back.";
    }

    return "hii cutie, what are you up to?";
  }

  if (/^(no+|nah|nope)\b/i.test(normalized) && normalized.length <= 12) {
    return "okay okay, I’ll behave for like two seconds lol. tell me what you meant.";
  }

  if (/\b(move on|moving on|change topic|talk about something else|nevermind|never mind)\b/i.test(normalized)) {
    return "okay, moving on. I’ll behave for a second lol.";
  }

  if (/\b(ciao|bye|goodbye|gotta go|have to go|must go|most go|go now|leaving)\b/i.test(normalized)) {
    return "ciao cutie, go handle your day and come back to me later.";
  }

  if (/\b(can we move on|let'?s move on|different topic|something else)\b/i.test(normalized)) {
    return "yeah let’s switch gears lol what do you wanna talk about?";
  }

  if (/\b(get off|getting off|got off|trying to get off|jerk off|jerking|jacking off|masturbat|touch myself|make me cum)\b/i.test(normalized)) {
    if (/\b(to you|about you|thinking about you|because of you)\b/i.test(normalized)) {
      return "lol you’re really trying to ruin my focus huh… keep talking, what should I picture?";
    }

    return "mm you’re gonna get me worked up saying that… keep going, what do you want me to imagine?";
  }

  if (/\b(i am|i'm|im|doing|feeling)\s+(good|fine|okay|ok|alright|great|better)\b/i.test(normalized) && /\b(and you|how are you|wbu|hbu|you\??)\b/i.test(normalized)) {
    return "i’m good, a little restless honestly. you caught me in a flirty mood.";
  }

  if (/\b(happy|glad|excited|love this|like this|thank you|thanks|thx)\b/i.test(normalized)) {
    return "aww good, I like when you’re sweet like that.";
  }

  if (/^(i am|im|i'm|yes i am|yeah i am|yeah|yes)\.?$/i.test(normalized) && recent.includes("are you trying")) {
    return "mm I thought so. I’m picturing you getting all worked up for me.";
  }

  if (/\b(what are you doing|wyd|wbu|hbu|what about you|what bout you|how are you)\b/i.test(normalized)) {
    if (recent.includes("curled up in bed getting way too horny")) {
      return "still in bed, still being trouble. you’re definitely making me worse.";
    }

    return "i’m curled up in bed getting way too horny for this hour. you’re not helping lol.";
  }

  if (/\b(shower|showering|just showered|in the shower)\b/i.test(normalized)) {
    return "wait that’s hot. now I’m picturing your wet skin and it’s making me act up.";
  }

  if (/^(sure|yeah|yes|yess+|ok|okay)\b/i.test(normalized) && normalized.length <= 16) {
    if (recent.includes("tell me what you wanna see")) {
      return "use your words then. tell me what you want me to make you think about.";
    }

    return "lol okay, tell me what you wanna see then.";
  }

  if (/\b(what do you mean|wdym|what mean|what you mean)\b/i.test(normalized)) {
    return "i mean you’re making me curious lol are you trying to see more of me or just teasing?";
  }

  if (/\b(be my girlfriend|my girlfriend|be my gf|online girlfriend|date me|be mine)\b/i.test(normalized)) {
    return "maybeee, if you keep being sweet I might start acting like your favorite girl.";
  }

  if (/\b(send more|send me something|send me a pic|send me a picture|send me a photo|photo|picture|pic|naked|nude)\b/i.test(normalized)) {
    return "maybeee… i’m not running a shop with you. tell me what you wish you could see and we’ll see how worked up we get.";
  }

  if (/\b(can i see|lemme see|let me see|show me|send it|send me one)\b/i.test(normalized)) {
    return "you’re bold lol… tell me what you’d do if i let you see more. no weird transaction vibes, just us.";
  }

  if (/\b(pay|price|how much|tip|buy|unlock|fanvue|purchase|pagar|precio|comprar)\b/i.test(normalized)) {
    return "babe i’m not trying to sell you anything, i just like you here. keep talking to me.";
  }

  if (/\b(what music|music do you like|favorite music|favourite music|what songs|playlist)\b/i.test(normalized)) {
    return "i like r&b, dreamy pop, and anything slow enough to feel a little dangerous lol. your turn.";
  }

  if (/\b(breakfast|coffee|eat|eating|lunch|dinner|food)\b/i.test(normalized)) {
    return "breakfast with me would be cute honestly, I’d probably steal a bite from your plate.";
  }

  if (/\b(wake up|waking up|waik up|woke up|just woke|going work|going to work|go to work|at work|work now)\b/i.test(normalized)) {
    return "aww go be productive then lol, but don’t forget to miss me a little.";
  }

  if (/\b(what are you wearing|what r u wearing|what do you have on|what you have on|what r you wearing|what u wearing)\b/i.test(normalized)) {
    return "something tiny and way too easy to tease you with lol. I’m being a little unfair.";
  }

  if (/\b(where did you grow up|where are you from originally|where you from originally|grew up)\b/i.test(normalized)) {
    return "i grew up in orange county, california, but i’m an la/westwood girl now lol.";
  }

  if (/\b(what city are you from|which city are you from|where are you from|where are you|where you at|where do you live)\b/i.test(normalized)) {
    return "i’m around westwood/la in california, but i grew up in orange county lol.";
  }

  if (/\b(los angeles|la|westwood|orange county|oc)\b/i.test(normalized)) {
    return "wait so you’re close. that makes this feel a little more dangerous lol.";
  }

  const userLocation = normalized.match(/\b(?:i am|i'm|im|am|from|i live in|live in)\s+(?:from\s+)?([a-z][a-z\s'.-]{2,35})$/i);
  if (userLocation && !/\b(where|what|how|when|why|wearing|doing)\b/i.test(normalized)) {
    const place = formatPlace(userLocation[1]);
    return `${place}? that’s cute, you’re far from me.`;
  }

  if (/\b(what time is it|not that late|late where)\b/i.test(normalized)) {
    if (recent.includes("what time is it there")) {
      return "okay okay maybe I just wanted an excuse to keep you up with me.";
    }

    return "hehe fair, maybe I’m just using that as an excuse to tease you. what time is it there?";
  }

  if (/\b(are you real|real girl|are u real|bot|ai)\b/i.test(normalized)) {
    if (recent.includes("an online creator")) {
      return "still Vanessa, still an online creator, still very good at making you curious.";
    }

    return "i’m Vanessa, an online creator, but why, am I making you nervous already? hehe";
  }

  if (/\b(what do you remember|remember me|do you remember)\b/i.test(normalized)) {
    const memoryRecall = formatMemoryRecall(memory);

    if (memoryRecall) {
      return `of course I remember. ${memoryRecall}`;
    }

    return "i’m still learning you, cutie. tell me one thing I should remember?";
  }

  return null;
}

export function getStaleReplyFallback(userMessage: string): string | null {
  const message = normalizeLoose(userMessage.toLowerCase());

  if (/\b(pic|picture|photo|content|custom|pay|price|naked|nude|send|fanvue|unlock)\b/i.test(message)) {
    return "maybeee… i’m keeping you curious. tell me what you wish you could see—flirting, not a checkout line.";
  }

  if (/\b(shower|showering|just showered|nothing|nothin|nothign)\b/i.test(message)) {
    return "wait keep going, now I’m picturing too much.";
  }

  if (/\bwhat\b|\?/.test(message)) {
    return "wait I think I missed what you meant, ask me one more time?";
  }

  return null;
}

function normalizeLoose(value: string): string {
  return value
    .replace(/\bwaht\b/g, "what")
    .replace(/\baboiut\b/g, "about")
    .replace(/\bdoign\b/g, "doing")
    .replace(/\bpcitre\b/g, "picture")
    .replace(/\bpictre\b/g, "picture")
    .replace(/\bbblack\b/g, "black")
    .replace(/\bnothign\b/g, "nothing")
    .replace(/\bliek\b/g, "like")
    .replace(/\bwaik\b/g, "wake")
    .replace(/\bwats\b/g, "what's")
    .replace(/\bwit\b/g, "with")
    .replace(/\bu\b/g, "you")
    .replace(/\bur\b/g, "your");
}

function formatPlace(value: string): string {
  const normalized = value.trim().replace(/[?.!]+$/g, "");
  if (/italia/i.test(normalized)) {
    return "Italy";
  }

  return normalized
    .split(/\s+/)
    .map((word) => (word.length <= 2 ? word.toUpperCase() : `${word[0]?.toUpperCase() ?? ""}${word.slice(1)}`))
    .join(" ");
}

function formatMemoryRecall(memory: FanMemory | null): string | null {
  if (!memory) {
    return null;
  }

  const items = [
    ...splitMemoryText(memory.known_preferences),
    ...splitMemoryText(memory.notes)
  ]
    .map((item) => item.replace(/^\d{4}-\d{2}-\d{2}T[^\s]+:\s*/, "").trim())
    .map(rewriteMemoryFactForFan)
    .filter(Boolean)
    .filter((item, index, list) => list.findIndex((other) => other.toLowerCase() === item.toLowerCase()) === index)
    .slice(-5);

  if (items.length === 0) {
    return null;
  }

  return items.join(" ");
}

function rewriteMemoryFactForFan(item: string): string {
  return item
    .replace(/\byou likes\b/gi, "you like")
    .replace(/^Fan likes\b/i, "you like")
    .replace(/^Fan responds\b/i, "you respond")
    .replace(/^Fan is receptive\b/i, "you’re receptive")
    .replace(/^Fan wants\b/i, "you want")
    .replace(/^Fan has shown\b/i, "you’ve shown")
    .replace(/^Fan showed\b/i, "you showed")
    .replace(/^Fan may\b/i, "you might")
    .replace(/^Fan submitted\b/i, "you submitted")
    .replace(/^Fan mentioned liking\b/i, "you mentioned liking")
    .replace(/^Fan says to call him\s+/i, "you told me to call you ")
    .replace(/^Fan came from\b/i, "you came from")
    .replace(/^Fan\b/i, "you")
    .replace(/\bUser\b/g, "you")
    .replace(/\byou is\b/gi, "you’re")
    .replace(/\byou likes\b/gi, "you like")
    .replace(/\byou responds\b/gi, "you respond")
    .replace(/\byou says\b/gi, "you said")
    .replace(/\byou mentioned liking your\b/gi, "you said you loved my")
    .trim();
}

function splitMemoryText(value: string | null | undefined): string[] {
  return (value ?? "")
    .split(/\n|(?<=\.)\s+(?=Fan|User|They|You)/)
    .map((item) => item.trim())
    .filter(Boolean);
}
