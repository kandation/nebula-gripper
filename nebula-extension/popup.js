const D = (s, r = document) => r.querySelector(s);
const A = (s, r = document) => Array.from(r.querySelectorAll(s));
const send = (type, p = {}) =>
  new Promise((res) => chrome.runtime.sendMessage({ type, ...p }, res));

const state = {
  theme: "light", // default light
  accounts: [],
  labels: new Set(),
  folders: new Set(),
  filter: {
    accountIds: "ALL",
    q: "",
    label: null,
    folder: null,
    favoritesOnly: false,
    archivedOnly: false,
    sort: "desc",
    time: { kind: "all" },
    page: 1,
    pageSize: 25,
  },
  list: [],
  total: 0,
  iconTargetId: null,
  labelDialogItem: null,
};

/* ---------- THEME ---------- */
async function initTheme() {
  const st = await chrome.storage.local.get(["theme", "pageSize"]);
  state.theme = st.theme || "light";
  state.filter.pageSize = Number(st.pageSize || 25);
  applyTheme();
  D("#pageSizeSelect").value = String(state.filter.pageSize);
}
function applyTheme() {
  document.body.classList.toggle("theme-light", state.theme === "light");
}
D("#themeToggle").addEventListener("click", async () => {
  state.theme = state.theme === "light" ? "dark" : "light";
  applyTheme();
  chrome.storage.local.set({ theme: state.theme });
  await send("SET_THEME", { value: state.theme });
});

/* ---------- FILTERS toggle ---------- */
D("#filtersToggle").onclick = () => D("#filtersPanel").classList.toggle("hide");

/* ---------- ACCOUNTS ---------- */
async function loadAccounts() {
  const { ok, items } = await send("GET_ACCOUNTS");
  if (!ok) return;
  state.accounts = items.filter((a) => !a.deleted);
  const sel = D("#accountSelect");
  sel.innerHTML =
    `<option value="ALL">All Accounts</option>` +
    state.accounts
      .map(
        (a) => `<option value="${a.id}">${a.name || a.email || a.id}</option>`
      )
      .join("");
  // manager
  const box = D("#accountsBox");
  box.innerHTML = "";
  items.forEach((a) => {
    const row = document.createElement("div");
    row.className = "row between account-row";
    row.innerHTML = `
      <div class="col">
        <strong>${a.name || "(no name)"} </strong>
        <span class="muted">${a.email || ""}</span>
        <span class="muted">id=${a.id} • idx=${
      a.profileIndex ?? "?"
    } • seen=[${(a.seenIndices || []).join(",")}] ${
      a.deleted ? "• DELETED" : ""
    }</span>
      </div>
      <div class="row gap-xs">
        <button class="btn ghost remove">Delete</button>
      </div>`;
    row.querySelector(".remove").onclick = async () => {
      openConfirm({
        title: "Delete account",
        body: "Delete account and purge all cached data for this account?",
        onOk: async () => {
          await send("DELETE_ACCOUNT", { accountId: a.id });
          await loadAccounts();
          await refreshList();
        },
      });
    };
    box.appendChild(row);
  });
}

/* ---------- CHOICES (label/folder) ---------- */
function hashColor(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h % 6;
}
function rebuildChoicesFromList() {
  state.labels.clear();
  state.folders.clear();
  state.list.forEach((x) => {
    (x.labels || []).forEach((l) => state.labels.add(l));
    if (x.folder) state.folders.add(x.folder);
  });
  D("#labelSelect").innerHTML =
    `<option value="">(any)</option>` +
    [...state.labels]
      .sort()
      .map((l) => `<option>${l}</option>`)
      .join("");
  D("#folderSelect").innerHTML =
    `<option value="">(any)</option>` +
    [...state.folders]
      .sort()
      .map((f) => `<option>${f}</option>`)
      .join("");
}

