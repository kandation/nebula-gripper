// Minimal client used by background for fallback/manual sync
const DOMAIN = "gemini.google.com";
const BASE = `https://${DOMAIN}`;
const RPC = { LIST: "MaZiqc" };

function extractConfigValue(key, html) {
  const m = html.match(new RegExp(`"${key}":"([^"]+)"`));
  return m?.[1];
}
function safeExtractToken(html) {
  return (
    extractConfigValue("SNlM0e", html) ||
    html.match(/[a-zA-Z0-9_-]{26,30}:[0-9]{13,}/)?.[0]
  );
}

export async function fetchProfile(profileIndex = 0) {
  const res = await fetch(
    `${BASE}${profileIndex ? `/u/${profileIndex}` : ""}/app`,
    { credentials: "include" }
  );
  if (!res.ok) throw new Error(`Profile HTTP ${res.status}`);
  const html = await res.text();
  const at = safeExtractToken(html);
  const id = extractConfigValue("S06Grb", html);
  const m = html.match(/:\s+([^:]+)\s+&#10;\(([^)]+)\)"/);
  const name = m?.[1]?.trim();
  const email = m?.[2];
  return { id, at, name, email };
}

async function rpc(profileIndex, at, rpcId, payload) {
  const url = `${BASE}${
    profileIndex ? `/u/${profileIndex}` : ""
  }/_/BardChatUi/data/batchexecute?rpcids=${rpcId}`;
  const body = new URLSearchParams({
    at,
    "f.req": `[[["${rpcId}","${JSON.stringify(payload).replaceAll(
      '"',
      '\\"'
    )}",null,"generic"]]]`,
  });
  const res = await fetch(url, {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
    },
    body,
  });
  const text = await res.text();
  const start = text.indexOf(rpcId) + rpcId.length + 2;
  const end = text.lastIndexOf(',null,null,null,"generic"');
  const slice = text.slice(start, end);
  return JSON.parse(JSON.parse(slice));
}

export async function listHeadersPage({
  profileIndex = 0,
  pageSize = 100,
  next = null,
}) {
  const { at, id: accountId } = await fetchProfile(profileIndex);
  if (!at) throw new Error("Missing token");
  const data = await rpc(profileIndex, at, RPC.LIST, [pageSize, next]);
  const rows = Array.isArray(data?.[2]) ? data[2] : [];
  const items = rows.map((row) => {
    const id = String(row[0]).split("_")[1];
    const title = row[1];
    const updated = Number(row?.[5]?.[0] || 0) * 1000;
    return { id, title, updated, accountId };
  });
  const nextToken = data?.[1] || undefined;
  return { items, next: nextToken, accountId };
}
