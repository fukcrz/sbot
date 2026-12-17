(() => {
  const tabs = [
    ["general", "sliders-horizontal", "常规"],
    ["appearance", "palette", "外观"],
    ["chat", "messages-square", "聊天"],
    ["notice", "bell", "通知"],
    ["servers", "server", "服务器"],
    ["storage", "hard-drive", "文件与存储"],
    ["keys", "keyboard", "快捷键"],
    ["about", "info", "关于"],
  ];
  const p = {
    language: "zh",
    startup: "",
    launch: false,
    minimize: true,
    accent: "#a88af8",
    zoom: "100",
    size: "15px",
    send: "enter",
    timestamps: true,
    images: "标准",
    wrap: true,
    desktop: true,
    path: "下载",
    ask: true,
    cache: "248 MB",
    updates: true,
  };
  let tab = "general";
  const content = $("#settingsContent");
  const row = (label, control) =>
    `<div class="settingRow"><span class="grow">${label}</span>${control}</div>`;
  const choice = (label, key, options) =>
    row(label, customSelect(label, key, options, p[key]));
  const toggle = (label, key) =>
    `<label class="settingRow"><span class="grow">${label}</span><input class="switch" type="checkbox" name="${key}" ${p[key] ? "checked" : ""}></label>`;
  const group = (html) => `<div class="settingGroup">${html}</div>`;
  const miniScene = (kind) =>
    `<div class="miniScene ${kind}"><span class="mSide"></span><span class="mChat"><i></i><i></i><i></i></span><span class="mPanel"></span></div>`;
  const pages = {
    general: () =>
      group(
        choice("界面语言", "language", [
          ["zh", "简体中文"],
          ["system", "跟随系统"],
        ]) +
          choice("启动时打开", "startup", [
            ["", "上次使用的 Bot"],
            ...allBots().map((b) => [b.id, b.name]),
          ]),
      ) +
      "<h4>窗口与启动</h4>" +
      group(
        toggle("开机时启动 sbot", "launch") +
          toggle("关闭窗口时最小化到托盘", "minimize") +
          toggle("窗口置顶", "top"),
      ),
    appearance: () =>
      `<h4>主题</h4><div class="themes">${[
        ["dark", "深色"],
        ["light", "浅色"],
        ["auto", "跟随系统"],
      ]
        .map(
          ([v, label]) =>
            `<button data-theme="${v}" aria-pressed="${theme === v}"><div class="mini">${v === "auto" ? miniScene("light") + miniScene("dark") : miniScene(v)}</div><span>${label}${theme === v ? icon("circle-check") : ""}</span></button>`,
        )
        .join("")}</div>` +
      group(
        row(
          "强调色",
          `<div class="swatchRow">${["#a88af8", "#66a9ff", "#45b99a", "#e9a15d", "#ee7d9a"].map((c) => `<button class="swatch ${p.accent === c ? "selected" : ""}" aria-label="${c}" style="--color:${c}" data-accent="${c}">${p.accent === c ? icon("check") : ""}</button>`).join("")}</div>`,
        ) +
          choice(
            "界面缩放",
            "zoom",
            ["90", "100", "110", "125"].map((v) => [v, v + "%"]),
          ) +
          choice(
            "聊天字号",
            "size",
            ["14px", "15px", "16px", "18px"].map((v) => [v, v]),
          ),
      ) +
      `<div class="preview">${avatarHTML(lan)}<div class="bubble">周末想怎么安排？</div></div>`,
    chat: () =>
      group(
        choice("发送快捷键", "send", [
          ["enter", "Enter"],
          ["ctrl", "Ctrl / ⌘ + Enter"],
        ]) +
          choice(
            "图片尺寸",
            "images",
            ["紧凑", "标准", "大图"].map((v) => [v, v]),
          ) +
          toggle("显示消息时间", "timestamps") +
          toggle("紧凑消息间距", "compact") +
          toggle("代码自动换行", "wrap"),
      ),
    notice: () =>
      group(
        toggle("桌面通知", "desktop") +
          toggle("消息提示音", "sound") +
          toggle("显示消息预览", "preview") +
          toggle("免打扰", "quiet"),
      ),
    servers: () =>
      group(
        servers
          .map(
            (s, i) =>
              `<div class="settingRow serverRow">${icon(serverIcon(s))}<span class="grow">${esc(s.name)}<small>${esc(s.url)}</small></span><small>${s.online === false ? "离线" : "已连接"}</small>${[
                ["up", "arrow-up", "上移", !i],
                ["down", "arrow-down", "下移", i === servers.length - 1],
                ["connect", "refresh-cw", "重新连接"],
                ["edit-server", "pencil", "编辑"],
              ]
                .map(
                  ([act, symbol, title, disabled]) =>
                    `<button class="ib" data-act="${act}" title="${title}" data-id="${s.id}" ${disabled ? "disabled" : ""}>${icon(symbol)}</button>`,
                )
                .join("")}</div>`,
          )
          .join(""),
      ) +
      '<button class="secondary" data-act="edit-server">' +
      icon("plus") +
      "添加服务器</button>",
    storage: () =>
      group(
        row(
          "下载位置",
          `<button class="secondary cut" data-act="download-path">${esc(p.path)}</button>`,
        ) +
          toggle("下载前询问保存位置", "ask") +
          row(
            "临时缓存 · " + p.cache,
            '<button class="secondary" data-act="clear-cache">清除缓存</button>',
          ),
      ),
    keys: () =>
      group(
        [
          ["搜索对话", "Ctrl K"],
          ["新建 Bot", "Ctrl N"],
          ["折叠侧栏", "Ctrl B"],
          ["打开设置", "Ctrl ,"],
          ["聚焦输入框", "Ctrl I"],
          ["发送消息", p.send === "ctrl" ? "Ctrl Enter" : "Enter"],
          ["换行", "Shift Enter"],
          ["切换 Bot", "Alt ↑ / ↓"],
        ]
          .map(([label, key]) => row(label, `<kbd>${key}</kbd>`))
          .join(""),
      ),
    about: () =>
      `<div class="aboutBrand"><span class="brandMark">s</span><strong>sbot</strong></div>` +
      group(
        row("版本", "0.1.0") +
          row("运行环境", esc(navigator.platform)) +
          toggle("启动时检查更新", "updates"),
      ) +
      `<button class="secondary" data-act="check-updates">检查更新</button>`,
  };
  window.renderSettings = () => {
    const label = tabs.find((t) => t[0] === tab)[2];
    $(".settingsNav").innerHTML = tabs
      .map(
        ([key, symbol, text]) =>
          `<button title="${text}" class="${key === tab ? "active" : ""}" data-section="${key}">${icon(symbol)}${text}</button>`,
      )
      .join("");
    content.innerHTML = `<h2>${label}</h2>` + pages[tab]();
    icons();
  };
  window.showSettings = () => {
    document.body.classList.remove("mobile");
    renderSettings();
    $("#settingsModal").showModal();
  };
  $("#settingsModal").onclick = (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const { section, theme: t, accent } = b.dataset;
    if (section) {
      tab = section;
      content.scrollTop = 0;
    } else if (t) {
      theme = t;
      paint();
    } else if (accent) {
      p.accent = accent;
      document.documentElement.style.setProperty("--accent", accent);
    } else return;
    renderSettings();
  };
  content.onchange = ({ target: t }) => {
    p[t.name] = t.type === "checkbox" ? t.checked : t.value;
    document.documentElement.style.setProperty("--text", p.size);
    document.documentElement.style.setProperty("--scale", p.zoom / 100);
    document.body.dataset.send = p.send;
    document.body.dataset.images = p.images;
    document.body.classList.toggle("noStamp", !p.timestamps);
    document.body.classList.toggle("dense", p.compact);
    document.body.classList.toggle("noWrap", !p.wrap);
  };
  for (const act of ["up", "down", "connect"])
    on(act, (b) => {
      const i = servers.findIndex((s) => s.id === b.dataset.id);
      if (act === "connect") {
        servers[i].online = true;
        toast("已连接");
      } else
        servers.splice(i + (act === "up" ? -1 : 1), 0, servers.splice(i, 1)[0]);
      renderList();
      renderSettings();
    });
  on("clear-cache", () =>
    confirmDelete("清除缓存？", "将删除临时图片和文件缓存。", () => {
      p.cache = "0 MB";
      renderSettings();
    }),
  );
  on("download-path", () =>
    modal("下载位置", input("文件夹", "path", p.path, "text", true), (f) => {
      p.path = f.elements.path.value;
      renderSettings();
    }),
  );
  on("check-updates", () => toast("已是最新版本"));
})();
