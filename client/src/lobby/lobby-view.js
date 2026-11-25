/**
 * The lobby's DOM. Knows nothing about HTTP: it renders what the Lobby announces and calls
 * lobby.join() when the player clicks Join. All listeners hang on one AbortController, so
 * destroy() removes every one of them.
 */
export function mountLobbyView(root, lobby, { arenas, defaultName = "Pilot" } = {}) {
  const listeners = new AbortController();
  const { signal } = listeners;
  let selected = null;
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
    </section>`;
  root.hidden = false;
  const input = root.querySelector("input");
  const list = root.querySelector(".rooms");
  const status = root.querySelector(".status");
  const joinButton = root.querySelector(".join");
  input.value = savedName;
  const form = root.querySelector(".create");
  const arenaSelect = form.querySelector("select");
  for (const [id, arena] of arenas ?? []) arenaSelect.append(new Option(arena.name, id));

  function render(rooms) {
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
        li.querySelector(".room-name").textContent = room.name;
        li.querySelector(".arena").textContent = arena
          ? `${arena.name} · ${arena.width}×${arena.height}`
          : room.arena;
        li.querySelector(".count").textContent =
          `${room.players}/${room.maxPlayers}${full ? " full" : ""}`;
        return li;
      }),
    );
    joinButton.disabled = !selected;
  }

  function select(id) {
    selected = id;
    render(lobby.rooms);
  }

  lobby.addEventListener("loading", () => status.classList.add("busy"), { signal });
  lobby.addEventListener(
    "rooms",
    (e) => {
      status.classList.remove("busy", "error");
      status.textContent = `${e.detail.length} rooms · updated ${new Date(lobby.lastUpdated).toLocaleTimeString()}`;
      if (selected && !e.detail.some((r) => r.id === selected)) selected = null;
      render(e.detail);
    },
    { signal },
  );
  lobby.addEventListener(
    "error",
    (e) => {
      status.classList.remove("busy");
      status.classList.add("error");
      status.textContent = `⚠ ${e.detail.message}${lobby.rooms.length ? " (showing the last list)" : ""}`;
    },
    { signal },
  );

  list.addEventListener(
    "click",
    (e) => {
      const li = e.target.closest("li");
      if (li) select(li.dataset.id);
    },
    { signal },
  );
  list.addEventListener(
    "keydown",
    (e) => {
      const li = e.target.closest("li");
      if (li && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        select(li.dataset.id);
      }
    },
    { signal },
  );
  root.querySelector(".refresh").addEventListener("click", () => lobby.refresh(), { signal });
  form.addEventListener(
    "submit",
    async (e) => {
      e.preventDefault();
      const name = form.elements.room.value.trim();
      if (!name) return;
      const room = await lobby.createRoom({ name, arena: arenaSelect.value });
      if (room) {
        form.elements.room.value = "";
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
