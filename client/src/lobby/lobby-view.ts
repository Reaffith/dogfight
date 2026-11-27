import type { RoomInfo } from "@dogfight/shared/protocol/protocol.ts";
import type { ArenaDef } from "@dogfight/shared/sim/arenas.ts";
import { el, targetElement } from "../ui/dom.ts";
import type { Lobby } from "./lobby.ts";

/**
 * The lobby's DOM. Knows nothing about HTTP: it renders what the Lobby announces and calls
 * lobby.join() when the player clicks Join. All listeners hang on one AbortController, so
 * destroy() removes every one of them.
 */
export function mountLobbyView(
  root: HTMLElement,
  lobby: Lobby,
  {
    arenas,
    defaultName = "Pilot",
    notice = null,
    footer = "",
  }: {
    arenas?: ReadonlyMap<string, ArenaDef>;
    defaultName?: string;
    /** Why the player is here (Lab 8: "the server is restarting"); stays until they join. */
    notice?: string | null;
    /** A small line at the bottom (the build stamp). */
    footer?: string;
  } = {},
): { destroy(): void } {
  const listeners = new AbortController();
  const { signal } = listeners;
  let selected: string | null = null;
  let savedName = defaultName;
  try {
    savedName = localStorage.getItem("dogfight.name") || defaultName;
  } catch {
    // storage can be unavailable (private mode, sandboxed iframe): use the default
  }

  root.innerHTML = `
    <section class="panel lobby" aria-label="Lobby">
      <h1>dogfight</h1>
      <label class="name">Pilot name <input maxlength="16" autocomplete="nickname"></label>
      <p class="notice" role="alert" hidden></p>
      <h2>Rooms</h2>
      <ul class="rooms" role="listbox" aria-label="Rooms"></ul>
      <form class="create">
        <input name="room" maxlength="32" placeholder="New room name" aria-label="New room name">
        <select name="arena" aria-label="Arena"></select>
        <button type="submit" class="secondary">Create</button>
      </form>
      <p class="status" role="status"></p>
      <div class="actions">
        <button class="refresh" type="button">Refresh</button>
        <button class="join" type="button" disabled>Join</button>
      </div>
      <p class="hint">Space fire · arrows fly · M mute · Esc back to lobby</p>
      <p class="build"></p>
    </section>`;
  root.hidden = false;
  const input = el(root, "input", HTMLInputElement);
  const list = el(root, ".rooms", HTMLUListElement);
  const status = el(root, ".status", HTMLParagraphElement);
  const noticeLine = el(root, ".notice", HTMLParagraphElement);
  if (notice) {
    noticeLine.textContent = `⚠ ${notice}`; // textContent: a close reason comes from the network
    noticeLine.hidden = false;
  }
  el(root, ".build", HTMLParagraphElement).textContent = footer;
  const joinButton = el(root, ".join", HTMLButtonElement);
  input.value = savedName;
  const form = el(root, ".create", HTMLFormElement);
  const arenaSelect = el(form, "select", HTMLSelectElement);
  const roomName = el(form, 'input[name="room"]', HTMLInputElement);
  for (const [id, arena] of arenas ?? []) arenaSelect.append(new Option(arena.name, id));

  function render(rooms: readonly RoomInfo[]): void {
    list.replaceChildren(
      ...rooms.map((room) => {
        const li = document.createElement("li");
        li.role = "option";
        li.tabIndex = 0;
        li.dataset.id = room.id;
        li.ariaSelected = String(room.id === selected);
        const full = room.players >= room.maxPlayers;
        li.classList.toggle("full", full);
        const arena = arenas?.get(room.arena);
        li.innerHTML = `<span class="room-name"></span><span class="arena"></span><span class="count"></span>`;
        el(li, ".room-name", HTMLSpanElement).textContent = room.name;
        el(li, ".arena", HTMLSpanElement).textContent = arena
          ? `${arena.name} · ${arena.width}×${arena.height}`
          : room.arena;
        el(li, ".count", HTMLSpanElement).textContent =
          `${room.players}/${room.maxPlayers}${full ? " full" : ""}`;
        return li;
      }),
    );
    joinButton.disabled = !selected;
  }

  function select(id: string | null): void {
    selected = id;
    render(lobby.rooms);
  }

  lobby.on("loading", () => status.classList.add("busy"), { signal });
  lobby.on(
    "rooms",
    (rooms) => {
      status.classList.remove("busy", "error");
      status.textContent = `${rooms.length} rooms · updated ${new Date(lobby.lastUpdated ?? Date.now()).toLocaleTimeString()}`;
      if (selected && !rooms.some((r) => r.id === selected)) selected = null;
      render(rooms);
    },
    { signal },
  );
  lobby.on(
    "error",
    (error) => {
      status.classList.remove("busy");
      status.classList.add("error");
      status.textContent = `⚠ ${error.message}${lobby.rooms.length ? " (showing the last list)" : ""}`;
    },
    { signal },
  );

  list.addEventListener(
    "click",
    (e) => {
      const li = targetElement(e)?.closest("li");
      if (li) select(li.dataset.id ?? null);
    },
    { signal },
  );
  list.addEventListener(
    "keydown",
    (e) => {
      const li = targetElement(e)?.closest("li");
      if (li && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        select(li.dataset.id ?? null);
      }
    },
    { signal },
  );
  el(root, ".refresh", HTMLButtonElement).addEventListener("click", () => void lobby.refresh(), {
    signal,
  });
  form.addEventListener(
    "submit",
    async (e) => {
      e.preventDefault();
      const name = roomName.value.trim();
      if (!name) return;
      const room = await lobby.createRoom({ name, arena: arenaSelect.value });
      if (room) {
        roomName.value = "";
        select(room.id);
      }
    },
    { signal },
  );
  form.addEventListener("keydown", (e) => e.stopPropagation(), { signal });
  joinButton.addEventListener(
    "click",
    () => {
      try {
        localStorage.setItem("dogfight.name", input.value.trim());
      } catch {
        // not fatal
      }
      lobby.join(selected, input.value);
    },
    { signal },
  );
  // keys typed into the name field must not reach the game's keyboard handler
  input.addEventListener("keydown", (e) => e.stopPropagation(), { signal });

  return {
    destroy() {
      listeners.abort();
      root.hidden = true;
      root.replaceChildren();
    },
  };
}
