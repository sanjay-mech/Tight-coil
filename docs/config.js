// Public runtime configuration for Tight-Coil static frontend (never put secrets here).
window.TIGHTCOIL_CONFIG = {
  // Optional: Google Analytics 4 Measurement ID (e.g. "G-XXXXXXXXXX") using your Gmail/Google account
  gaId: "",
  // Cloudflare Worker URL for D1 analytics & instant promo updates
  apiBase: "https://tightcoil-admin-api.sanjayjd44.workers.dev",
  // Public display of NSE-derived EOD F&O Open Interest (enabled by owner for EOD view)
  PUBLIC_OI_ENABLED: true,
  // Public CSV export of derived OI tables (default OFF for public site; owner-only)
  PUBLIC_OI_CSV_ENABLED: false,
};
