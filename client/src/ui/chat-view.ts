import type { RoomInfo } from "@dogfight/shared/protocol/protocol.ts";
import type { Connection } from "../net/connection.ts";
import { el } from "./dom.ts";

export interface ChatView {
  focus(): void;
  readonly typing: boolean;
  destroy(): void;
}

/**
 * Room panel during a match: connection status, who is in the room, the chat. DOM only; it listens
 * to the Connection's events and sends chat messages through it. Enter (outside the panel) focuses
 * the input — main.js calls focus(); keys typed into the input never reach the game.
 */
export function mountChatView(
  root: HTMLElement,
  connection: Connection,
  { room, me }: { room: Pick<RoomInfo, "name">; me: string },
): ChatView {
  const listeners = new AbortController();
  const { signal } = listeners;
  root.innerHTML = `
    <aside class="chat" aria-label="Room chat">
      <header><span class="room"></span><span class="net"></span></header>
      <ul class="roster" aria-label="Players"></ul>
      <ol class="messages" aria-live="polite"></ol>
      <input maxlength="200" placeholder="Enter to chat" aria-label="Chat message">
    </aside>`;
  root.hidden = false;
  const net = el(root, ".net", HTMLSpanElement);
  const roster = el(root, ".roster", HTMLUListElement);
  const messages = el(root, ".messages", HTMLOListElement);
  const input = el(root, "input", HTMLInputElement);
  el(root, ".room", HTMLSpanElement).textContent = room.name;
  let myId: string | null = null;

  function add(text: string, kind = "msg"): void {
    const li = document.createElement("li");
    li.className = kind;
    li.textContent = text;
    messages.append(li);
    while (messages.children.length > 8) messages.firstElementChild?.remove();
  }
  function renderRoster(players: ReadonlyArray<{ readonly id: string; readonly name: string }>) {
    roster.replaceChildren(
      ...players.map((p) => {
        const li = document.createElement("li");
        li.textContent = p.id === myId ? `${p.name} (you)` : p.name;
        return li;
      }),
    );
  }
  const on: Connection["on"] = (name, fn) => connection.on(name, fn, { signal });

  on("status", (status) => {
    net.textContent =
      status === "reconnecting"
        ? `reconnecting in ${(connection.retryInMs / 1000).toFixed(1)} s`
        : status;
    net.dataset.status = status;
  });
  on("welcome", (msg) => {
    myId = msg.id;
    renderRoster(msg.players);
    add(`joined ${msg.room.name} as ${me}`, "system");
  });
  on("roster", (msg) => {
    renderRoster(msg.players);
    const who = msg.change.player;
    if (who.id !== myId)
      add(`${who.name} ${msg.change.kind === "join" ? "joined" : "left"}`, "system");
  });
  on("chat", (msg) =>
    add(`${msg.from.name}: ${msg.text}`, msg.from.id === myId ? "msg mine" : "msg"),
  );
  on("fatal", (d) => add(`server closed the connection: ${d.reason || d.code}`, "error"));

  input.addEventListener(
    "keydown",
    (e) => {
      e.stopPropagation(); // typing must not fly the ship
      if (e.key === "Enter") {
        const text = input.value.trim();
        if (text) connection.send({ type: "chat", text });
        input.value = "";
        input.blur();
      } else if (e.key === "Escape") input.blur();
    },
    { signal },
  );

  return {
    focus: () => input.focus(),
    get typing() {
      return document.activeElement === input;
    },
    destroy() {
      listeners.abort();
      root.hidden = true;
      root.replaceChildren();
    },
  };
}
