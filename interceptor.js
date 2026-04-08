// Runs in the page's MAIN world at document_start so we can wrap fetch and
// XMLHttpRequest before any of the site's scripts use them. Captured URLs are
// posted back to the content script via window.postMessage.
(function () {
  if (window.__akhInjected) return;
  window.__akhInjected = true;

  /* ---------- Anti-anti-devtools ---------- */
  // The site reloads itself / clears the console when it thinks devtools is
  // open. Neutralize the most common mechanisms here at document_start so
  // the site's scripts can't kick the user out while debugging.

  // 1) Block location.reload() so detection routines that call it can't
  //    bounce the page. We leave assign/replace alone so legitimate
  //    navigation (clicking links, etc.) still works.
  const blockedReload = function () {
    /* swallowed */
  };
  try {
    Object.defineProperty(window.location, "reload", {
      configurable: true,
      writable: true,
      value: blockedReload,
    });
  } catch (e) {}
  try {
    Object.defineProperty(Location.prototype, "reload", {
      configurable: true,
      writable: true,
      value: blockedReload,
    });
  } catch (e) {}

  // 2) Some detectors use console.clear() to wipe their tracks each tick.
  //    Make it a no-op so we can actually read the log.
  try {
    const noop = function () {};
    console.clear = noop;
    // Also stub out any "debug" methods that might be used to trigger
    // a debugger pause in a tight loop via console.profile / clear chains.
    if (console.debug && typeof console.debug === "function") {
      // leave debug working — only clear is dangerous.
    }
  } catch (e) {}

  // 3) Many anti-devtools loops use setInterval with a `debugger;` statement
  //    inside an anonymous function. We can't strip the keyword, but we can
  //    suppress the most common "size-of-window" detection check by lying
  //    about the dimensions. Both inner and outer report the same value so
  //    `outer - inner > threshold` always returns 0.
  try {
    const w = window;
    Object.defineProperty(w, "outerWidth", {
      configurable: true,
      get: function () { return w.innerWidth; },
    });
    Object.defineProperty(w, "outerHeight", {
      configurable: true,
      get: function () { return w.innerHeight; },
    });
  } catch (e) {}

  /* ---------- AJAX URL capture ---------- */

  function notify(url) {
    try {
      window.postMessage({ __akh: true, url: String(url) }, "*");
    } catch (e) {}
  }

  try {
    const origOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url) {
      try {
        if (url && String(url).indexOf("/ajax/home/items") !== -1) {
          notify(url);
        }
      } catch (e) {}
      return origOpen.apply(this, arguments);
    };
  } catch (e) {}

  try {
    const origFetch = window.fetch;
    if (origFetch) {
      window.fetch = function (input, init) {
        try {
          const url = typeof input === "string" ? input : input && input.url;
          if (url && String(url).indexOf("/ajax/home/items") !== -1) {
            notify(url);
          }
        } catch (e) {}
        return origFetch.apply(this, arguments);
      };
    }
  } catch (e) {}
})();
