// IndexedDB (native) – stores: headers, accounts, meta
export const DB_NAME = "nebula-db";
export const DB_VERSION = 3;

/**
 * headers: {
 *   id, title, updated, created(0), serviceId, orgId, accountId,
 *   labels[string[]], folder[string|null], favorite[bool], archived[bool],
 *   icon[string|null], hiddenByAccount[bool]
 * }
 * accounts: { id, email, name, profileIndex, seenIndices[number[]], deleted[bool], deletedAt }
 * meta: key -> value (theme, pageSize, lastAccountId, etc.)
 */

export function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      // headers
      if (!db.objectStoreNames.contains("headers")) {
        const os = db.createObjectStore("headers", { keyPath: "id" });
        os.createIndex("byUpdated", "updated");
        os.createIndex("byAccount", "accountId");
        os.createIndex("byArchived", "archived");
      } else {
        const os = req.transaction.objectStore("headers");
        if (!os.indexNames.contains("byArchived"))
          os.createIndex("byArchived", "archived");
        if (!os.indexNames.contains("byAccount"))
          os.createIndex("byAccount", "accountId");
        if (!os.indexNames.contains("byUpdated"))
          os.createIndex("byUpdated", "updated");
      }
      // accounts
      if (!db.objectStoreNames.contains("accounts")) {
        db.createObjectStore("accounts", { keyPath: "id" });
      }
      // meta
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function tx(store, mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    const out = fn(s);
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
  });
}

// ---------- META ----------
export async function getMeta(key, defVal = null) {
  return tx(
    "meta",
    "readonly",
    (s) =>
      new Promise((res, rej) => {
        const r = s.get(key);
        r.onsuccess = () => res(r.result ?? defVal);
        r.onerror = () => rej(r.error);
      })
  );
}
export async function setMeta(key, val) {
  return tx("meta", "readwrite", (s) => s.put(val, key));
}

// ---------- ACCOUNTS ----------
export async function upsertAccount(acc) {
  return tx("accounts", "readwrite", (s) => s.put(acc));
}
export async function patchAccount(id, patch) {
  return tx("accounts", "readwrite", (s) => {
    const r = s.get(id);
    r.onsuccess = () => {
      const cur = r.result || { id };
      s.put({ ...cur, ...patch });
    };
  });
}
export async function getAccount(id) {
  return tx(
    "accounts",
    "readonly",
    (s) =>
      new Promise((res, rej) => {
        const r = s.get(id);
        r.onsuccess = () => res(r.result || null);
        r.onerror = () => rej(r.error);
      })
  );
}
export async function listAccounts(includeDeleted = false) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("accounts", "readonly");
    const s = tx.objectStore("accounts");
    const out = [];
    const cur = s.openCursor();
    cur.onsuccess = (e) => {
      const c = e.target.result;
      if (c) {
        const v = c.value;
        if (includeDeleted || !v.deleted) out.push(v);
        c.continue();
      } else resolve(out);
    };
    cur.onerror = () => reject(cur.error);
  });
}

// Soft delete: keep only chat id references through headers.hiddenByAccount=true
// export async function softDeleteAccount(id) {
//   await patchAccount(id, { deleted: true, deletedAt: Date.now() });
//   await tx("headers", "readwrite", (s) => {
//     const idx = s.index("byAccount");
//     const req = idx.openCursor(IDBKeyRange.only(id));
//     req.onsuccess = (e) => {
//       const cur = e.target.result;
//       if (!cur) return;
//       const v = cur.value;
//       // keep only light data
//       const light = {
//         id: v.id,
//         title: v.title,
//         updated: v.updated,
//         created: 0,
//         serviceId: v.serviceId,
//         orgId: v.orgId,
//         accountId: v.accountId,
//         labels: v.labels || [],
//         folder: v.folder || null,
//         favorite: !!v.favorite,
//         archived: !!v.archived,
//         icon: v.icon || null,
//         hiddenByAccount: true,
//       };
//       cur.update(light);
//       cur.continue();
//     };
//   });
// }
// export async function restoreAccount(id) {
//   await patchAccount(id, { deleted: false, deletedAt: null });
//   await tx("headers", "readwrite", (s) => {
//     const idx = s.index("byAccount");
//     const req = idx.openCursor(IDBKeyRange.only(id));
//     req.onsuccess = (e) => {
//       const cur = e.target.result;
//       if (!cur) return;
//       const v = cur.value;
//       v.hiddenByAccount = false;
//       cur.update(v);
//       cur.continue();
//     };
//   });
// }

export async function softDeleteAccount(id) {
  await patchAccount(id, { deleted: true, deletedAt: Date.now() });
  // เก็บเฉพาะข้อมูลขั้นต่ำเพื่อโยงกับโฟลเดอร์: id + accountId + folder
  await tx("headers", "readwrite", (s) => {
    const idx = s.index("byAccount");
    const req = idx.openCursor(IDBKeyRange.only(id));
    req.onsuccess = (e) => {
      const cur = e.target.result;
      if (!cur) return;
      const v = cur.value;
      const light = {
        id: v.id,
        title: v.title, // เก็บ title ไว้ช่วยค้นในอนาคต (ไม่ใช่เนื้อหา)
        updated: v.updated,
        created: 0,
        serviceId: v.serviceId,
        orgId: v.orgId,
        accountId: v.accountId,
        folder: v.folder || null, // โยงโฟลเดอร์
        labels: [], // ล้าง labels
        favorite: false,
        archived: !!v.archived,
        icon: null,
        hiddenByAccount: true, // ซ่อนจากมุมมองปกติ
      };
      cur.update(light);
      cur.continue();
    };
  });
}

// ---------- HEADERS ----------
export async function upsertHeaders(list) {
  return tx("headers", "readwrite", (s) => {
    list.forEach((x) => s.put(x));
  });
}
export async function updateHeader(id, patch) {
  return tx("headers", "readwrite", (s) => {
    const r = s.get(id);
    r.onsuccess = () => {
      const cur = r.result || { id };
      s.put({ ...cur, ...patch });
    };
  });
}
export async function getHeader(id) {
  return tx(
    "headers",
    "readonly",
    (s) =>
      new Promise((res, rej) => {
        const r = s.get(id);
        r.onsuccess = () => res(r.result || null);
        r.onerror = () => rej(r.error);
      })
  );
}

export async function getAllHeaders() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("headers", "readonly");
    const idx = tx.objectStore("headers").index("byUpdated");
    const out = [];
    const req = idx.openCursor(null, "prev");
    req.onsuccess = (e) => {
      const c = e.target.result;
      if (c) {
        out.push(c.value);
        c.continue();
      } else resolve(out);
    };
    req.onerror = () => reject(req.error);
  });
}
