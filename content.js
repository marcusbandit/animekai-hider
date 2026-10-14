const STORAGE_KEY = "hiddenJp";
const ENABLED_KEY = "hideEnabled";
const TEMPLATE_KEY = "urlTemplate";

let hidden = new Set();
let enabled = true;
let toggleBar = null;

// Pagination state
let urlTemplate = null;        // captured AJAX URL with __PAGE__ placeholder
let basePage = 1;              // page the site itself is currently showing
let lastTabSig = "";           // signature of the active tab (for change detection)
let targetCount = 12;          // detected on first render
let filling = false;           // re-entrancy guard for fill operations
let lastFailAt = 0;            // ms timestamp of last failed fetch (for cooldown)
const FAIL_COOLDOWN_MS = 60000;

// Per-page memory: page number -> Set of item keys visible on that page after
// the fill loop has run. Frozen for prior pages and only ever updated for the
// page the user is currently on. Cleared on tab switch. shownKeys() derives
// from this on demand.
let pageVisibleKeys = new Map();
let _shownCache = null;

// AJAX response cache: full URL -> result HTML string. Pages don't change
// often upstream so caching for the lifetime of the tab is safe and gives
// instant back/forward navigation. Cleared on tab switch.
const pageHtmlCache = new Map();
const PAGE_CACHE_MAX = 60;

function shownKeys() {
  if (_shownCache) return _shownCache;
  _shownCache = new Set();
  for (const [page, keys] of pageVisibleKeys.entries()) {
    if (page >= basePage) continue;
    for (const k of keys) _shownCache.add(k);
  }
  return _shownCache;
}
function invalidateShownCache() { _shownCache = null; }

async function init() {
  const data = await browser.storage.local.get([STORAGE_KEY, ENABLED_KEY, TEMPLATE_KEY]);
  hidden = new Set(data[STORAGE_KEY] || []);
  enabled = data[ENABLED_KEY] !== false;
  if (data[TEMPLATE_KEY]) {
    urlTemplate = data[TEMPLATE_KEY];
    lastTabSig = extractTabSig(urlTemplate);
  }

  listenForCapturedUrls();
  tryReadFromPerformance();
  addToggle();

  if (enabled) activate();

  // Always observe so we can react when the user re-enables and the page also
  // happens to mutate. The callback is a no-op when disabled.
  const target = document.getElementById("latest-updates") || document.body;
  new MutationObserver(() => {
    if (filling || !enabled) return;
    decorate();
    markDupsAgainstShown();
    apply();
    scheduleFill();
  }).observe(target, { childList: true, subtree: true });

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[STORAGE_KEY]) {
      hidden = new Set(changes[STORAGE_KEY].newValue || []);
    }
    if (changes[ENABLED_KEY]) {
      const next = changes[ENABLED_KEY].newValue !== false;
      if (next !== enabled) {
        enabled = next;
        if (enabled) activate();
        else deactivate();
      }
    }
    if (changes[TEMPLATE_KEY] && changes[TEMPLATE_KEY].newValue) {
      urlTemplate = changes[TEMPLATE_KEY].newValue;
    }
    updateToggleUi();
    if (enabled) {
      apply();
      scheduleFill();
    }
  });
}

function activate() {
  decorate();
  detectTargetCount();
  markDupsAgainstShown();
  apply();
  scheduleFill();
}

function deactivate() {
  // Remove every change we made to the page so it looks untouched.
  document.querySelectorAll("#latest-updates .aitem.akh-filled").forEach((el) => el.remove());
  document.querySelectorAll(".akh-hide-btn").forEach((el) => el.remove());
  document.querySelectorAll(".akh-hidden").forEach((el) => el.classList.remove("akh-hidden"));
  document.querySelectorAll("[data-akh-dup]").forEach((el) => delete el.dataset.akhDup);
  pageVisibleKeys.clear();
  invalidateShownCache();
}

/* ----------------------- AJAX URL capture ----------------------- */

function listenForCapturedUrls() {
  window.addEventListener("message", (e) => {
    if (e.source !== window) return;
    const d = e.data;
    if (!d || !d.__akh || !d.url) return;
    captureUrl(d.url);
  });
}

// Look in the performance timeline for any /ajax/home/items requests the page
// already made before our content script started running.
function tryReadFromPerformance() {
  try {
    const entries = performance.getEntriesByType("resource");
    for (let i = entries.length - 1; i >= 0; i--) {
      const u = entries[i].name;
      if (u && u.indexOf("/ajax/home/items") !== -1) {
        captureUrl(u);
        return;
      }
    }
  } catch (e) {}
}

