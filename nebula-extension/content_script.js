// Inject page_hook.js into the *page world* soเราสามารถ wrap fetch/XHR ของหน้าได้
(function inject() {
  const s = document.createElement("script");
  s.src = chrome.runtime.getURL("page_hook.js");
  s.async = false;
  (document.head || document.documentElement).appendChild(s);
  s.remove();
})();

// Relay message จาก page → background
window.addEventListener("message", (ev) => {
  const data = ev.data;
  if (!data || data.__nebula !== "GEMINI_HTTP_EVENT") return;
  // ลดขนาด payload: ตัด responseBody ถ้าใหญ่เกิน
  const MAX = 1_000_000; // ~1MB safety (พอสำหรับ RPC หนึ่งหน้า)
  const payload = {
    ...data.payload,
    responseBody:
      typeof data.payload.responseBody === "string" &&
      data.payload.responseBody.length > MAX
        ? data.payload.responseBody.slice(0, MAX)
        : data.payload.responseBody,
  };
  chrome.runtime.sendMessage({ type: "GEMINI_HTTP_EVENT", payload });
});

// // Inject hook into page world + relay
// (function inject() {
//   const s = document.createElement("script");
//   s.src = chrome.runtime.getURL("page_hook.js");
//   s.async = false;
//   (document.head || document.documentElement).appendChild(s);
//   s.remove();
// })();

// window.addEventListener("message", (ev) => {
//   const data = ev.data;
//   if (!data || data.__nebula !== "GEMINI_HTTP_EVENT") return;
//   // relay to background
//   chrome.runtime.sendMessage({ type: "GEMINI_HTTP_EVENT", payload: data.payload });
// });
