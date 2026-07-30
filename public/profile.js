const sessionKey = "iriguchi-cho-session";
const qaMode = new URLSearchParams(location.search).get("qa") === "1";
const root = document.querySelector("[data-public-root]");
const sessionId = (() => {
  const saved = localStorage.getItem(sessionKey);
  if (saved) return saved;
  const generated = crypto.randomUUID();
  localStorage.setItem(sessionKey, generated);
  return generated;
})();

const headers = () => ({
  "content-type": "application/json",
  "x-iriguchi-cho-qa": qaMode ? "1" : "0",
  "x-iriguchi-cho-session": sessionId,
});

const track = (name) => {
  fetch("/api/events", {
    body: JSON.stringify({ name, profileId: root?.dataset.profileId ?? "" }),
    headers: headers(),
    keepalive: true,
    method: "POST",
  }).catch(() => {});
};

document.addEventListener("click", async (event) => {
  if (event.target.closest("[data-outbound]")) track("outbound_opened");
  const action = event.target.closest("[data-action]")?.dataset.action;
  if (action === "open-report") {
    document.querySelector("[data-report-state]").textContent = "";
    document.querySelector("[data-report-dialog]").showModal();
  }
  if (action === "close-report") document.querySelector("[data-report-dialog]").close();
  if (action === "send-report") {
    const state = document.querySelector("[data-report-state]");
    state.textContent = "送信しています…";
    try {
      const response = await fetch(`/api/profiles/${root.dataset.slug}/report`, {
        body: JSON.stringify({
          reason: document.querySelector("[data-report-reason]").value,
        }),
        headers: headers(),
        method: "POST",
      });
      if (!response.ok) throw new Error("failed");
      const payload = await response.json();
      state.textContent = payload.hidden
        ? "報告を受け付け、ページを非表示にしました。"
        : "報告を受け付けました。";
      setTimeout(() => document.querySelector("[data-report-dialog]").close(), 1600);
    } catch {
      state.textContent = "報告を送信できませんでした。時間をおいてお試しください。";
    }
  }
});

track("profile_opened");
