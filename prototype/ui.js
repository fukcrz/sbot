const $ = (s) => document.querySelector(s),
  uid = () => crypto.randomUUID();
const esc = (v) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const icon = (name) => `<i data-lucide="${esc(name)}"></i>`;
function icons() {
  document
    .querySelectorAll("button:not([type])")
    .forEach((x) => (x.type = "button"));
  lucide.createIcons();
}
const actions = new Map();
function on(name, fn) {
  actions.set(name, fn);
}
document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-act]");
  if (!el) return;
  actions.get(el.dataset.act)?.(el, e);
});
let timer;
function toast(msg) {
  const n = $("#toast");
  n.textContent = msg;
  n.showPopover();
  clearTimeout(timer);
  timer = setTimeout(() => n.hidePopover(), 2000);
}
const dialog = $("#dialog");
let save;
function modal(title, html, fn, label = "保存") {
  Object.assign($('#modalBody'),{oninput:null,onclick:null,onchange:null});
  save = fn;
  $("#modalTitle").textContent = title;
  $("#modalBody").innerHTML = html;
  $("#modalFooter").innerHTML = fn
    ? `<button class="secondary" data-act="dismiss">取消</button><button type="submit" class="primary">${esc(label)}</button>`
    : "";
  icons();
  if (!dialog.open) dialog.showModal();
  $("#modalBody").scrollTop = 0;
}
function closeModal() {
  dialog.close();
}
dialog.onclose = () => {
  if (!dialog.open) $("#modalBody").oninput = null;
};
$("#form").onsubmit = async (e) => {
  e.preventDefault();
  if (save && (await save(e.target)) !== false) {
    closeModal();
    refresh();
  }
};
function confirmDelete(title, text, fn) {
  modal(
    title,
    `<div>${esc(text)}此操作不可恢复。</div>`,
    () => {
      closeModal();
      fn();
    },
    "确认删除",
  );
  $("#modalFooter .primary").classList.add("destructive");
}
on("dismiss", (b) => b.closest("dialog").close());
for (const d of document.querySelectorAll("dialog"))
  d.addEventListener("click", (e) => {
    if (e.target === d) d.close();
  });
window.panels = {};
window.panelTitles = {};
let path = [];
function openPanel(key = "home") {
  path = [];
  document.body.classList.remove("mobile");
  go(key);
}
function go(key) {
  path.push(key);
  $("#panelBody").scrollTop = 0;
  drawPanel();
}
function back() {
  path.pop();
  drawPanel();
}
function drawPanel() {
  const key = path.at(-1);
  $("#panel").hidden = !key;
  if (!key) return;
  $("#panel [data-act=back]").hidden = path.length === 1;
  $("#panelBody").innerHTML = panels[key]();
  $("#panelTitle").textContent = panelTitles[key];
  icons();
}
function closePanel() {
  path = [];
  drawPanel();
}
on("back", back);
on("close-panel", closePanel);
on("details", () => (path[0] === "home" ? closePanel() : openPanel()));
on("go", (b) => go(b.dataset.id));
function row(id, symbol, title, value = "") {
  return `<button class="row" data-act="go" data-id="${id}">${icon(symbol)}<span class="grow">${esc(title)}</span><span class="muted">${esc(value)}</span>${icon("chevron-right")}</button>`;
}
function avatarHTML(b) {
  const image = /^(https?:|blob:|data:image\/)/i.test(b.avatar)
    ? `<img src="${esc(b.avatar)}" alt="" onerror="this.hidden=true">`
    : "";
  return `<span class="face ${esc(b.shape)}" style="--color:${esc(b.color)}">${image}</span>`;
}
function refresh() {
  syncInheritance();
  renderList();
  renderChat();
  drawPanel();
  icons();
}
function selectBot(id) {
  closeModal();
  closePanel();
  document.body.classList.remove("mobile");
  $("#filter").value = "";
  server = ownerOf(id) || server;
  collapsed.delete(server.id);
  server.active = id;
  if (bot()) bot().unread = false;
  $("#prompt").value = bot()?.draft || "";
  fit();
  refresh();
  $("#log").scrollTop = $("#log").scrollHeight;
}
on("toggle", () =>
  document.body.classList.toggle(innerWidth <= 720 ? "mobile" : "compact"),
);
on("new", () => newBotDialog());
document.addEventListener("keydown", (e) => {
  if (dialog.open || $("#settingsModal").open || $(".customSelect.open"))
    return;
  if (e.altKey && ["ArrowUp", "ArrowDown"].includes(e.key)) {
    e.preventDefault();
    const list = allBots();
    if (list.length)
      selectBot(
        list[
          (list.indexOf(bot()) +
            list.length +
            (e.key === "ArrowDown" ? 1 : -1)) %
            list.length
        ].id,
      );
    return;
  }
  if ($("#viewer").open) {
    if (e.key === "ArrowLeft") step(-1);
    if (e.key === "ArrowRight") step(1);
    return;
  }
  if (e.key === "Escape") {
    if (document.body.classList.contains("mobile"))
      document.body.classList.remove("mobile");
    else back();
  }
  if (e.ctrlKey || e.metaKey) {
    const key = e.key.toLowerCase();
    if (["k", "b", ",", "i", "n"].includes(key)) {
      e.preventDefault();
      if (key === "k" && bot()) searchChat();
      if (key === "b") actions.get("toggle")();
      if (key === ",") showSettings();
      if (key === "i") $("#prompt").focus();
      if (key === "n") newBotDialog();
    }
  }
});