/* ---------- FILTER COLLECT ---------- */
function collectFilter() {
  const acc = D("#accountSelect").value;
  state.filter.accountIds = acc === "ALL" ? "ALL" : [acc];
  state.filter.q = D("#searchInput").value.trim();
  const labelSel = D("#labelSelect").value.trim();
  state.filter.label = labelSel || null;
  const folderSel = D("#folderSelect").value.trim();
  state.filter.folder = folderSel || null;
  state.filter.sort = D("#sortSelect").value;
  state.filter.favoritesOnly = D("#favOnly").checked;
  state.filter.archivedOnly = D("#archOnly").checked;
  state.filter.pageSize = Number(D("#pageSizeSelect").value);
  const tk = D("#timeSelect").value;
  if (tk === "range") {
    const from = D("#fromDate").value
      ? new Date(D("#fromDate").value).getTime()
      : 0;
    const to = D("#toDate").value
      ? new Date(D("#toDate").value).getTime() + 24 * 3600 * 1000 - 1
      : Number.MAX_SAFE_INTEGER;
    state.filter.time = { kind: "range", from, to };
  } else state.filter.time = { kind: tk };
}
A("#filtersPanel .input, #filtersPanel select").forEach((el) => {
  if (el.id === "fromDate" || el.id === "toDate") return;
  el.addEventListener("change", () => {
    collectFilter();
    refreshList(1);
  });
});
D("#fromDate").addEventListener("change", () => {
  collectFilter();
  refreshList(1);
});
D("#toDate").addEventListener("change", () => {
  collectFilter();
  refreshList(1);
});
D("#timeSelect").addEventListener(
  "change",
  () =>
    (D("#rangeWrap").style.display =
      D("#timeSelect").value === "range" ? "" : "none")
);
D("#searchInput").addEventListener("input", () => {
  collectFilter();
  refreshList(1);
});
D("#clearFilters").onclick = () => {
  D("#labelSelect").value = "";
  D("#folderSelect").value = "";
  D("#favOnly").checked = false;
  D("#archOnly").checked = false;
  D("#timeSelect").value = "all";
  D("#rangeWrap").style.display = "none";
  collectFilter();
  refreshList(1);
};

/* ---------- LIST ---------- */
async function refreshList(page = 1) {
  state.filter.page = page;
  const { ok, items, total } = await send("GET_HEADERS", {
    filter: state.filter,
  });
  if (!ok) return;
  state.list = items;
  state.total = total;

  const empty = total === 0;
  D("#emptyHint").style.display = empty ? "" : "none";

  renderList();
  renderPager();
  chrome.storage.local.set({ pageSize: state.filter.pageSize });
  rebuildChoicesFromList();
}
function renderList() {
  const ul = D("#list");
  ul.innerHTML = "";
  D("#stats").textContent = `${state.total} conversations`;

  state.list.forEach((it) => {
    const li = D("#itemTpl").content.firstElementChild.cloneNode(true);

    // icon column -> HTML entity from hex
    const ico = D(".ico-box", li);
    if (it.iconHex) {
      ico.innerHTML = hexToEntity(it.iconHex);
      ico.classList.add("has");
    } else if (it.icon) {
      ico.textContent = it.icon;
      ico.classList.add("has");
    } else {
      ico.innerHTML = hexToEntity("1F4AC");
      ico.style.opacity = 0.6;
    }
    ico.onclick = () => openIconPicker(it.id);

    // title + meta + detail
    D(".title", li).textContent = trim(it.title, 80);
    D(".meta", li).textContent = new Date(it.updated).toLocaleString();
    D(".detail", li).textContent = `${
      state.accounts.find((a) => a.id === it.accountId)?.name || it.accountId
    }${it.archived ? " • archived" : ""}`;

    // labels
    const lb = D(".labels", li);
    (it.labels || []).forEach((l) => {
      const chip = document.createElement("span");
      chip.className = "label";
      chip.dataset.c = String(hashColor(l));
      chip.textContent = l;
      lb.appendChild(chip);
    });
    if (it.folder) {
      const chip = document.createElement("span");
      chip.className = "label";
      chip.textContent = "📁 " + it.folder;
      chip.dataset.c = String(hashColor("f:" + it.folder));
      lb.appendChild(chip);
    }

    // actions
    const favBtn = D(".fav", li);
    favBtn.textContent = it.favorite ? "❤" : "♡";
    favBtn.onclick = async () => {
      await send("TOGGLE_FAVORITE", { id: it.id, value: !it.favorite });
      refreshList(state.filter.page);
    };
    D(".arc", li).onclick = async () => {
      await send("ARCHIVE", {
        id: it.id,
        value: !it.archived,
        labels: it.labels || [],
      });
      refreshList(state.filter.page);
    };

    const menu = D(".menu", li);
    D(".more", li).onclick = () => menu.classList.toggle("open");
    D(".open", li).onclick = () => openChat(it);
    D(".ico", li).onclick = () => openIconPicker(it.id);
    D(".lab", li).onclick = () => openLabelDialog(it);
    D(".fld", li).onclick = () =>
      openTextInput({
        title: "Set Folder",
        placeholder: "Folder name",
        defaultValue: it.folder || "",
        onOk: async (val) => {
          await send("SET_FOLDER", {
            id: it.id,
            folder: (val || "").trim() || null,
          });
          refreshList(state.filter.page);
        },
      });

    ul.appendChild(li);
  });
}
function renderPager() {
  const totalPages = Math.max(
    1,
    Math.ceil(state.total / state.filter.pageSize)
  );
  D("#pageInfo").textContent = `Page ${state.filter.page} / ${totalPages}`;
  D("#prevPage").disabled = state.filter.page <= 1;
  D("#nextPage").disabled = state.filter.page >= totalPages;
}
D("#prevPage").onclick = () => refreshList(state.filter.page - 1);
D("#nextPage").onclick = () => refreshList(state.filter.page + 1);

