"use client";

import { useState } from "react";
import {
  ChatBubble,
  ChatError,
  ChatForm,
  ChatHeader,
  ChatIntro,
  ChatMessages,
  ChatPanel,
  ChatText,
} from "@/components/ChatParts";
import type { SuggestedStop } from "@/lib/assistant/suggested-stops";
import type { TripContextPayload } from "@/lib/assistant/types";

export interface AssistantChatProps {
  /**
   * Puts suggested stops into the open trip, returning how many were new.
   * Absent on the standalone assistant page, where there is no trip to add
   * to — suggestions then render as a plain list with no button.
   */
  onAddStops?: (stops: SuggestedStop[]) => number;
  tripContext?: TripContextPayload | null;
  compact?: boolean;
  className?: string;
}

const loadActiveChat = () => import("@/components/ActiveChat").then((m) => m.ActiveChat);
type ActiveChat = Awaited<ReturnType<typeof loadActiveChat>>;

/**
 * An empty chat, which becomes a real one with the first question. The real
 * one's code was a quarter of the trip page's, and most visits never ask
 * anything. Every other page fetched it too, for the Assistant link in the menu.
 * It starts loading as soon as the chat is touched, so it's usually here in time.
 *
 * With no signal it can't load. That must not take the trip down with it, so the
 * question goes back in the box, ready to send again.
 */
export function AssistantChat(props: AssistantChatProps) {
  const { tripContext, compact = false, className } = props;
  const forTrip = Boolean(tripContext);
  const [Active, setActive] = useState<ActiveChat | null>(null);
  const [question, setQuestion] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [failed, setFailed] = useState(false);

  const load = () => loadActiveChat().then((chat) => setActive(() => chat));

  function warmUp() {
    if (!Active) load().catch(() => {}); // asking tries again, and says so
  }

  function putBack(text: string) {
    setQuestion(null);
    setInput(text);
  }

  function ask(text: string) {
    setQuestion(text);
    setInput("");
    setFailed(false);
    if (Active) return;
    load().catch(() => {
      putBack(text);
      setFailed(true);
    });
  }

  if (Active && question !== null) {
    return <Active {...props} firstMessage={question} />;
  }

  return (
    <div onFocus={warmUp} onPointerDown={warmUp}>
      <ChatPanel className={className}>
        {!compact && <ChatHeader tripName={tripContext?.name} />}
        <ChatMessages compact={compact}>
          {question === null ? (
            <ChatIntro forTrip={forTrip} onAsk={ask} />
          ) : (
            <>
              <ChatBubble isUser>
                <ChatText>{question}</ChatText>
              </ChatBubble>
              <ChatBubble isUser={false}>
                <span className="text-slate-400">Thinking…</span>
              </ChatBubble>
            </>
          )}
          {failed && (
            <ChatError>
              Couldn&apos;t load the assistant. Check your connection and send
              it again. If that doesn&apos;t help, reload the page.
            </ChatError>
          )}
        </ChatMessages>
        <ChatForm
          forTrip={forTrip}
          value={input}
          onChange={setInput}
          busy={question !== null}
          onAsk={ask}
          onStop={() => putBack(question ?? "")}
        />
      </ChatPanel>
    </div>
  );
}
