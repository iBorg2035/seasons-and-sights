"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ChatBubble,
  ChatError,
  ChatForm,
  ChatHeader,
  ChatIntro,
  ChatMessages,
  ChatPanel,
  ChatText,
  ChatThinking,
} from "@/components/ChatParts";
import type { AssistantChatProps } from "@/components/AssistantChat";
import { parseSuggestedStops } from "@/lib/assistant/suggested-stops";
import { getSlimRegion } from "@/data/regions-slim";
import { formatStay } from "@/lib/season";

function messageText(
  message: { parts?: Array<{ type: string; text?: string }> }
): string {
  if (!message.parts?.length) return "";
  return message.parts
    .filter((p) => p.type === "text" && p.text)
    .map((p) => p.text as string)
    .join("");
}

function toolLabel(partType: string): string {
  if (!partType.startsWith("tool-")) return partType;
  const name = partType.slice(5);
  const labels: Record<string, string> = {
    searchDestinations: "Searching destinations",
    getDestination: "Loading destination",
    getPackingList: "Building packing list",
    getVisaInfo: "Checking visa notes",
    assessTrip: "Scoring trip health",
    planRoute: "Optimizing route",
    getLiveWeather: "Fetching live weather",
    suggestStops: "Suggesting stops",
  };
  return labels[name] ?? name;
}

/**
 * A chat under way. Use AssistantChat, which loads this with the first question:
 * the AI library it needs is most of its size.
 */
export function ActiveChat({
  tripContext,
  compact = false,
  className = "",
  onAddStops,
  firstMessage,
  draft = "",
}: AssistantChatProps & {
  /** Asked straight away. */
  firstMessage: string;
  /** Something else that was half typed in the box. */
  draft?: string;
}) {
  const tripRef = useRef(tripContext);
  tripRef.current = tripContext;

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: "/api/assistant",
        body: () => ({
          tripContext: tripRef.current ?? null,
        }),
      }),
    []
  );

  const { messages, sendMessage, status, error, stop, setMessages } = useChat({
    id: tripContext?.id ? `trip-${tripContext.id}` : "assistant",
    transport,
  });

  const [input, setInput] = useState(draft);
  // Which suggestions have been applied, by tool-call id → how many were new.
  // Component state, so it resets with the chat and never outlives the trip
  // page it belongs to (TripView is keyed per trip).
  const [applied, setApplied] = useState<Record<string, number>>({});
  const busy = status === "submitted" || status === "streaming";
  const forTrip = Boolean(tripContext);

  // Before the browser paints, so the suggestions don't flash up in between.
  const asked = useRef(false);
  useLayoutEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void sendMessage({ text: firstMessage });
  }, [firstMessage, sendMessage]);

  function ask(text: string) {
    if (busy) return;
    void sendMessage({ text });
  }

  return (
    <ChatPanel className={className}>
      {!compact && <ChatHeader tripName={tripContext?.name} />}

      <ChatMessages compact={compact}>
        {messages.length === 0 && <ChatIntro forTrip={forTrip} onAsk={ask} />}

        {messages.map((message) => {
          const isUser = message.role === "user";
          const text = messageText(message);
          const toolParts =
            message.parts?.filter((p) => p.type.startsWith("tool-")) ?? [];

          return (
            <ChatBubble key={message.id} isUser={isUser}>
              {!isUser && toolParts.length > 0 && (
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {toolParts.map((part, i) => (
                    <span
                      key={`${message.id}-tool-${i}`}
                      className="inline-flex items-center rounded-full bg-teal-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-teal-800 dark:bg-teal-950 dark:text-teal-200"
                    >
                      {toolLabel(part.type)}
                    </span>
                  ))}
                </div>
              )}
              {!isUser &&
                toolParts.map((part, i) => {
                  const p = part as {
                    type: string;
                    state?: string;
                    output?: unknown;
                    toolCallId?: string;
                  };
                  if (p.type !== "tool-suggestStops") return null;
                  if (p.state !== "output-available") return null;
                  const stops = parseSuggestedStops(
                    p.output,
                    (id) => getSlimRegion(id) !== undefined
                  );
                  if (stops.length === 0) return null;
                  const key = p.toolCallId ?? `${message.id}-${i}`;
                  const done = applied[key];
                  return (
                    <div
                      key={key}
                      className="mb-2 rounded-xl border border-teal-200 bg-white p-3 text-slate-800 dark:border-teal-900 dark:bg-zinc-950 dark:text-slate-100"
                    >
                      <p className="text-xs font-semibold uppercase tracking-wide text-teal-800 dark:text-teal-200">
                        Suggested stops
                      </p>
                      <ul className="mt-1.5 space-y-0.5">
                        {stops.map((s) => (
                          <li key={s.regionId}>
                            {s.name}{" "}
                            <span className="text-slate-500">
                              · {formatStay(s.durationMonths)}
                            </span>
                          </li>
                        ))}
                      </ul>
                      {onAddStops &&
                        (done === undefined ? (
                          <button
                            type="button"
                            onClick={() =>
                              setApplied((a) => ({
                                ...a,
                                [key]: onAddStops(stops),
                              }))
                            }
                            className="mt-2 rounded-lg bg-sky-800 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-sky-900"
                          >
                            Add {stops.length === 1 ? "this stop" : `these ${stops.length} stops`} to trip
                          </button>
                        ) : (
                          <p role="status" className="mt-2 text-xs text-slate-600 dark:text-slate-300">
                            {done === 0
                              ? "Already in this trip — nothing to add."
                              : `Added ${done} ${done === 1 ? "stop" : "stops"}. Review them under Stops, then Save.`}
                          </p>
                        ))}
                    </div>
                  );
                })}
              {text ? (
                <ChatText>{text}</ChatText>
              ) : (
                !isUser &&
                busy && (
                  <span className="text-slate-400">Thinking…</span>
                )
              )}
            </ChatBubble>
          );
        })}

        {busy && messages.at(-1)?.role === "user" && <ChatThinking />}

        {error && (
          <ChatError>
            {error.message || "Something went wrong talking to the assistant."}
          </ChatError>
        )}
      </ChatMessages>

      <ChatForm
        forTrip={forTrip}
        value={input}
        onChange={setInput}
        busy={busy}
        onAsk={(text) => {
          setInput("");
          ask(text);
        }}
        onStop={() => stop()}
      >
        {messages.length > 0 && !busy && (
          <button
            type="button"
            onClick={() => setMessages([])}
            className="rounded-xl border border-slate-200 px-3 py-2 text-sm font-medium text-slate-600 transition hover:bg-slate-50 dark:border-zinc-700 dark:text-slate-300"
            title="Clear conversation"
          >
            Clear
          </button>
        )}
      </ChatForm>
    </ChatPanel>
  );
}
