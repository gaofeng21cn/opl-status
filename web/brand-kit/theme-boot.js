(function () {
  var SUBS = { www: 1, cloud: 1, workspace: 1, gateway: 1, link: 1, remote: 1, mailx: 1, desk: 1, netfleet: 1, status: 1 };
  function cookieDomain(host) {
    var h = (host || "").toLowerCase();
    if (!h || h === "localhost" || /\.localhost$|\.github\.io$|\.run\.app$|\.workers\.dev$/.test(h) || /^[0-9.]+$/.test(h) || h.indexOf(":") !== -1) {
      return "";
    }
    var p = h.split(".");
    if (p.length >= 3 && SUBS[p[0]]) return "." + p.slice(1).join(".");
    if (p.length === 2) return "." + h;
    return "";
  }
  function writeRootCookie(name, val) {
    var dom = cookieDomain(location.hostname);
    var domPart = dom ? "; Domain=" + dom : "";
    var sec = dom || location.protocol === "https:" ? "; Secure" : "";
    document.cookie = name + "=" + val + domPart + "; Path=/; Max-Age=31536000; SameSite=Lax" + sec;
  }
  function normLang(v) {
    if (!v) return null;
    var t = String(v).trim().toLowerCase();
    if (t === "en" || t.indexOf("en-") === 0) return "en";
    if (t === "zh" || t === "zh-cn" || t.indexOf("zh-") === 0) return "zh-CN";
    return null;
  }
  function sysLang() {
    try {
      var list = (typeof navigator !== "undefined" && navigator.languages && navigator.languages.length)
        ? navigator.languages
        : (typeof navigator !== "undefined" && navigator.language ? [navigator.language] : []);
      for (var i = 0; i < list.length; i++) {
        var raw = String(list[i] || "").trim().replace(/_/g, "-").toLowerCase();
        if (!raw) continue;
        return (raw === "zh" || raw.indexOf("zh-") === 0) ? "zh-CN" : "en";
      }
    } catch (_) {}
    return "zh-CN";
  }
  try {
    var m = (document.cookie || "").match(/(?:^|;\s*)opl_theme=(light|dark|system)(?:;|$)/);
    var c = m ? m[1] : null;
    var s = null;
    if (c === "light" || c === "dark") {
      s = c;
      try { localStorage.setItem("opl-theme", c); } catch (_) {}
    } else if (c === "system") {
      try {
        localStorage.removeItem("opl-theme");
        localStorage.removeItem("color-scheme");
      } catch (_) {}
    } else {
      try {
        s = localStorage.getItem("opl-theme") || localStorage.getItem("color-scheme") || localStorage.getItem("opl-netfleet-cloud-theme");
        if (s === "light" || s === "dark") {
          localStorage.setItem("opl-theme", s);
          writeRootCookie("opl_theme", s);
        }
      } catch (_) {}
    }
    var d = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    var eff = s === "light" || s === "dark" ? s : (d ? "dark" : "light");
    document.documentElement.dataset.theme = eff;
    var meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) {
      meta.content = s === "light" || s === "dark" ? s : "light dark";
    }
  } catch (_) {}

  try {
    var qm = (location.search || "").match(/[?&]lang=([^&#]+)/);
    var ql = qm ? normLang(decodeURIComponent(qm[1])) : null;
    var lm = (document.cookie || "").match(/(?:^|;\s*)opl_lang=([^;]+)(?:;|$)/);
    var cl = lm ? normLang(decodeURIComponent(lm[1])) : null;
    var lang = ql || cl;
    if (!lang) {
      try { lang = normLang(localStorage.getItem("opl-lang")); } catch (_) {}
      if (lang) writeRootCookie("opl_lang", lang);
    } else {
      try { localStorage.setItem("opl-lang", lang); } catch (_) {}
      if (ql) writeRootCookie("opl_lang", ql);
    }
    var finalLang = lang || sysLang();
    document.documentElement.lang = finalLang;
    document.documentElement.dataset.lang = finalLang;
  } catch (_) {}
})();
