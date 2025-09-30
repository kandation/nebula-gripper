const D = (sel, root = document) => root.querySelector(sel);
const A = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const state = {
  theme: "dark",
  accounts: [],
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
};

function $(type, payload = {}) {
  return new Promise((res) =>
    chrome.runtime.sendMessage({ type, ...payload }, res)
  );
}
function fmt(t) {
  return new Date(t).toLocaleString();
}
function trimTitle(s, max = 60) {
  if (!s) return "(untitled)";
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

async function initTheme() {
  const r = await $("GET_HEADERS", { filter: { page: 1, pageSize: 1 } }); // dummy to ensure bg loaded
  const th = await new Promise((res) =>
    chrome.runtime.sendMessage({ type: "GET_ACCOUNTS" }, (r) => res(r))
  ); // also warmup
  // read theme from storage via bg meta
  const v = await chrome.runtime.sendMessage({ type: "GET_HEADERS" }); // ignored; just ensure connection
  // ask meta directly: quick hack -> store under chrome.storage as well to avoid adding bg method
  const st = await chrome.storage.local.get(["theme", "pageSize"]);
  state.theme = st.theme || "dark";
  state.filter.pageSize = st.pageSize || 25;
  applyTheme();
  D("#pageSizeSelect").value = String(state.filter.pageSize);
}
function applyTheme() {
  document.documentElement.classList.toggle("light", state.theme === "light");
}

async function loadAccounts() {
  const { ok, items } = await $("GET_ACCOUNTS");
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
  renderAccountsBox(items);
}

function renderAccountsBox(items) {
  const box = D("#accountsBox");
  box.innerHTML = "";
  items.forEach((a) => {
    const row = document.createElement("div");
    row.className = "account-row";
    row.innerHTML = `
      <div>
        <div><strong>${a.name || "(no name)"} </strong> <span class="id">${
      a.email || ""
    }</span></div>
        <div class="id">id=${a.id} • idx=${a.profileIndex ?? "?"} • seen=[${(
      a.seenIndices || []
    ).join(",")}] ${a.deleted ? "• DELETED" : ""}</div>
      </div>
      <div>
        ${
          a.deleted
            ? `<button class="btn-small restore">Restore</button>`
            : `<button class="btn-small remove">Delete</button>`
        }
      </div>`;
    row.querySelector(".remove")?.addEventListener("click", async () => {
      await $("DELETE_ACCOUNT", { accountId: a.id });
      await loadAccounts();
      await refreshList();
    });
    row.querySelector(".restore")?.addEventListener("click", async () => {
      await $("RESTORE_ACCOUNT", { accountId: a.id });
      await loadAccounts();
      await refreshList();
    });
    box.appendChild(row);
  });
}

function collectFilter() {
  const acc = D("#accountSelect").value;
  state.filter.accountIds = acc === "ALL" ? "ALL" : [acc];
  state.filter.q = D("#searchInput").value.trim();
  state.filter.label = D("#labelFilter").value.trim() || null;
  state.filter.folder = D("#folderFilter").value.trim() || null;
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
  } else {
    state.filter.time = { kind: tk };
  }
}

async function refreshList(page = 1) {
  state.filter.page = page;
  const { ok, items, total, pageSize } = await $("GET_HEADERS", {
    filter: state.filter,
  });
  if (!ok) return;
  state.list = items;
  state.total = total;
  renderList();
  renderPager();
  chrome.storage.local.set({ pageSize: state.filter.pageSize }); // persist
}

