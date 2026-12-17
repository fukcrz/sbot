function makeBot(name) {
  return {
    id: uid(),
    name,
    color: "#50b9a8",
    shape: "circle",
    avatar: "",
    messages: [],
    memory: [],
    routines: [],
    history: [],
    heartbeat: { enabled: false, minutes: 30 },
    modelRef: "",
    defs: {
      soul: "",
      rules: "",
      models: [],
      skills: [],
      mcp: [],
      tiers: [],
    },
    parentId: "",
    links: [],
    overrides: [],
  };
}
function sample(name, color, shape, role, messages) {
  const b = makeBot(name);
  Object.assign(b, { color, shape, role, messages });
  const d = b.defs;
  d.soul = `你是${name}，我的${role}。用简短、自然的中文交流。`;
  d.rules = "优先回答问题，重要结论附上来源。\n项目文件保留在原目录。";
  d.models = [
    {
      id: uid(),
      name: "Claude Sonnet 4.5",
      provider: "Anthropic",
      model: "claude-sonnet-4-5",
      thinking: "low",
      url: "https://api.anthropic.com",
      key: "",
    },
    {
      id: uid(),
      name: "GPT-5",
      provider: "OpenAI",
      model: "gpt-5",
      thinking: "high",
      url: "https://api.openai.com/v1",
      key: "",
    },
  ];
  d.tiers = [
    { id: uid(), name: "日常对话", routes: [d.models[0].id], thinking: "low" },
    {
      id: uid(),
      name: "深入分析",
      routes: [d.models[1].id, d.models[0].id],
      thinking: "high",
    },
  ];
  b.modelRef = "tier:" + d.tiers[0].id;
  d.skills = [
    {
      id: uid(),
      name: "资料核对",
      description: "核对资料来源，整理原文与链接",
      files: {
        "SKILL.md":
          "# 资料核对\n\n对比各来源的发布时间和原文。\n使用 references/report.md 整理结果。",
        "references/report.md": "## 结论\n\n## 原始链接",
        "scripts/links.js":
          "export const links = rows => rows.map(row => row.url);",
      },
    },
    {
      id: uid(),
      name: "中文润色",
      description: "保留原意并调整语气",
      files: { "SKILL.md": "核对事实与专有名词，精简重复表达。" },
    },
  ];
  d.mcp = [
    {
      id: uid(),
      name: "浏览器",
      command: "npx",
      args: ["-y", "@playwright/mcp@latest"],
      env: {},
      enabled: true,
    },
    {
      id: uid(),
      name: "GitHub",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-github"],
      env: { GITHUB_PERSONAL_ACCESS_TOKEN: "" },
      enabled: false,
    },
  ];
  b.memory = ["USER.md", "MEMORY.md", "项目/sbot.md", "旅行/周末.md"].map(
    (name, i) => ({
      id: uid(),
      name,
      content: [
        "平时使用中文，喜欢直接的建议。",
        "先讨论整体结构，再确认细节。",
        "sbot 是一个长期运行的个人助手。\n目录：D:/projects/sbot",
        "周末喜欢轻松徒步，尽量当天往返。",
      ][i],
    }),
  );
  return b;
}
const lan = sample("岚", "#50b9a8", "circle", "个人助理", [
  {
    time: "10:25",
    text: "如果想轻松一点，推荐去莫干山北线。上午气温 18°C，下午可能有阵雨，带件轻薄外套就够。",
  },
  { time: "10:27", out: true, text: "给我看看这三条路线的风景吧。" },
  { time: "10:28", text: "如果想避开人流，我会选清晨出发，走山脊那条线。" },
  {
    time: "10:28",
    text: "找了三张参考图，分别是山间日出、湖畔和峡谷公路。",
    images: ["scene0.jpg", "scene1.jpg", "scene2.jpg"],
    question: "周末想怎么安排？",
    choices: ["轻松散步，半天往返", "沿湖骑行，一整天", "山景为主，住一晚"],
  },
]);
seedAutomation(lan);
const mori = sample("墨里", "#ffa939", "circle", "研究搭档", [
  {
    time: "09:42",
    text: "上次那组关于本地优先 AI 的资料，我又补了两篇官方技术文档。",
  },
  {
    time: "09:43",
    text: "都附了原始来源。",
    files: [
      {
        name: "Pi Durable 技术资料整理.txt",
        url:
          "data:text/plain;charset=utf-8," +
          encodeURIComponent(
            "Pi Durable\nhttps://github.com/earendil-works/pi/tree/main/packages/durable\nPi SDK\nhttps://docs.pi.dev/latest/sdk",
          ),
      },
    ],
  },
]);
mori.unread = true;
const local = {
  id: uid(),
  name: "本机服务",
  url: "127.0.0.1",
  active: lan.id,
  bots: [
    lan,
    mori,
    sample("予", "#875cf6", "square", "写作编辑", [
      { time: "昨天", text: "标题我改了三个版本。" },
    ]),
  ],
};
const home = sample("Northstar", "#397cea", "diamond", "产品顾问", [
    { time: "昨天", text: "让 Bot 自主完成工作，用户只需要看反馈。" },
  ]),
  full = sample("小满", "#f07198", "triangle", "阅读助手", [
    { time: "昨天", text: "书单按主题分好了。" },
  ]);
