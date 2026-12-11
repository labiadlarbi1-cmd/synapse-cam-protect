/**
 * Synapse CAM Protect v3.1 — Moteur de navigation Télécommande TV 5 touches (D-Pad)
 * Haut / Bas / Gauche / Droite / OK / Retour — Zéro mode souris, zéro blocage possible.
 */
window.SynapseDpad = (() => {
  const FOCUSABLE = 'button:not([disabled]), a[href], [tabindex="0"], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled])';

  function isVisible(el) {
    if (!el || el.offsetParent === null) return false;
    const style = window.getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none") return false;
    const r = el.getBoundingClientRect();
    return r.width > 4 && r.height > 4;
  }

  function getActiveScope() {
    const overlays = [
      document.getElementById("fallOverlay"),
      document.getElementById("ecoCurtain"),
      document.getElementById("camOptionsModal"),
      document.getElementById("addCamModal"),
      document.getElementById("emergencyModal"),
      document.getElementById("partyQrBigModal"),
      document.getElementById("shareModal"),
      document.getElementById("fullscreenModal"),
    ];
    for (const o of overlays) {
      if (o && o.classList.contains("open")) return o;
    }
    return document.querySelector(".screen.active") || document.body;
  }

  function getCandidates(scope) {
    return Array.from(scope.querySelectorAll(FOCUSABLE)).filter(isVisible);
  }

  function focusFirst(scopeEl) {
    const scope = scopeEl || getActiveScope();
    const list = getCandidates(scope);
    if (list.length) {
      list[0].focus({ preventScroll: false });
      return list[0];
    }
    return null;
  }

  function move(dir) {
    const scope = getActiveScope();
    const list = getCandidates(scope);
    if (!list.length) return false;

    const cur = document.activeElement;
    if (!cur || !scope.contains(cur) || !isVisible(cur)) {
      list[0].focus();
      list[0].scrollIntoView({ block: "nearest", inline: "nearest" });
      return true;
    }

    const r0 = cur.getBoundingClientRect();
    const cx0 = r0.left + r0.width / 2;
    const cy0 = r0.top + r0.height / 2;

    let best = null;
    let bestScore = Infinity;

    for (const el of list) {
      if (el === cur) continue;
      const r = el.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const dx = cx - cx0;
      const dy = cy - cy0;

      let primary = 0, secondary = 0;
      if (dir === "up") {
        if (dy >= -4) continue;
        primary = -dy; secondary = Math.abs(dx);
      } else if (dir === "down") {
        if (dy <= 4) continue;
        primary = dy; secondary = Math.abs(dx);
      } else if (dir === "left") {
        if (dx >= -4) continue;
        primary = -dx; secondary = Math.abs(dy);
      } else if (dir === "right") {
        if (dx <= 4) continue;
        primary = dx; secondary = Math.abs(dy);
      }

      const score = primary + secondary * 2.5;
      if (score < bestScore) {
        bestScore = score;
        best = el;
      }
    }

    if (best) {
      best.focus();
      best.scrollIntoView({ block: "nearest", inline: "nearest" });
      return true;
    }
    return false;
  }

  document.addEventListener("keydown", (e) => {
    const tag = (document.activeElement && document.activeElement.tagName || "").toUpperCase();
    const isTextInput = (tag === "INPUT" && !["checkbox", "button", "submit"].includes(document.activeElement.type)) || tag === "TEXTAREA";

    if (e.key === "ArrowUp") {
      e.preventDefault();
      move("up");
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      move("down");
    } else if (e.key === "ArrowLeft" && !isTextInput) {
      e.preventDefault();
      move("left");
    } else if (e.key === "ArrowRight" && !isTextInput) {
      e.preventDefault();
      move("right");
    } else if ((e.key === "Enter" || e.key === " ") && document.activeElement) {
      if (document.activeElement.classList.contains("cam-tile")) {
        e.preventDefault();
        document.activeElement.click();
      }
    } else if (e.key === "Escape") {
      if (typeof window.onSynapseBackPressed === "function") {
        if (window.onSynapseBackPressed()) e.preventDefault();
      }
    }
  });

  return { focusFirst, move, getActiveScope, getCandidates };
})();
