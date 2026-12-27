(function () {
  "use strict";

  const DISMISS_KEY = "tradematrix_pwa_install_dismissed";
  let deferredPrompt = null;

  function isStandalone() {
    return (
      (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) ||
      window.navigator.standalone === true
    );
  }

  function isIosSafari() {
    const ua = String(window.navigator.userAgent || "");
    return /iphone|ipad|ipod/i.test(ua) && /safari/i.test(ua) && !/crios|fxios|edgios/i.test(ua);
  }

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function removeBanner() {
    const cur = document.getElementById("pwaInstallBar");
    if (cur) cur.remove();
  }

  function renderInstallButton(mode) {
    if (isStandalone()) return;
    try {
      if (sessionStorage.getItem(DISMISS_KEY) === "1") return;
    } catch (e) {}
    if (document.getElementById("pwaInstallBar")) return;

    const wrap = el("div", "pwa-install-bar");
    wrap.id = "pwaInstallBar";
    wrap.style.cssText =
      "position:fixed;left:12px;bottom:calc(78px + env(safe-area-inset-bottom, 0px));z-index:1101;display:flex;align-items:center;gap:4px;font-family:inherit;font-size:12px;";
    if (window.matchMedia && window.matchMedia("(min-width: 1025px)").matches) {
      wrap.style.bottom = "12px";
    }

    const btn = el("button", "pwa-install-btn", "Install App");
    btn.type = "button";
    btn.style.cssText =
      "cursor:pointer;border:1px solid #0f172a;border-radius:999px;padding:6px 12px;font-weight:700;background:#ffd43b;color:#0f172a;box-shadow:0 3px 10px rgba(0,0,0,.18);";

    const tip = el(
      "div",
      "pwa-install-tip",
      "iPhone Safari: tap Share (square with arrow) then 'Add to Home Screen'."
    );
    tip.hidden = true;
    tip.style.cssText =
      "position:absolute;left:0;bottom:38px;width:240px;padding:8px 10px;border-radius:10px;background:#fff;color:#0f172a;border:1px solid #cbd5e1;box-shadow:0 6px 20px rgba(0,0,0,.16);font-size:11px;line-height:1.4;";

    const closeBtn = el("button", "pwa-install-close", "×");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "Dismiss install button");
    closeBtn.style.cssText =
      "cursor:pointer;border:1px solid #cbd5e1;border-radius:999px;width:24px;height:24px;padding:0;line-height:1;background:#fff;color:#334155;font-weight:700;box-shadow:0 2px 6px rgba(0,0,0,.12);";

    btn.addEventListener("click", async function () {
      if (mode === "prompt" && deferredPrompt) {
        deferredPrompt.prompt();
        const choice = await deferredPrompt.userChoice.catch(() => null);
        deferredPrompt = null;
        if (choice && choice.outcome === "accepted") {
          removeBanner();
        }
      } else {
        tip.hidden = !tip.hidden;
      }
    });

    closeBtn.addEventListener("click", function () {
      try {
        sessionStorage.setItem(DISMISS_KEY, "1");
      } catch (e) {}
      removeBanner();
    });

    wrap.appendChild(btn);
    wrap.appendChild(closeBtn);
    wrap.appendChild(tip);
    document.body.appendChild(wrap);
  }

  window.addEventListener("beforeinstallprompt", function (e) {
    e.preventDefault();
    deferredPrompt = e;
    renderInstallButton("prompt");
  });

  window.addEventListener("appinstalled", function () {
    deferredPrompt = null;
    removeBanner();
  });

  function initFallback() {
    if (isStandalone()) return;
    if (deferredPrompt) {
      renderInstallButton("prompt");
      return;
    }
    if (isIosSafari()) {
      renderInstallButton("ios");
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () {
      setTimeout(initFallback, 800);
    });
  } else {
    setTimeout(initFallback, 800);
  }
})();