/* ---------- ICON PICKER (hex-based) ---------- */
const ICONS_HEX = [
  "2728",
  "2B50",
  "1F4A1",
  "1F680",
  "1F4AC",
  "1F4D6",
  "1F5C3",
  "1F4CC",
  "1F4CB",
  "1F50D",
  "1F527",
  "1F4C5",
  "23F3",
  "1F4C8",
  "1F9E9",
  "1F916",
  "1F31F",
  "1F320",
  "1F52C",
  "1F4DA",
  "1F58A",
  "1F58B",
  "1F5D2",
  "1F3AF",
  "1F3C1",
  "1F4CA",
  "1F4C4",
];
function hexToEntity(hex) {
  return `&#x${hex};`;
}
function openIconPicker(id) {
  state.iconTargetId = id;
  const grid = D("#iconGrid");
  grid.innerHTML = "";
  ICONS_HEX.forEach((hex) => {
    const b = document.createElement("button");
    b.className = "btn ghost";
    b.style.padding = "6px";
    b.innerHTML = hexToEntity(hex);
    b.onclick = () => applyIconHex(hex);
    grid.appendChild(b);
  });
  D("#iconCustom").value = "";
  D("#iconDlg").showModal();
}
function applyIconHex(hex) {
  D("#iconDlg").close();
  if (!state.iconTargetId) return;
  send("SET_ICON", { id: state.iconTargetId, icon: null, iconHex: hex }).then(
    () => refreshList(state.filter.page)
  );
}
D("#iconApply").onclick = () => {
  let v = D("#iconCustom").value.trim();
  if (!v) {
    D("#iconDlg").close();
    return;
  }
  if (/^[0-9A-Fa-f]{3,6}$/.test(v)) applyIconHex(v.toUpperCase());
  else {
    const hex = v.codePointAt(0).toString(16).toUpperCase();
    applyIconHex(hex);
  }
};
D("#iconDlgClose").onclick = () => D("#iconDlg").close();

