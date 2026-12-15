(function (root) {
  "use strict";

  const READ_KEY = "tightcoil-learn-read";

  function loadReadSet() {
    try {
      const raw = JSON.parse(root.localStorage.getItem(READ_KEY) || "[]");
      return new Set(Array.isArray(raw) ? raw : []);
    } catch (e) {
      return new Set();
    }
  }

  function saveReadSet(set) {
    try {
      root.localStorage.setItem(READ_KEY, JSON.stringify(Array.from(set)));
    } catch (e) {}
  }

  function computeProgress(chapters, readSet) {
    const list = Array.isArray(chapters) ? chapters : [];
    const readCount = list.filter((c) => readSet && readSet.has(c.id)).length;
    return { readCount, total: list.length, pct: list.length ? Math.round((readCount / list.length) * 100) : 0 };
  }

  function filterChapters(chapters, query) {
    const q = String(query || "").trim().toLowerCase();
    if (!q) return chapters || [];
    return (chapters || []).filter((c) =>
      String(c.title || "").toLowerCase().includes(q)
      || String(c.body || "").toLowerCase().includes(q)
      || (c.takeaways || []).some((t) => String(t).toLowerCase().includes(q))
    );
  }

  const API = {
    loadReadSet,
    saveReadSet,
    computeProgress,
    filterChapters,
  };

  root.TightCoilLearn = API;
  if (typeof module === "object" && module.exports) {
    module.exports = API;
  }
})(typeof window !== "undefined" ? window : globalThis);
