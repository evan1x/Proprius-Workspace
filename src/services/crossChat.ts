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

const CHAT_MENTION = /@\[([^\]\n]+)\](?:\{([0-9a-fA-F-]{36})\})?/g;

export type ChatTextPart =
  | { kind: "text"; text: string }
  | { kind: "mention"; title: string; id?: string };

/** Split message text into plain text and `@[title]{id}` mentions. */
export function splitChatMentions(text: string): ChatTextPart[] {
  const parts: ChatTextPart[] = [];
  const pattern = new RegExp(CHAT_MENTION.source, "g");
  let last = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) {
      parts.push({ kind: "text", text: text.slice(last, match.index) });
    }
    const title = match[1].trim();
    if (!title) {
      parts.push({ kind: "text", text: match[0] });
    } else {
      parts.push({ kind: "mention", title, id: match[2] });
    }
    last = pattern.lastIndex;
  }

  if (last < text.length) {
    parts.push({ kind: "text", text: text.slice(last) });
  }
  if (parts.length === 0) {
    parts.push({ kind: "text", text });
  }
  return parts;
}

/** Mentions written as `@[chat title]` or `@[chat title]{id}`. */
export function extractChatMentions(prompt: string): ChatMention[] {
  return splitChatMentions(prompt).flatMap((part) =>
    part.kind === "mention" ? [{ title: part.title, id: part.id }] : [],
  );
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

function preview(text: string): string {
  const line = text.trim().replace(/\s+/g, " ");
  if (line.length <= 80) return line;
  return `${line.slice(0, 80)}…`;
}

/**
 * Quote every message from a referenced chat as its own user turn.
 * Assistant turns make the model think it already wrote that chat and then deny access.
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
    readable = readable.split(token).join(`"${mention.title}"`);
  }

  const missingNote =
    missing.length > 0
      ? `No transcript was included for: ${missing.join(", ")}.`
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
    const last = messages[messages.length - 1];
    summaries.push(
      last
        ? `"${conversation.title}" (${messages.length} messages, already included; the last begins "${preview(last.content)}")`
        : `"${conversation.title}" (no messages)`,
    );

    if (messages.length === 0) {
      injected.push({
        id: `xref-${conversation.id}-empty`,
        role: "user",
        content: `Transcript "${conversation.title}" has no messages.`,
        createdAt: conversation.updatedAt,
      });
      continue;
    }

    messages.forEach((message, index) => {
      const speaker = message.role === "assistant" ? "the assistant" : "the user";
      injected.push({
        id: `xref-${message.id}`,
        role: "user",
        content: `Transcript "${conversation.title}", message ${index + 1} of ${messages.length}, written by ${speaker}:\n${clip(message.content, share)}`,
        createdAt: message.createdAt,
      });
    });
  }

  const requestBody = readable.trim();
  const onlyReference = requestBody.length === 0 || /^"[^"]+"$/.test(requestBody);
  const request = onlyReference
    ? `The transcript above is already included (${summaries.join("; ")}). Summarize every message, including the later ones. Do not say the transcript is missing.`
    : `The transcript above is already included (${summaries.join("; ")}). Answer from every message, including the later ones. Do not say the transcript is missing.\n\n${requestBody}`;

  return [
    ...history.slice(0, -1),
    ...injected,
    {
      ...latest,
      content: [request, missingNote].filter(Boolean).join("\n\n"),
    },
  ];
}
