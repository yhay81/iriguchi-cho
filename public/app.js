const sessionKey = "iriguchi-cho-session";
const seenKey = "iriguchi-cho-last-seen";
const qaMode = new URLSearchParams(location.search).get("qa") === "1";
const maximumLinks = 12;
const kinds = [
  ["work", "作品・仕事"],
  ["shop", "通販・支援"],
  ["social", "SNS"],
  ["video", "配信・動画"],
  ["contact", "相談・連絡"],
  ["other", "その他"],
];

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const element = (tag, className, content) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
};

const sessionId = (() => {
  const saved = localStorage.getItem(sessionKey);
  if (saved) return saved;
  const generated = crypto.randomUUID();
  localStorage.setItem(sessionKey, generated);
  return generated;
})();

const requestHeaders = (capability = "") => {
  const headers = {
    "content-type": "application/json",
    "x-iriguchi-cho-qa": qaMode ? "1" : "0",
    "x-iriguchi-cho-session": sessionId,
  };
  if (capability) headers["x-iriguchi-cho-capability"] = capability;
  return headers;
};

const track = (name, profileId = "") => {
  fetch("/api/events", {
    body: JSON.stringify({ name, profileId }),
    headers: requestHeaders(),
    keepalive: true,
    method: "POST",
  }).catch(() => {});
};

const createKindSelect = (selected = "work") => {
  const select = document.createElement("select");
  select.className = "link-kind";
  select.setAttribute("aria-label", "入口の種類");
  for (const [value, label] of kinds) {
    const option = element("option", "", label);
    option.value = value;
    option.selected = value === selected;
    select.append(option);
  }
  return select;
};

const addLinkRow = (link = { kind: "work", label: "", url: "" }) => {
  const container = $("[data-link-rows]");
  if (!container || container.children.length >= maximumLinks) return;
  const row = element("div", "link-row");
  const handle = element("span", "drag-handle", "⠿");
  handle.setAttribute("aria-hidden", "true");
  const kind = createKindSelect(link.kind);
  const label = document.createElement("input");
  label.className = "link-label";
  label.maxLength = 40;
  label.placeholder = "例：作品を見る";
  label.setAttribute("aria-label", "入口の名前");
  label.value = link.label;
  const url = document.createElement("input");
  url.className = "link-url";
  url.inputMode = "url";
  url.maxLength = 500;
  url.placeholder = "https://";
  url.setAttribute("aria-label", "HTTPS URL");
  url.type = "url";
  url.value = link.url;
  const up = element("button", "row-move", "↑");
  up.type = "button";
  up.dataset.move = "up";
  up.setAttribute("aria-label", "上へ移動");
  const down = element("button", "row-move", "↓");
  down.type = "button";
  down.dataset.move = "down";
  down.setAttribute("aria-label", "下へ移動");
  const remove = element("button", "row-remove", "×");
  remove.type = "button";
  remove.dataset.removeLink = "1";
  remove.setAttribute("aria-label", "入口を削除");
  row.append(handle, kind, label, url, up, down, remove);
  container.append(row);
  updatePreview();
};

const linkValues = () =>
  $$(".link-row").map((row) => ({
    kind: $(".link-kind", row).value,
    label: $(".link-label", row).value.trim(),
    url: $(".link-url", row).value.trim(),
  }));

const profileValue = () => {
  const form = $("[data-profile-form]");
  return {
    bio: form.elements.namedItem("bio").value.trim(),
    displayName: form.elements.namedItem("displayName").value.trim(),
    links: linkValues().filter((link) => link.label || link.url),
    theme: form.elements.namedItem("theme").value,
  };
};

const updatePreview = () => {
  const form = $("[data-profile-form]");
  const preview = $("[data-preview]");
  if (!form || !preview) return;
  const value = profileValue();
  const name = value.displayName || "あなたの名前";
  $("[data-preview-name]").textContent = name;
  $("[data-preview-bio]").textContent = value.bio || "活動の紹介がここに入ります。";
  $("[data-preview-avatar]").textContent = Array.from(name)[0] ?? "入";
  preview.className = `profile-preview theme-${value.theme}`;
  const links = $("[data-preview-links]");
  const values = value.links.length
    ? value.links.slice(0, 5)
    : [
        { kind: "work", label: "WORK" },
        { kind: "shop", label: "SHOP" },
        { kind: "social", label: "SOCIAL" },
      ];
  links.replaceChildren(
    ...values.map((link) => element("span", `kind-${link.kind}`, link.label || "入口")),
  );
};

const validClientProfile = (profile) => {
  if (!profile.displayName || profile.displayName.length > 80) {
    return "表示名を80文字以内で入力してください。";
  }
  if (profile.bio.length > 240) return "自己紹介は240文字以内にしてください。";
  if (
    /(?:https?:\/\/|www\.|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b0\d{1,4}-?\d{2,4}-?\d{3,4}\b)/iu.test(
      profile.bio,
    )
  ) {
    return "URLや連絡先は自己紹介ではなく、入口として追加してください。";
  }
  if (profile.links.length < 1) return "入口を1件以上追加してください。";
  if (profile.links.length > maximumLinks) return "入口は12件までです。";
  for (const link of profile.links) {
    if (!link.label || link.label.length > 40) return "各入口に40文字以内の名前を付けてください。";
    if (!link.url.startsWith("https://")) return "入口のURLは https:// から入力してください。";
    try {
      const url = new URL(link.url);
      if (url.protocol !== "https:" || url.username || url.password) {
        return "安全なHTTPS URLを入力してください。";
      }
    } catch {
      return "正しいHTTPS URLを入力してください。";
    }
  }
  return "";
};

