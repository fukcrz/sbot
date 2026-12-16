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
    defs: { soul: "", rules: "", models: [], workers: [], skills: [] },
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
      name: "日常对话",
      provider: "Anthropic",
      model: "claude-sonnet-4-5",
      thinking: "low",
      url: "https://api.anthropic.com",
      key: "",
    },
    {
      id: uid(),
      name: "深入分析",
      provider: "OpenAI",
      model: "gpt-5",
      thinking: "high",
      url: "https://api.openai.com/v1",
      key: "",
    },
  ];
  d.workers = [
    {
      id: uid(),
      name: "通用",
      description: "资料整理与日常任务",
      modelId: d.models[0].id,
      thinking: "medium",
      tools: ["read", "write", "edit"],
      isDefault: true,
    },
    {
      id: uid(),
      name: "开发",
      description: "编写代码与执行测试",
      modelId: d.models[1].id,
      thinking: "high",
      tools: ["read", "write", "edit", "bash"],
      isDefault: false,
    },
  ];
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
Object.assign(panelTitles, {
  home: "Bot 资料",
  settings: "设置",
  appearance: "外观",
  connections: "后端连接",
  general: "常规",
});
panels.home = () => {
  const b = bot(),
    d = b.defs;
  return `<div class="profile">${avatarHTML(b)}<strong>${esc(b.name)}</strong><small>${esc(b.role || server.name)}</small><button class="secondary" data-act="edit-profile">编辑资料</button></div><div class="group">${row("soul", "contact", "身份", "SOUL.md")}${row("rules", "scroll-text", "工作规则", "AGENTS.md")}${row("memory", "brain", "记忆", b.memory.length)}${row("skills", "puzzle", "Skill", d.skills.length)}</div><div class="group">${row("models", "cpu", "模型", d.models[0]?.name || "未配置")}${row("workers", "layers", "Worker 配置", d.workers.length)}</div><div class="group">${row("routines", "calendar-clock", "Routine", b.routines.length)}${row("heartbeat", "activity", "心跳", b.heartbeat.enabled ? "已开启" : "已关闭")}</div><div class="group">${row("inherit", "git-branch", "继承关系", allBots().find((x) => x.id === b.parentId)?.name || "独立")}${row("transfer", "arrow-left-right", "导入与导出")}</div><button class="quiet danger" data-act="delete-bot">删除 Bot</button>`;
};
function input(label, name, value = "", type = "text", required = false) {
  return `<label class="field"><span>${label}</span><input name="${name}" type="${type}" value="${esc(value)}" ${required ? "required" : ""}></label>`;
}
function select(label, name, values, current) {
  return `<div class="field"><span>${label}</span>${customSelect(label, name, values, current)}</div>`;
}
on("edit-profile", () => {
  const b = bot(),
    draft = { ...b };
  modal(
    "编辑资料",
    `<div class="profile" id="facePreview">${avatarHTML(b)}</div>${input("名称", "name", b.name, "text", true)}${input("标签", "role", b.role)}${select(
      "头像形状",
      "shape",
      [
        ["circle", "圆形"],
        ["square", "圆角方形"],
        ["diamond", "菱形"],
        ["triangle", "三角形"],
      ],
      b.shape,
    )}<div class="line wrap" style="justify-content:space-evenly">${["#50b9a8", "#ffa939", "#875cf6", "#397cea", "#f07198", "#e96635"].map((c) => `<button aria-label="${c}" style="--color:${c}" class="swatch ${c === b.color ? "selected" : ""}"></button>`).join("")}</div>${input("自定义头像 URL", "avatar", b.avatar)}`,
    (form) =>
      Object.assign(b, Object.fromEntries(new FormData(form)), {
        color: draft.color,
      }),
  );
  const preview = () => {
    Object.assign(draft, Object.fromEntries(new FormData($("#form"))));
    $("#facePreview").innerHTML = avatarHTML(draft);
  };
  $("#modalBody").oninput = preview;
  document.querySelectorAll(".swatch").forEach(
    (x) =>
      (x.onclick = () => {
        $(".swatch.selected")?.classList.remove("selected");
        x.classList.add("selected");
        draft.color = x.style.getPropertyValue("--color");
        preview();
      }),
  );
});
const serverIcon = (s) => (s.url === "127.0.0.1" ? "monitor" : "server");
function renderList() {
  const q = $("#filter").value.toLowerCase().trim();

  $("#roster").innerHTML =
    servers
      .map((s) => {
        const groupId = "group-" + s.id,
          shown = s.bots.filter((b) =>
            `${b.name} ${b.role || ""}`.toLowerCase().includes(q),
          );
        if (q && !shown.length) return "";
        return `<section class="serverGroup"><header><button class="serverHeading" data-act="collapse-group" data-id="${s.id}">${icon(collapsed.has(s.id) ? "chevron-right" : "chevron-down")}<span>${esc(s.name)}</span><small class="serverStatus">${s.online === false ? "离线" : s.bots.length}</small></button><button class="ib addServerBot" data-act="new-server-bot" data-id="${s.id}" title="在${esc(s.name)}新建 Bot">${icon("plus")}</button></header><div id="${groupId}" ${collapsed.has(s.id) && !q ? "hidden" : ""}>${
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
    b.unread = false;
    selectBot(b.id);
  }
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
selectBot(lan.id);
