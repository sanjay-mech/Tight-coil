// Public runtime configuration for Tight-Coil static frontend (never put secrets here).
window.TIGHTCOIL_CONFIG = {
  // Optional: Google Analytics 4 Measurement ID (e.g. "G-XXXXXXXXXX") using your Gmail/Google account
  gaId: "",
  // Cloudflare Worker URL for D1 analytics & instant promo updates
  apiBase: "https://tightcoil-admin-api.sanjayjd44.workers.dev",
  // Public display of NSE-derived F&O Open Interest is disabled by default until redistribution permission is confirmed
  PUBLIC_OI_ENABLED: false,
};
