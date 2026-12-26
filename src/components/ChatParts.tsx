"use client";

import type { FormEvent, ReactNode } from "react";

/**
 * How the assistant's chat looks. Shared by the empty chat (AssistantChat) and
 * the one that takes over with the first question (ActiveChat), so that nothing
 * moves when it does.
 */

const SUGGESTIONS_DEFAULT = [
  "Where is dry season in July for beaches under $80/day?",
  "Compare Kyoto and Tokyo for November",
  "Plan a 3-month SEA route starting in November",
  "What should I pack for Cusco in June?",
];

const SUGGESTIONS_TRIP = [
  "How healthy is this trip's season fit?",
  "Reorder my stops for better weather",
  "What should I pack for each stop?",
  "Any visa or health prep I should do?",
];

export function ChatPanel({
  className = "",
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={`flex flex-col overflow-hidden rounded-2xl border border-[var(--hairline)] bg-white/80 shadow-sm dark:bg-zinc-950/60 ${className}`}
    >
      {children}
    </div>
  );
}

export function ChatHeader({ tripName }: { tripName?: string }) {
  return (
    <div className="border-b border-[var(--hairline)] px-4 py-3">
      <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
        Travel assistant
      </p>
      <p className="mt-0.5 text-xs text-slate-500">
        Powered by Grok · uses your curated seasons, sights, packing, and trip
        health data
        {tripName ? ` · focused on “${tripName}”` : ""}
      </p>
    </div>
  );
}

export function ChatMessages({
  compact = false,
  children,
}: {
  compact?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={`flex-1 space-y-3 overflow-y-auto px-4 py-4 ${
        compact ? "min-h-[280px] max-h-[420px]" : "min-h-[420px] max-h-[60vh]"
      }`}
    >
      {children}
    </div>
  );
}

export function ChatIntro({
  forTrip,
  onAsk,
}: {
  forTrip: boolean;
  onAsk: (text: string) => void;
}) {
  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-600 dark:text-slate-300">
        {forTrip
          ? "Ask about this trip’s seasons, route order, packing, visas, or weather."
          : "Ask where to go, when seasons are right, how to sequence a route, or what to pack."}
      </p>
      <div className="flex flex-wrap gap-2">
        {(forTrip ? SUGGESTIONS_TRIP : SUGGESTIONS_DEFAULT).map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => onAsk(s)}
            className="rounded-full border border-teal-200 bg-teal-50 px-3 py-1.5 text-left text-xs font-medium text-teal-900 transition hover:bg-teal-100 dark:border-teal-900 dark:bg-teal-950/50 dark:text-teal-100"
          >
            {s}
          </button>
        ))}
      </div>
    </div>
  );
}

export function ChatBubble({
  isUser,
  children,
}: {
  isUser: boolean;
  children: ReactNode;
}) {
  return (
    <div className={`flex ${isUser ? "justify-end" : "justify-start"}`}>
      <div
        className={`max-w-[92%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${
          isUser
            ? "bg-sky-800 text-white"
            : "border border-[var(--hairline)] bg-slate-50 text-slate-800 dark:bg-zinc-900 dark:text-slate-100"
        }`}
      >
        {children}
      </div>
    </div>
  );
}

export function ChatText({ children }: { children: string }) {
  return <div className="whitespace-pre-wrap break-words">{children}</div>;
}

/** Under a question that nothing has come back for yet. */
export function ChatThinking() {
  return (
    <ChatBubble isUser={false}>
      <span className="text-slate-400">Thinking…</span>
    </ChatBubble>
  );
}

export function ChatError({ children }: { children: ReactNode }) {
  return (
    <p
      role="alert"
      className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700"
    >
      {children}
    </p>
  );
}

export function ChatForm({
  forTrip,
  value,
  onChange,
  busy,
  onAsk,
  onStop,
  children,
}: {
  forTrip: boolean;
  value: string;
  onChange: (value: string) => void;
  busy: boolean;
  /** Called with the trimmed question, never an empty one. */
  onAsk: (text: string) => void;
  onStop: () => void;
  children?: ReactNode;
}) {
  function onSubmit(e: FormEvent) {
    e.preventDefault();
    const text = value.trim();
    if (text && !busy) onAsk(text);
  }

  return (
    <form
      onSubmit={onSubmit}
      className="flex gap-2 border-t border-[var(--hairline)] p-3"
    >
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={
          forTrip
            ? "Ask about this trip…"
            : "Ask about destinations, seasons, packing…"
        }
        disabled={busy}
        className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-teal-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-slate-100"
      />
      {busy ? (
        <button
          type="button"
          onClick={onStop}
          className="rounded-xl border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 dark:border-zinc-700 dark:text-slate-200"
        >
          Stop
        </button>
      ) : (
        <button
          type="submit"
          disabled={!value.trim()}
          className="rounded-xl bg-sky-800 px-3 py-2 text-sm font-semibold text-white transition hover:bg-sky-900 disabled:opacity-40"
        >
          Send
        </button>
      )}
      {children}
    </form>
  );
}
