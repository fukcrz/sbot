(() => {
  Object.assign(panelTitles, {
    routines: "Routine",
    heartbeat: "心跳",
    runs: "运行记录",
  });
  window.seedAutomation = (b) => {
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
  };
  const stateTag = (s) => `<span class="tag">${esc(s)}</span>`;
  panels.routines = () => {
    const b = bot();
    return (
      (b.routines.length
        ? `<div class="group">${b.routines.map((r) => `<button class="row" data-act="edit-routine" data-id="${r.id}">${icon("calendar-clock")}<span class="grow">${esc(r.name)}<small>${esc(r.schedule)}</small></span>${r.enabled ? "" : stateTag("已暂停")}${icon("chevron-right")}</button>`).join("")}</div>`
        : `<div class="empty">暂无 Routine</div>`) +
      `<button class="secondary" data-act="edit-routine">${icon("plus")}添加 Routine</button><div class="group">${row("runs", "history", "运行记录", b.history.length)}</div>`
    );
  };
  on("edit-routine", (x) => {
    const b = bot(),
      r = b.routines.find((r) => r.id === x.dataset.id),
      v = r || { enabled: true };
    modal(
      r ? "编辑 Routine" : "添加 Routine",
      input("名称", "name", v.name, "text", true) +
        input("时间", "schedule", v.schedule || "每天 09:00", "text", true) +
        `<label class="field"><span>内容</span><textarea name="prompt" class="editor" required>${esc(v.prompt)}</textarea></label><label class="check"><input type="checkbox" name="enabled" ${v.enabled ? "checked" : ""}>启用</label>` +
        (r
          ? `<button class="secondary" id="runRoutine">${icon("play")}立即运行</button><button class="quiet danger" id="removeRoutine">删除 Routine</button>`
          : ""),
      (form) => {
        const d = new FormData(form),
          next = {
            id: v.id || uid(),
            ...Object.fromEntries(d),
            enabled: d.has("enabled"),
          };
        if (r) b.routines.splice(b.routines.indexOf(r), 1, next);
        else b.routines.push(next);
      },
    );
    if (r) {
      $("#runRoutine").onclick = () => {
        b.history.unshift({
          id: uid(),
          time: "今天 " + clock(),
          title: r.name,
          status: "运行中",
        });
        closeModal();
        refresh();
        toast("已开始运行 " + r.name);
      };
      $("#removeRoutine").onclick = () =>
        confirmDelete("删除 Routine？", `将删除「${r.name}」。`, () => {
          b.routines.splice(b.routines.indexOf(r), 1);
          refresh();
        });
    }
  });
  panels.heartbeat = () => {
    const h = bot().heartbeat;
    return (
      `<label class="check"><input type="checkbox" id="hbOn" ${h.enabled ? "checked" : ""}>定期唤醒检查待办</label>` +
      select(
        "间隔",
        "minutes",
        [15, 30, 60, 120, 240].map((m) => [
          String(m),
          m < 60 ? m + " 分钟" : m / 60 + " 小时",
        ]),
        String(h.minutes),
      ) +
      `<button class="primary" data-act="save-heartbeat">保存</button>`
    );
  };
  on("save-heartbeat", () => {
    const h = bot().heartbeat;
    h.enabled = $("#hbOn").checked;
    h.minutes = +$("#panelBody [name=minutes]").value;
    refresh();
    toast("已保存");
  });
  panels.runs = () => {
    const list = bot().history;
    return list.length
      ? `<div class="group">${list.map((h) => `<div class="row">${icon(h.status === "失败" ? "circle-x" : h.status === "运行中" ? "loader" : "circle-check")}<span class="grow">${esc(h.title)}<small>${esc(h.time)}</small></span>${stateTag(h.status)}</div>`).join("")}</div>`
      : `<div class="empty">暂无运行记录</div>`;
  };
})();
