import {
  openDB,
  upsertHeaders,
  updateHeader,
  getAllHeaders,
  getMeta,
  setMeta,
  listAccounts,
  upsertAccount,
  patchAccount,
  softDeleteAccount,
  restoreAccount,
} from "./db.js";
import { listHeadersPage, fetchProfile } from "./gemini_service.js";

/** ---------------- RPC response parser helpers ---------------- **/
function parseRpcPayload(rpcId, blob) {
  try {
    const i = blob.indexOf(rpcId);
    if (i < 0) return null;
    const start = i + rpcId.length + 2;
    const end = blob.indexOf(',"generic"', start);
    if (end < 0) return null;
    return JSON.parse(JSON.parse(blob.slice(start, end)));
  } catch {
    return null;
  }
}
function parseMaZiqc(body) {
  const p = parseRpcPayload("MaZiqc", body);
  const rows = Array.isArray(p?.[2]) ? p[2] : [];
  const items = rows.map((r) => ({
    id: String(r[0]).split("_")[1],
    title: r[1],
    updated: Number(r?.[5]?.[0] || 0) * 1000,
  }));
  return { items, next: p?.[1] || undefined };
}

/** ---------------- Background listeners ---------------- **/
chrome.runtime.onInstalled.addListener(async () => {
  await openDB();
  if ((await getMeta("theme")) == null) await setMeta("theme", "dark");
  if ((await getMeta("pageSize")) == null) await setMeta("pageSize", 25);
});