/* ---------- LABEL MANAGER ---------- */
function openLabelDialog(item) {
  state.labelDialogItem = item;
  const list = D("#labelList");
  list.innerHTML = "";
  const all = new Set([...(item.labels || []), ...state.labels]);
  [...all].sort().forEach((l) => {
    const el = document.createElement("button");
    el.className = "label";
    el.dataset.c = String(hashColor(l));
    el.textContent = l;
    const isOn = (item.labels || []).includes(l);
    if (isOn) el.style.outline = "2px solid var(--accent)";
    el.onclick = async () => {
      const cur = new Set(item.labels || []);
      if (cur.has(l)) cur.delete(l);
      else cur.add(l);
      await send("SET_LABELS", { id: item.id, labels: [...cur] });
      await refreshList(state.filter.page);
      openLabelDialog(state.list.find((x) => x.id === item.id) || item);
    };
    list.appendChild(el);
  });
  D("#labelDlg").showModal();
}
D("#manageLabels").onclick = () => {
  // open empty manager (global view)
  openLabelDialog({ id: null, labels: [] });
};
D("#labelDlgClose").onclick = () => D("#labelDlg").close();
D("#labelAdd").onclick = async () => {
  const v = D("#labelNew").value.trim();
  if (!v) return;
  if (state.labelDialogItem?.id) {
    const cur = new Set(state.labelDialogItem.labels || []);
    cur.add(v);
    await send("SET_LABELS", {
      id: state.labelDialogItem.id,
      labels: [...cur],
    });
  }
  state.labels.add(v);
  D("#labelNew").value = "";
  await refreshList(state.filter.page);
  if (state.labelDialogItem?.id)
    openLabelDialog(
      state.list.find((x) => x.id === state.labelDialogItem.id) ||
        state.labelDialogItem
    );
};

/* ---------- Generic Modal helpers ---------- */
function openConfirm({ title, body, onOk }) {
  openModal({ title, body, onOk });
}
function openTextInput({ title, placeholder, defaultValue = "", onOk }) {
  openModal({ title, body: "", input: { placeholder, defaultValue }, onOk });
}
function openModal({ title = "Confirm", body = "", input = null, onOk }) {
  D("#modalTitle").textContent = title;
  D("#modalBody").innerHTML = body;
  const inp = D("#modalInput");
  if (input) {
    inp.style.display = "";
    inp.placeholder = input.placeholder || "";
    inp.value = input.defaultValue || "";
  } else {
    inp.style.display = "none";
  }
  const dlg = D("#modal");
  const ok = () => {
    const v = inp.style.display === "" ? inp.value : undefined;
    onOk && onOk(v);
    dlg.close();
  };
  D("#modalOk").onclick = ok;
  D("#modalCancel").onclick = () => dlg.close();
  D("#modalClose").onclick = () => dlg.close();
  dlg.showModal();
}

/* ---------- Misc ---------- */
function trim(s, max) {
  if (!s) return "(untitled)";
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}
function openChat(it) {
  const acc = state.accounts.find((a) => a.id === it.accountId);
  const idx = acc?.profileIndex ?? 0;
  const url = `https://gemini.google.com${idx ? `/u/${idx}` : "/u/0"}/app/${
    it.id
  }`;
  chrome.tabs.create({ url });
}
D("#syncBtn").onclick = async () => {
  D("#syncBtn").disabled = true;
  setStatus("Syncing…");
  D("#syncProgress").textContent = "";
  const r = await send("SYNC_HEADERS", { profileIndex: 0, withProgress: true });
  setStatus(r?.ok ? `Synced ${r.added} items` : `Sync failed: ${r?.error}`);
  D("#syncBtn").disabled = false;
  await loadAccounts();
  await refreshList();
};
D("#openFull").onclick = () =>
  chrome.tabs.create({ url: chrome.runtime.getURL("dashboard.html") });
function setStatus(t) {
  D("#status").textContent = t;
}

/* ---------- Listen progress / push updates from BG ---------- */
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "SYNC_PROGRESS") {
    D(
      "#syncProgress"
    ).textContent = `Downloading… page ${msg.page} (${msg.added} items)`;
  }
  if (msg?.type === "HEADERS_UPDATED") refreshList(state.filter.page);
});

/* ---------- INIT ---------- */
(async function main() {
  await initTheme();
  await loadAccounts();
  collectFilter();
  await refreshList();
})();
