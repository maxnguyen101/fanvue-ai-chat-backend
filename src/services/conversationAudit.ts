import fs from "node:fs/promises";
import path from "node:path";

interface ConversationAuditInput {
  fanId: string;
  displayName?: string;
  chatId: string;
  channelLabel: string;
  userMessage: string;
  botReply: string;
  route: string;
  customRequestAction: string;
  blocked: boolean;
  blockedReason: string | null;
}

const auditLogPath = path.join(process.cwd(), "data", "conversationAudit.jsonl");
const maxAuditLineLength = 6000;

export async function recordConversationAudit(input: ConversationAuditInput): Promise<void> {
  if (process.env.CONVERSATION_AUDIT_ENABLED === "false") {
    return;
  }

  try {
    await fs.mkdir(path.dirname(auditLogPath), { recursive: true });
    const line = JSON.stringify({
      timestamp: new Date().toISOString(),
      fan_id: input.fanId,
      display_name: input.displayName ?? null,
      chat_id: input.chatId,
      channel: input.channelLabel,
      user_message: truncate(input.userMessage, 1000),
      bot_reply: truncate(input.botReply, 1000),
      route: input.route,
      custom_request_action: input.customRequestAction,
      blocked: input.blocked,
      blocked_reason: input.blockedReason
    });

    await fs.appendFile(auditLogPath, `${truncate(line, maxAuditLineLength)}\n`);
  } catch (error) {
    console.warn(
      JSON.stringify({
        level: "warn",
        message: "Failed to write conversation audit log",
        error: error instanceof Error ? error.message : String(error)
      })
    );
  }
}

export function getConversationAuditPath(): string {
  return auditLogPath;
}

function truncate(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength - 3)}...`;
}
