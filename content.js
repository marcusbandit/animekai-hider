const STORAGE_KEY = "hiddenJp";
const ENABLED_KEY = "hideEnabled";

let hidden = new Set();
let enabled = true;
let toggleBar = null;

async function init() {
  const data = await browser.storage.local.get([STORAGE_KEY, ENABLED_KEY]);
  hidden = new Set(data[STORAGE_KEY] || []);
  enabled = data[ENABLED_KEY] !== false;

  addToggle();
  decorate();

  // Watch for lazy-loaded items being inserted into the latest-updates section.
  const target = document.getElementById("latest-updates") || document.body;
  new MutationObserver(() => decorate()).observe(target, {
    childList: true,
    subtree: true,
  });

  // React to changes made from another tab.
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[STORAGE_KEY]) {
      hidden = new Set(changes[STORAGE_KEY].newValue || []);
    }
    if (changes[ENABLED_KEY]) {
      enabled = changes[ENABLED_KEY].newValue !== false;
    }
    updateToggleUi();
    apply();
  });
}

function decorate() {
  const root = document.querySelector("#latest-updates .tab-body");
  if (!root) return;

  for (const item of root.querySelectorAll(".aitem")) {
    const titleEl = item.querySelector(".title[data-jp]");
    if (!titleEl) continue;
    const jp = titleEl.dataset.jp;

    if (!item.querySelector(".akh-hide-btn")) {
      const btn = document.createElement("button");
      btn.className = "akh-hide-btn";
      btn.textContent = "×";
      btn.title = `Hide "${jp}"`;
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        hidden.add(jp);
        save();
        apply();
        updateToggleUi();
      });
      const inner = item.querySelector(".inner") || item;
      inner.appendChild(btn);
    }
  }
  apply();
}

function apply() {
  const items = document.querySelectorAll("#latest-updates .aitem");
  items.forEach((item) => {
    const jp = item.querySelector(".title[data-jp]")?.dataset.jp;
    const shouldHide = enabled && jp && hidden.has(jp);
    item.classList.toggle("akh-hidden", shouldHide);
  });
}

function save() {
  browser.storage.local.set({ [STORAGE_KEY]: [...hidden] });
}

function addToggle() {
  if (toggleBar) return;
  toggleBar = document.createElement("div");
  toggleBar.id = "akh-toggle";
  toggleBar.innerHTML = `
    <button class="akh-toggle-btn"></button>
    <span class="akh-count"></span>
    <button class="akh-manage-btn" title="Show hidden list">list</button>
  `;

  toggleBar.querySelector(".akh-toggle-btn").addEventListener("click", () => {
    enabled = !enabled;
    browser.storage.local.set({ [ENABLED_KEY]: enabled });
    updateToggleUi();
    apply();
  });

  toggleBar.querySelector(".akh-manage-btn").addEventListener("click", openManager);

  document.body.appendChild(toggleBar);
  updateToggleUi();
}

function updateToggleUi() {
  if (!toggleBar) return;
  toggleBar.querySelector(".akh-toggle-btn").textContent = enabled ? "Hiding ON" : "Hiding OFF";
  toggleBar.querySelector(".akh-toggle-btn").classList.toggle("akh-on", enabled);
  toggleBar.querySelector(".akh-count").textContent = `${hidden.size} hidden`;
}

function openManager() {
  const existing = document.getElementById("akh-manager");
  if (existing) {
    existing.remove();
    return;
  }
  const panel = document.createElement("div");
  panel.id = "akh-manager";
  const list = [...hidden].sort();
  panel.innerHTML = `
    <div class="akh-manager-head">
      <strong>Hidden titles (${list.length})</strong>
      <button class="akh-close">close</button>
    </div>
    <ul class="akh-manager-list">
      ${
        list.length
          ? list
              .map(
                (jp) =>
                  `<li><span></span><button data-jp="${escapeAttr(jp)}">unhide</button></li>`
              )
              .join("")
          : "<li><em>(none)</em></li>"
      }
    </ul>
  `;
  // Set text via textContent to avoid HTML injection.
  const items = panel.querySelectorAll(".akh-manager-list li span");
  items.forEach((span, i) => (span.textContent = list[i]));

  panel.querySelector(".akh-close").addEventListener("click", () => panel.remove());
  panel.querySelectorAll("button[data-jp]").forEach((btn) => {
    btn.addEventListener("click", () => {
      hidden.delete(btn.dataset.jp);
      save();
      apply();
      updateToggleUi();
      panel.remove();
      openManager();
    });
  });
  document.body.appendChild(panel);
}

function escapeAttr(s) {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

init();
