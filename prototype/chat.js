const clock = () =>
  new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
function renderChat() {
  const b = bot();
  document.body.classList.toggle("noBot", !b);
  $("#who").hidden = !b;
  if (!b) {
    $("#messages").innerHTML =
      `<div class="empty stack"><span>还没有 Bot</span><div><button class="primary" data-act="new">${icon("plus")}新建 Bot</button></div></div>`;
    return;
  }
  $("#who").innerHTML =
    avatarHTML(b) + `<span class="cut">${esc(b.name)}</span>`;
  $("#prompt").placeholder = `给 ${b.name} 发消息`;
  const list = b.messages;
  $("#messages").innerHTML = list.length
    ? `<div class="stamp">${list[0].time.includes(":") ? "今天 " : ""}${esc(list[0].time)}</div>` +
      list
        .map((m, i) => {
          const tools = `<div class="tools">${m.text ? `<button class="ib" title="复制" data-act="copy">${icon("copy")}</button>` : ""}${m.out ? "" : `<button class="ib" title="赞" data-act="react">${icon("thumbs-up")}</button>`}</div>`;
          const hasTools = m.text || !m.out;
          return `<article data-index="${i}" class="${m.out ? "out" : ""}" title="${esc(m.time)}">
 ${m.text ? `<div class="bubbleRow"><div class="bubble">${esc(m.text)}</div>${hasTools ? tools : ""}</div>` : ""}
 ${m.images ? `<div class="gallery">${m.images.map((url, j) => `<button data-act="zoom" data-id="${j}"><img src="${esc(url)}" alt="图片 ${j + 1}"></button>`).join("")}</div>` : ""}
 ${(m.files || []).map((f) =>
   f.kind === "video"
     ? `<video class="msgMedia" controls playsinline src="${esc(f.url)}"></video>`
     : f.kind === "audio"
       ? `<audio class="msgMedia" controls src="${esc(f.url)}"></audio>`
       : f.kind === "pdf"
         ? `<button class="row file" data-act="zoom-file" data-url="${esc(f.url)}" data-kind="pdf" data-name="${esc(f.name)}">${icon("file-text")}<span class="grow">${esc(f.name)}</span>${icon("eye")}</button>`
         : `<a class="row file" href="${esc(f.url)}" download="${esc(f.name)}">${icon("file-text")}<span class="grow">${esc(f.name)}</span>${icon("download")}</a>`,
 ).join("")}
 ${m.question ? `<div class="question">${esc(m.question)}${m.answered ? "" : `<div class="line wrap">${m.choices.map((c) => `<button class="secondary choice" data-act="choice">${esc(c)}</button>`).join("")}</div>`}</div>` : ""}
 ${m.liked ? '<button data-act="react" class="tag">👍</button>' : ""}${m.text ? "" : hasTools ? tools : ""}</article>`;
        })
        .join("")
    : '<div class="empty">还没有消息，发条消息吧</div>';
  icons();
}
const message = (x) => bot().messages[x.closest("article").dataset.index];
on("react", (x) => {
  const m = message(x);
  m.liked = !m.liked;
  renderChat();
});
on("copy", async (x) => {
  const text = message(x).text;
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
    else throw 0;
    toast("已复制");
  } catch {
    const ta = Object.assign(document.createElement("textarea"), { value: text });
    ta.style.cssText = "position:fixed;opacity:0";
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    toast(ok ? "已复制" : "复制失败，请手动选择文字");
  }
});
let previewItems = [],
  position = 0;
const viewer = $("#viewer"),
  viewerImg = $("#viewer img"),
  viewerVideo = $("#viewer video"),
  viewerAudio = $("#viewer audio"),
  viewerPdf = $("#viewer iframe"),
  viewerStage = $("#viewer .viewerStage"),
  viewerTools = $("#viewer .viewerTools");
