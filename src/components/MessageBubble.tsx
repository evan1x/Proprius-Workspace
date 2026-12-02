import type { Components } from "react-markdown";
import ReactMarkdown from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import { formatAttachmentSize } from "../services/attachments";
import { splitChatMentions } from "../services/crossChat";
import type { ChatMessage } from "../types/chat";
import { CodeBlock } from "./CodeBlock";

interface MessageBubbleProps {
  message: ChatMessage;
  /** True while this assistant reply is still being streamed. */
  streaming?: boolean;
  /** Open the chat named by a referenced-chat chip. */
  onOpenChat?: (conversationId: string) => void;
  canOpenChat?: (conversationId: string) => boolean;
}

const markdownComponents: Components = {
  pre({ children }) {
    return <>{children}</>;
  },
  code({ className, children, ...props }) {
    const languageMatch = /language-([\w+-]+)/.exec(className || "");
    const isBlock =
      Boolean(languageMatch) ||
      (typeof children === "string" && children.includes("\n")) ||
      (Array.isArray(children) &&
        children.some(
          (child) => typeof child === "string" && child.includes("\n"),
        ));

    if (!isBlock) {
      return (
        <code className={className} {...props}>
          {children}
        </code>
      );
    }

    return (
      <CodeBlock language={languageMatch?.[1]}>
        <code className={className} {...props}>
          {children}
        </code>
      </CodeBlock>
    );
  },
};

function MessageText({
  content,
  onOpenChat,
  canOpenChat,
}: {
  content: string;
  onOpenChat?: (conversationId: string) => void;
  canOpenChat?: (conversationId: string) => boolean;
}) {
  return (
    <>
      {splitChatMentions(content).map((part, index) => {
        if (part.kind === "text") {
          return <span key={index}>{part.text}</span>;
        }

        const openable = Boolean(
          part.id && onOpenChat && (canOpenChat?.(part.id) ?? true),
        );
        if (!openable || !part.id) {
          return (
            <span key={index} className="font-medium">
              {part.title}
            </span>
          );
        }

        return (
          <button
            key={index}
            type="button"
            className="mx-0.5 inline cursor-pointer rounded-md bg-ink px-1.5 py-0.5 align-baseline text-[0.92em] font-medium text-paper hover:opacity-80"
            onClick={() => onOpenChat?.(part.id!)}
          >
            {part.title}
          </button>
        );
      })}
    </>
  );
}

export function MessageBubble({
  message,
  streaming = false,
  onOpenChat,
  canOpenChat,
}: MessageBubbleProps) {
  const isUser = message.role === "user";
  const attachments = message.attachments ?? [];

  return (
    <div
      className={`flex w-full ${isUser ? "justify-end" : "justify-start"}`}
    >
      <div
        className={
          isUser
            ? "chat-bubble max-w-[min(52rem,92%)] rounded-2xl rounded-br-md bg-surface px-5 py-3 text-ink"
            : "chat-bubble w-full rounded-2xl rounded-bl-md bg-panel px-5 py-3.5 text-ink"
        }
      >
        {!isUser && (
          <p className="mb-2 text-[11px] font-medium text-ink-muted">
            Assistant
          </p>
        )}

        {attachments.length > 0 && (
          <ul className="mb-2 flex flex-col gap-2">
            {attachments.map((attachment) => (
              <li key={attachment.id} className="min-w-0">
                {attachment.kind === "image" && attachment.dataBase64 ? (
                  <div className="overflow-hidden rounded-xl border border-line">
                    <img
                      src={`data:${attachment.mimeType};base64,${attachment.dataBase64}`}
                      alt={attachment.name}
                      className="max-h-56 w-full object-contain bg-paper"
                    />
                    <p className="truncate border-t border-line px-2.5 py-1.5 text-[11px] text-ink-muted">
                      {attachment.name} · {formatAttachmentSize(attachment.size)}
                    </p>
                  </div>
                ) : (
                  <div className="rounded-xl border border-line px-2.5 py-1.5 text-[11px] text-ink-muted">
                    <span className="font-medium text-ink">{attachment.name}</span>
                    <span>
                      {" "}
                      · {formatAttachmentSize(attachment.size)} ·{" "}
                      {attachment.kind === "text" ? "text" : "file"}
                    </span>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}

        {isUser ? (
          message.content.trim() ? (
            <p className="whitespace-pre-wrap break-words text-[17px] leading-relaxed">
              <MessageText
                content={message.content}
                onOpenChat={onOpenChat}
                canOpenChat={canOpenChat}
              />
            </p>
          ) : null
        ) : streaming && !message.content ? (
          <span className="typing-dots" aria-label="Generating">
            <span />
            <span />
            <span />
          </span>
        ) : (
          <div className="markdown-body break-words text-[17px] leading-relaxed">
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              rehypePlugins={[[rehypeHighlight, { detect: true }]]}
              components={markdownComponents}
            >
              {message.content}
            </ReactMarkdown>
            {streaming && <span className="stream-caret" aria-hidden="true" />}
          </div>
        )}
      </div>
    </div>
  );
}
