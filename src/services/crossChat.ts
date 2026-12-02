import type { ChatMessage, Conversation } from "../types/chat";

const STORAGE_KEY = "proprius.crossChatModels";
const TOTAL_CHAR_BUDGET = 12000;
const MIN_MESSAGE_CHARS = 500;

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

function visibleMessages(conversation: Conversation): ChatMessage[] {
  return conversation.messages.filter(
    (message) => message.role !== "system" && message.content.trim().length > 0,
  );
}

function clip(text: string, cap: number): string {
  const body = text.trim();
  if (body.length <= cap) return body;
  return `${body.slice(0, cap)}…`;
}

/**
 * Insert every message from a referenced chat as its own turn.
 * A pasted transcript makes small models stop after the first message.
 * The stored user message stays unchanged; only the copy sent to the model grows.
 */
export function expandCrossChatHistory(
  history: ChatMessage[],
  conversations: Conversation[],
  currentId: string,
): ChatMessage[] {
  const latest = history[history.length - 1];
  if (!latest || latest.role !== "user") return history;

  const mentions = extractChatMentions(latest.content);
  if (mentions.length === 0) return history;

  const { found, missing } = resolveReferencedConversations(
    mentions,
    conversations,
    currentId,
  );

  let readable = latest.content;
  for (const mention of mentions) {
    const token = mention.id
      ? `@[${mention.title}]{${mention.id}}`
      : `@[${mention.title}]`;
    readable = readable.split(token).join(`the saved chat "${mention.title}"`);
  }

  const missingNote =
    missing.length > 0
      ? `These referenced titles were not found: ${missing.join(", ")}.`
      : "";

  if (found.length === 0) {
    return [
      ...history.slice(0, -1),
      {
        ...latest,
        content: [missingNote, readable.trim()].filter(Boolean).join("\n\n"),
      },
    ];
  }

  const messageCount = found.reduce(
    (sum, conversation) => sum + visibleMessages(conversation).length,
    0,
  );
  const share = Math.max(
    MIN_MESSAGE_CHARS,
    Math.floor(TOTAL_CHAR_BUDGET / Math.max(messageCount, 1)),
  );

  const injected: ChatMessage[] = [];
  const summaries: string[] = [];

  for (const conversation of found) {
    const messages = visibleMessages(conversation);
    summaries.push(
      `"${conversation.title}" has ${messages.length} message${messages.length === 1 ? "" : "s"}`,
    );

    if (messages.length === 0) {
      injected.push({
        id: `xref-${conversation.id}-empty`,
        role: "user",
        content: `Saved chat "${conversation.title}" has no messages.`,
        createdAt: conversation.updatedAt,
      });
      continue;
    }

    messages.forEach((message, index) => {
      const roleLabel = message.role === "assistant" ? "Assistant" : "User";
      injected.push({
        id: `xref-${message.id}`,
        role: message.role === "assistant" ? "assistant" : "user",
        content: `Saved chat "${conversation.title}", message ${index + 1} of ${messages.length} (${roleLabel}):\n${clip(message.content, share)}`,
        createdAt: message.createdAt,
      });
    });
  }

  if (injected[injected.length - 1]?.role === "user") {
    injected.push({
      id: "xref-ack",
      role: "assistant",
      content: "I have every message in that saved chat, including the ones after the first.",
      createdAt: Date.now(),
    });
  }

  const requestBody = readable.trim();
  const onlyReference =
    requestBody.length === 0 || /^the saved chat "[^"]+"$/.test(requestBody);
  const request = onlyReference
    ? `Those messages are the entire saved chat, in order. Respond using all of it (${summaries.join("; ")}). Include what was said after the first message.`
    : `Those messages are the entire saved chat, in order (${summaries.join("; ")}). Use every message, including the ones after the first, to answer:\n${requestBody}`;

  return [
    ...history.slice(0, -1),
    ...injected,
    {
      ...latest,
      content: [request, missingNote].filter(Boolean).join("\n\n"),
    },
  ];
}
