// @vitest-environment jsdom
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AssistantChatProps } from "@/components/AssistantChat";

/**
 * Regression: the assistant's chat was a quarter of the trip page's code, loaded
 * on every visit though most never ask it anything, and fetched by every other
 * page for the Assistant link in the menu. Now it loads with the first question,
 * on the trip page and the assistant's own. These cover the handover, and a load that fails (no signal), which
 * mustn't break the trip page or lose the question.
 */
type Props = AssistantChatProps & { firstMessage: string; draft?: string };
const trip = { id: "t1", name: "Japan", start: 7, stops: [["japan-tokyo", 1]] as [string, number][] };
const QUESTION = "How healthy is this trip's season fit?";

/** Stands in for the chat's code. `answer` settles each attempt to load it. */
async function setup(answer: () => Promise<void>) {
  const loads = vi.fn();
  const chats: Props[] = [];
  vi.resetModules();
  vi.doMock("@/components/ActiveChat", async () => {
    loads();
    await answer();
    return {
      ActiveChat: (props: Props) => {
        chats.push(props);
        return <p>the real chat</p>;
      },
    };
  });
  const { TripCopilot } = await import("@/components/TripCopilot");
  const { AssistantChat } = await import("@/components/AssistantChat");
  return { loads, chats, ui: <TripCopilot trip={trip} />, page: <AssistantChat /> };
}
const box = () => screen.getByPlaceholderText<HTMLInputElement>("Ask about this trip…");
const type = (text: string) => fireEvent.change(box(), { target: { value: text } });
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

afterEach(() => {
  cleanup();
  vi.doUnmock("@/components/ActiveChat");
  vi.unstubAllGlobals();
});

describe("the assistant, until it's asked something", () => {
  it("is ready to use without loading the chat", async () => {
    const { loads, ui } = await setup(async () => {});
    render(ui);
    expect(screen.getByRole("button", { name: QUESTION })).toBeTruthy();
    expect(box().disabled).toBe(false);
    await new Promise((r) => setTimeout(r, 20));
    expect(loads).not.toHaveBeenCalled();
  });

  it("is the same on its own page, which the menu fetches from everywhere", async () => {
    const { loads, chats, page } = await setup(async () => {});
    render(page);
    expect(screen.getByText("Travel assistant")).toBeTruthy();
    await new Promise((r) => setTimeout(r, 20));
    expect(loads).not.toHaveBeenCalled();
    press("Compare Kyoto and Tokyo for November");
    await screen.findByText("the real chat");
    expect(chats[0]).toEqual({ firstMessage: "Compare Kyoto and Tokyo for November", draft: "" });
  });

  it("starts loading it when touched, keeping what's being typed", async () => {
    const { loads, ui } = await setup(async () => {});
    render(ui);
    fireEvent.focus(box());
    type("Is it rai");
    await waitFor(() => expect(loads).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(box().value).toBe("Is it rai");
    expect(screen.queryByText("the real chat")).toBeNull();
  });
});

describe("the first question", () => {
  it("goes to the chat, along with the trip", async () => {
    const { chats, ui } = await setup(async () => {});
    render(ui);
    type("  Is it rainy?  ");
    press("Send");
    await screen.findByText("the real chat");
    expect(chats[0]).toMatchObject({ firstMessage: "Is it rainy?", tripContext: { id: "t1", start: 7 } });
  });

  it("shows while the chat loads, and can be taken back", async () => {
    let arrive = () => {};
    const { ui } = await setup(() => new Promise((r) => (arrive = r)));
    render(ui);
    press(QUESTION);
    expect(screen.getByText("Thinking…")).toBeTruthy();
    expect(screen.getByText(QUESTION)).toBeTruthy();
    press("Stop");
    expect(box().value).toBe(QUESTION);
    // Arriving late, it doesn't ask after all.
    await waitFor(() => arrive !== undefined);
    arrive();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("the real chat")).toBeNull();
  });

  it("doesn't come back over a new one if it was stopped and then failed", async () => {
    let fail = () => {};
    const { loads, ui } = await setup(
      () => new Promise((_, reject) => (fail = () => reject(new Error("Loading chunk failed"))))
    );
    render(ui);
    press(QUESTION);
    await waitFor(() => expect(loads).toHaveBeenCalled());
    press("Stop");
    type("Something else");
    fail();
    await new Promise((r) => setTimeout(r, 20));
    expect(box().value).toBe("Something else");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("leaves what's half typed alone when a suggestion is picked", async () => {
    const { chats, ui } = await setup(async () => {});
    render(ui);
    type("Is it rainy in Kyo");
    press(QUESTION);
    expect(box().value).toBe("Is it rainy in Kyo");
    await screen.findByText("the real chat");
    expect(chats[0]).toMatchObject({ firstMessage: QUESTION, draft: "Is it rainy in Kyo" });
  });

  it("isn't asked again when the panel is hidden and shown", async () => {
    const { ui } = await setup(async () => {});
    render(ui);
    press(QUESTION);
    await screen.findByText("the real chat");
    press("Hide");
    press("Show");
    expect(screen.queryByText("the real chat")).toBeNull();
    expect(screen.getByRole("button", { name: QUESTION })).toBeTruthy();
    expect(box().value).toBe("");
  });

  it("is kept when the chat can't load, and works once it can", async () => {
    let signal = false;
    const { ui } = await setup(async () => {
      if (!signal) throw new Error("Loading chunk failed");
    });
    render(ui);
    type("Is it rainy?");
    press("Send");
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /Couldn.t load the assistant.* save your changes and reload the page/
    );
    expect(box().value).toBe("Is it rainy?");

    signal = true;
    vi.resetModules();
    press("Send");
    await screen.findByText("the real chat");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("the chat, given a first message", () => {
  const asked: unknown[] = [];
  const load = () =>
    vi.importActual<typeof import("@/components/ActiveChat")>("@/components/ActiveChat");
  beforeEach(() => {
    asked.length = 0;
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      asked.push(JSON.parse(String(init.body)));
      return new Response("busy", { status: 503 });
    });
  });

  it("asks it once, and not again when the trip is edited", async () => {
    const { ActiveChat } = await load();
    const ui = (start: number) => (
      <StrictMode>
        <ActiveChat compact firstMessage="Is it rainy?" tripContext={{ ...trip, start }} />
      </StrictMode>
    );
    const { rerender } = render(ui(7));
    await screen.findByText("Is it rainy?");
    expect(screen.queryByRole("button", { name: QUESTION })).toBeNull();
    await screen.findByRole("alert");
    rerender(ui(8));
    await new Promise((r) => setTimeout(r, 20));
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ tripContext: { id: "t1", start: 7 } });
  });

  it("says it's thinking until the answer starts, and keeps the draft", async () => {
    let answer = (_: Response) => {};
    vi.stubGlobal("fetch", () => new Promise<Response>((r) => (answer = r)));
    const { ActiveChat } = await load();
    render(<ActiveChat compact firstMessage="Is it rainy?" draft="And in Kyo" tripContext={trip} />);
    await screen.findByText("Is it rainy?");
    expect(await screen.findByText("Thinking…")).toBeTruthy();
    expect(box().value).toBe("And in Kyo");
    answer(new Response("busy", { status: 503 }));
    await screen.findByRole("alert");
    expect(screen.queryByText("Thinking…")).toBeNull();
  });
});
