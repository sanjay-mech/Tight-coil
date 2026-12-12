(function (root) {
  "use strict";

  function getDisclaimer() {
    return (
      (root.TightCoilAlerts && root.TightCoilAlerts.EXPORT_DISCLAIMER) ||
      "Educational only. Not financial advice. Not SEBI-registered."
    );
  }

  function sanitizeFilename(name, ext) {
    const clean = String(name || "tightcoil-export")
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "");
    const e = String(ext || "txt").replace(/[^a-z0-9]/gi, "").toLowerCase();
    return `${clean || "tightcoil-export"}.${e}`;
  }

  function todayIso() {
    if (root.TightCoilAlerts && typeof root.TightCoilAlerts.formatIstYmd === "function") {
      return root.TightCoilAlerts.formatIstYmd(new Date());
    }
    return new Date().toISOString().slice(0, 10);
  }

  async function writeClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }

  function triggerDownload(content, mime, filename) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function flashButton(btnEl, label) {
    if (!btnEl) return;
    const orig = btnEl.dataset.origLabel || btnEl.textContent;
    btnEl.dataset.origLabel = orig;
    btnEl.textContent = label;
    clearTimeout(btnEl._flashTimer);
    btnEl._flashTimer = setTimeout(() => {
      btnEl.textContent = orig;
    }, 1500);
  }

  function toastInfo(title) {
    if (root.TightCoilAlerts && typeof root.TightCoilAlerts.showToast === "function") {
      root.TightCoilAlerts.showToast(title, getDisclaimer());
    }
  }

  function normalizeList(symbols, withExchange) {
    const seen = new Set();
    const out = [];
    for (const raw of symbols || []) {
      const s = String(raw || "").trim().toUpperCase();
      if (!s || seen.has(s)) continue;
      seen.add(s);
      if (withExchange) {
        out.push(s.includes(":") || s.endsWith(".BO") ? s : `NSE:${s}`);
      } else {
        out.push(s);
      }
    }
    return out;
  }

  async function copySymbols(symbols, btnEl) {
    const list = normalizeList(symbols, false);
    if (!list.length) return false;
    try {
      await writeClipboard(list.join(","));
      flashButton(btnEl, `Copied ${list.length}`);
      toastInfo(`Copied ${list.length} symbols`);
      return true;
    } catch (e) {
      return false;
    }
  }

  async function copyForTradingView(symbols, btnEl) {
    const list = normalizeList(symbols, true);
    if (!list.length) return false;
    try {
      await writeClipboard(list.join(","));
      flashButton(btnEl, `Copied ${list.length}`);
      toastInfo(`Copied ${list.length} TradingView symbols`);
      return true;
    } catch (e) {
      return false;
    }
  }

  function buildTradingViewTxt(groups) {
    const lines = [];
    if (Array.isArray(groups) && groups.length && typeof groups[0] === "object" && Array.isArray(groups[0].symbols)) {
      for (const g of groups) {
        const syms = normalizeList(g.symbols, true);
        if (!syms.length) continue;
        const header = String(g.industry || g.name || "Other").trim();
        lines.push(`### ${header}`);
        syms.forEach((s) => lines.push(s));
      }
    } else {
      const syms = normalizeList(groups, true);
      if (!syms.length) return "";
      lines.push("### Tight-Coil Watchlist");
      syms.forEach((s) => lines.push(s));
    }
    return lines.length ? `${lines.join("\n")}\n` : "";
  }

  function downloadTradingViewTxt(groups, filenameBase) {
    const content = buildTradingViewTxt(groups);
    if (!content) return false;
    const fname = sanitizeFilename(`${filenameBase || "tightcoil-tv"}-${todayIso()}`, "txt");
    triggerDownload(content, "text/plain;charset=utf-8;", fname);
    toastInfo(`Downloaded ${fname}`);
    return true;
  }

  function escapeCsv(v) {
    const s = String(Array.isArray(v) ? v.join(";") : (v ?? ""));
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  function buildCsvContent(cols, rows) {
    if (!rows || !rows.length) return "";
    const lines = [
      cols.join(","),
      ...rows.map((r) => cols.map((c) => escapeCsv(r[c])).join(",")),
      `# ${getDisclaimer()}`,
    ];
    return lines.join("\n");
  }

  function downloadCsv(cols, rows, filenameBase) {
    const content = buildCsvContent(cols, rows);
    if (!content) return false;
    const fname = sanitizeFilename(`${filenameBase || "tightcoil-export"}-${todayIso()}`, "csv");
    triggerDownload(content, "text/csv;charset=utf-8;", fname);
    return true;
  }

  function renderToolbarHtml(prefix) {
    return `
      <div class="tc-export-bar" data-export-bar="${prefix}">
        <button type="button" class="press btn-sm" data-exp-act="copy-sym">Copy symbols</button>
        <button type="button" class="press btn-sm" data-exp-act="copy-tv">Copy for TradingView</button>
        <button type="button" class="press btn-sm" data-exp-act="dl-txt">Download .txt for TradingView</button>
        <button type="button" class="press btn-sm" data-exp-act="dl-csv">Download CSV</button>
      </div>`;
  }

  function bindToolbar(containerEl, getPayload) {
    if (!containerEl) return;
    containerEl.querySelectorAll("[data-exp-act]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const p = getPayload();
        if (!p) return;
        const act = btn.getAttribute("data-exp-act");
        if (act === "copy-sym") copySymbols(p.symbols || [], btn);
        else if (act === "copy-tv") copyForTradingView(p.symbols || [], btn);
        else if (act === "dl-txt") downloadTradingViewTxt(p.tvGroups || p.symbols || [], p.baseName || "tightcoil");
        else if (act === "dl-csv") downloadCsv(p.cols || [], p.rows || [], p.baseName || "tightcoil");
      });
    });
  }

  root.TightCoilExports = {
    getDisclaimer,
    sanitizeFilename,
    normalizeList,
    escapeCsv,
    buildTradingViewTxt,
    buildCsvContent,
    copySymbols,
    copyForTradingView,
    downloadTradingViewTxt,
    downloadCsv,
    renderToolbarHtml,
    bindToolbar,
  };
  if (typeof module === "object" && module.exports) {
    module.exports = root.TightCoilExports;
  }
})(typeof window !== "undefined" ? window : globalThis);