const servers = [
  local,
  {
    id: uid(),
    name: "家用服务器",
    url: "192.168.1.18",
    active: home.id,
    bots: [home, full],
  },
  {
    id: uid(),
    name: "工作服务器",
    online: false,
    url: "bot.example.com",
    active: "",
    bots: [],
  },
];
let server = local,
  theme = "dark",
  collapsed = new Set();
function bots() {
  return server.bots;
}
function bot() {
  return bots().find((b) => b.id === server.active);
}
function allBots() {
  return servers.flatMap((s) => s.bots);
}
function ownerOf(id) {
  return servers.find((s) => s.bots.some((b) => b.id === id));
}
window.allBots = allBots;
window.modelLabel = (m) =>
  `${m.name || m.model || "未命名模型"}（${m.provider || "未指定供应商"}）`;
Object.assign(panelTitles, {
  home: "Bot 资料",
  settings: "设置",
  usage: "用量统计",
  appearance: "外观",
  connections: "后端连接",
  general: "常规",
});
panels.home = () => {
  const b = bot(),
    d = b.defs;
  const selectedModel = b.modelRef?.startsWith("model:")
    ? d.models.find((m) => m.id === b.modelRef.slice(6))
    : null;
  const selectedTier = b.modelRef?.startsWith("tier:")
    ? d.tiers.find((t) => t.id === b.modelRef.slice(5))
    : null;
  const modelLabel = selectedModel
    ? window.modelLabel(selectedModel)
    : selectedTier?.name;
  return `<div class="profile">${avatarHTML(b)}<strong>${esc(b.name)}</strong><small>${esc(b.role || server.name)}</small><button class="secondary" data-act="edit-profile">编辑资料</button></div><div class="group"><button class="row" data-act="choose-bot-model">${icon("cpu")}<span class="grow">使用模型</span><span class="muted">${esc(modelLabel || "未设置")}</span>${icon("chevron-right")}</button>${row("soul", "contact", "身份", "SOUL.md")}${row("rules", "scroll-text", "工作规则", "AGENTS.md")}${row("memory", "brain", "记忆", b.memory.length)}${row("skills", "puzzle", "Skill", d.skills.length)}${row("mcp", "plug", "MCP", d.mcp.length)}</div><div class="group">${row("models", "cpu", "模型列表", d.models.length)}${row("tiers", "layers", "模型挡位", d.tiers.length)}${row("usage", "chart-no-axes-combined", "用量统计", "Token")}</div><div class="group">${row("routines", "calendar-clock", "Routine", b.routines.length)}${row("heartbeat", "activity", "心跳", b.heartbeat.enabled ? "已开启" : "已关闭")}</div><div class="group">${row("inherit", "git-branch", "继承关系", allBots().find((x) => x.id === b.parentId)?.name || "独立")}${row("transfer", "arrow-left-right", "导入与导出")}</div><button class="quiet danger" data-act="delete-bot">删除 Bot</button>`;
};
function input(label, name, value = "", type = "text", required = false) {
  return `<label class="field"><span>${label}</span><input name="${name}" type="${type}" value="${esc(value)}" ${required ? "required" : ""}></label>`;
}
function select(label, name, values, current) {
  return `<div class="field"><span>${label}</span>${customSelect(label, name, values, current)}</div>`;
}
function profileFields(b) {
  const colors = [
    "#50b9a8",
    "#ffa939",
    "#875cf6",
    "#397cea",
    "#f07198",
    "#e96635",
  ];
  const shapes = [
    ["circle", "圆形"],
    ["square", "圆角方形"],
    ["diamond", "菱形"],
    ["triangle", "三角形"],
  ];
  return `<div class="transferAvatarEditor"><button type="button" id="profilePreview" data-profile-preview title="更换头像样式" aria-label="更换头像样式" aria-expanded="false">${avatarHTML(b)}${icon("chevron-down")}</button><strong>Bot 外观</strong><div class="transferSwatches">${colors.map((c) => `<button type="button" aria-label="${c}" style="--color:${c}" class="swatch ${c === b.color ? "selected" : ""}" data-profile-color="${c}"></button>`).join("")}</div><div class="avatarStylePop" hidden>${shapes.map(([id, label]) => `<button type="button" class="avatarStyleOption ${id === b.shape ? "selected" : ""}" data-profile-shape="${id}" title="${label}" aria-label="${label}">${avatarHTML({ ...b, shape: id })}</button>`).join("")}</div><input type="hidden" name="shape" value="${esc(b.shape)}"><input type="hidden" name="color" value="${esc(b.color)}"></div><div class="profileFields">${input("名称", "name", b.name || "", "text", true)}${input("标签", "role", b.role || "")}</div>`;
}
function bindProfileFields(draft, target) {
  const root = $("#modalBody");
  const preview = () => {
    draft.shape = root.querySelector('[name="shape"]').value;
    draft.color = root.querySelector('[name="color"]').value;
    root.querySelector("#profilePreview").innerHTML =
      avatarHTML(draft) + icon("chevron-down");
    icons();
  };
  const pop = root.querySelector(".avatarStylePop");
  const previewButton = root.querySelector("[data-profile-preview]");
  const toggle = (show) => {
    pop.hidden = show === undefined ? !pop.hidden : !show;
    previewButton.setAttribute("aria-expanded", String(!pop.hidden));
  };
  const click = root.onclick;
  root.onclick = (e) => {
    click?.(e);
    if (e.target.closest("[data-profile-preview]")) {
      toggle();
      return;
    }
    const shape = e.target.closest("[data-profile-shape]");
    if (shape) {
      const value = shape.dataset.profileShape;
      root.querySelector('[name="shape"]').value = value;
      root
        .querySelectorAll("[data-profile-shape]")
        .forEach((x) => x.classList.toggle("selected", x === shape));
      preview();
      toggle(false);
      previewButton.focus();
      return;
    }
    const swatch = e.target.closest("[data-profile-color]");
    if (!swatch) {
      toggle(false);
      return;
    }
    draft.color = swatch.dataset.profileColor;
    root.querySelector('[name="color"]').value = draft.color;
    root
      .querySelectorAll("[data-profile-color]")
      .forEach((x) => x.classList.toggle("selected", x === swatch));
    preview();
  };
}
on("edit-profile", () => {
  const b = bot(),
    draft = { ...b };
  modal("编辑资料", profileFields(b), (form) => {
    draft.name = form.elements.name.value;
    draft.role = form.elements.role.value;
    draft.shape = form.elements.shape.value;
    draft.color = form.elements.color.value;
    Object.assign(b, {
      name: form.elements.name.value,
      role: form.elements.role.value,
      shape: form.elements.shape.value,
      avatar: b.avatar,
      color: form.elements.color.value,
    });
  });
  bindProfileFields(draft, b);
});
const serverIcon = (s) => (s.url === "127.0.0.1" ? "monitor" : "server");
function renderList() {
  const q = $("#filter").value.toLowerCase().trim();

  $("#roster").innerHTML =
    servers
      .map((s) => {
        const groupId = "group-" + s.id,
          shown = s.bots.filter((b) =>
            `${b.name} ${b.role || ""} ${s.name}`.toLowerCase().includes(q),
          );
        if (q && !shown.length) return "";
        return `<section class="serverGroup"><header><button class="serverHeading" data-act="collapse-group" data-id="${s.id}">${icon(collapsed.has(s.id) ? "chevron-right" : "chevron-down")}<span>${esc(s.name)}</span><small class="serverStatus">${s.online === false ? "离线" : s.bots.length}</small></button><button type="button" class="ib addServerBot" data-act="new-server-bot" data-id="${s.id}" title="在${esc(s.name)}新建 Bot">${icon("plus")}</button></header><div id="${groupId}" ${collapsed.has(s.id) && !q ? "hidden" : ""}>${
          shown.length
            ? shown
                .map((b) => {
                  const m = b.messages.at(-1);
                  return `<button class="row ${server === s && b.id === s.active ? "selected" : ""} ${b.unread ? "unread" : ""}" data-act="choose" data-id="${b.id}">${avatarHTML(b)}<span class="grow"><span class="line"><span class="grow">${esc(b.name)}</span><time>${esc(m?.time)}</time></span><small>${esc(b.draft ? "草稿：" + b.draft : m?.question && !m.answered ? m.question : m?.text || m?.files?.[0]?.name || (m?.images ? "[图片]" : b.role || "暂无消息"))}</small></span></button>`;
                })
                .join("")
            : '<div class="serverEmpty">暂无 Bot</div>'
        }</div></section>`;
      })
      .join("") || '<div class="empty">没有匹配的 Bot</div>';
  icons();
}
$("#filter").oninput = renderList;
on("collapse-group", (x) => {
  collapsed.has(x.dataset.id)
    ? collapsed.delete(x.dataset.id)
    : collapsed.add(x.dataset.id);
  renderList();
});
on("new-server-bot", (x) => newBotDialog(x.dataset.id));
on("choose", (x) => {
  const s = ownerOf(x.dataset.id),
    b = s?.bots.find((b) => b.id === x.dataset.id);
  if (b) {
    if (longPressed) {
      longPressed = false;
      return;
    }
    b.unread = false;
    selectBot(b.id);
  }
});
let pressTimer,
  longPressed = false;
