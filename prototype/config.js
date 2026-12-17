(() => {
  const levels = [
    ["off", "关闭"],
    ["low", "低"],
    ["medium", "中"],
    ["high", "高"],
    ["xhigh", "极高"],
    ["max", "最高"],
  ];
  Object.assign(panelTitles, {
    soul: "身份",
    rules: "工作规则",
    models: "模型列表",
    tiers: "模型挡位",
  });
  for (const key of ["soul", "rules"])
    panels[key] = () =>
      `<label class="field"><span>${key === "soul" ? "SOUL" : "AGENTS"}.md</span><textarea id="definition" class="editor">${esc(bot().defs[key])}</textarea></label><button class="primary" data-act="save-def" data-id="${key}">保存</button>`;
  on("save-def", (x) => {
    const k = x.dataset.id;
    if (bot().defs[k] !== $("#definition").value) {
      markOverride(k);
      bot().defs[k] = $("#definition").value;
      refresh();
    }
    back();
  });
  const model = (id) => bot().defs.models.find((m) => m.id === id);
  const modelLabel = (m) => window.modelLabel(m);
  panels.models = () => {
    const list = bot().defs.models;
    return (
      (list.length
        ? `<div class="group modelList">${list.map((m) => `<button class="row" data-act="edit-model" data-id="${esc(m.id)}"><span class="modelGlyph">${icon("cpu")}</span><span class="grow">${esc(modelLabel(m))}<small>${esc(m.model || "未设置模型 ID")}</small></span>${icon("chevron-right")}</button>`).join("")}</div>`
        : '<div class="empty">暂无模型</div>') +
      '<button class="secondary" data-act="edit-model">' +
      icon("plus") +
      "添加模型</button>"
    );
  };
  on("edit-model", (x) => {
    const d = bot().defs,
      item = d.models.find((m) => m.id === x.dataset.id),
      v = item || {};
    modal(
      item ? "编辑模型" : "添加模型",
      input("模型名", "name", v.name, "text", true) +
        input("供应商", "provider", v.provider, "text", true) +
        input("模型 ID", "model", v.model, "text", true) +
        input("API 地址", "url", v.url) +
        input("API Key", "key", v.key, "password") +
        select("思考等级", "thinking", levels, v.thinking || "medium") +
        (item
          ? '<button class="quiet danger" id="removeConfig">删除模型</button>'
          : ""),
      (form) => {
        const fields = Object.fromEntries(new FormData(form));
        if (!item) {
          d.models.push({ id: uid(), ...fields });
        } else if (Object.keys(fields).some((k) => fields[k] !== item[k])) {
          markOverride("models:" + item.id);
          Object.assign(item, fields);
        }
      },
    );
    if (item)
      $("#removeConfig").onclick = () =>
        confirmDelete(
          "删除模型？",
          `将删除「${modelLabel(item)}」并从关联挡位移除。`,
          () => {
            markOverride("models:" + item.id);
            d.models.splice(d.models.indexOf(item), 1);
            for (const tier of d.tiers)
              if (tier.routes.includes(item.id)) {
                markOverride("tiers:" + tier.id);
                tier.routes = tier.routes.filter((id) => id !== item.id);
              }
          },
        );
  });
  panels.tiers = () => {
    const list = bot().defs.tiers;
    return (
      (list.length
        ? `<div class="group modelList">${list.map((t) => `<button class="row" data-act="edit-tier" data-id="${esc(t.id)}"><span class="modelGlyph">${icon("layers")}</span><span class="grow">${esc(t.name)}<small>${esc(t.routes.map((id) => (model(id) ? modelLabel(model(id)) : "未关联模型")).join(" → ") || "未关联模型")}</small></span><span class="tag">${t.routes.length} 个模型</span>${icon("chevron-right")}</button>`).join("")}</div>`
        : '<div class="empty">暂无模型挡位</div>') +
      '<button class="secondary" data-act="edit-tier">' +
      icon("plus") +
      "添加模型挡位</button>"
    );
  };
  on("edit-tier", (x) => {
    const d = bot().defs,
      item = d.tiers.find((t) => t.id === x.dataset.id),
      v = item || {},
      routes = [...(v.routes || [])];
    modal(
      item ? "编辑模型挡位" : "添加模型挡位",
      input("挡位名称", "name", v.name, "text", true) +
        '<div id="routes"></div><label class="field"><span>思考等级</span>' +
        customSelect("思考等级", "thinking", levels, v.thinking || "medium") +
        "</label>" +
        (item
          ? '<button class="quiet danger" id="removeConfig">删除挡位</button>'
          : ""),
      (form) => {
        const fields = Object.fromEntries(new FormData(form));
        delete fields.candidate;
        fields.routes = routes;
        if (!item) {
          d.tiers.push({ id: uid(), ...fields });
        } else if (
          JSON.stringify(fields) !==
          JSON.stringify({
            name: item.name,
            thinking: item.thinking,
            routes: item.routes,
          })
        ) {
          markOverride("tiers:" + item.id);
          Object.assign(item, fields);
        }
      },
    );
    if (item)
      $("#removeConfig").onclick = () =>
        confirmDelete("删除挡位？", `将删除「${item.name}」。`, () => {
          markOverride("tiers:" + item.id);
          d.tiers.splice(d.tiers.indexOf(item), 1);
        });
    const root = $("#routes");
    function draw() {
      const available = d.models.filter((m) => !routes.includes(m.id));
      root.innerHTML =
        `<div class="routeTitle">候选模型顺序</div>${routes
          .map(
            (id, i) =>
              `<div class="line routeRow"><small>${i + 1}</small><span class="grow cut">${esc(model(id) ? modelLabel(model(id)) : "未关联模型")}</span>${[
                ["up", "arrow-up", "上移", !i],
                ["down", "arrow-down", "下移", i === routes.length - 1],
                ["remove", "x", "移除"],
              ]
                .map(
                  ([key, symbol, label, off]) =>
                    `<button class="ib" data-move="${key}" data-index="${i}" title="${label}" ${off ? "disabled" : ""}>${icon(symbol)}</button>`,
                )
                .join("")}</div>`,
          )
          .join("")}` +
        (available.length
          ? customSelect(
              "添加模型",
              "candidate",
              [
                ["", "添加模型"],
                ...available.map((m) => [m.id, modelLabel(m)]),
              ],
              "",
            )
          : !routes.length
            ? '<div class="empty">暂无可用模型</div>'
            : "");
      icons();
    }
    root.onchange = (e) => {
      if (e.target.name === 'candidate' && e.target.value) {
        routes.push(e.target.value);
        draw();
      }
    };
    root.onclick = (e) => {
      const b = e.target.closest("[data-move]");
      if (!b) return;
      const i = +b.dataset.index,
        [id] = routes.splice(i, 1);
      if (b.dataset.move !== "remove")
        routes.splice(i + (b.dataset.move === "up" ? -1 : 1), 0, id);
      draw();
    };
    draw();
  });
  on("choose-bot-model", () => {
    const b = bot(),
      selected = b.modelRef;
    const options = [
      ...b.defs.tiers.map((t) => ["tier:" + t.id, t.name]),
      ...b.defs.models.map((m) => ["model:" + m.id, modelLabel(m)]),
    ];
    modal(
      "使用模型",
      options.length
        ? `<div class="modelChoiceList">${options.map(([id, name]) => `${id===options[0][0] || id==='model:'+b.defs.models[0]?.id ? `<small>${id.startsWith('tier:')?'模型挡位':'模型列表'}</small>`:''}<button type="button" class="modelChoice ${selected === id ? "selected" : ""}" data-model-ref="${esc(id)}"><strong>${esc(name)}</strong>${selected === id ? icon("check") : ""}</button>`).join("")}</div>`
        : '<div class="empty">请先添加模型或模型挡位</div>',
      null,
    );
    $("#modalBody").onclick = (e) => {
      const choice = e.target.closest("[data-model-ref]");
      if (!choice) return;
      b.modelRef = choice.dataset.modelRef;
      closeModal();
      refresh();
    };
  });
})();
