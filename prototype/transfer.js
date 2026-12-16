(() => {
  const keys = ["models", "workers", "skills"];
  const definitionKeys = ["soul", "rules"];
  const clone = (value) => structuredClone(value);
  const allById = (id) => allBots().find((item) => item.id === id);
  const keysFor = (source) => [
    ...definitionKeys,
    ...keys.flatMap((kind) =>
      (source.defs?.[kind] || []).map((item) => `${kind}:${item.id}`),
    ),
  ];
  const nameFor = (key, source) => {
    if (key === "soul") return "身份 · SOUL.md";
    if (key === "rules") return "工作规则 · AGENTS.md";
    const [kind, id] = key.split(":");
    return (
      source.defs?.[kind]?.find((item) => item.id === id)?.name || "已删除项目"
    );
  };
  const sourceOptions = () =>
    allBots().map((item) => {
      const owner = ownerOf(item.id);
      return [item.id, `${owner?.name || "服务器"} · ${item.name}`];
    });
  const importedDefinition = (data) => ({
    soul: typeof data?.defs?.soul === "string" ? data.defs.soul : "",
    rules: typeof data?.defs?.rules === "string" ? data.defs.rules : "",
    models: Array.isArray(data?.defs?.models) ? data.defs.models : [],
    workers: Array.isArray(data?.defs?.workers) ? data.defs.workers : [],
    skills: Array.isArray(data?.defs?.skills) ? data.defs.skills : [],
  });
  const exportedDefinition = (source) => {
    const data = clone({
      name: source.name,
      role: source.role || "",
      color: source.color,
      shape: source.shape,
      avatar: source.avatar || "",
      defs: source.defs,
    });
    for (const model of data.defs.models || []) {
      if ("key" in model) model.key = "";
      if ("apiKey" in model) model.apiKey = "";
      if ("credential" in model) model.credential = "";
    }
    return data;
  };

  Object.assign(panelTitles, { inherit: "继承关系", transfer: "导入与导出" });
  const stateTag = (text) => `<span class="tag">${esc(text)}</span>`;
  const selectBotOriginal = window.selectBot;
  if (selectBotOriginal) {
    window.selectBot = (id) => {
      const owner = ownerOf(id);
      if (owner) server = owner;
      return selectBotOriginal(id);
    };
  }
  window.markOverride = (key) => {
    const current = bot();
    current.overrides ||= [];
    if (current?.parentId && !current.overrides.includes(key))
      current.overrides.push(key);
  };

  function descendantIds(sourceId) {
    const result = new Set([sourceId]);
    const queue = [sourceId];
    while (queue.length) {
      const parentId = queue.shift();
      for (const child of allBots()) {
        if (child.parentId === parentId && !result.has(child.id)) {
          result.add(child.id);
          queue.push(child.id);
        }
      }
    }
    return result;
  }

  // Reconcile only inherited values; unrelated local configurations remain untouched.
  function syncBot(current) {
    const parent = allById(current.parentId);
    if (!parent) return;
    const links = new Set(current.links || []);
    const overrides = new Set(current.overrides || []);

    for (const key of definitionKeys) {
      if (links.has(key) && !overrides.has(key))
        current.defs[key] = parent.defs[key];
    }

    for (const kind of keys) {
      const old = current.defs[kind] || [];
      const parentItems = parent.defs[kind] || [];
      const parentById = new Map(parentItems.map((item) => [item.id, item]));
      const result = [];
      const seen = new Set();

      for (const item of old) {
        const key = `${kind}:${item.id}`;
        const wasLinked = links.has(key);
        const isOverridden = overrides.has(key);
        if (!wasLinked || isOverridden) {
          result.push(item);
          seen.add(item.id);
          continue;
        }
        const upstream = parentById.get(item.id);
        if (upstream) {
          result.push(clone(upstream));
          seen.add(item.id);
        }
      }

      for (const item of parentItems) {
        const key = `${kind}:${item.id}`;
        if (links.has(key) && !seen.has(item.id) && !overrides.has(key)) {
          result.push(clone(item));
          seen.add(item.id);
        }
      }
      current.defs[kind] = result;
    }
  }

  window.syncInheritance = () => {
    for (const current of allBots()) {
      if (current.parentId && !allById(current.parentId)) {
        current.parentId = "";
        current.links = [];
        current.overrides = [];
      }
    }
    const done = new Set();
    const active = new Set();
    const visit = (current) => {
      if (done.has(current.id) || active.has(current.id)) return;
      active.add(current.id);
      const parent = allById(current.parentId);
      if (parent && active.has(parent.id)) {
        current.parentId = "";
        current.links = [];
        current.overrides = [];
      } else if (parent) visit(parent);
      active.delete(current.id);
      syncBot(current);
      done.add(current.id);
    };
    for (const current of allBots()) visit(current);
  };

  function initializeChoiceStates(container) {
    if (!container) return;
    const action=container.querySelector('[data-transfer-all]');
    if(action)action.textContent=container.querySelector('[name=inherit-items]:not(:checked)')?'全选':'取消全选';
    for (const category of container.querySelectorAll(".transferCategory")) {
      const parent = category.querySelector("[data-transfer-category]");
      const items = [...category.querySelectorAll('[name="inherit-items"]')];
      const checked = items.filter((item) => item.checked).length;
      parent.checked = items.length > 0 && checked === items.length;
      parent.indeterminate = checked > 0 && checked < items.length;
      category.querySelector(".transferCategoryHead small").textContent =
        `${checked}/${items.length}`;
    }
  }

  function selectedKeys(root) {
    return [...root.querySelectorAll('[name="inherit-items"]:checked')].map(
      (input) => input.value,
    );
  }

  function renderChoices(
    source,
    selected = keysFor(source),
    heading = "继承内容",
  ) {
    const selectedSet = new Set(selected);
    const groups = [
      ["identity", "身份与规则", definitionKeys],
      ...keys.map((kind) => [
        kind,
        { models: "模型配置", workers: "Worker 配置", skills: "Skill" }[kind],
        (source.defs?.[kind] || []).map((item) => `${kind}:${item.id}`),
      ]),
    ];
    return `<section class="transferChoices"><header class="transferChoicesHead"><strong>${esc(heading)}</strong><button type="button" class="quiet transferAll" data-transfer-all>全选</button></header><div class="transferChoiceGrid">${groups
      .map(([group, title, groupKeys]) => {
        const checked = groupKeys.filter((key) => selectedSet.has(key)).length;
        const state =
          checked === groupKeys.length && checked
            ? "checked"
            : checked
              ? "indeterminate"
              : "";
        return `<section class="transferCategory"><label class="transferCategoryHead"><input type="checkbox" data-transfer-category="${esc(group)}" ${state === "checked" ? "checked" : ""} ${groupKeys.length ? "" : "disabled"}><span>${esc(title)}</span><small>${checked}/${groupKeys.length}</small></label><div class="transferItems">${groupKeys.map((key) => `<label class="transferItem"><input type="checkbox" name="inherit-items" value="${esc(key)}" ${selectedSet.has(key) ? "checked" : ""}><span>${esc(nameFor(key, source))}</span></label>`).join("") || '<span class="transferNone">暂无可选内容</span>'}</div></section>`;
      })
      .join("")}</div></section>`;
  }

  function copySelected(target, source, selected) {
    const set = new Set(selected);
    for (const key of definitionKeys)
      if (set.has(key)) target.defs[key] = source.defs[key];
    for (const kind of keys) {
      target.defs[kind] = (source.defs[kind] || [])
        .filter((item) => set.has(`${kind}:${item.id}`))
        .map(clone);
    }
  }

  function reconcileLinks(current, parent, nextLinks) {
    const prior = new Set(current.links || []);
    const next = new Set(nextLinks);
    const overridden = new Set(current.overrides || []);
    for (const key of definitionKeys) {
      if (next.has(key) && !overridden.has(key))
        current.defs[key] = parent.defs[key];
    }
    for (const kind of keys) {
      const old = current.defs[kind] || [];
      const parentItems = parent.defs[kind] || [];
      const byId = new Map(parentItems.map((item) => [item.id, item]));
      const result = [];
      const seen = new Set();
      for (const item of old) {
        const key = `${kind}:${item.id}`;
        if (prior.has(key) && next.has(key) && !overridden.has(key)) continue;
        result.push(item);
        seen.add(item.id);
      }
      for (const item of parentItems) {
        const key = `${kind}:${item.id}`;
        if (!next.has(key) || overridden.has(key) || seen.has(item.id))
          continue;
        if (prior.has(key) && !byId.has(item.id)) continue;
        result.push(clone(item));
        seen.add(item.id);
      }
      current.defs[kind] = result;
    }
    current.links = [...next];
    current.overrides = current.overrides.filter((key) => next.has(key));
  }

  let pendingImport = null;
  let initialMode = "blank";
  window.newBotDialog = (targetId = server.id, mode = "blank") => {
    pendingImport = null;
    initialMode = mode;
    const sourceList = sourceOptions();
    const targetList = servers.map((item) => [item.id, item.name]);
    const modes = [
      ["blank", "空白 Bot"],
      ["copy", "复制现有 Bot"],
      ["inherit", "选择性继承"],
      ["import", "从文件导入"],
    ];
    const body = `<div class="transferAvatarEditor"><div id="transferAvatarPreview">${avatarHTML({ color: "#50b9a8", shape: "circle" })}</div><div><strong>Bot 外观</strong></div><div class="transferSwatches">${["#50b9a8", "#ffa939", "#875cf6", "#397cea", "#f07198", "#e96635"].map((color) => `<button type="button" class="swatch ${color === "#50b9a8" ? "selected" : ""}" style="--color:${color}" data-avatar-color="${color}" aria-label="${color}"></button>`).join("")}</div></div>${input("名称", "name", "", "text", true)}${input("标签", "role", "")}<div class="transferAvatarFields">${select(
      "头像形状",
      "shape",
      [
        ["circle", "圆形"],
        ["square", "圆角方形"],
        ["diamond", "菱形"],
        ["triangle", "三角形"],
      ],
      "circle",
    )}${input("头像图片 URL", "avatar", "")}</div>${select("服务器", "target", targetList, targetId)}${select("创建方式", "mode", modes, mode)}<section id="transferSource" hidden>${select("来源 Bot", "source", sourceList, sourceList.find((item) => item[0] === server.active)?.[0] || sourceList[0]?.[0] || "")}<div id="transferChoices"></div></section><section id="transferImport" class="transferImport" hidden><label class="field"><span>Bot 文件</span><input id="transferFile" type="file" accept=".json,.sbot.json,application/json"></label><div id="transferImportSummary" class="transferImportSummary">选择 sbot JSON 文件</div><div id="transferImportChoices"></div></section><input type="hidden" name="avatarColor" value="#50b9a8">`;
    modal(
      "新建 Bot",
      body,
      (form) => {
        const data = new FormData(form);
        const name = String(data.get("name") || "").trim();
        const target = servers.find((item) => item.id === data.get("target"));
        const selectedMode = data.get("mode");
        const source = allById(data.get("source"));
        if (!name) {
          toast("请输入 Bot 名称");
          return false;
        }
        if (!target) {
          toast("请选择目标服务器");
          return false;
        }
        if (selectedMode === "import" && !pendingImport) {
          toast("请先选择有效的 Bot 文件");
          return false;
        }
        const fresh = makeBot(name);
        fresh.role = String(data.get("role") || "").trim();
        fresh.color = data.get("avatarColor") || "#50b9a8";
        fresh.shape = data.get("shape") || "circle";
        fresh.avatar = String(data.get("avatar") || "").trim();
        if (selectedMode === "copy" && source)
          copySelected(fresh, source, selectedKeys(form));
        if (selectedMode === "inherit" && source) {
          fresh.parentId = source.id;
          fresh.links = selectedKeys(form);
          fresh.defs.soul = "";
          fresh.defs.rules = "";
          fresh.defs.models = [];
          fresh.defs.workers = [];
          fresh.defs.skills = [];
          syncBot(fresh);
        }
        if (selectedMode === "import" && pendingImport) {
          const imported = pendingImport;
          const definitions = importedDefinition(imported);
          copySelected(fresh, { defs: definitions }, selectedKeys(form));
          if (!fresh.role && typeof imported.role === "string")
            fresh.role = imported.role;
          if (imported.color) fresh.color = imported.color;
          if (imported.shape) fresh.shape = imported.shape;
          if (imported.avatar) fresh.avatar = imported.avatar;
        }
        target.bots.push(fresh);
        pendingImport = null;
        selectBot(fresh.id);
        toast("已创建 " + name);
      },
      "创建",
    );

    const modalBody = $("#modalBody");
    const sourceSection = $("#transferSource");
    const importSection = $("#transferImport");
    const renderMode = () => {
      const selectedMode =
        modalBody.querySelector('[name="mode"]')?.value || initialMode;
      sourceSection.hidden =
        !["copy", "inherit"].includes(selectedMode) || !sourceList.length;
      importSection.hidden = selectedMode !== "import";
      if (selectedMode === "copy" || selectedMode === "inherit")
        updateSourceChoices();
      if (selectedMode === "import" && pendingImport) renderImportChoices();
      if(sourceSection.hidden)$('#transferChoices').replaceChildren();else $('#transferImportChoices').replaceChildren();
    };
    const updateSourceChoices = () => {
      const source = allById(modalBody.querySelector('[name="source"]')?.value);
      const sourceField = sourceSection.querySelector(".field");
      const sourceLabel = sourceField?.querySelector(":scope > span");
      if (sourceLabel)
        sourceLabel.textContent =
          modalBody.querySelector('[name="mode"]')?.value === "copy"
            ? "复制自"
            : "继承自";
      const sourceTrigger = sourceField?.querySelector(".selectTrigger");
      sourceTrigger?.setAttribute(
        "aria-label",
        sourceLabel?.textContent || "来源 Bot",
      );
      $("#transferChoices").innerHTML = source
        ? renderChoices(source, keysFor(source), sourceLabel.textContent==='复制自'?'复制内容':'继承内容')
        : "";
      initializeChoiceStates($("#transferChoices"));
      icons();
    };
    const renderImportChoices = () => {
      const summary = $("#transferImportSummary");
      if (!pendingImport) return;
      summary.textContent = `${pendingImport.name || "未命名 Bot"} · 选择要导入的定义与能力`;
      const source = {
        name: pendingImport.name || "导入的 Bot",
        defs: importedDefinition(pendingImport),
      };
      $("#transferImportChoices").innerHTML = renderChoices(
        source,
        keysFor(source),
        "选择要导入的内容",
      );
      initializeChoiceStates($("#transferImportChoices"));
      icons();
    };
    const updateAvatar = () => {
      const color = modalBody.querySelector('[name="avatarColor"]').value;
      const shape = modalBody.querySelector('[name="shape"]').value;
      const avatar = modalBody.querySelector('[name="avatar"]').value;
      $("#transferAvatarPreview").innerHTML = avatarHTML({
        color,
        shape,
        avatar,
      });
    };
    modalBody.onchange = async (event) => {
      const target = event.target;
      const fieldName =
        target.name || target.closest("[data-name]")?.dataset.name;
      if (target.name === "inherit-items")
        initializeChoiceStates(target.closest(".transferChoices"));
      if (fieldName === "mode") renderMode();
      if (fieldName === "source") updateSourceChoices();
      if (fieldName === "shape" || fieldName === "avatar") updateAvatar();
      const category = target.dataset.transferCategory;
      if (category) {
        const group = target.closest(".transferCategory");
        group.querySelectorAll('[name="inherit-items"]').forEach((item) => {
          item.checked = target.checked;
        });
        initializeChoiceStates(target.closest(".transferChoices"));
      }
      if (target.id === "transferFile" && target.files?.[0]) {
        try {
          const data = JSON.parse(await target.files[0].text());
          if (
            !data ||
            typeof data !== "object" ||
            !data.defs ||
            typeof data.defs !== "object"
          )
            throw Error("invalid");
          pendingImport = data;
          renderImportChoices();
        } catch {
          pendingImport = null;
          $("#transferImportSummary").textContent =
            "文件格式不正确，请选择 sbot JSON 文件";
          $("#transferImportChoices").innerHTML = "";
        }
      }
    };
    modalBody.oninput = (event) => {
      if (event.target.name === "avatar") updateAvatar();
    };
    modalBody.onclick = (event) => {
      const color = event.target.closest("[data-avatar-color]");
      if (color) {
        modalBody.querySelector('[name="avatarColor"]').value =
          color.dataset.avatarColor;
        modalBody
          .querySelectorAll("[data-avatar-color]")
          .forEach((item) => item.classList.toggle("selected", item === color));
        updateAvatar();
      }
      const allButton = event.target.closest("[data-transfer-all]");
      if (allButton) {
        const boxes = [...modalBody.querySelectorAll('[name="inherit-items"]')];
        const check = boxes.some((item) => !item.checked);
        boxes.forEach((item) => {
          item.checked = check;
        });
        modalBody
          .querySelectorAll("[data-transfer-category]")
          .forEach((item) => {
            item.checked = check;
          });
        initializeChoiceStates(modalBody);
      }
    };
    renderMode();
  };

  const drafts = new Map();
  function currentDraft(current) {
    let draft = drafts.get(current.id);
    if (!draft) {
      draft = {
        parentId: current.parentId || "",
        links: [...(current.links || [])],
      };
      drafts.set(current.id, draft);
    }
    return draft;
  }
  panels.inherit = () => {
    const current = bot();
    const draft = currentDraft(current);
    const parent = allById(draft.parentId);
    const blocked = descendantIds(current.id);
    const sources = allBots().filter((item) => !blocked.has(item.id));
    return `<div class="transferParentCard">${parent ? `${avatarHTML(parent)}<span><strong>${esc(parent.name)}</strong><small>${esc(ownerOf(parent.id)?.name || "")}</small></span>` : `<span class="transferIndependent">${icon("git-branch")}<span><strong>独立 Bot</strong></span></span>`}</div>${select("继承来源", "inheritParent", [["", "独立 Bot"], ...sources.map((item) => [item.id, `${ownerOf(item.id)?.name || "服务器"} · ${item.name}`])], draft.parentId)}${parent ? `${renderSummary(current, parent, draft)}<button class="secondary full" data-act="edit-inherit-links">${icon("list-checks")}选择继承内容</button>` : ""}<button class="primary full" data-act="save-inherit">保存继承关系</button>`;
  };
  function renderSummary(current, parent, draft) {
    const linked = draft.links;
    const overridden = new Set(current.overrides || []);
    return `<div class="transferLinked"><div class="transferLinkedTitle"><strong>同步内容</strong><span>${linked.length} 项</span></div>${linked.length ? linked.map((key) => `<div class="transferLinkedItem"><span class="transferLinkedDot"></span><span class="grow">${esc(nameFor(key, parent))}</span>${overridden.has(key) ? `<span class="tag">本地覆盖</span><button class="quiet" data-act="reset-override" data-id="${esc(key)}">恢复</button>` : '<span class="transferSyncState">同步中</span>'}</div>`).join("") : '<div class="transferNone">未选择同步内容</div>'}</div>`;
  }
  on("edit-inherit-links", () => {
    const current = bot();
    const draft = currentDraft(current);
    const parent = allById(draft.parentId);
    if (!parent) return;
    modal(
      "选择继承内容",
      renderChoices(parent, draft.links),
      (form) => {
        draft.links = selectedKeys(form);
        drafts.set(current.id, draft);
        closeModal();
        drawPanel();
        toast("继承内容已更新");
      },
      "应用",
    );
    const root=$('#modalBody');initializeChoiceStates(root);
    root.onchange=e=>{if(e.target.hasAttribute('data-transfer-category'))e.target.closest('.transferCategory').querySelectorAll('[name=inherit-items]').forEach(i=>i.checked=e.target.checked);initializeChoiceStates(root)};
    root.onclick=e=>{if(e.target.closest('[data-transfer-all]')){const items=[...root.querySelectorAll('[name=inherit-items]')],checked=items.some(i=>!i.checked);items.forEach(i=>i.checked=checked);initializeChoiceStates(root)}};
  });
  on("save-inherit", () => {
    const current = bot();
    const draft = currentDraft(current);
    const oldParent = allById(current.parentId);
    const nextParent = allById(draft.parentId);
    if (draft.parentId && !nextParent) {
      toast("继承来源已不存在");
      return;
    }
    if (nextParent) reconcileLinks(current, nextParent, draft.links);
    else if (oldParent) {
      current.links = [];
      current.overrides = [];
    }
    current.parentId = draft.parentId;
    drafts.delete(current.id);
    refresh();
    toast("继承关系已保存");
  });
  on("reset-override", (element) => {
    const current = bot();
    const key = element.dataset.id;
    current.overrides = current.overrides.filter((item) => item !== key);
    syncBot(current);
    refresh();
    toast("已恢复继承内容");
  });
  on("unlink", () => {
    const current = bot();
    current.parentId = "";
    current.links = [];
    current.overrides = [];
    drafts.delete(current.id);
    refresh();
    toast("已解除继承，当前定义保留");
  });
  document.addEventListener("change", (event) => {
    const target = event.target;
    const parentField =
      target.name === "inheritParent"
        ? target
        : target
            .closest('[data-name="inheritParent"]')
            ?.querySelector('input[type="hidden"]');
    if (!parentField || !$("#panelBody")?.contains(target)) return;
    const current = bot();
    const draft = currentDraft(current);
    const nextId = parentField.value;
    if (nextId === draft.parentId) return;
    const source = allById(nextId);
    draft.parentId = nextId;
    draft.links = source ? keysFor(source) : [];
    drawPanel();
  });

  panels.transfer = () =>
    `<div class="transferExportHero"><span class="transferExportIcon">${icon("archive")}</span><span><strong>Bot 定义与能力</strong><small>导出为可复用的 sbot JSON 文件</small></span></div><div class="transferExportNote">模型 API Key 会在导出文件中清空；对话、记忆和 Routine 不会包含在导出中。</div><button class="secondary full" data-act="export-bot">${icon("download")}导出 ${esc(bot().name)}</button><button class="row transferImportRow" data-act="import-bot">${icon("upload")}<span class="grow">导入 Bot<small>选择 JSON 文件并按类别导入</small></span>${icon("chevron-right")}</button>`;
  on("export-bot", () => {
    const current = bot();
    const payload = exportedDefinition(current);
    const anchor = document.createElement("a");
    anchor.href = URL.createObjectURL(
      new Blob([JSON.stringify(payload, null, 2)], {
        type: "application/json",
      }),
    );
    anchor.download = `${current.name}.sbot.json`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(anchor.href), 1000);
    toast("已导出 Bot 定义（API Key 已清空）");
  });
  on("import-bot", () => newBotDialog(server.id, "import"));

  on("delete-bot", () => {
    const current = bot();
    const children = allBots().filter((item) => item.parentId === current.id);
    const owner = ownerOf(current.id);
    confirmDelete(
      "删除 Bot？",
      `将删除「${current.name}」${children.length ? `；其直接继承者「${children.map((item) => item.name).join("、")}」保留当前定义并解除继承` : ""}。`,
      () => {
        syncInheritance();
        for (const child of children) {
          child.parentId = "";
          child.links = [];
          child.overrides = [];
        }
        const index = owner.bots.indexOf(current);
        owner.bots.splice(index, 1);
        if (owner.active === current.id)
          owner.active =
            owner.bots[Math.min(index, owner.bots.length - 1)]?.id || "";
        drafts.delete(current.id);
        selectBot(owner.active);
      },
    );
  });
})();