function captureUrl(url) {
  const newTabSig = extractTabSig(url);
  let newPage = 1;
  const m = url.match(/[?&](page|pg)=(\d+)/);
  if (m) newPage = parseInt(m[2], 10);

  // Tab change -> wipe per-page memory and the AJAX cache; the catalogue
  // is a different list entirely.
  if (newTabSig !== lastTabSig) {
    pageVisibleKeys.clear();
    pageHtmlCache.clear();
  }
  lastTabSig = newTabSig;

  // basePage moved -> the cached shownKeys derivation is now stale.
  if (newPage !== basePage) invalidateShownCache();
  basePage = newPage;

  let template;
  if (m) {
    template = url.replace(/([?&])(page|pg)=\d+/, "$1$2=__PAGE__");
  } else {
    template = url + (url.indexOf("?") === -1 ? "?" : "&") + "page=__PAGE__";
  }

  if (template !== urlTemplate) {
    urlTemplate = template;
    browser.storage.local.set({ [TEMPLATE_KEY]: urlTemplate });
    lastFailAt = 0;
  }

  if (enabled) scheduleFill();
}

function extractTabSig(url) {
  if (!url) return "";
  const q = url.indexOf("?");
  if (q === -1) return url;
  return url.substring(0, q + 1) + url.substring(q + 1).replace(/&?(page|pg)=[^&]*/g, "");
}

/* ----------------------- Hide / decorate ----------------------- */

function decorate() {
  const root = document.querySelector("#latest-updates .tab-body");
  if (!root) return;
  for (const item of root.querySelectorAll(".aitem")) {
    decorateItem(item);
  }
}

function decorateItem(item) {
  const titleEl = item.querySelector(".title[data-jp]");
  if (!titleEl) return;
  const jp = titleEl.dataset.jp;
  if (item.querySelector(".akh-hide-btn")) return;

  const btn = document.createElement("button");
  btn.className = "akh-hide-btn";
  btn.textContent = "×";
  btn.title = `Hide "${jp}"`;
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    hidden.add(jp);
    save();
    // Hiding a new item invalidates the current page's recorded state and
    // every page after it (cascading promotion). Pages BEFORE current stay
    // frozen.
    invalidateFromCurrent();
    apply();
    updateToggleUi();
    scheduleFill();
  });
  // Append directly to .aitem (the card root) — NOT inside .poster (anchor
  // navigation / delegated handlers swallow the click) and NOT inside .inner
  // (touching .inner's positioning context breaks the site's own .ctrl info
  // icon). .aitem is already a positioning context for the site's children,
  // so an absolutely-positioned button drops in cleanly.
  item.appendChild(btn);
}

function itemKey(item) {
  const jp = item.querySelector(".title[data-jp]")?.dataset.jp || "";
  const href = item.querySelector("a.poster")?.getAttribute("href") || "";
  return jp + "|" + href;
}

function apply() {
  const items = document.querySelectorAll("#latest-updates .aitem");
  items.forEach((item) => {
    const jp = item.querySelector(".title[data-jp]")?.dataset.jp;
    const userHidden = enabled && jp && hidden.has(jp);
    const dup = item.dataset.akhDup === "1";
    item.classList.toggle("akh-hidden", userHidden || dup);
  });
}

// Mark items as duplicates if they were shown on a PRIOR page (derived from
// pageVisibleKeys). Items currently in the view never get marked here because
// they're on basePage, not before it.
function markDupsAgainstShown() {
  const wrap = document.querySelector("#latest-updates .aitem-wrapper");
  if (!wrap) return;
  const shown = shownKeys();
  for (const item of wrap.querySelectorAll(":scope > .aitem")) {
    if (item.classList.contains("akh-filled")) continue;
    const isDup = shown.has(itemKey(item));
    if (isDup) item.dataset.akhDup = "1";
    else if (item.dataset.akhDup) delete item.dataset.akhDup;
  }
}

function detectTargetCount() {
  const wrap = document.querySelector("#latest-updates .aitem-wrapper");
  if (!wrap) return;
  const total = wrap.querySelectorAll(":scope > .aitem").length;
  if (total > 0) targetCount = total;
}

/* ----------------------- Page memory helpers ----------------------- */

function recordCurrentPage() {
  const wrap = document.querySelector("#latest-updates .aitem-wrapper");
  if (!wrap) return;
  const keys = new Set();
  for (const item of wrap.querySelectorAll(":scope > .aitem")) {
    if (item.classList.contains("akh-hidden")) continue;
    keys.add(itemKey(item));
  }
  if (keys.size === 0) return;
  pageVisibleKeys.set(basePage, keys);
  // Records for prior pages didn't change, but the current page entry did,
  // and the cache may need to be rebuilt next time basePage shifts.
  invalidateShownCache();
}

// Drop the recorded state for the current page and every page after it.
// Used when the user hides a new item: prior pages are still valid (they
// can't be affected by hiding something on a later page), but the current
// page and any cascaded pages need to be re-derived.
function invalidateFromCurrent() {
  for (const page of [...pageVisibleKeys.keys()]) {
    if (page >= basePage) pageVisibleKeys.delete(page);
  }
  invalidateShownCache();
}

/* ----------------------- AJAX cache ----------------------- */

function cacheGet(url) {
  return pageHtmlCache.get(url);
}