function showBotMenu(target, x, y) {
  longPressed = true;
  setTimeout(() => (longPressed = false), 700);
  const id = target.dataset.id,
    b = allBots().find((v) => v.id === id);
  if (!b) return;
  const menu = $("#contextMenu");
  menu.innerHTML = `<button data-menu="open">${icon("messages-square")}打开对话</button><button data-menu="details">${icon("panel-right")}Bot 资料</button><button data-menu="copy">${icon("copy")}复制 Bot</button><hr><button class="danger" data-menu="delete">${icon("trash-2")}删除 Bot</button>`;
  menu.hidden = false;
  menu.style.left = Math.min(x, innerWidth - 190) + "px";
  menu.style.top = Math.min(y, innerHeight - 190) + "px";
  menu.onclick = (e) => {
    const act = e.target.closest("[data-menu]")?.dataset.menu;
    if (!act) return;
    menu.hidden = true;
    if (act === "open") selectBot(id);
    if (act === "details") {
      selectBot(id);
      openPanel("home");
    }
    if (act === "copy") newBotDialog(ownerOf(id).id, "copy", id);
    if (act === "delete") {
      selectBot(id);
      $("#panel").hidden = false;
      openPanel("home");
      $("#panelBody [data-act=delete-bot]").click();
    }
  };
}
$("#roster").addEventListener("contextmenu", (e) => {
  const row = e.target.closest("[data-act=choose]");
  if (!row) return;
  e.preventDefault();
  showBotMenu(row, e.clientX, e.clientY);
});
$("#roster").addEventListener(
  "touchstart",
  (e) => {
    const row = e.target.closest("[data-act=choose]");
    if (!row) return;
    pressTimer = setTimeout(
      () => showBotMenu(row, e.touches[0].clientX, e.touches[0].clientY),
      500,
    );
  },
  { passive: true },
);
["touchend", "touchmove", "touchcancel"].forEach((type) =>
  $("#roster").addEventListener(type, () => clearTimeout(pressTimer), {
    passive: true,
  }),
);
document.addEventListener("click", (e) => {
  if (!e.target.closest("#contextMenu")) $("#contextMenu").hidden = true;
});
on("settings", () => showSettings());
const media = matchMedia("(prefers-color-scheme: light)");
function paint() {
  document.documentElement.classList.toggle(
    "light",
    theme === "light" || (theme === "auto" && media.matches),
  );
}
media.onchange = paint;

