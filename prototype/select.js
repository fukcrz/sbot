(() => {
  let active;
  function close() {
    if (!active) return;
    const { root, menu, button } = active;
    root.classList.remove("open");
    button.ariaExpanded = "false";
    menu.remove();
    active = null;
  }
  function labelFor([id, text]) {
    const b = allBots().find((b) => b.id === id);
    return (b ? avatarHTML(b) : "") + `<span class="cut">${esc(text)}</span>`;
  }
  window.customSelect = (label, name, options, current, searchable = true) => {
    const selected = options.find(([v]) => String(v) === String(current)) ||
      options[0] || ["", ""];
    return `<div class="customSelect" data-name="${esc(name)}" data-searchable="${searchable}" data-options="${esc(JSON.stringify(options))}"><input type="hidden" name="${esc(name)}" value="${esc(selected[0])}"><button type="button" class="selectTrigger" aria-haspopup="listbox" aria-expanded="false" aria-label="${esc(label)}" ${options.length ? "" : "disabled"}><span class="selectedLabel line">${labelFor(selected)}</span>${icon("chevron-down")}</button></div>`;
  };
  function open(button) {
    const root = button.parentElement,
      field = root.querySelector("input"),
      options = JSON.parse(root.dataset.options),
      searchable = root.dataset.searchable === "true",
      menu = document.createElement("div");
    menu.className = "selectMenu";
    menu.setAttribute("role", "listbox");
    menu.innerHTML =
      (searchable && options.length >= 5
        ? '<input type="search" placeholder="搜索" aria-label="搜索选项">'
        : "") +
      options
        .map((o, i) => {
          const selected = String(o[0]) === field.value;
          return `<button type="button" role="option" aria-selected="${selected}" data-index="${i}">${labelFor(o)}${selected ? icon("check") : ""}</button>`;
        })
        .join("");
    root.append(menu);
    root.classList.add("open");
    button.ariaExpanded = "true";
    active = { root, menu, button, y: button.getBoundingClientRect().top };
    icons();
    const r = button.getBoundingClientRect(),
      z = button.currentCSSZoom || 1,
      above =
        r.top > innerHeight - r.bottom &&
        innerHeight - r.bottom < menu.offsetHeight * z + 16;
    Object.assign(menu.style, {
      width: r.width / z + "px",
      left: r.left / z + "px",
      maxHeight:
        Math.min(315, ((above ? r.top : innerHeight - r.bottom) - 12) / z) +
        "px",
      [above ? "bottom" : "top"]:
        (above ? innerHeight - r.top : r.bottom) / z + 5 + "px",
    });
    const search = menu.querySelector("input");
    if (search)
      search.oninput = () => {
        for (const item of menu.querySelectorAll("button"))
          item.hidden = !item.textContent
            .toLowerCase()
            .includes(search.value.toLowerCase());
      };
    (
      search ||
      menu.querySelector("[aria-selected=true]") ||
      menu.querySelector("button")
    ).focus({ preventScroll: true });
    menu.onclick = (e) => {
      const item = e.target.closest("button");
      if (!item) return;
      const o = options[item.dataset.index];
      field.value = o[0];
      button.querySelector(".selectedLabel").innerHTML = labelFor(o);
      close();
      button.focus({ preventScroll: true });
      for (const type of ["input", "change"])
        field.dispatchEvent(new Event(type, { bubbles: true }));
    };
  }
  document.addEventListener("click", (e) => {
    const b = e.target.closest(".selectTrigger");
    if (active?.menu.contains(e.target)) return;
    const same = b === active?.button;
    close();
    if (b && !same) open(b);
  });
  document.addEventListener(
    "keydown",
    (e) => {
      if (!active) return;
      const { menu, button } = active;
      if (["Escape", "Tab"].includes(e.key)) {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
        }
        close();
        button.focus();
        return;
      }
      const items = [...menu.querySelectorAll("button:not([hidden])")];
      if (e.key === "Enter" && e.target.matches("input")) {
        e.preventDefault();
        items[0]?.click();
      }
      if (["ArrowDown", "ArrowUp"].includes(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        const i = items.indexOf(document.activeElement);
        items[
          (i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length
        ]?.focus();
      }
    },
    true,
  );
  document.addEventListener(
    "scroll",
    (e) => {
      if (
        active &&
        Math.abs(active.button.getBoundingClientRect().top - active.y) > 1
      )
        close();
    },
    true,
  );
  window.addEventListener("resize", close);
  document.addEventListener("close", close, true);
  on("dismiss-settings", () => $("#settingsModal").close());
})();
