(function () {
  if (!window.FTDP || typeof window.FTDP.init !== "function") return;
  var gpc = Boolean(window.navigator && window.navigator.globalPrivacyControl === true);
  var savedChoice = "";
  try {
    savedChoice = window.localStorage.getItem("ftdp_consent_choice") || "";
  } catch (_e) {
    savedChoice = "";
  }
  var initialConsent = !gpc && savedChoice === "accepted" ? "11" : "0";
  window.FTDP.init({
    endpoint: "https://ftdp-node-production.up.railway.app",
    deploymentId: "0x57e3e119e240586aa9d5b88764b03dfe3f4abbb2fa73de0c6af175db24587275",
    namespace: "fairtradedata.org",
    consentFlags: initialConsent,
    payoutRail: "solana-usdc",
    contributorSolanaWallet: "dga7yi2pqYoMghGa21GrikdGiHNXZirx9gKSHfGRFmr",
    autoCapture: { pageViews: true, clicks: true, scrollDepth: true, forms: false, cookies: false, ecommerce: true },
    compliance: {
      plan: "free-community",
      policyVersion: "2026-04",
      jurisdiction: "AUTO",
      defaultListSlug: "default-contacts"
    }
  });
})();