function renderList() {
  const ul = D("#list");
  ul.innerHTML = "";
  D("#stats").textContent = `${state.total} conversations`;
  const tpl = D("#itemTpl");
  state.list.forEach((it) => {
    const li = tpl.content.firstElementChild.cloneNode(true);
    D(".icon", li).textContent = it.icon || "💬";
    D(".title", li).textContent = trimTitle(it.title, 80);
    D(".meta", li).textContent = `Updated ${new Date(
      it.updated
    ).toLocaleString()} • ${
      state.accounts.find((a) => a.id === it.accountId)?.name || it.accountId
    }${it.archived ? " • archived" : ""}${
      it.hiddenByAccount ? " • hidden" : ""
    }`;
    const labels = it.labels || [];
    const labBox = D(".labels", li);
    labels.forEach((l) => {
      const tag = document.createElement("span");
      tag.className = "tag";
      tag.textContent = l;
      labBox.appendChild(tag);
    });
    if (it.folder) {
      const tag = document.createElement("span");
      tag.className = "tag";
      tag.textContent = "📁 " + it.folder;
      labBox.appendChild(tag);
    }

    // actions
    D(".fav", li).textContent = it.favorite ? "❤" : "♡";
    D(".fav", li).onclick = async () => {
      await $("TOGGLE_FAVORITE", { id: it.id, value: !it.favorite });
      refreshList(state.filter.page);
    };
    D(".arc", li).onclick = async () => {
      await $("ARCHIVE", {
        id: it.id,
        value: !it.archived,
        labels: it.labels || [],
      });
      refreshList(state.filter.page);
    };
    D(".lab", li).onclick = async () => {
      const input = prompt(
        "Enter labels separated by comma",
        (it.labels || []).join(",")
      );
      if (input == null) return;
      const arr = input
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      await $("SET_LABELS", { id: it.id, labels: arr });
      refreshList(state.filter.page);
    };
    D(".fld", li).onclick = async () => {
      const input = prompt("Folder name (empty to clear)", it.folder || "");
      if (input == null) return;
      await $("SET_FOLDER", { id: it.id, folder: input.trim() || null });
      refreshList(state.filter.page);
    };
    D(".ico", li).onclick = async () => {
      const input = prompt("Set icon (emoji or 1-2 chars)", it.icon || "");
      if (input == null) return;
      await $("SET_ICON", { id: it.id, icon: input.trim() || null });
      refreshList(state.filter.page);
    };
    D(".open", li).onclick = () => {
      // open respecting current profileIndex mapping is handled by Gemini site;
      // we do not know exact index here; open base /app/id (redirects to active account),
      // or you can store profileIndex in account and build url with /u/{idx}
      const acc = state.accounts.find((a) => a.id === it.accountId);
      const idx = acc?.profileIndex ?? 0;
      const url = `https://gemini.google.com${idx ? `/u/${idx}` : "/u/0"}/app/${
        it.id
      }`;
      chrome.tabs.create({ url });
    };

    li.addEventListener("dblclick", () => D(".open", li).click());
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

function bindControls() {
  const accSel = D("#accountSelect");
  const timeSel = D("#timeSelect");
  const rangeWrap = D("#rangeWrap");
  A("input,select", D(".controls")).forEach((el) => {
    if (el.id === "fromDate" || el.id === "toDate") return;
    el.addEventListener("change", () => {
      collectFilter();
      refreshList(1);
    });
    if (el.id === "searchInput")
      el.addEventListener("input", () => {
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

  timeSel.addEventListener("change", () => {
    rangeWrap.style.display = timeSel.value === "range" ? "" : "none";
  });

  D("#clearFilters").onclick = () => {
    D("#searchInput").value = "";
    D("#labelFilter").value = "";
    D("#folderFilter").value = "";
    D("#favOnly").checked = false;
    D("#archOnly").checked = false;
    D("#timeSelect").value = "all";
    D("#rangeWrap").style.display = "none";
    collectFilter();
    refreshList(1);
  };

  D("#prevPage").onclick = () => refreshList(state.filter.page - 1);
  D("#nextPage").onclick = () => refreshList(state.filter.page + 1);

  D("#syncBtn").onclick = async () => {
    D("#syncBtn").disabled = true;
    const acc = accSel.value;
    // We need a profileIndex—let user just try 0 (or open Gemini tab to trigger hook)
    const idx = 0;
    const r = await $("SYNC_HEADERS", { profileIndex: idx });
    D("#syncBtn").disabled = false;
    if (!r?.ok) alert("Sync failed: " + r.error);
    else {
      await loadAccounts();
      await refreshList();
    }
  };

  D("#themeToggle").onclick = async () => {
    state.theme = state.theme === "dark" ? "light" : "dark";
    applyTheme();
    chrome.storage.local.set({ theme: state.theme });
    await chrome.runtime.sendMessage({ type: "SET_THEME", value: state.theme });
  };

  // Sidebar links (demo hooks)
  D("#archiveView").onclick = (e) => {
    e.preventDefault();
    D("#archOnly").checked = true;
    collectFilter();
    refreshList(1);
  };
  D("#openFavorites").onclick = (e) => {
    e.preventDefault();
    D("#favOnly").checked = true;
    collectFilter();
    refreshList(1);
  };
  D("#openSorter").onclick = (e) => {
    e.preventDefault();
    D("#sortSelect").value = "desc";
    collectFilter();
    refreshList(1);
  };
  D("#openTimeFilter").onclick = (e) => {
    e.preventDefault();
    D("#timeSelect").value = "two_weeks";
    rangeWrap.style.display = "none";
    collectFilter();
    refreshList(1);
  };
  D("#exportBtn").onclick = async (e) => {
    e.preventDefault();
    exportCurrentView();
  };
  // Cross-LLM & Summarize — leave as entry points for future integration
}

function exportCurrentView() {
  const csv = ["id,title,updated,account,labels,folder,favorite,archived"]
    .concat(
      state.list.map((x) =>
        [
          x.id,
          JSON.stringify(x.title.replaceAll('"', '""')),
          new Date(x.updated).toISOString(),
          x.accountId,
          JSON.stringify(x.labels || []),
          JSON.stringify(x.folder || ""),
          x.favorite ? 1 : 0,
          x.archived ? 1 : 0,
        ].join(",")
      )
    )
    .join("\n");
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "nebula_export.csv";
  a.click();
  URL.revokeObjectURL(url);
}

(async function main() {
  await initTheme();
  bindControls();
  await loadAccounts();
  collectFilter();
  await refreshList();
})();