on("edit-server", (x) => {
  const s = servers.find((s) => s.id === x.dataset.id);
  modal(
    s ? "编辑服务器" : "添加服务器",
    input("名称", "name", s?.name, "text", true) +
      input("地址", "url", s?.url, "text", true) +
      `<label class="field"><span>密码或密钥</span><input name="secret" type="password" value="${esc(s?.secret || "")}" autocomplete="new-password"></label>` +
      (s && s !== local
        ? `<button class="quiet danger" data-act="remove-server" data-id="${s.id}">删除服务器</button>`
        : ""),
    (form) => {
      const fields = Object.fromEntries(new FormData(form));
      if (s) Object.assign(s, fields);
      else
        servers.push({
          id: uid(),
          ...fields,
          bots: [],
          active: "",
          online: true,
        });
      renderSettings();
    },
  );
});
on("remove-server", (x) => {
  const s = servers.find((s) => s.id === x.dataset.id);
  confirmDelete(
    "删除服务器？",
    `将移除「${s.name}」的连接配置，Bot 不会转移。`,
    () => {
      servers.splice(servers.indexOf(s), 1);
      if (server === s) {
        server = local;
        selectBot(local.active);
      }
      renderSettings();
    },
  );
});
panels.usage = () => {
  const specs = {
    today: {
      label: "今天",
      chartTitle: "每小时用量",
      labels: ["00", "02", "04", "06", "08", "10", "12", "14", "16", "18", "20", "22"],
      input: [0.1, 0.06, 0.08, 0.12, 0.25, 0.39, 0.44, 0.37, 0.31, 0.28, 0.25, 0.19],
      output: [0.03, 0.02, 0.03, 0.05, 0.1, 0.15, 0.17, 0.14, 0.11, 0.1, 0.09, 0.07],
      unknown: 1,
    },
    yesterday: {
      label: "昨天",
      chartTitle: "每小时用量",
      labels: ["00", "02", "04", "06", "08", "10", "12", "14", "16", "18", "20", "22"],
      input: [0.08, 0.05, 0.07, 0.14, 0.27, 0.43, 0.48, 0.4, 0.34, 0.3, 0.28, 0.28],
      output: [0.03, 0.02, 0.03, 0.05, 0.1, 0.16, 0.18, 0.15, 0.12, 0.12, 0.12, 0.1],
      unknown: 2,
    },
    week: {
      label: "本周",
      chartTitle: "每日用量",
      labels: ["周一", "周二", "周三", "周四", "周五", "周六", "周日"],
      input: [1.48, 1.72, 1.61, 1.54, 1.83, 1.52, 1.6],
      output: [0.53, 0.62, 0.58, 0.57, 0.7, 0.64, 0.64],
      unknown: 3,
    },
    lastWeek: {
      label: "上周",
      chartTitle: "每日用量",
      labels: ["周一", "周二", "周三", "周四", "周五", "周六", "周日"],
      input: [1.36, 1.55, 1.48, 1.62, 1.7, 1.52, 1.57],
      output: [0.49, 0.56, 0.53, 0.59, 0.61, 0.57, 0.61],
      unknown: 2,
    },
    month: {
      label: "本月",
      chartTitle: "每日用量",
      labels: Array.from({ length: 30 }, (_, i) => `${i + 1}日`),
      totalInput: 28.6e6,
      totalOutput: 10.44e6,
      phase: 0.4,
      unknown: 5,
    },
    lastMonth: {
      label: "上月",
      chartTitle: "每日用量",
      labels: Array.from({ length: 30 }, (_, i) => `${i + 1}日`),
      totalInput: 33.4e6,
      totalOutput: 12.18e6,
      phase: 2.3,
      unknown: 4,
    },
    all: {
      label: "累计",
      chartTitle: "每月用量",
      labels: ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"],
      totalInput: 146.8e6,
      totalOutput: 53.7e6,
      phase: 1.1,
      unknown: 12,
    },
  };
  const selected = specs[bot().usageRange] ? bot().usageRange : "week";
  const spec = specs[selected];
  let series;
  if (spec.input) {
    series = spec.labels.map((label, i) => ({
      label,
      input: Math.round(spec.input[i] * 1e6),
      output: Math.round(spec.output[i] * 1e6),
    }));
  } else {
    const rawInput = spec.labels.map(
      (_, i) =>
        1 + 0.26 * Math.sin(i * 1.37 + spec.phase) + 0.1 * Math.cos(i * 0.61 + spec.phase),
    );
    const rawOutput = spec.labels.map(
      (_, i) => 0.82 + 0.22 * Math.sin(i * 1.71 + spec.phase + 0.8),
    );
    const sum = (list) => list.reduce((total, value) => total + value, 0);
    const sumInput = sum(rawInput);
    const sumOutput = sum(rawOutput);
    series = spec.labels.map((label, i) => ({
      label,
      input: Math.round((rawInput[i] / sumInput) * spec.totalInput),
      output: Math.round((rawOutput[i] / sumOutput) * spec.totalOutput),
    }));
  }
  const totals = {
    input: series.reduce((total, item) => total + item.input, 0),
    output: series.reduce((total, item) => total + item.output, 0),
    unknown: spec.unknown,
  };
  const models = [
    {
      name: "claude-sonnet-4-5",
      input: Math.round(totals.input * 0.64),
      output: Math.round(totals.output * 0.64),
    },
    {
      name: "gpt-5",
      input: totals.input - Math.round(totals.input * 0.64),
      output: totals.output - Math.round(totals.output * 0.64),
    },
  ];
  const formatToken = (value) => {
    if (value >= 1e9)
      return `${(value / 1e9).toFixed(2).replace(/\.?0+$/, "")}B`;
    if (value >= 1e6)
      return `${(value / 1e6).toFixed(2).replace(/\.?0+$/, "")}M`;
    if (value >= 1e3)
      return `${(value / 1e3).toFixed(1).replace(/\.?0+$/, "")}K`;
    return String(value);
  };
  const niceMax = (value) => {
    const magnitude = 10 ** Math.floor(Math.log10(value));
    const normalized = value / magnitude;
    const step = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(
      (candidate) => normalized <= candidate,
    ) || 10;
    return step * magnitude;
  };
  const chart = (() => {
    const width = 340;
    const height = 168;
    const left = 38;
    const right = 6;
    const top = 10;
    const bottom = 28;
    const plotWidth = width - left - right;
    const plotHeight = height - top - bottom;
    const max = Math.max(...series.map((item) => item.input + item.output), 1);
    const yMax = niceMax(max);
    const slot = plotWidth / series.length;
    const barWidth = Math.max(2.5, Math.min(18, slot * 0.56));
    const labelEvery = series.length <= 8 ? 1 : series.length <= 12 ? 2 : Math.ceil(series.length / 7);
    const grid = [0, 0.25, 0.5, 0.75, 1]
      .map((ratio) => {
        const y = top + plotHeight * (1 - ratio);
        return `<line x1="${left}" y1="${y}" x2="${width - right}" y2="${y}" class="usageGridLine" />`;
      })
      .join("");
    const yLabels = [0, 0.5, 1]
      .map((ratio) => {
        const y = top + plotHeight * (1 - ratio) + 3;
        return `<text x="${left - 7}" y="${y}" text-anchor="end" class="usageAxisLabel">${ratio ? formatToken(yMax * ratio) : "0"}</text>`;
      })
      .join("");
    const bars = series
      .map((item, index) => {
        const x = left + slot * index + (slot - barWidth) / 2;
        const total = item.input + item.output;
        const totalHeight = (total / yMax) * plotHeight;
        const inputHeight = total ? (item.input / total) * totalHeight : 0;
        const outputHeight = totalHeight - inputHeight;
        const baseY = top + plotHeight;
        const inputY = baseY - inputHeight;
        const outputY = inputY - outputHeight;
        const showLabel = index % labelEvery === 0 || index === series.length - 1;
        const label = showLabel
          ? `<text x="${x + barWidth / 2}" y="${height - 8}" text-anchor="middle" class="usageAxisLabel">${esc(item.label)}</text>`
          : "";
        return `<g><title>${esc(item.label)} · 输入 ${formatToken(item.input)} · 输出 ${formatToken(item.output)}</title>${total ? `<rect x="${x}" y="${inputY}" width="${barWidth}" height="${Math.max(1, inputHeight)}" rx="${Math.min(3, barWidth / 2)}" fill="url(#usageInput)"/><rect x="${x}" y="${outputY}" width="${barWidth}" height="${Math.max(1, outputHeight)}" rx="${Math.min(2, barWidth / 2)}" fill="url(#usageOutput)"/>` : ""}${label}</g>`;
      })
      .join("");
    return `<svg class="usageChart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(spec.chartTitle)}"><defs><linearGradient id="usageInput" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#58d1b5"/><stop offset="1" stop-color="#2b9d86"/></linearGradient><linearGradient id="usageOutput" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffc86d"/><stop offset="1" stop-color="#dc8d27"/></linearGradient></defs>${grid}${bars}${yLabels}</svg>`;
  })();
  return `<div class="usageToolbar"><label class="field"><span>时间范围</span>${customSelect(
    "时间范围",
    "usageRange",
    [
      ["today", "今天"],
      ["yesterday", "昨天"],
      ["week", "本周"],
      ["lastWeek", "上周"],
      ["month", "本月"],
      ["lastMonth", "上月"],
      ["all", "累计"],
    ],
    selected,
    false,
  )}</label></div><div class="usageTotals"><div><small>输入 Token</small><strong>${formatToken(totals.input)}</strong></div><div><small>输出 Token</small><strong>${formatToken(totals.output)}</strong></div><div><small>用量未知</small><strong>${totals.unknown} 次</strong></div></div><section class="usageSection"><div class="usageSectionHead"><h3>${esc(spec.chartTitle)}</h3><div class="usageLegend"><span><i></i>输入</span><span><i></i>输出</span></div></div>${chart}</section><section class="usageSection"><h3>按模型</h3>${models.map((m) => `<div class="usageRow"><span class="grow">${esc(m.name)}<small>输入 ${formatToken(m.input)} · 输出 ${formatToken(m.output)}</small></span><strong>${formatToken(m.input + m.output)}</strong></div>`).join("")}</section>`;
};
document.addEventListener("change", (event) => {
  if (event.target.name !== "usageRange") return;
  bot().usageRange = event.target.value;
  openPanel("usage");
});
selectBot(lan.id);
