/* OwnCord invite page: GET /invite/<code>. Builds the owncord:// link that
   opens the app with the invite filled in. It never carries a certificate
   fingerprint: this page may be loaded over a certificate nobody has checked
   yet, so the app's usual certificate check stays in place. */
(function () {
  "use strict";
  var CODE = /^[A-Za-z0-9_-]{4,64}$/;

  function byId(id) {
    return document.getElementById(id);
  }

  function inviteCode() {
    var parts = location.pathname.split("/");
    var raw = "";
    try {
      raw = decodeURIComponent(parts[parts.length - 1] || "");
    } catch (e) {
      raw = "";
    }
    return CODE.test(raw) ? raw : "";
  }

  function appLink(code) {
    return (
      "owncord://invite/" + encodeURIComponent(code) + "?host=" + encodeURIComponent(location.host)
    );
  }

  function showServer(info) {
    if (!info || typeof info.name !== "string" || info.name === "") return;
    byId("title").textContent = "Join " + info.name;
    document.title = "Join " + info.name + " on OwnCord";
    byId("sub").textContent = "You were invited to " + info.name + ", an OwnCord chat server.";
    if (info.browser_client_enabled === true) {
      var browser = byId("useBrowser");
      browser.href = "/?invite=" + encodeURIComponent(inviteCode());
      browser.hidden = false;
    }
  }

  function downloadHint() {
    var ua = navigator.userAgent || "";
    if (/Android/i.test(ua))
      return "Get the Android app (.apk) from the download page, then come back here and press Open in OwnCord.";
    if (/iPhone|iPad|iPod/i.test(ua))
      return "There is no iPhone app yet. Use it in this browser if the server allows it, or join from a computer.";
    return "";
  }

  var code = inviteCode();
  if (!code) {
    byId("title").textContent = "This invite link is broken";
    byId("sub").textContent = "Ask the person who sent it for a new one.";
    document.querySelectorAll(".step, .manual").forEach(function (el) {
      el.hidden = true;
    });
    return;
  }
  byId("openApp").href = appLink(code);
  byId("code").textContent = code;
  byId("address").textContent = location.host;
  var hint = downloadHint();
  if (hint) byId("downloadHint").textContent = hint;

  fetch("/api/v1/server-info", { credentials: "omit", headers: { Accept: "application/json" } })
    .then(function (r) {
      return r.ok ? r.json() : null;
    })
    .then(showServer)
    .catch(function () {});
})();