function cacheSet(url, html) {
  if (pageHtmlCache.size >= PAGE_CACHE_MAX) {
    // Drop oldest entry (Map iteration is insertion order).
    const firstKey = pageHtmlCache.keys().next().value;
    pageHtmlCache.delete(firstKey);
  }
  pageHtmlCache.set(url, html);
}

// Returns { fromCache: boolean, html: string } on success, null on failure.
async function fetchPage(url) {
  const cached = cacheGet(url);
  if (cached !== undefined) {
    return { fromCache: true, html: cached };
  }
  let resp;
  try {
    resp = await fetch(url, {
      credentials: "include",
      headers: { "X-Requested-With": "XMLHttpRequest" },
    });
  } catch (e) {
    return null;
  }
  if (!resp.ok) return null;
  let data;
  try {
    data = await resp.json();
  } catch (e) {
    return null;
  }
  if (!data || data.status !== "ok" || typeof data.result !== "string") return null;
  cacheSet(url, data.result);
  return { fromCache: false, html: data.result };
}

/* ----------------------- Fill from next page ----------------------- */

let fillTimer = null;
function scheduleFill() {
  clearTimeout(fillTimer);
  fillTimer = setTimeout(fillIfNeeded, 120);
}

function visibleCount(wrap) {
  return [...wrap.querySelectorAll(":scope > .aitem")].filter(
    (it) => !it.classList.contains("akh-hidden")
  ).length;
}

async function fillIfNeeded() {
  if (!enabled || filling) return;

  const wrap = document.querySelector("#latest-updates .aitem-wrapper");
  if (!wrap) return;

  filling = true;
  try {
    const canFetch =
      urlTemplate && Date.now() - lastFailAt >= FAIL_COOLDOWN_MS;
    if (visibleCount(wrap) < targetCount && canFetch) {
      let nextPage = basePage + 1;
      let safety = 8;
      while (visibleCount(wrap) < targetCount && safety-- > 0) {
        const url = urlTemplate.replace("__PAGE__", String(nextPage));
        const result = await fetchPage(url);
        if (!result) {
          lastFailAt = Date.now();
          break;
        }

        const tmp = document.createElement("div");
        tmp.innerHTML = result.html;
        const newItems = tmp.querySelectorAll(".aitem");
        if (newItems.length === 0) break;

        const shown = shownKeys();
        for (const item of newItems) {
          const key = itemKey(item);
          const jp = item.querySelector(".title[data-jp]")?.dataset.jp || "";

          if (shown.has(key)) continue;          // already shown on a prior page
          if (alreadyOnPage(wrap, key)) continue; // already in current view
          if (jp && hidden.has(jp)) continue;     // user-hidden

          item.classList.add("akh-filled");
          wrap.appendChild(item);
          decorateItem(item);

          if (visibleCount(wrap) >= targetCount) break;
        }

        // Throttle only when we actually hit the network — cache hits are free.
        if (!result.fromCache) {
          await new Promise((r) => setTimeout(r, 250));
        }
        nextPage++;
      }
    }
  } finally {
    filling = false;
    // Always record the resulting state of the current page after fill — this
    // is the "memory" that lets backward navigation reproduce exactly what the
    // user saw the first time around.
    recordCurrentPage();
    // Warm the cache a bit ahead so next/prev feel instant.
    schedulePrefetch();
  }
}

let prefetchTimer = null;
function schedulePrefetch() {
  clearTimeout(prefetchTimer);
  prefetchTimer = setTimeout(prefetchAhead, 500);
}

async function prefetchAhead() {
  if (!enabled || filling) return;
  if (!urlTemplate) return;
  if (Date.now() - lastFailAt < FAIL_COOLDOWN_MS) return;
  // Prefetch the next 2 pages ahead — enough to make a couple clicks of
  // "next" feel instant without hammering the server.
  for (let i = 1; i <= 2; i++) {
    const p = basePage + i;
    const url = urlTemplate.replace("__PAGE__", String(p));
    if (cacheGet(url) !== undefined) continue;
    const result = await fetchPage(url);
    if (!result) {
      lastFailAt = Date.now();
      break;
    }
    await new Promise((r) => setTimeout(r, 350));
  }
}

function alreadyOnPage(wrap, key) {
  for (const it of wrap.querySelectorAll(":scope > .aitem")) {
    if (itemKey(it) === key) return true;
  }
  return false;
}

/* ----------------------- Storage / UI ----------------------- */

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
    if (enabled) activate();
    else deactivate();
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
  const items = panel.querySelectorAll(".akh-manager-list li span");
  items.forEach((span, i) => (span.textContent = list[i]));

  panel.querySelector(".akh-close").addEventListener("click", () => panel.remove());
  panel.querySelectorAll("button[data-jp]").forEach((btn) => {
    btn.addEventListener("click", () => {
      hidden.delete(btn.dataset.jp);
      save();
      // Unhiding cascades the same way: prior pages are unaffected, current
      // and after pages need to be rebuilt.
      invalidateFromCurrent();
      apply();
      updateToggleUi();
      scheduleFill();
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