const setForm = (profile) => {
  const form = $("[data-profile-form]");
  form.elements.namedItem("displayName").value = profile.displayName;
  form.elements.namedItem("bio").value = profile.bio;
  form.elements.namedItem("theme").value = profile.theme;
  $("[data-link-rows]").replaceChildren();
  for (const link of profile.links) addLinkRow(link);
  updatePreview();
};

const capabilityFromHash = () => {
  const value = location.hash.slice(1);
  return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : "";
};

const initializeEditor = async () => {
  const root = $("[data-editor-root]");
  if (!root) return;
  const slug = root.dataset.slug;
  const capability = capabilityFromHash();
  const status = $("[data-editor-status]");
  if (!capability) {
    status.textContent = "編集鍵がありません。作成時に表示された編集URLを開いてください。";
    status.classList.add("error");
    return;
  }
  try {
    const response = await fetch(`/api/profiles/${slug}`, {
      headers: requestHeaders(capability),
    });
    if (!response.ok) throw new Error("not_found");
    const payload = await response.json();
    if (payload.status === "hidden") {
      status.textContent =
        "このページは報告により非表示です。内容を見直して保存すると再公開できます。";
      status.classList.add("warning");
    } else {
      status.textContent = "";
      status.hidden = true;
    }
    setForm(payload.profile);
    $("[data-public-shortcut]").href = payload.publicUrl;
    $("[data-editor-content]").hidden = false;
  } catch {
    status.textContent = "編集鍵が一致しないか、ページは削除されています。";
    status.classList.add("error");
  }
};

const submitProfile = async (event) => {
  event.preventDefault();
  const profile = profileValue();
  const error = validClientProfile(profile);
  const state = $("[data-form-state]");
  if (error) {
    state.textContent = error;
    return;
  }
  const editor = $("[data-editor-root]");
  const slug = editor?.dataset.slug ?? "";
  const capability = capabilityFromHash();
  state.textContent = "保存しています…";
  try {
    const response = await fetch(slug ? `/api/profiles/${slug}` : "/api/profiles", {
      body: JSON.stringify(profile),
      headers: requestHeaders(capability),
      method: slug ? "PUT" : "POST",
    });
    const payload = response.status === 204 ? {} : await response.json();
    if (!response.ok) {
      if (response.status === 429) throw new Error("このブラウザーからは1日3ページまで作れます。");
      throw new Error("内容を保存できませんでした。URLと入力内容を確認してください。");
    }
    if (slug) {
      state.textContent = "変更を公開しました。";
      return;
    }
    state.textContent = "";
    $("[data-public-url]").value = payload.publicUrl;
    $("[data-edit-url]").value = payload.editUrl;
    $("[data-open-profile]").href = payload.publicUrl;
    $("[data-open-editor]").href = payload.editUrl;
    $("[data-result-dialog]").showModal();
  } catch (requestError) {
    state.textContent = requestError.message;
  }
};

const copyUrl = async (kind) => {
  const input = kind === "edit" ? $("[data-edit-url]") : $("[data-public-url]");
  try {
    await navigator.clipboard.writeText(input.value);
  } catch {
    input.select();
    document.execCommand("copy");
  }
  const button = $(`[data-copy="${kind}"]`);
  button.textContent = "コピー済み";
  setTimeout(() => {
    button.textContent = "コピー";
  }, 1400);
};

const deleteCurrentProfile = async () => {
  const root = $("[data-editor-root]");
  if (!root || !confirm("公開ページを削除します。元に戻せません。")) return;
  const response = await fetch(`/api/profiles/${root.dataset.slug}`, {
    headers: requestHeaders(capabilityFromHash()),
    method: "DELETE",
  });
  if (response.status === 204) {
    location.replace("/?deleted=1");
  } else {
    $("[data-form-state]").textContent = "削除できませんでした。編集URLを確かめてください。";
  }
};

document.addEventListener("click", async (event) => {
  const action = event.target.closest("[data-action]")?.dataset.action;
  if (action === "add-link") addLinkRow();
  if (action === "delete-profile") await deleteCurrentProfile();
  const remove = event.target.closest("[data-remove-link]");
  if (remove) {
    if ($$(".link-row").length > 1) remove.closest(".link-row").remove();
    updatePreview();
  }
  const move = event.target.closest("[data-move]");
  if (move) {
    const row = move.closest(".link-row");
    if (move.dataset.move === "up" && row.previousElementSibling) {
      row.parentNode.insertBefore(row, row.previousElementSibling);
    }
    if (move.dataset.move === "down" && row.nextElementSibling) {
      row.parentNode.insertBefore(row.nextElementSibling, row);
    }
    updatePreview();
  }
  const copy = event.target.closest("[data-copy]")?.dataset.copy;
  if (copy) await copyUrl(copy);
});

document.addEventListener("input", updatePreview);
document.addEventListener("change", updatePreview);
$("[data-profile-form]")?.addEventListener("submit", submitProfile);

if (!$("[data-editor-root]")) {
  addLinkRow({ kind: "work", label: "作品を見る", url: "" });
  addLinkRow({ kind: "shop", label: "通販・支援", url: "" });
  addLinkRow({ kind: "social", label: "SNS", url: "" });
  track("visited");
  const previous = Number(localStorage.getItem(seenKey) ?? 0);
  const now = Date.now();
  if (previous && now - previous >= 86400000) track("returned");
  localStorage.setItem(seenKey, String(now));
} else {
  initializeEditor();
}

navigator.serviceWorker?.register("/sw.js").catch(() => {});