const view = { scale: 1, rotate: 0, x: 0, y: 0 };
function applyView() {
  viewerImg.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale}) rotate(${view.rotate}deg)`;
}
function resetView() {
  Object.assign(view, { scale: 1, rotate: 0, x: 0, y: 0 });
  applyView();
}
function setScale(value) {
  view.scale = Math.min(8, Math.max(1, value));
  if (view.scale === 1) view.x = view.y = 0;
  applyView();
}
function show(index) {
  position = index;
  const it = previewItems[index],
    kind = it.kind || "image";
  viewerVideo.pause();
  viewerAudio.pause();
  for (const el of [viewerImg, viewerVideo, viewerAudio, viewerPdf])
    el.hidden = el !== { image: viewerImg, video: viewerVideo, audio: viewerAudio, pdf: viewerPdf }[kind];
  viewerVideo.removeAttribute("src");
  viewerAudio.removeAttribute("src");
  viewerPdf.removeAttribute("src");
  viewerImg.removeAttribute("src");
  if (kind === "image") {
    viewerImg.src = it.url;
    resetView();
  } else if (kind === "video") viewerVideo.src = it.url;
  else if (kind === "audio") viewerAudio.src = it.url;
  else if (kind === "pdf") viewerPdf.src = it.url;
  viewer.querySelector("a").href = it.url;
  viewer.querySelector("a").download = it.name || "";
  viewerTools.hidden = kind !== "image";
  viewerStage.classList.toggle("media", kind !== "image");
  $("#counter").textContent =
    previewItems.length > 1 ? `${position + 1} / ${previewItems.length}` : "";
  viewer
    .querySelectorAll(":scope > button")
    .forEach((x) => (x.hidden = previewItems.length === 1));
}
function step(n) {
  show((position + n + previewItems.length) % previewItems.length);
}
function openPreview(items, index = 0) {
  previewItems = items;
  show(index);
  if (!viewer.open) viewer.showModal();
}
on("zoom", (x) =>
  openPreview(
    message(x).images.map((url) => ({ url, kind: "image" })),
    +x.dataset.id,
  ),
);
on("zoom-file", (x) =>
  openPreview([
    { url: x.dataset.url, kind: x.dataset.kind, name: x.dataset.name },
  ]),
);
on("prev", () => step(-1));
on("next", () => step(1));
on("zoom-in", () => setScale(view.scale * 1.4));
on("zoom-out", () => setScale(view.scale / 1.4));
on("rotate-left", () => {
  view.rotate = (view.rotate - 90 + 360) % 360;
  view.x = view.y = 0;
  applyView();
});
on("rotate-right", () => {
  view.rotate = (view.rotate + 90) % 360;
  view.x = view.y = 0;
  applyView();
});
on("viewer-reset", resetView);
const isImage = () => viewerStage.classList.contains("media") === false;
viewer.addEventListener(
  "wheel",
  (e) => {
    if (!isImage()) return;
    e.preventDefault();
    setScale(view.scale * Math.exp(-e.deltaY * 0.0015));
  },
  { passive: false },
);
viewerStage.ondblclick = () => {
  if (isImage()) setScale(view.scale > 1 ? 1 : 2.5);
};
const pointers = new Map();
let gesture = null;
const distance = ([a, b]) => Math.hypot(a.x - b.x, a.y - b.y);
const center = ([a, b]) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
function startGesture() {
  const pts = [...pointers.values()];
  gesture =
    pts.length >= 2
      ? {
          distance: distance(pts),
          center: center(pts),
          scale: view.scale,
          x: view.x,
          y: view.y,
        }
      : { x: pts[0].x, y: pts[0].y, tx: view.x, ty: view.y };
}
viewerStage.addEventListener("pointerdown", (e) => {
  if (e.button || !isImage()) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  viewerStage.setPointerCapture(e.pointerId);
  viewerStage.classList.add("dragging");
  startGesture();
});
viewerStage.addEventListener("pointermove", (e) => {
  const p = pointers.get(e.pointerId);
  if (!p) return;
  p.x = e.clientX;
  p.y = e.clientY;
  const pts = [...pointers.values()];
  if (pts.length >= 2) {
    setScale((gesture.scale * distance(pts)) / gesture.distance);
    if (view.scale > 1) {
      const c = center(pts);
      view.x = gesture.x + (c.x - gesture.center.x);
      view.y = gesture.y + (c.y - gesture.center.y);
    }
    applyView();
  } else {
    view.x = gesture.tx + (p.x - gesture.x);
    view.y = gesture.ty + (p.y - gesture.y);
    applyView();
  }
});
function endPointer(e) {
  if (!pointers.delete(e.pointerId)) return;
  if (pointers.size) startGesture();
  else {
    gesture = null;
    viewerStage.classList.remove("dragging");
  }
}
viewerStage.addEventListener("pointerup", endPointer);
viewerStage.addEventListener("pointercancel", endPointer);
viewer.addEventListener("close", () => {
  pointers.clear();
  gesture = null;
  viewerStage.classList.remove("dragging");
  viewerVideo.pause();
  viewerAudio.pause();
});
const promptBox = $("#prompt");
function fit() {
  promptBox.style.height = "auto";
  promptBox.style.height = promptBox.scrollHeight + "px";
  $("#send").disabled =
    !promptBox.value.trim() && !$("#attachmentTray")._files?.length;
}
promptBox.oninput = () => {
  fit();
  bot().draft = promptBox.value;
};
promptBox.onkeydown = (e) => {
  if (
    e.key === "Enter" &&
    !e.shiftKey &&
    !e.isComposing &&
    (document.body.dataset.send !== "ctrl" || e.ctrlKey || e.metaKey)
  ) {
    e.preventDefault();
    $("#send").click();
  }
};
function send(choice) {
  const b = bot(),
    text = choice || promptBox.value.trim();
  if (!text) return;
  if (!choice) {
    b.draft = promptBox.value = "";
    fit();
  }
  b.messages.push({ out: true, text, time: clock() });
  renderList();
  renderChat();
  $("#log").scrollTop = $("#log").scrollHeight;
  const reply = choice
    ? `好，按「${choice}」来。我会把交通和休息时间也算进去。`
    : "收到，我会按你刚才说的继续。";
  const m = { text: "", time: clock() };
  setTimeout(() => {
    b.messages.push(m);
    const t = setInterval(() => {
      m.text = reply.slice(0, m.text.length + 2);
      if (b === bot()) {
        const log = $("#log"),
          follow = log.scrollHeight - log.clientHeight - log.scrollTop < 60;
        renderChat();
        if (follow) log.scrollTop = log.scrollHeight;
      } else b.unread = true;
      if (m.text === reply) {
        clearInterval(t);
        renderList();
      }
    }, 55);
  }, 350);
}
on("choice", (x) => {
  message(x).answered = true;
  send(x.textContent);
});
function searchChat() {
  modal(
    "搜索对话",
    '<input type="search" id="query" placeholder="关键词或文件名"><div id="hits" class="group"></div>',
  );
  const q = $("#query");
  q.focus();
  q.oninput = () => {
    $("#hits").innerHTML =
      bot()
        .messages.map((m, i) => {
          const txt = [
            m.text,
            m.question,
            ...(m.files || []).map((f) => f.name),
          ]
            .filter(Boolean)
            .join(" ");
          return txt.toLowerCase().includes(q.value.trim().toLowerCase())
            ? `<button class="row" data-act="jump" data-id="${i}"><span class="grow cut">${esc(txt || "[图片]")}</span><small>${esc(m.time)}</small></button>`
            : "";
        })
        .join("") || '<div class="empty">没有匹配消息，换个关键词</div>';
    icons();
  };
  q.oninput();
}
on("search", searchChat);
on("jump", (x) => {
  closeModal();
  const a = $(`article[data-index="${x.dataset.id}"]`);
  a.scrollIntoView({ block: "center" });
  a.animate([{ background: "#afa1ff52" }, { background: "transparent" }], 1500);
});
function fileKind(f) {
  if (f.type.startsWith("image/")) return "image";
  if (f.type.startsWith("video/")) return "video";
  if (f.type.startsWith("audio/")) return "audio";
  if (f.type === "application/pdf" || /\.pdf$/i.test(f.name)) return "pdf";
  return null;
}
const fileURL = (f) => (f._url ??= URL.createObjectURL(f));
function attach(files) {
  const tray = $("#attachmentTray");
  tray._files = bot()?.draftFiles || [];
  tray._files.push(...files);
  if(bot()) bot().draftFiles=tray._files;
  tray.hidden = !tray._files.length;
  tray.innerHTML = tray._files
    .map((f, i) => {
      const kind = fileKind(f);
      const thumb =
        kind === "image"
          ? `<span class="attachmentThumb"><img src="${esc(fileURL(f))}" alt=""></span>`
          : kind === "video"
            ? `<span class="attachmentThumb"><video src="${esc(fileURL(f))}#t=0.1" muted playsinline preload="metadata"></video>${icon("play")}</span>`
            : kind === "audio"
              ? icon("music")
              : kind === "pdf"
                ? icon("file-text")
                : icon("file");
      const body = `${thumb}<span>${esc(f.name)}</span>`;
      return `<span class="attachmentChip">${
        kind
          ? `<button type="button" class="attachmentOpen" data-preview-attachment="${i}" title="${esc(f.name)}">${body}</button>`
          : `<span class="attachmentOpen" title="${esc(f.name)}">${body}</span>`
      }<button type="button" data-remove-attachment="${i}">${icon("x")}</button></span>`;
    })
    .join("");
  icons(); fit();
}
$("#attachmentTray").addEventListener("click", (e) => {
  const tray = $("#attachmentTray");
  const remove = e.target.closest("[data-remove-attachment]");
  if (remove) {
    tray._files.splice(+remove.dataset.removeAttachment, 1);
    attach([]);
    return;
  }
  const open = e.target.closest("[data-preview-attachment]");
  if (!open) return;
  const files = tray._files.filter(fileKind);
  const f = tray._files[+open.dataset.previewAttachment];
  openPreview(
    files.map((x) => ({ url: fileURL(x), kind: fileKind(x), name: x.name })),
    files.indexOf(f),
  );
});
on("send", () => {
  const tray = $("#attachmentTray"),
    files = tray._files || [];
  if (!files.length) return send();
  const m = { out: true, time: clock(), files: [] };
  if (promptBox.value.trim()) m.text = promptBox.value.trim();
  for (const f of files) {
    const url = fileURL(f),
      kind = fileKind(f);
    if (kind === "image") (m.images ??= []).push(url);
    else m.files.push({ name: f.name, url, kind });
  }
  bot().messages.push(m);
  tray.replaceChildren();
  bot().draftFiles = tray._files = [];
  tray.hidden = true;
  bot().draft = promptBox.value = "";
  fit();
  renderList();
  renderChat();
  $("#log").scrollTop = $("#log").scrollHeight;
});
on("attach", () => {
  const file = $("#attachments");
  file.accept = "";
  file.value = "";
  file.click();
});
$("#attachments").onchange = (e) => attach([...e.target.files]);
promptBox.onpaste = (e) => {
  if (e.clipboardData.files.length) {
    e.preventDefault();
    attach([...e.clipboardData.files]);
  }
};
const dropOverlay = $("#dropOverlay");
let dragDepth = 0;
const hasFiles = (e) => [...e.dataTransfer.types].includes("Files");
document.addEventListener("dragenter", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth++;
  dropOverlay.hidden = false;
});
document.addEventListener("dragover", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "copy";
});
document.addEventListener("dragleave", (e) => {
  if (!hasFiles(e)) return;
  const out =
    e.clientX <= 0 ||
    e.clientY <= 0 ||
    e.clientX >= innerWidth ||
    e.clientY >= innerHeight;
  dragDepth = out ? 0 : Math.max(0, dragDepth - 1);
  if (!dragDepth) dropOverlay.hidden = true;
});
document.addEventListener("drop", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  dropOverlay.hidden = true;
  attach([...e.dataTransfer.files]);
});
