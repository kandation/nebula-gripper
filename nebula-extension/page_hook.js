/* Wrap fetch & XHR + Google Account detector (for org profiles) */
(function () {
  const ORIGIN = location.origin;
  const post = (payload) =>
    window.postMessage({ __nebula: "GEMINI_HTTP_EVENT", payload }, ORIGIN);

  function pageProfileIndex() {
    const m = location.pathname.match(/\/u\/(\d+)\b/);
    return m ? Number(m[1]) : 0;
  }
  const shouldWatch = (url) => {
    try {
      const u = new URL(url, location.href);
      return (
        u.origin === ORIGIN &&
        (u.pathname.startsWith("/_/BardChatUi/data/batchexecute") ||
          u.pathname.includes("StreamGenerate"))
      );
    } catch {
      return false;
    }
  };
  const getRpcIds = (url) => {
    try {
      return new URL(url, location.href).searchParams.get("rpcids") || "";
    } catch {
      return "";
    }
  };

  // fetch
  const _fetch = window.fetch;
  window.fetch = async function (input, init = {}) {
    const url = typeof input === "string" ? input : input.url;
    const method = (init?.method || "GET").toUpperCase();
    if (!(shouldWatch(url) && method === "POST"))
      return _fetch.apply(this, arguments);
    let reqBody = "";
    try {
      if (init.body instanceof URLSearchParams) reqBody = init.body.toString();
      else if (typeof init.body === "string") reqBody = init.body;
    } catch {}
    const res = await _fetch.apply(this, arguments);
    let text = "";
    try {
      text = await res.clone().text();
    } catch {}
    post({
      kind: "xhr-batchexecute",
      url,
      method,
      rpcids: getRpcIds(url),
      profileIndex: pageProfileIndex(),
      status: res.status,
      body: reqBody,
      responseBody: text,
    });
    return res;
  };

  // xhr
  const _open = XMLHttpRequest.prototype.open;
  const _send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) {
    this.__nebulaURL = u;
    this.__nebulaMethod = m;
    return _open.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function (body) {
    const url = this.__nebulaURL || "";
    const method = (this.__nebulaMethod || "GET").toUpperCase();
    if (!(shouldWatch(url) && method === "POST"))
      return _send.apply(this, arguments);
    this.addEventListener("loadend", () => {
      try {
        post({
          kind: "xhr-batchexecute",
          url,
          method,
          rpcids: getRpcIds(url),
          profileIndex: pageProfileIndex(),
          status: this.status,
          body: typeof body === "string" ? body : "",
          responseBody: this.responseText || "",
        });
      } catch {}
    });
    return _send.apply(this, arguments);
  };

  // ---- Google Account detector (fallback when o30O0e not available) ----
  const googleAccountObserver = new MutationObserver(() => {
    const anchor = document.querySelector('a[aria-label^="Google Account:"]');
    const label = anchor?.getAttribute("aria-label");
    if (!label) return;
    const m = /^Google Account:\s*(.*?)\s*\(([^)]+)\)/.exec(label);
    if (m) {
      const name = m[1].trim();
      const email = m[2].trim();
      window.postMessage(
        {
          __nebula: "GEMINI_HTTP_EVENT",
          payload: {
            kind: "google-account",
            name,
            email,
            profileIndex: pageProfileIndex(),
          },
        },
        ORIGIN
      );
      googleAccountObserver.disconnect();
    }
  });
  googleAccountObserver.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
  });
})();
