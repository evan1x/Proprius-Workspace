import type { Conversation } from "../types/chat";

const STORAGE_KEY = "proprius.crossChatModels";
const TOTAL_CHAR_BUDGET = 8000;
const MESSAGE_CHAR_CAP = 1200;

export function loadCrossChatModels(): string[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is string => typeof entry === "string" && entry.length > 0);
  } catch {
    return [];
  }
}

export function isCrossChatEnabled(model: string, enabledModels = loadCrossChatModels()): boolean {
  return enabledModels.includes(model);
}

export function setCrossChatEnabled(model: string, enabled: boolean): string[] {
  const next = new Set(loadCrossChatModels());
  if (enabled) next.add(model);
  else next.delete(model);
  const models = [...next];
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(models));
  } catch {
    // ignore storage failures
  }
  return models;
}

export interface ChatMention {
  title: string;
  id?: string;
}

/** Mentions written as `@[chat title]` or `@[chat title]{id}`. */
export function extractChatMentions(prompt: string): ChatMention[] {
  const mentions: ChatMention[] = [];
  const pattern = /@\[([^\]\n]+)\](?:\{([0-9a-fA-F-]{36})\})?/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(prompt)) !== null) {
    const title = match[1].trim();
    if (!title) continue;
    mentions.push({ title, id: match[2] });
  }
  return mentions;
}

export function resolveReferencedConversations(
  mentions: ChatMention[],
  conversations: Conversation[],
  currentId: string,
): { found: Conversation[]; missing: string[] } {
  const used = new Set<string>();
  const found: Conversation[] = [];
  const missing: string[] = [];

  for (const mention of mentions) {
    const byId = mention.id
      ? conversations.find(
          (conversation) =>
            conversation.id === mention.id && conversation.id !== currentId,
        )
      : undefined;
    const needle = mention.title.toLowerCase();
    const match =
      byId ??
      conversations
        .filter(
          (conversation) =>
            conversation.id !== currentId && !used.has(conversation.id),
        )
        .filter((conversation) => conversation.title.trim().toLowerCase() === needle)
        .sort((a, b) => b.updatedAt - a.updatedAt)[0];

    if (!match || used.has(match.id)) {
      if (!missing.some((entry) => entry.toLowerCase() === needle)) {
        missing.push(mention.title);
      }
      continue;
    }

    used.add(match.id);
    found.push(match);
  }

  return { found, missing };
}

function formatConversation(conversation: Conversation, budget: number): string {
  const lines: string[] = [];
  let used = 0;
  const messages = conversation.messages.filter(
    (message) => message.role !== "system" && message.content.trim().length > 0,
  );

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    const role = message.role === "assistant" ? "Assistant" : "User";
    let body = message.content.trim();
    if (body.length > MESSAGE_CHAR_CAP) {
      body = `${body.slice(0, MESSAGE_CHAR_CAP)}…`;
    }
    const line = `${role}: ${body}`;
    if (used + line.length > budget && lines.length > 0) break;
    lines.push(line);
    used += line.length + 1;
  }

  lines.reverse();
  if (lines.length === 0) {
    return `# ${conversation.title}\n(No messages.)`;
  }
  return [`# ${conversation.title}`, ...lines].join("\n");
}

/**
 * Rewrite a user prompt so an enabled model receives the referenced chats.
 * The stored message stays unchanged; only the copy sent to the model is expanded.
 */
export function expandCrossChatPrompt(
  prompt: string,
  conversations: Conversation[],
  currentId: string,
): string {
  const mentions = extractChatMentions(prompt);
  if (mentions.length === 0) return prompt;

  const { found, missing } = resolveReferencedConversations(
    mentions,
    conversations,
    currentId,
  );

  let readable = prompt;
  for (const mention of mentions) {
    const token = mention.id
      ? `@[${mention.title}]{${mention.id}}`
      : `@[${mention.title}]`;
    readable = readable.split(token).join(`the saved chat "${mention.title}"`);
  }

  const share = Math.max(
    800,
    Math.floor(TOTAL_CHAR_BUDGET / Math.max(found.length, 1)),
  );
  const transcripts = found.map(
    (conversation) =>
      `Saved chat "${conversation.title}" (this is the chat the user referenced):\n${formatConversation(conversation, share)}`,
  );
  const missingNote =
    missing.length > 0
      ? `These referenced titles were not found: ${missing.join(", ")}.`
      : "";
  const request = readable.trim()
    ? `User request: ${readable.trim()}`
    : "User request: Use the saved chat above.";

  if (found.length === 0) {
    return [missingNote, request].filter(Boolean).join("\n\n");
  }

  return [
    "The user referenced saved chats. The transcripts below are those chats. Answer from the transcripts. Do not say a chat is missing when its transcript is included.",
    ...transcripts,
    missingNote,
    request,
  ]
    .filter(Boolean)
    .join("\n\n");
}