/** Relay from content script: capture page HTTP events */
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (msg.type === "GEMINI_HTTP_EVENT") {
    (async () => {
      try {
        const { payload } = msg;
        const { rpcids = "", responseBody = "", profileIndex = 0 } = payload;

        // เพิ่มกรณี StreamGenerate/PCck7e เพื่อดึง page ใหม่หลังหน่วง
        if (payload.url?.includes("StreamGenerate") || rpcids === "PCck7e") {
          await new Promise((r) => setTimeout(r, 1200));
          try {
            const { items } = await listHeadersPage({
              profileIndex,
              pageSize: 100,
              next: null,
            });
            const rows = items.map((x) => ({
              ...x,
              serviceId: "gemini",
              orgId: x.accountId,
              accountId: x.accountId,
              created: 0,
              labels: [],
              folder: null,
              favorite: false,
              archived: false,
              icon: null,
              hiddenByAccount: false,
            }));
            if (rows.length) await upsertHeaders(rows);
            chrome.runtime.clients
              .matchAll({ type: "window", includeUncontrolled: true })
              .then((cs) =>
                cs.forEach((c) => c.postMessage({ type: "HEADERS_UPDATED" }))
              );
          } catch {}
        }

        // Keep account mapping (profileIndex -> accountId/email)
        if (rpcids.includes("o30O0e")) {
          try {
            const prof = await fetchProfile(profileIndex);
            if (prof?.id) {
              const acc = {
                id: prof.id,
                email: prof.email,
                name: prof.name,
                profileIndex,
                seenIndices: [profileIndex],
                deleted: false,
              };
              // merge seenIndices if exists
              const existing = (await listAccounts(true)).find(
                (a) => a.id === acc.id
              );
              if (existing) {
                const uniq = new Set([
                  ...(existing.seenIndices || []),
                  profileIndex,
                ]);
                await upsertAccount({
                  ...existing,
                  ...acc,
                  seenIndices: Array.from(uniq),
                });
              } else {
                await upsertAccount(acc);
              }
              await setMeta("lastAccountId", prof.id);
            }
          } catch {}
        }

        // When user scrolls in Gemini and it loads MaZiqc page(s), capture and cache out
        if (rpcids.includes("MaZiqc") && typeof responseBody === "string") {
          const { items } = parseMaZiqc(responseBody);
          if (items.length) {
            const lastAcc = await getMeta("lastAccountId", null);
            const rows = items.map((x) => ({
              ...x,
              serviceId: "gemini",
              orgId: lastAcc || "gemini-default",
              accountId: lastAcc || "gemini-default",
              created: 0,
              labels: [],
              folder: null,
              favorite: false,
              archived: false,
              icon: null,
              hiddenByAccount: false,
            }));
            await upsertHeaders(rows);
          }
        }
        sendResponse({ ok: true });
      } catch (e) {
        sendResponse({ ok: false, error: String(e?.message || e) });
      }
    })();
    return true;
  }

  // ---------- UI RPCs ----------
  if (msg.type === "SYNC_HEADERS") {
    (async () => {
      const profileIndex = msg.profileIndex ?? 0;
      let next = null,
        added = 0,
        pages = 0,
        accountId = null;
      while (true) {
        const pageNo = pages + 1;
        const {
          items,
          next: n,
          accountId: acc,
        } = await listHeadersPage({ profileIndex, pageSize: 100, next });
        if (!accountId) {
          accountId = acc;
          const prof = await fetchProfile(profileIndex).catch(() => null);
          await upsertAccount({
            id: acc,
            email: prof?.email,
            name: prof?.name,
            profileIndex,
            seenIndices: [profileIndex],
            deleted: false,
          });
          await setMeta("lastAccountId", acc);
        }
        if (!items.length) break;
        const rows = items.map((x) => ({
          ...x,
          serviceId: "gemini",
          orgId: accountId,
          accountId,
          created: 0,
          labels: [],
          folder: null,
          favorite: false,
          archived: false,
          icon: null,
          hiddenByAccount: false,
        }));
        await upsertHeaders(rows);
        added += rows.length;
        pages++;
        if (!n) break;
        next = n;

        // แจ้งความคืบหน้าให้ popup
        if (msg.withProgress)
          chrome.runtime.clients
            .matchAll({ type: "window", includeUncontrolled: true })
            .then((cs) =>
              cs.forEach((c) =>
                c.postMessage({ type: "SYNC_PROGRESS", page: pageNo, added })
              )
            );
        await new Promise((r) => setTimeout(r, 400));
      }
      // แจ้ง popup ให้รีเฟรช
      chrome.runtime.clients
        .matchAll({ type: "window", includeUncontrolled: true })
        .then((cs) =>
          cs.forEach((c) => c.postMessage({ type: "HEADERS_UPDATED" }))
        );

      sendResponse({ ok: true, added, pages, accountId });
    })();
    return true;
  }

  if (msg.type === "GET_ACCOUNTS") {
    (async () => {
      const list = await listAccounts(true);
      sendResponse({ ok: true, items: list });
    })();
    return true;
  }

  if (msg.type === "GET_HEADERS") {
    (async () => {
      const all = await getAllHeaders();
      const {
        accountIds = "ALL",
        label = null,
        folder = null,
        favoritesOnly = false,
        archivedOnly = false,
        q = "",
        sort = "desc",
        time = { kind: "all" }, // {kind: 'today'|'yesterday'|'two_weeks'|'this_month'|'range', from?:ms, to?:ms}
        page = 1,
        pageSize = await getMeta("pageSize", 25),
      } = msg.filter || {};

      // filter
      let arr = all.filter((v) => !v.hiddenByAccount);
      if (accountIds !== "ALL")
        arr = arr.filter((v) => accountIds.includes(v.accountId));
      if (label) arr = arr.filter((v) => (v.labels || []).includes(label));
      if (folder) arr = arr.filter((v) => v.folder === folder);
      if (favoritesOnly) arr = arr.filter((v) => v.favorite);
      if (archivedOnly) arr = arr.filter((v) => v.archived);
      if (q) {
        const qq = q.toLowerCase();
        arr = arr.filter((v) => (v.title || "").toLowerCase().includes(qq));
      }
      // time filter
      const now = new Date();
      let from = 0,
        to = Number.MAX_SAFE_INTEGER;
      const startOf = (d) =>
        new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
      if (time.kind === "today") {
        from = startOf(now);
      } else if (time.kind === "yesterday") {
        const s = new Date(now);
        s.setDate(s.getDate() - 1);
        from = startOf(s);
        to = startOf(now) - 1;
      } else if (time.kind === "two_weeks") {
        const s = new Date(now);
        s.setDate(s.getDate() - 14);
        from = s.getTime();
      } else if (time.kind === "this_month") {
        const s = new Date(now.getFullYear(), now.getMonth(), 1);
        from = s.getTime();
      } else if (time.kind === "range") {
        from = time.from || 0;
        to = time.to || Number.MAX_SAFE_INTEGER;
      }
      arr = arr.filter((v) => v.updated >= from && v.updated <= to);

      // sort & paginate
      arr.sort((a, b) =>
        sort === "asc" ? a.updated - b.updated : b.updated - a.updated
      );
      const total = arr.length;
      const start = (page - 1) * pageSize;
      const items = arr.slice(start, start + pageSize);

      sendResponse({ ok: true, items, total, page, pageSize });
    })();
    return true;
  }

  // mutations
  const applyHeaderPatch = (id, patch) =>
    updateHeader(id, patch)
      .then(() => sendResponse({ ok: true }))
      .catch((e) =>
        sendResponse({ ok: false, error: String(e?.message || e) })
      );
  if (msg.type === "TOGGLE_FAVORITE") {
    applyHeaderPatch(msg.id, { favorite: !!msg.value });
    return true;
  }
  if (msg.type === "SET_LABELS") {
    applyHeaderPatch(msg.id, { labels: msg.labels || [] });
    return true;
  }
  if (msg.type === "SET_FOLDER") {
    applyHeaderPatch(msg.id, { folder: msg.folder || null });
    return true;
  }
  if (msg.type === "ARCHIVE") {
    const labels = msg.value
      ? (msg.labels || [])
          .concat(["archive"])
          .filter((v, i, a) => a.indexOf(v) === i)
      : (msg.labels || []).filter((l) => l !== "archive");
    applyHeaderPatch(msg.id, { archived: !!msg.value, labels });
    return true;
  }
  if (msg.type === "SET_ICON") {
    (async () => {
      const patch = {};
      if ("icon" in msg) patch.icon = msg.icon || null;
      if ("iconHex" in msg) patch.iconHex = msg.iconHex || null;
      await updateHeader(msg.id, patch);
      sendResponse({ ok: true });
    })();
    return true;
  }

  //   if (msg.type === "DELETE_ACCOUNT") {
  //     (async () => {
  //       await softDeleteAccount(msg.accountId);
  //       sendResponse({ ok: true });
  //     })();
  //     return true;
  //   }

  if (msg.type === "RESTORE_ACCOUNT") {
    (async () => {
      await restoreAccount(msg.accountId);
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg.type === "SET_THEME") {
    (async () => {
      await setMeta("theme", msg.value);
      sendResponse({ ok: true });
    })();
    return true;
  }
  if (msg.type === "SET_PAGE_SIZE") {
    (async () => {
      await setMeta("pageSize", msg.value);
      sendResponse({ ok: true });
    })();
    return true;
  }
});
