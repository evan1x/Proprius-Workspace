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
 * System note that gives an enabled model the other chats the user named.
 */
export function buildCrossChatContext(
  mentions: ChatMention[],
  conversations: Conversation[],
  currentId: string,
): string | null {
  if (mentions.length === 0) return null;
  const { found, missing } = resolveReferencedConversations(
    mentions,
    conversations,
    currentId,
  );
  if (found.length === 0 && missing.length === 0) return null;

  const share = Math.max(
    800,
    Math.floor(TOTAL_CHAR_BUDGET / Math.max(found.length, 1)),
  );
  const blocks = found.map((conversation) => formatConversation(conversation, share));
  const missingLine =
    missing.length > 0
      ? `No saved chat matched: ${missing.map((title) => `@[${title}]`).join(", ")}.`
      : "";

  return [
    "The user referenced other chats with @[title]. Use only the transcripts below for those chats. If a title did not match a saved chat, say you could not find it.",
    missingLine,
    ...blocks,
  ]
    .filter(Boolean)
    .join("\n\n");
}
