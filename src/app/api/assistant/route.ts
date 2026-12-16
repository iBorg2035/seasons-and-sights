import {
  convertToModelMessages,
  createUIMessageStreamResponse,
  isStepCount,
  streamText,
  toUIMessageStream,
  type UIMessage,
} from "ai";
import { xai } from "@ai-sdk/xai";
import { buildSystemPrompt } from "@/lib/assistant/system";
import { createAssistantTools } from "@/lib/assistant/tools";
import { parseTripContext } from "@/lib/assistant/trip-context";
import { createRateLimiter } from "@/lib/rate-limit";
import { requireAssistantAccess } from "@/lib/assistant/access";

export const maxDuration = 60;

/**
 * Per-user spend cap. Generous enough that a real conversation never trips it
 * (each turn is one request), tight enough that a stuck retry loop or a shared
 * account can't run up a bill unattended. See rate-limit.ts on why this is a
 * dampener rather than a hard global bound.
 */
const rateLimit = createRateLimiter({ limit: 30, windowMs: 10 * 60 * 1000 });

const MODEL = process.env.XAI_MODEL?.trim() || "grok-4.5";

/**
 * To open the assistant to every signed-in user later, replace the allowlist
 * check in requireAssistantAccess with a plain `user` check — but add rate
 * limiting first, since the allowlist is currently the only thing bounding
 * spend.
 */
const ACCESS_MESSAGES = {
  unconfigured:
    "Assistant is not configured. Set XAI_API_KEY in the server environment (see .env.example).",
  notOpen:
    "The assistant is in limited testing and isn't open yet. Set ASSISTANT_ALLOWED_EMAILS to enable it.",
  signIn: "Sign in to use the assistant.",
  forbidden: "The assistant is in limited testing.",
  throttled: "Too many assistant requests — give it a minute.",
};

export async function POST(req: Request) {
  const access = await requireAssistantAccess(rateLimit, ACCESS_MESSAGES);
  if (!access.ok) return access.response;

  let body: { messages?: UIMessage[]; tripContext?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const messages = body.messages;
  if (!Array.isArray(messages) || messages.length === 0) {
    return Response.json(
      { error: "messages array is required" },
      { status: 400 }
    );
  }

  // Cap history so long chats stay bounded.
  const recent = messages.slice(-30) as UIMessage[];
  const tripContext = parseTripContext(body.tripContext);

  try {
    const result = streamText({
      model: xai.responses(MODEL),
      system: buildSystemPrompt(tripContext),
      messages: await convertToModelMessages(recent),
      tools: createAssistantTools(tripContext),
      stopWhen: isStepCount(6),
      temperature: 0.5,
    });

    return createUIMessageStreamResponse({
      stream: toUIMessageStream({ stream: result.stream }),
    });
  } catch (err) {
    // Logged, not forwarded: upstream error text can carry provider internals.
    console.error("[assistant] request failed", err);
    return Response.json(
      { error: "The assistant is unavailable right now — try again shortly." },
      { status: 502 }
    );
  }
}
