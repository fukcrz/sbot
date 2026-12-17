import scene0 from "../assets/scene0.jpg";
import scene1 from "../assets/scene1.jpg";
import scene2 from "../assets/scene2.jpg";
import type { Bot, Server } from "../types";
import { uid } from "../lib/utils";

export function makeBot(name: string): Bot {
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
      providers: [],
      skills: [],
      mcp: [],
      tiers: [],
    },
    parentId: "",
    links: [],
    overrides: [],
  };
}

function seedAutomation(b: Bot) {
  b.routines = [
    {
      id: uid(),
      name: "早间简报",
      schedule: "每天 08:00",
      prompt: "整理今天的天气、日程和需要我处理的事情。",
      enabled: true,
    },
    {
      id: uid(),
      name: "周末出行",
      schedule: "每周五 18:00",
      prompt: "根据天气推荐周末徒步路线。",
      enabled: false,
    },
  ];
  b.heartbeat = { enabled: true, minutes: 30 };
  b.history = [
    { id: uid(), time: "今天 08:00", title: "早间简报", status: "完成" },
    { id: uid(), time: "今天 09:30", title: "心跳", status: "无需处理" },
    { id: uid(), time: "昨天 18:00", title: "周末出行", status: "失败" },
  ];
}

function sample(
  name: string,
  color: string,
  shape: Bot["shape"],
  role: string,
  messages: Bot["messages"],
): Bot {
  const b = makeBot(name);
  Object.assign(b, { color, shape, role, messages });
  const d = b.defs;
  d.soul = `你是${name}，我的${role}。用简短、自然的中文交流。`;
  d.rules = "优先回答问题，重要结论附上来源。\n项目文件保留在原目录。";
  const claudeModel = {
    id: uid(),
    name: "Claude Sonnet 4.5",
    model: "claude-sonnet-4-5",
    thinking: "low",
    contextWindow: 200000,
    inputModalities: ["text", "image"] as ("text" | "image")[],
  };
  const gptModel = {
    id: uid(),
    name: "GPT-5",
    model: "gpt-5",
    thinking: "high",
    contextWindow: 400000,
    inputModalities: ["text", "image"] as ("text" | "image")[],
  };
  d.providers = [
    {
      id: uid(),
      name: "Anthropic",
      preset: "anthropic",
      api: "anthropic-messages",
      baseUrl: "https://api.anthropic.com",
      headers: [],
      authMethod: "oauth",
      apiKey: "",
      loginState: "connected",
      models: [claudeModel],
    },
    {
      id: uid(),
      name: "OpenAI",
      preset: "openai",
      api: "openai-completions",
      baseUrl: "https://api.openai.com/v1",
      headers: [],
      authMethod: "api_key",
      apiKey: "sk-demo",
      loginState: "idle",
      models: [gptModel],
    },
  ];
  d.tiers = [
    {
      id: uid(),
      name: "日常对话",
      routes: [{ modelId: claudeModel.id, thinking: "low" }],
    },
    {
      id: uid(),
      name: "深入分析",
      routes: [
        { modelId: gptModel.id, thinking: "high" },
        { modelId: claudeModel.id, thinking: "low" },
      ],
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
    (fileName, i) => ({
      id: uid(),
      name: fileName,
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

export function seedServers(): Server[] {
  const lan = sample("岚", "#50b9a8", "circle", "个人助理", [
    {
      time: "10:25",
      text: "如果想轻松一点，推荐去莫干山北线。上午气温 18°C，下午可能有阵雨，带件轻薄外套就够。",
    },
    { time: "10:27", out: true, text: "给我看看这三条路线的风景吧。" },
    {
      time: "10:28",
      text: "如果想避开人流，我会选清晨出发，走山脊那条线。",
    },
    {
      time: "10:28",
      text: "找了三张参考图，分别是山间日出、湖畔和峡谷公路。",
      images: [scene0, scene1, scene2],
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
  const local: Server = {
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
  ]);
  const full = sample("小满", "#f07198", "triangle", "阅读助手", [
    { time: "昨天", text: "书单按主题分好了。" },
  ]);
  return [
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
}
