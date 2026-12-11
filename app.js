(() => {
  "use strict";

  const isAndroid = typeof window.SynapseAndroid === "object" && window.SynapseAndroid !== null;
  const DEFAULT_CLOUD_URL = isAndroid ? "https://synapse-cam-protect.onrender.com" : window.location.origin;

  const QUALITY_PRESETS = {
    "360p":  { width: 640,  height: 360,  bitrate: 320000,   scale: 2.5,  label: "Eco 360p" },
    "480p":  { width: 854,  height: 480,  bitrate: 780000,   scale: 1.8,  label: "SD 480p" },
    "720p":  { width: 1280, height: 720,  bitrate: 2200000,  scale: 1.25, label: "HD 720p" },
    "1080p": { width: 1920, height: 1080, bitrate: 5000000,  scale: 1.0,  label: "FHD 1080p" },
    "2160p": { width: 3840, height: 2160, bitrate: 14000000, scale: 1.0,  label: "4K Max" },
  };

  function genCamToken() {
    return "cam_" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function genPairCode6() {
    return String(100000 + Math.floor(Math.random() * 900000));
  }

  function formatCode6(code) {
    const d = String(code || "").replace(/[^0-9]/g, "");
    return d.length === 6 ? `${d.slice(0, 3)} ${d.slice(3)}` : (d || "--- ---");
  }

  const state = {
    role: null, // "camera" | "monitor" | "guest"
    cloudUrl: DEFAULT_CLOUD_URL,
    relays: new Map(),
    primaryRelayKey: null,
    // Caméra
    camToken: "",
    pairCode: "",
    camQuality: "720p",
    camZone: "Sécurité",
    cameraMode: "security",
    videoDevices: [],
    selectedVideoIdx: 0,
    lanHubUrl: "",
    appPowerOn: false,
    broadcasting: false,
    localRawStream: null,
    localProcessedStream: null,
    cameraPeers: new Map(),
    motionEnabled: false,
    soundEnabled: false,
    motionSens: 55,
    cryEnabled: false,
    autoLullaby: false,
    fallEnabled: false,
    privacySilhouette: false,
    teenIntervalMin: 30,
    geofenceRadius: 0,
    ecoScreen: false,
    torchOn: false,
    facingMode: "environment",
    lullaby: new window.SynapseLullabyPlayer(),
    audioCtx: null,
    analyser: null,
    audioLevel: 0,
    nativeUsbMicMode: false,
    nativeMic: { ws: null, ctx: null, proc: null, sink: null, dest: null, track: null, label: "" },
    vuTimer: null,
    analyzeTimer: null,
    telemetryTimer: null,
    teenBeaconTimer: null,
    prevFrameData: null,
    cryHoldCount: 0,
    lastAlertTs: {},
    battery: { level: null, charging: false, lowAlerted: false },
    gps: { enabled: false, lat: null, lng: null, watchId: null, homeLat: null, homeLng: null, geoAlerted: false },
    fallState: { uprightTs: 0, prevCenterY: 0.4, lowStillCount: 0, countdownTimer: null, remaining: 0 },
    // Moniteur / Cockpit TV
    gridCols: "auto",
    monModeFilter: "all",
    tvWallMode: false,
    pairedCameras: {},
    liveCameras: new Map(),
    monitorPeers: new Map(),
    lanDiscovered: new Map(),
    shareToken: null,
    shareAllowTalk: false,
    allowTalk: true,
    monitorMicStream: null,
    silentTrack: null,
    silentStream: null,
    talkingContinuous: false,
    bgAudioEnabled: false,
    activeAudioToken: null,
    activeFsToken: null,
    fsQuality: "720p",
    fsZoom: 1.0,
    fsRotate: 0,
    fsNight: false,
    statsTimer: null,
    pairTimeout: null,
    alerts: [],
    lastEmergencyGps: null,
    party: {
      hostCode: null, guestCode: null,
      guestId: localStorage.getItem("synapse_v3_party_gid") || ("g_" + Math.random().toString(36).slice(2, 10)),
      guestStatus: "at_party", guestWatchId: null,
    },
    rec: { active: false, dest: "phone", recId: null, baseUrl: "", recorder: null, fallbackChunks: [], bytesSent: 0, uploadQueue: Promise.resolve(), timer: null, startTs: 0, camName: "", filename: "", mime: "" },
    sessionRecordings: [],
    settings: {
      address: "", policePhone: "", insurance: "",
      defaultRecDest: "phone", pcRecordDir: "",
      webdavUrl: "", webdavUser: "", webdavPass: "",
      turnUrl: "", turnUser: "", turnPass: "",
    },
  };
  try { localStorage.setItem("synapse_v3_party_gid", state.party.guestId); } catch (_) {}

  const $ = (id) => document.getElementById(id);

  function toast(msg, ms = 3000) {
    const el = $("toast"); el.textContent = msg; el.classList.add("show");
    clearTimeout(toast._t); toast._t = setTimeout(() => el.classList.remove("show"), ms);
  }

  function escapeHtml(s) {
    return String(s || "").replace(/[&<>"']/g, c => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
  }

  function formatDateTime(d = new Date()) {
    const p = (n) => String(n).padStart(2, "0");
    return `${p(d.getDate())}/${p(d.getMonth()+1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }

  function formatDuration(sec) {
    return `${String(Math.floor(sec/60)).padStart(2,"0")}:${String(Math.floor(sec%60)).padStart(2,"0")}`;
  }

  function haversineM(lat1, lon1, lat2, lon2) {
    const R = 6371000, rad = Math.PI / 180;
    const dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
    const a = Math.sin(dLat/2)**2 + Math.cos(lat1*rad)*Math.cos(lat2*rad)*Math.sin(dLon/2)**2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function openExternalMap(lat, lng, label = "Synapse CAM") {
    if (lat == null || lng == null) return;
    if (isAndroid && window.SynapseAndroid.openMap) window.SynapseAndroid.openMap(Number(lat), Number(lng), label);
    else window.open(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(lat + "," + lng)}`, "_blank");
  }

  function normalizeHttpBase(raw) {
    let s = String(raw || "").trim().replace(/\/+$/, "");
    if (!s) return "";
    if (s.startsWith("wss://")) s = "https://" + s.slice(6).replace(/\/ws$/, "");
    else if (s.startsWith("ws://")) s = "http://" + s.slice(5).replace(/\/ws$/, "");
    else if (!s.startsWith("http://") && !s.startsWith("https://")) s = "https://" + s;
    return s;
  }

  function httpToWs(httpBase) {
    return httpBase.startsWith("https://") ? "wss://" + httpBase.slice(8) + "/ws" : "ws://" + httpBase.slice(7) + "/ws";
  }

  function setPillActive(containerId, attr, val) {
    document.querySelectorAll(`#${containerId} .q-pill`).forEach(b => b.classList.toggle("active", String(b.dataset[attr]) === String(val)));
  }

  function focusSoon(scope) {
    setTimeout(() => { if (window.SynapseDpad) window.SynapseDpad.focusFirst(scope); }, 60);
  }

  // ==================== PERSISTANCE ====================
  function loadConfig() {
    try {
      const s = JSON.parse(localStorage.getItem("synapse_cam_protect_v3") || "{}");
      state.camToken = s.camToken || genCamToken();
      state.pairCode = (s.pairCode && /^\d{6}$/.test(s.pairCode)) ? s.pairCode : genPairCode6();
      state.cloudUrl = s.cloudUrl || DEFAULT_CLOUD_URL;
      state.camQuality = s.camQuality || "720p";
      state.camZone = s.camZone || "Sécurité";
      if (s.camName) $("camNameInput").value = s.camName;
      if (s.pairedCameras) state.pairedCameras = s.pairedCameras;
      if (s.settings) Object.assign(state.settings, s.settings);
      state._savedRole = s.savedRole || null;
    } catch (_) { state.camToken = genCamToken(); }

    $("camCloudInput").value = state.cloudUrl;
    $("setCloudUrl").value = state.cloudUrl;
    $("camTitleHead").textContent = $("camNameInput").value || "Cam 1 / Salon";
    $("setAddress").value = state.settings.address || "";
    $("setPolicePhone").value = state.settings.policePhone || "";
    $("setInsuranceInfo").value = state.settings.insurance || "";
    $("setDefaultRecDest").value = state.settings.defaultRecDest || "phone";
    $("fsRecDest").value = state.settings.defaultRecDest || "phone";
    $("setPcRecordDir").value = state.settings.pcRecordDir || "";
    $("setWebdavUrl").value = state.settings.webdavUrl || "";
    $("setWebdavUser").value = state.settings.webdavUser || "";
    $("setWebdavPass").value = state.settings.webdavPass || "";
    $("setTurnUrl").value = state.settings.turnUrl || "";
    $("setTurnUser").value = state.settings.turnUser || "";
    $("setTurnPass").value = state.settings.turnPass || "";
    setPillActive("camQualityBar", "q", state.camQuality);
    setPillActive("camZonePills", "zone", state.camZone);
    updateEmergencyDisplay();
  }

  function saveConfig() {
    try {
      localStorage.setItem("synapse_cam_protect_v3", JSON.stringify({
        savedRole: (state.role === "camera" || state.role === "monitor") ? state.role : null,
        camToken: state.camToken, pairCode: state.pairCode, cloudUrl: state.cloudUrl, camQuality: state.camQuality,
        camName: $("camNameInput").value.trim(), camZone: state.camZone,
        pairedCameras: state.pairedCameras, settings: state.settings,
      }));
    } catch (_) {}
  }

  function getIceServers() {
    const list = [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun1.l.google.com:19302" },
      { urls: "stun:stun.cloudflare.com:3478" },
    ];
    if (state.settings.turnUrl && state.settings.turnUrl.trim()) {
      const e = { urls: state.settings.turnUrl.trim() };
      if (state.settings.turnUser) e.username = state.settings.turnUser.trim();
      if (state.settings.turnPass) e.credential = state.settings.turnPass.trim();
      list.push(e);
    }
    return list;
  }

  // ==================== NAVIGATION & TOUCHE RETOUR TÉLÉCOMMANDE ====================
  function showScreen(name) {
    document.querySelectorAll(".screen").forEach(s => s.classList.remove("active"));
    const el = $("screen-" + name);
    if (el) { el.classList.add("active"); focusSoon(el); }
  }

  function showMonitorTab(tab) {
    document.querySelectorAll(".mon-tab").forEach(t => t.classList.remove("active"));
    const el = $("tab-" + tab);
    if (el) el.classList.add("active");
    document.querySelectorAll(".bnav-btn").forEach(b => b.classList.toggle("active", b.dataset.tab === tab));
    if (tab === "recordings") loadPersistentRecordings();
    focusSoon(el);
  }

  function setTvWallMode(on) {
    state.tvWallMode = !!on;
    document.body.classList.toggle("tv-wall-mode", state.tvWallMode);
    if (state.tvWallMode) {
      showMonitorTab("cameras");
      toast("📺 Mode Mur TV activé — OK sur une caméra = Plein écran, Retour = quitter");
      focusSoon($("mosaicGrid"));
    }
  }

  window.onSynapseBackPressed = () => {
    if ($("ecoCurtain").classList.contains("open")) { $("ecoCurtain").classList.remove("open"); state.ecoScreen = false; focusSoon(); return true; }
    if ($("camOptionsModal").classList.contains("open")) { $("camOptionsModal").classList.remove("open"); focusSoon(); return true; }
    if ($("fullscreenModal").classList.contains("open")) { closeFullscreen(); return true; }
    if ($("addCamModal").classList.contains("open")) { closeAddCamModal(); return true; }
    if ($("emergencyModal").classList.contains("open")) { $("emergencyModal").classList.remove("open"); focusSoon(); return true; }
    if ($("partyQrBigModal") && $("partyQrBigModal").classList.contains("open")) { $("partyQrBigModal").classList.remove("open"); focusSoon(); return true; }
    if ($("shareModal").classList.contains("open")) { $("shareModal").classList.remove("open"); focusSoon(); return true; }
    if (state.tvWallMode) { setTvWallMode(false); focusSoon(); return true; }
    if (state.role === "monitor") {
      const activeTab = document.querySelector(".mon-tab.active");
      if (activeTab && activeTab.id !== "tab-cameras") { showMonitorTab("cameras"); return true; }
    }
    return false;
  };

  function switchRoleToPicker() {
    setTvWallMode(false);
    if (state.appPowerOn || state.broadcasting) setAppPower(false);
    closeAllMonitorPeers();
    closeAllRelays();
    stopLanDiscovery();
    state.role = null;
    saveConfig();
    showScreen("role");
  }

  // ==================== MULTI-RELAIS WEBSOCKET ====================
  function closeAllRelays() {
    state.relays.forEach((r) => {
      clearTimeout(r.retryTimer);
      try { if (r.ws) { r.ws.onclose = null; r.ws.close(); } } catch (_) {}
    });
    state.relays.clear();
  }

  function openRelayConnection(httpBase, isLan, onAuthFactory) {
    const key = normalizeHttpBase(httpBase);
    if (!key) return null;
    if (isAndroid && state.role === "monitor" && key.includes("127.0.0.1:18780")) return null;

    let entry = state.relays.get(key);
    if (entry && entry.ws && (entry.ws.readyState === WebSocket.OPEN || entry.ws.readyState === WebSocket.CONNECTING)) return entry;
    if (entry) clearTimeout(entry.retryTimer);

    entry = { key, isLan, ws: null, connected: false, clientId: null, retryTimer: null, onAuthFactory };
    state.relays.set(key, entry);

    const connectNow = () => {
      if (!state.relays.has(key)) return;
      let ws;
      try { ws = new WebSocket(httpToWs(key)); } catch (_) { return; }
      entry.ws = ws;
      ws.onopen = () => { const m = entry.onAuthFactory(); if (m) ws.send(JSON.stringify(m)); };
      ws.onmessage = (ev) => { try { handleRelayMessage(key, JSON.parse(ev.data)); } catch (_) {} };
      ws.onerror = () => {};
      ws.onclose = () => {
        entry.connected = false;
        updateHonestStatusIndicators();
        for (const [tok, info] of Array.from(state.liveCameras.entries())) {
          if (info.relayKey === key) { state.liveCameras.delete(tok); closeMonitorPeer(tok); }
        }
        if (state.role === "monitor") renderMosaic();
        if (state.relays.has(key)) entry.retryTimer = setTimeout(connectNow, isLan ? 3000 : 5000);
      };
    };
    connectNow();
    return entry;
  }

  function sendToRelay(relayKey, obj) {
    const r = state.relays.get(relayKey);
    if (r && r.ws && r.ws.readyState === WebSocket.OPEN) { r.ws.send(JSON.stringify(obj)); return true; }
    return false;
  }

  function broadcastToAllRelays(obj) {
    state.relays.forEach(r => { if (r.ws && r.ws.readyState === WebSocket.OPEN) r.ws.send(JSON.stringify(obj)); });
  }
  setInterval(() => broadcastToAllRelays({ type: "ping" }), 20000);

  function updateHonestStatusIndicators() {
    if (state.role === "camera") {
      let lanOk = false, cloudOk = false;
      state.relays.forEach(r => { if (r.connected) { if (r.isLan) lanOk = true; else cloudOk = true; } });
      if (!state.appPowerOn) { $("camDot").className = "dot"; $("camStatusTxt").textContent = "Appli arrêtée"; }
      else if (lanOk && cloudOk) { $("camDot").className = "dot online"; $("camStatusTxt").textContent = state.broadcasting ? "Wi-Fi + 4G/5G" : "Veille (Wi-Fi+4G)"; }
      else if (cloudOk) { $("camDot").className = "dot online"; $("camStatusTxt").textContent = state.broadcasting ? "Cloud 4G/5G" : "Veille (4G/5G)"; }
      else if (lanOk) { $("camDot").className = "dot online"; $("camStatusTxt").textContent = state.broadcasting ? "Wi-Fi Local" : "Veille (Wi-Fi)"; }
      else { $("camDot").className = "dot warn"; $("camStatusTxt").textContent = "Connexion…"; }
      renderCameraPairCode();
    } else if (state.role === "monitor" || state.role === "guest") {
      const online = state.liveCameras.size;
      let anyRel = false; state.relays.forEach(r => { if (r.connected) anyRel = true; });
      if (online > 0) { $("monDot").className = "dot online"; $("monStatusTxt").textContent = `${online} en ligne`; }
      else if (anyRel) { $("monDot").className = "dot warn"; $("monStatusTxt").textContent = "Relais prêt (0 cam)"; }
      else { $("monDot").className = "dot"; $("monStatusTxt").textContent = Object.keys(state.pairedCameras).length ? "Hors ligne" : "Aucune caméra"; }
    }
  }

  function handleRelayMessage(relayKey, msg) {
    const r = state.relays.get(relayKey);
    switch (msg.type) {
      case "camera-ready":
        if (r) { r.connected = true; r.clientId = msg.clientId; }
        state.camToken = msg.camToken || state.camToken;
        if (!state.pairCode || !r.isLan) state.pairCode = msg.pairCode;
        saveConfig();
        renderCameraPairCode();
        updateHonestStatusIndicators();
        if (isAndroid && state.lanHubUrl && window.SynapseAndroid.startLanBeacon) {
          window.SynapseAndroid.startLanBeacon(state.camToken, state.pairCode, $("camNameInput").value.trim() || "Caméra", state.camZone);
        }
        break;
      case "monitor-ready":
        if (r) { r.connected = true; r.clientId = msg.clientId; }
        if (!state.primaryRelayKey || !r.isLan) state.primaryRelayKey = relayKey;
        state.allowTalk = msg.allowTalk !== false;
        if (msg.storageDir && !$("setPcRecordDir").value) $("setPcRecordDir").value = msg.storageDir;
        mergeRelayCameraList(relayKey, msg.cameras || []);
        updateHonestStatusIndicators();
        break;
      case "camera-list":
        mergeRelayCameraList(relayKey, msg.cameras || []);
        updateHonestStatusIndicators();
        break;
      case "pair-ok":
        clearTimeout(state.pairTimeout); state.pairTimeout = null;
        if (msg.camera) {
          const c = msg.camera;
          state.pairedCameras[c.camToken] = {
            camToken: c.camToken, name: c.name, zone: c.zone,
            lanUrl: r && r.isLan ? relayKey : (state.pairedCameras[c.camToken]?.lanUrl || ""),
            cloudUrl: r && !r.isLan ? relayKey : (state.pairedCameras[c.camToken]?.cloudUrl || state.cloudUrl),
            offlineSince: null,
          };
          saveConfig();
          mergeRelayCameraList(relayKey, msg.cameras || [c]);
          closeAddCamModal();
          toast(`✅ Caméra « ${c.name} » reliée !`);
        }
        updateHonestStatusIndicators();
        break;
      case "pair-error":
        clearTimeout(state.pairTimeout); state.pairTimeout = null;
        setPairStatus("❌ " + (msg.error || "Code introuvable sur le serveur."), true);
        toast("❌ " + (msg.error || "Code introuvable"));
        break;
      case "camera-offline":
        if (msg.camToken && state.pairedCameras[msg.camToken]) { state.pairedCameras[msg.camToken].offlineSince = formatDateTime().slice(11, 16); saveConfig(); }
        if (msg.camToken) { state.liveCameras.delete(msg.camToken); closeMonitorPeer(msg.camToken); }
        handleIncomingAlert({ camToken: msg.camToken, cameraName: msg.cameraName || "Caméra", kind: "offline", severity: "warning", message: `⚠️ Hors ligne : ${msg.cameraName}`, ts: msg.ts || Date.now() });
        renderMosaic(); updateHonestStatusIndicators();
        break;
      case "telemetry": handleCameraTelemetry(msg); break;
      case "watch-request": if (state.role === "camera" && state.broadcasting) handleWatchRequest(relayKey, msg.from); break;
      case "webrtc-offer": handleIncomingOffer(relayKey, msg.from, msg.camToken, msg.sdp); break;
      case "webrtc-answer": handleIncomingAnswer(relayKey, msg.from, msg.sdp); break;
      case "ice-candidate": handleIncomingIce(relayKey, msg.from, msg.camToken, msg.candidate); break;
      case "peer-left": closeCameraPeer(`${relayKey}|${msg.peerId}`); break;
      case "cmd": if (state.role === "camera") handleRemoteCommand(relayKey, msg.from, msg.action, msg.payload || {}); break;
      case "alert": handleIncomingAlert(msg); break;
      case "share-created": onShareCreated(relayKey, msg); break;
      case "share-list": renderShareList(msg.shares || []); break;
      case "share-revoked": toast("🔒 Lien révoqué."); sendToRelay(relayKey, { type: "list-shares" }); break;
      case "party-state": renderPartyState(relayKey, msg); break;
      case "party-error": toast("⚠️ " + msg.error); break;
      case "party-closed": state.party.hostCode = null; $("partyHostPanel").style.display = "none"; toast("🔒 Salon clôturé."); break;
      case "revoked": case "auth-error": toast("⛔ " + (msg.reason || msg.error || "Accès refusé")); break;
    }
  }

  // ==================== AUTO-DÉCOUVERTE WI-FI UDP ====================
  function startLanDiscovery() { if (isAndroid && window.SynapseAndroid.startLanDiscovery) try { window.SynapseAndroid.startLanDiscovery(); } catch (_) {} }
  function stopLanDiscovery() { if (isAndroid && window.SynapseAndroid.stopLanDiscovery) try { window.SynapseAndroid.stopLanDiscovery(); } catch (_) {} }

  window.onSynapseLanCameraFound = (jsonStr) => {
    try {
      const info = typeof jsonStr === "string" ? JSON.parse(jsonStr) : jsonStr;
      if (!info || !info.camToken || !info.url) return;
      info.ts = Date.now();
      state.lanDiscovered.set(info.camToken, info);
      renderLanDiscoveredList();
      if (state.role === "monitor" && state.pairedCameras[info.camToken]) {
        state.pairedCameras[info.camToken].lanUrl = info.url;
        saveConfig();
        ensureMonitorConnectedTo(info.url, true);
      }
    } catch (_) {}
  };

  function renderLanDiscoveredList() {
    const wrap = $("lanDiscoveredList"); if (!wrap) return;
    const now = Date.now(), fresh = [];
    state.lanDiscovered.forEach((v, k) => { if (now - v.ts < 15000) fresh.push(v); else state.lanDiscovered.delete(k); });
    if (!fresh.length) { wrap.innerHTML = '<div class="hint">Aucune caméra Wi-Fi détectée pour l\'instant. Démarrez votre caméra ou utilisez le Code 6 chiffres.</div>'; return; }
    wrap.innerHTML = "";
    fresh.forEach((c) => {
      const already = !!state.pairedCameras[c.camToken];
      const div = document.createElement("div"); div.className = "lan-item";
      div.innerHTML = `<div><strong>📹 ${escapeHtml(c.name || "Caméra Wi-Fi")}</strong><div class="hint">Code ${formatCode6(c.pairCode)} • ${escapeHtml(c.url)}</div></div><button class="btn btn-ok btn-sm" type="button">${already ? "✅ Reliée" : "+ Connecter 1 clic"}</button>`;
      div.querySelector("button").onclick = () => pairWithLanCamera(c);
      wrap.appendChild(div);
    });
  }

  function pairWithLanCamera(info) {
    state.pairedCameras[info.camToken] = { camToken: info.camToken, name: info.name || "Caméra", zone: info.zone || "Sécurité", lanUrl: info.url, cloudUrl: state.cloudUrl, offlineSince: null };
    saveConfig();
    const r = ensureMonitorConnectedTo(info.url, true);
    if (r && r.ws && r.ws.readyState === WebSocket.OPEN) r.ws.send(JSON.stringify({ type: "pair-by-code", camToken: info.camToken, pairCode: info.pairCode }));
    if (state.cloudUrl) {
      const rc = ensureMonitorConnectedTo(state.cloudUrl, false);
      if (rc && rc.ws && rc.ws.readyState === WebSocket.OPEN) rc.ws.send(JSON.stringify({ type: "register-monitor", camTokens: Object.keys(state.pairedCameras) }));
    }
    closeAddCamModal();
    toast(`✅ ${info.name} connectée !`);
  }

  // ==================== POSTE CAMÉRA (DOUBLE MARCHE/ARRÊT : APPLI + CAMÉRA, MICRO USB AUTO) ====================
  function enterCameraRole() {
    state.role = "camera";
    saveConfig();
    showScreen("camera");
    enumerateVideoDevices();
    initBatteryMonitor();
    // Si Android détecte un micro USB (webcam sur Box TV), activer le pilote USB Natif anti-crash automatiquement !
    if (isAndroid && typeof window.SynapseAndroid.getNativeAudioInfo === "function") {
      try {
        const na = JSON.parse(window.SynapseAndroid.getNativeAudioInfo());
        if (na && na.ok && na.hasUsbMic) {
          state.nativeUsbMicMode = true;
          if ($("btnToggleNativeMic")) {
            $("btnToggleNativeMic").textContent = "🎙️ Micro USB : Natif";
            $("btnToggleNativeMic").classList.add("btn-ok");
          }
        }
      } catch (_) {}
    }
    setAppPower(true, true);
  }

  function renderCameraPairCode() {
    if (!state.pairCode || !/^\d{6}$/.test(state.pairCode)) state.pairCode = genPairCode6();
    $("camPairCodeDisplay").textContent = formatCode6(state.pairCode);
    // QR Code compact en haut à droite (Version 3 = ultra-net même en petit format !)
    const base = state.cloudUrl || state.lanHubUrl || window.location.origin;
    const url = `${base}/?c=${state.pairCode}`;
    const qrEl = $("camPairQr");
    if (qrEl.dataset.lastUrl !== url) {
      qrEl.innerHTML = window.SynapseQR.toSvg(url, 66);
      qrEl.dataset.lastUrl = url;
    }
    qrEl.style.display = "inline-block";
    qrEl.classList.toggle("stopped", !state.appPowerOn);
    if (!state.appPowerOn) {
      $("camNetworkSummary").textContent = "Appli arrêtée";
      return;
    }
    let lanOk = false, cloudOk = false;
    state.relays.forEach(r => { if (r.connected) { if (r.isLan) lanOk = true; else cloudOk = true; } });
    if (lanOk && cloudOk) $("camNetworkSummary").textContent = state.broadcasting ? "Wi-Fi + 4G/5G" : "Veille • Wi-Fi+4G";
    else if (cloudOk) $("camNetworkSummary").textContent = "4G/5G Cloud OK";
    else if (lanOk) $("camNetworkSummary").textContent = "Wi-Fi Local OK";
    else $("camNetworkSummary").textContent = "Connexion…";
  }

  function buildCameraMeta() {
    return {
      quality: state.camQuality, privacy: state.privacySilhouette,
      camPaused: !state.broadcasting,
      battery: state.battery.level, charging: state.battery.charging,
      audioLevel: state.broadcasting ? state.audioLevel : 0, gpsEnabled: state.gps.enabled,
      lat: state.gps.enabled ? state.gps.lat : null, lng: state.gps.enabled ? state.gps.lng : null,
    };
  }

  async function enumerateVideoDevices() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
    try {
      const devs = await navigator.mediaDevices.enumerateDevices();
      state.videoDevices = devs.filter(d => d.kind === "videoinput");
      updateCycleCameraButton();
    } catch (_) {}
  }

  function updateCycleCameraButton() {
    const btn = $("btnCycleVideoDevice");
    if (!state.videoDevices.length) { btn.textContent = "📷 Optique : Caméra par défaut"; return; }
    const cur = state.videoDevices[state.selectedVideoIdx % state.videoDevices.length];
    const lbl = cur.label || `Caméra #${(state.selectedVideoIdx % state.videoDevices.length) + 1}`;
    btn.textContent = `📷 Optique (${(state.selectedVideoIdx % state.videoDevices.length) + 1}/${state.videoDevices.length}) : ${lbl.slice(0, 28)}`;
  }

  async function pickBestCameraAudioDeviceId() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return null;
    try {
      const devs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === "audioinput" && d.deviceId);
      if (!devs.length) return null;
      // Priorité au micro USB / webcam sur Box Android TV (évite le micro vide d'une télécommande Bluetooth)
      const score = (d) => {
        const l = (d.label || "").toLowerCase();
        let s = 0;
        if (/usb|webcam|uvc|camera|logitech|c920|c270|hd\s?pro|external|wired/.test(l)) s += 50;
        if (/mic|audio|capture/.test(l)) s += 10;
        if (/bluetooth|bt|remote|rcu|sco|telephony|earpiece/.test(l)) s -= 40;
        if (d.deviceId === "default" || d.deviceId === "communications") s -= 5;
        return s;
      };
      devs.sort((a, b) => score(b) - score(a));
      return score(devs[0]) > 0 ? devs[0].deviceId : null;
    } catch (_) { return null; }
  }

  function stopNativeUsbMic() {
    const nm = state.nativeMic;
    if (!nm) return;
    try { if (nm.ws) { nm.ws.onmessage = null; nm.ws.onclose = null; nm.ws.close(); } } catch (_) {}
    try { if (nm.proc) nm.proc.disconnect(); } catch (_) {}
    try { if (nm.sink) nm.sink.disconnect(); } catch (_) {}
    try { if (nm.track) nm.track.stop(); } catch (_) {}
    try { if (nm.ctx && nm.ctx.state !== "closed") nm.ctx.close(); } catch (_) {}
    state.nativeMic = { ws: null, ctx: null, proc: null, sink: null, dest: null, track: null, label: "" };
  }

  function startNativeUsbMicTrack() {
    return new Promise((resolve) => {
      stopNativeUsbMic();
      const wsUrl = window.location.origin.replace(/^http/, "ws") + "/local/usb-mic";
      let ws;
      try { ws = new WebSocket(wsUrl); } catch (_) { resolve(null); return; }
      ws.binaryType = "arraybuffer";
      state.nativeMic.ws = ws;

      let settled = false;
      const done = (val) => { if (!settled) { settled = true; clearTimeout(tid); resolve(val); } };
      const tid = setTimeout(() => { stopNativeUsbMic(); done(null); }, 3000);

      let inRate = 16000;
      let ctx = null, dest = null, nextPlayTime = 0;

      ws.onmessage = (ev) => {
        if (typeof ev.data === "string") {
          try {
            const meta = JSON.parse(ev.data);
            if (!meta || !meta.ok) { stopNativeUsbMic(); done(null); return; }
            inRate = Number(meta.sampleRate) || 16000;
            const AC = window.AudioContext || window.webkitAudioContext;
            ctx = new AC();
            if (ctx.state === "suspended") ctx.resume().catch(() => {});
            dest = ctx.createMediaStreamDestination();
            nextPlayTime = 0;
            const track = dest.stream.getAudioTracks()[0] || null;
            state.nativeMic = { ws, ctx, proc: null, sink: null, dest, track, label: meta.device || "Micro USB", isUsb: !!meta.isUsb };
            done(track ? { track, label: meta.device || "Micro USB", isUsb: !!meta.isUsb } : null);
          } catch (_) { stopNativeUsbMic(); done(null); }
        } else if (ev.data instanceof ArrayBuffer && ctx && dest) {
          if (ctx.state === "suspended") ctx.resume().catch(() => {});
          const int16 = new Int16Array(ev.data);
          if (!int16.length) return;
          const buf = ctx.createBuffer(1, int16.length, inRate);
          const ch = buf.getChannelData(0);
          for (let i = 0; i < int16.length; i++) ch[i] = int16[i] / 32768.0;
          const src = ctx.createBufferSource();
          src.buffer = buf;
          src.connect(dest);
          const now = ctx.currentTime;
          if (nextPlayTime < now || nextPlayTime > now + 0.35) nextPlayTime = now + 0.05;
          src.start(nextPlayTime);
          nextPlayTime += buf.duration;
        }
      };
      ws.onerror = () => { if (!settled) { stopNativeUsbMic(); done(null); } };
      ws.onclose = () => { if (!settled) { done(null); } };
    });
  }

  async function startCameraStream() {
    stopCameraStreamOnly();
    const preset = QUALITY_PRESETS[state.camQuality] || QUALITY_PRESETS["720p"];
    const vCons = { width: { ideal: preset.width }, height: { ideal: preset.height }, frameRate: { ideal: 30, max: 30 } };
    if (state.videoDevices.length) {
      const dev = state.videoDevices[state.selectedVideoIdx % state.videoDevices.length];
      if (dev && dev.deviceId) vCons.deviceId = { ideal: dev.deviceId };
    } else {
      vCons.facingMode = { ideal: state.facingMode };
    }

    // Démarrage 100 % stable (Auto = WebView standard). Le pilote natif Android AudioRecord
    // n'est activé QUE lorsque l'utilisateur clique sur « 🎙️ Micro USB : Natif » (zéro crash au démarrage Box TV !).
    const preferNativeUsbMic = !!state.nativeUsbMicMode && isAndroid && typeof window.SynapseAndroid.getNativeAudioInfo === "function";

    let stream = null;
    let usingNativeMicLabel = "";
    if (preferNativeUsbMic) {
      try { stream = await navigator.mediaDevices.getUserMedia({ video: vCons, audio: false }); }
      catch (_) { stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false }); }
      // Petite pause de 250 ms pour laisser le contrôleur USB UVC s'initialiser avant AudioRecord USB
      await new Promise(r => setTimeout(r, 250));
      const nat = await startNativeUsbMicTrack();
      if (nat && nat.track) {
        stream.addTrack(nat.track);
        usingNativeMicLabel = nat.isUsb ? "USB" : "Natif";
      }
    }

    if (!stream) {
      const usbAudioId = await pickBestCameraAudioDeviceId();
      const aCons = { echoCancellation: false, noiseSuppression: false, autoGainControl: true };
      if (usbAudioId) aCons.deviceId = { ideal: usbAudioId };
      try { stream = await navigator.mediaDevices.getUserMedia({ video: vCons, audio: aCons }); }
      catch (_) {
        try { stream = await navigator.mediaDevices.getUserMedia({ video: vCons, audio: true }); }
        catch (_2) {
          try { stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true }); }
          catch (_3) {
            try { stream = await navigator.mediaDevices.getUserMedia({ video: vCons, audio: false }); }
            catch (_4) { stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false }); }
          }
        }
      }
    }

    if (stream && !stream.getAudioTracks().length) {
      try {
        const aStream = await navigator.mediaDevices.getUserMedia({ video: false, audio: true });
        aStream.getAudioTracks().forEach(t => stream.addTrack(t));
      } catch (_) {}
    }

    state.localRawStream = stream;
    const preview = $("camPreview");
    preview.srcObject = stream;
    await preview.play().catch(() => {});
    await enumerateVideoDevices();

    const vt = stream.getVideoTracks()[0];
    if (vt && vt.getSettings) {
      const s = vt.getSettings();
      $("camResBadge").textContent = `${s.width || preset.width}×${s.height || preset.height}`;
    }
    const at = stream.getAudioTracks()[0];
    if ($("camMicBadge")) {
      if (at) {
        at.enabled = true;
        $("camMicBadge").className = "badge ok";
        $("camMicBadge").textContent = usingNativeMicLabel ? `🎙️ Micro ${usingNativeMicLabel}` : "🎙️ Micro OK";
      } else {
        $("camMicBadge").className = "badge danger";
        $("camMicBadge").textContent = "🔇 Pas de micro";
      }
    }
    setupCameraAudioMeter(stream);
    refreshCameraAnalyzerLoop();
    syncBroadcastTracks();
  }

  function stopCameraStreamOnly() {
    clearInterval(state.vuTimer); state.vuTimer = null;
    clearInterval(state.analyzeTimer); state.analyzeTimer = null;
    stopNativeUsbMic();
    if (state.localRawStream) { state.localRawStream.getTracks().forEach(t => t.stop()); state.localRawStream = null; }
    if (state.localProcessedStream) { state.localProcessedStream.getTracks().forEach(t => t.stop()); state.localProcessedStream = null; }
  }

  function getActiveBroadcastVideoTrack() {
    if (state.privacySilhouette && state.localProcessedStream) {
      const t = state.localProcessedStream.getVideoTracks()[0];
      if (t) return t;
    }
    return state.localRawStream ? state.localRawStream.getVideoTracks()[0] : null;
  }

  function applyPeerQuality(entry, qKey) {
    if (!entry || !entry.videoSender) return;
    const p = QUALITY_PRESETS[qKey] || QUALITY_PRESETS["720p"];
    entry.quality = qKey;
    try {
      const params = entry.videoSender.getParameters();
      if (!params.encodings || !params.encodings.length) params.encodings = [{}];
      params.encodings[0].maxBitrate = p.bitrate;
      params.encodings[0].scaleResolutionDownBy = p.scale;
      entry.videoSender.setParameters(params).catch(() => {});
    } catch (_) {}
  }

  function syncBroadcastTracks() {
    const vt = getActiveBroadcastVideoTrack();
    const at = state.localRawStream ? state.localRawStream.getAudioTracks()[0] : null;
    state.cameraPeers.forEach((entry) => {
      entry.pc.getSenders().forEach((s) => {
        if (s.track && s.track.kind === "video" && vt) s.replaceTrack(vt).catch(() => {});
        if (s.track && s.track.kind === "audio" && at) s.replaceTrack(at).catch(() => {});
      });
      applyPeerQuality(entry, entry.quality || state.camQuality);
    });
  }

  function syncAppPowerUi() {
    const appBtn = $("btnAppPower");
    if (appBtn) {
      appBtn.textContent = state.appPowerOn ? "⏻ Appli : MARCHE" : "⏻ Appli : ARRÊT";
      appBtn.classList.toggle("btn-ok", state.appPowerOn);
      appBtn.classList.toggle("btn-danger", !state.appPowerOn);
    }
    const camBtn = $("btnToggleBroadcast");
    if (camBtn) {
      camBtn.textContent = state.broadcasting ? "🔴 Couper la caméra" : "🟢 Allumer la caméra";
      camBtn.classList.toggle("btn-danger", state.broadcasting);
      camBtn.classList.toggle("btn-ok", !state.broadcasting);
    }
    const banner = $("camPausedBanner");
    if (banner) {
      banner.style.display = state.broadcasting ? "none" : "flex";
      const hint = $("camPausedHint");
      if (hint) {
        hint.textContent = state.appPowerOn
          ? "L'application reste active en arrière-plan (prête à redémarrer la caméra)."
          : "Application totalement arrêtée — rien ne tourne en arrière-plan.";
      }
    }
  }

  function connectCameraRelays() {
    if (!state.pairCode || !/^\d{6}$/.test(state.pairCode)) state.pairCode = genPairCode6();
    saveConfig();
    renderCameraPairCode();

    const makeAuth = () => ({
      type: "register-camera", camToken: state.camToken, pairCode: state.pairCode,
      name: $("camNameInput").value.trim() || "Cam 1 / Salon",
      zone: state.camZone, mode: state.cameraMode, meta: buildCameraMeta(),
    });

    if (isAndroid && window.SynapseAndroid.startLocalHub) {
      try {
        const info = JSON.parse(window.SynapseAndroid.startLocalHub());
        if (info && info.ok) { state.lanHubUrl = info.lanUrl; openRelayConnection(info.localWsOrigin, true, makeAuth); }
      } catch (_) {}
    } else {
      openRelayConnection(window.location.origin, true, makeAuth);
    }

    const cloud = normalizeHttpBase($("camCloudInput").value || state.cloudUrl);
    if (cloud && cloud !== window.location.origin && !cloud.includes("127.0.0.1")) {
      state.cloudUrl = cloud; saveConfig();
      openRelayConnection(cloud, false, makeAuth);
    }

    clearInterval(state.telemetryTimer);
    state.telemetryTimer = setInterval(() => broadcastToAllRelays({ type: "telemetry", meta: buildCameraMeta() }), 4500);
    if (isAndroid && window.SynapseAndroid.setKeepAliveService) {
      window.SynapseAndroid.setKeepAliveService(true, "🛡️ Synapse CAM actif : " + ($("camNameInput").value || "Caméra"));
    }
  }

  async function setAppPower(on, autoStartCamera = false) {
    if (on) {
      state.appPowerOn = true;
      connectCameraRelays();
      syncAppPowerUi();
      updateHonestStatusIndicators();
      if (autoStartCamera && !state.broadcasting) {
        await startCameraBroadcastOnly();
      }
    } else {
      // ARRÊT COMPLET DE L'APPLICATION ET DE L'ARRIÈRE-PLAN !
      state.appPowerOn = false;
      state.broadcasting = false;
      clearInterval(state.telemetryTimer); state.telemetryTimer = null;
      clearInterval(state.teenBeaconTimer); state.teenBeaconTimer = null;
      state.cameraPeers.forEach((_, k) => closeCameraPeer(k));
      stopCameraStreamOnly();
      state.lullaby.stop();
      closeAllRelays();
      if (isAndroid && window.SynapseAndroid.stopLanBeacon) window.SynapseAndroid.stopLanBeacon();
      if (isAndroid && window.SynapseAndroid.setKeepAliveService) window.SynapseAndroid.setKeepAliveService(false, "");
      $("camViewersBadge").textContent = "0 spectateur";
      if ($("camMicBadge")) { $("camMicBadge").className = "badge"; $("camMicBadge").textContent = "🎙️ Micro"; }
      syncAppPowerUi();
      updateHonestStatusIndicators();
    }
  }

  async function startCameraBroadcastOnly() {
    if (!state.appPowerOn) {
      state.appPowerOn = true;
      connectCameraRelays();
    }
    try { await startCameraStream(); }
    catch (e) { toast("❌ Caméra inaccessible : " + (e.message || e)); return; }
    state.broadcasting = true;
    setupTeenPeriodicBeacon();
    syncAppPowerUi();
    pushCameraMeta();
    updateHonestStatusIndicators();
  }

  function stopCameraBroadcastOnly() {
    // Coupe UNIQUEMENT l'image + le micro ; si Appli = MARCHE, l'appli reste joignable en veille !
    state.broadcasting = false;
    clearInterval(state.teenBeaconTimer); state.teenBeaconTimer = null;
    state.cameraPeers.forEach((_, k) => closeCameraPeer(k));
    stopCameraStreamOnly();
    state.lullaby.stop();
    $("camViewersBadge").textContent = "0 spectateur";
    if ($("camMicBadge")) { $("camMicBadge").className = "badge"; $("camMicBadge").textContent = "⏸️ Micro veille"; }
    syncAppPowerUi();
    if (state.appPowerOn) pushCameraMeta();
    updateHonestStatusIndicators();
  }

  async function toggleBroadcast() {
    if (state.broadcasting) stopCameraBroadcastOnly();
    else await startCameraBroadcastOnly();
  }

  function stopBroadcast() {
    stopCameraBroadcastOnly();
  }

  async function handleWatchRequest(relayKey, peerId) {
    const mapKey = `${relayKey}|${peerId}`;
    closeCameraPeer(mapKey);
    const pc = new RTCPeerConnection({ iceServers: getIceServers() });
    const audioEl = document.createElement("audio");
    audioEl.autoplay = true; audioEl.playsInline = true;
    $("incomingAudioContainer").appendChild(audioEl);

    const vt = getActiveBroadcastVideoTrack();
    const at = state.localRawStream ? state.localRawStream.getAudioTracks()[0] : null;
    const outStream = new MediaStream();
    if (vt) outStream.addTrack(vt);
    if (at) outStream.addTrack(at);

    let videoSender = null;
    if (vt) videoSender = pc.addTrack(vt, outStream);
    if (at) pc.addTrack(at, outStream);
    else pc.addTransceiver("audio", { direction: "recvonly" });

    const entry = { pc, videoSender, audioEl, relayKey, peerId, quality: "480p" };
    state.cameraPeers.set(mapKey, entry);
    $("camViewersBadge").textContent = `${state.cameraPeers.size} spectateur${state.cameraPeers.size > 1 ? "s" : ""}`;
    setTimeout(() => applyPeerQuality(entry, "480p"), 350);

    pc.ontrack = (ev) => {
      if (ev.track.kind === "audio") {
        audioEl.srcObject = (ev.streams && ev.streams[0]) ? ev.streams[0] : new MediaStream([ev.track]);
        audioEl.muted = false;
        audioEl.volume = 1.0;
        audioEl.play().catch(() => {});
      }
    };
    pc.onicecandidate = (ev) => { if (ev.candidate) sendToRelay(relayKey, { type: "ice-candidate", to: peerId, camToken: state.camToken, candidate: ev.candidate }); };
    pc.onconnectionstatechange = () => { if (["failed", "closed"].includes(pc.connectionState)) closeCameraPeer(mapKey); };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    sendToRelay(relayKey, { type: "webrtc-offer", to: peerId, camToken: state.camToken, sdp: pc.localDescription });
  }

  function closeCameraPeer(mapKey) {
    const e = state.cameraPeers.get(mapKey); if (!e) return;
    try { e.pc.close(); } catch (_) {}
    try { e.audioEl.remove(); } catch (_) {}
    state.cameraPeers.delete(mapKey);
    $("camViewersBadge").textContent = `${state.cameraPeers.size} spectateur${state.cameraPeers.size > 1 ? "s" : ""}`;
  }

  function handleRemoteCommand(relayKey, fromId, action, payload) {
    const entry = state.cameraPeers.get(`${relayKey}|${fromId}`);
    if (action === "quality-set" || action === "quality-boost") {
      const q = payload.quality || "720p";
      if (QUALITY_PRESETS[q]) {
        if (QUALITY_PRESETS[q].width > (QUALITY_PRESETS[state.camQuality] || QUALITY_PRESETS["720p"]).width) {
          state.camQuality = q; setPillActive("camQualityBar", "q", q); saveConfig();
          startCameraStream().then(() => { if (entry) applyPeerQuality(entry, q); }).catch(() => {});
        } else if (entry) applyPeerQuality(entry, q);
      }
    } else if (action === "quality-mosaic") { if (entry) applyPeerQuality(entry, "480p"); }
    else if (action === "torch-toggle") toggleTorch();
    else if (action === "lullaby-play") state.lullaby.play(payload.track || "brahms", payload.minutes ?? 30);
    else if (action === "lullaby-stop") state.lullaby.stop();
    else if (action === "privacy-toggle") {
      state.privacySilhouette = !state.privacySilhouette;
      $("btnToggleSilhouette").textContent = `Silhouette intimité : ${state.privacySilhouette ? "ON" : "OFF"}`;
      refreshCameraAnalyzerLoop(); pushCameraMeta();
    } else if (action === "eco-toggle") { state.ecoScreen = !state.ecoScreen; $("ecoCurtain").classList.toggle("open", state.ecoScreen); }
    else if (action === "flip-camera") cycleCameraDevice();
    else if (action === "rename" && payload.name) {
      $("camNameInput").value = String(payload.name).slice(0, 64);
      $("camTitleHead").textContent = $("camNameInput").value;
      saveConfig(); pushCameraMeta();
    }
  }

  function pushCameraMeta() {
    if (state.role !== "camera") return;
    broadcastToAllRelays({ type: "camera-update", name: $("camNameInput").value.trim() || "Caméra", zone: state.camZone, mode: state.cameraMode, meta: buildCameraMeta() });
  }

  async function toggleTorch() {
    const vt = state.localRawStream ? state.localRawStream.getVideoTracks()[0] : null;
    if (!vt || !vt.applyConstraints) { toast("⚠️ Torche non disponible."); return; }
    try { state.torchOn = !state.torchOn; await vt.applyConstraints({ advanced: [{ torch: state.torchOn }] }); toast(state.torchOn ? "🔦 Torche ON" : "🔦 Torche OFF"); }
    catch (_) { state.torchOn = false; toast("⚠️ Pas de flash LED."); }
  }

  async function cycleCameraDevice() {
    if (state.videoDevices.length > 1) state.selectedVideoIdx = (state.selectedVideoIdx + 1) % state.videoDevices.length;
    else state.facingMode = state.facingMode === "environment" ? "user" : "environment";
    updateCycleCameraButton();
    if (state.localRawStream) await startCameraStream();
  }

  // ==================== ANALYSEURS (0 CPU TANT QUE NON ACTIVÉS) ====================
  function setupCameraAudioMeter(stream) {
    const at = stream.getAudioTracks()[0]; if (!at) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!state.audioCtx) state.audioCtx = new AC();
      if (state.audioCtx.state === "suspended") state.audioCtx.resume().catch(() => {});
      const src = state.audioCtx.createMediaStreamSource(new MediaStream([at]));
      const analyser = state.audioCtx.createAnalyser(); analyser.fftSize = 256;
      src.connect(analyser); state.analyser = analyser;
      const data = new Uint8Array(analyser.fftSize);
      state.vuTimer = setInterval(() => {
        if (!state.analyser) return;
        if (state.audioCtx && state.audioCtx.state === "suspended") state.audioCtx.resume().catch(() => {});
        state.analyser.getByteTimeDomainData(data);
        let sum = 0; for (let i = 0; i < data.length; i++) { const v = (data[i] - 128) / 128; sum += v * v; }
        const pct = Math.min(100, Math.round(Math.sqrt(sum / data.length) * 340));
        state.audioLevel = pct;
        const mb = $("camMicBadge");
        if (mb && state.broadcasting) {
          mb.className = "badge ok";
          mb.textContent = pct > 2 ? `🎙️ Micro ${pct}%` : "🎙️ Micro OK";
        }
        if (!state.broadcasting) return;
        if (state.cameraMode === "baby" && state.cryEnabled && pct >= 38) {
          if (++state.cryHoldCount >= 6) {
            state.cryHoldCount = 0;
            emitCameraAlert("cry", "warning", `👶 Pleurs / bruit (${pct}%) — ${$("camNameInput").value}`);
            if (state.autoLullaby && !state.lullaby.isPlaying) state.lullaby.play($("selectLullabyCam").value, 30);
          }
        } else state.cryHoldCount = Math.max(0, state.cryHoldCount - 1);
        if (state.cameraMode === "security" && state.soundEnabled && pct >= 72) {
          emitCameraAlert("sound", "warning", `🔊 Bruit fort (${pct}%) — ${$("camNameInput").value}`);
        }
      }, 260);
    } catch (_) {}
  }

  function refreshCameraAnalyzerLoop() {
    clearInterval(state.analyzeTimer); state.analyzeTimer = null;
    const needMotion = state.cameraMode === "security" && state.motionEnabled;
    const needFall = state.cameraMode === "senior" && state.fallEnabled;
    const needPriv = state.privacySilhouette;
    if (!needMotion && !needFall && !needPriv) {
      if ($("camPrivacyCanvas").style.display !== "none") {
        $("camPrivacyCanvas").style.display = "none"; $("camPreview").style.display = "block";
        if (state.localProcessedStream) { state.localProcessedStream.getTracks().forEach(t => t.stop()); state.localProcessedStream = null; syncBroadcastTracks(); }
      }
      return;
    }
    const wc = document.createElement("canvas"); wc.width = 160; wc.height = 90;
    const wctx = wc.getContext("2d", { willReadFrequently: true }); state.prevFrameData = null;
    const pc = $("camPrivacyCanvas"), pctx = pc.getContext("2d", { willReadFrequently: true });
    state.analyzeTimer = setInterval(() => {
      const video = $("camPreview"); if (!video || video.readyState < 2 || !video.videoWidth) return;
      if (state.privacySilhouette) {
        if (pc.width !== 420) {
          pc.width = 420; pc.height = 236; pc.style.display = "block"; video.style.display = "none";
          if (!state.localProcessedStream) { state.localProcessedStream = pc.captureStream(12); syncBroadcastTracks(); }
        }
        pctx.drawImage(video, 0, 0, 420, 236);
        const img = pctx.getImageData(0, 0, 420, 236), d = img.data, out = new Uint8ClampedArray(d.length);
        for (let y = 1; y < 235; y++) for (let x = 1; x < 419; x++) {
          const i = (y * 420 + x) * 4;
          const g1 = (d[i]+d[i+1]+d[i+2])/3, gR = (d[i+4]+d[i+5]+d[i+6])/3, gD = (d[i+420*4]+d[i+420*4+1]+d[i+420*4+2])/3;
          if (Math.abs(g1-gR)+Math.abs(g1-gD) > 28) { out[i]=56; out[i+1]=189; out[i+2]=248; out[i+3]=255; }
          else { out[i]=11; out[i+1]=15; out[i+2]=20; out[i+3]=255; }
        }
        img.data.set(out); pctx.putImageData(img, 0, 0);
      }
      if ((needMotion || needFall) && state.broadcasting) {
        wctx.drawImage(video, 0, 0, 160, 90);
        const curr = wctx.getImageData(0, 0, 160, 90).data;
        if (state.prevFrameData) {
          let changed = 0, minX = 160, maxX = 0, minY = 90, maxY = 0, sumY = 0;
          for (let y = 0; y < 90; y += 2) for (let x = 0; x < 160; x += 2) {
            const i = (y * 160 + x) * 4;
            if (Math.abs(curr[i]-state.prevFrameData[i])+Math.abs(curr[i+1]-state.prevFrameData[i+1])+Math.abs(curr[i+2]-state.prevFrameData[i+2]) > 75) {
              changed++; if (x<minX) minX=x; if (x>maxX) maxX=x; if (y<minY) minY=y; if (y>maxY) maxY=y; sumY+=y;
            }
          }
          if (needMotion && (changed / 3600) * 100 >= Math.max(1.2, (100 - state.motionSens) * 0.14)) {
            emitCameraAlert("motion", "warning", `🛡️ Mouvement détecté — ${$("camNameInput").value}`);
          }
          if (needFall) {
            if (changed > 28) {
              const bw = Math.max(1, maxX - minX), bh = Math.max(1, maxY - minY), cy = (sumY / changed) / 90, now = Date.now();
              if (bh > bw * 1.15 && cy < 0.62) { state.fallState.uprightTs = now; state.fallState.prevCenterY = cy; state.fallState.lowStillCount = 0; }
              else if (now - state.fallState.uprightTs < 6500 && cy - state.fallState.prevCenterY > 0.18 && bw > bh * 1.05 && cy > 0.55) state.fallState.lowStillCount = 1;
            } else if (state.fallState.lowStillCount > 0 && ++state.fallState.lowStillCount >= 10) {
              state.fallState.lowStillCount = 0; triggerFallCountdown("Chute potentielle détectée");
            }
          }
        }
        state.prevFrameData = new Uint8ClampedArray(curr);
      }
    }, 320);
  }

  function emitCameraAlert(kind, severity, message) {
    const now = Date.now();
    if (severity !== "critical" && severity !== "info" && state.lastAlertTs[kind] && now - state.lastAlertTs[kind] < 8000) return;
    state.lastAlertTs[kind] = now;
    broadcastToAllRelays({ type: "alert", kind, severity, message, lat: state.gps.enabled ? state.gps.lat : null, lng: state.gps.enabled ? state.gps.lng : null });
  }

  function triggerFallCountdown(reason) {
    if (state.fallState.countdownTimer) return;
    state.fallState.remaining = 20; $("fallCountdownVal").textContent = 20; $("fallOverlay").classList.add("open"); focusSoon($("fallOverlay"));
    try { if (window.speechSynthesis) { const u = new SpeechSynthesisUtterance("Alerte chute détectée. Appuyez sur Tout va bien."); u.lang = "fr-FR"; window.speechSynthesis.speak(u); } } catch (_) {}
    state.fallState.countdownTimer = setInterval(() => {
      state.fallState.remaining--; $("fallCountdownVal").textContent = Math.max(0, state.fallState.remaining);
      if (state.fallState.remaining <= 0) {
        clearInterval(state.fallState.countdownTimer); state.fallState.countdownTimer = null; $("fallOverlay").classList.remove("open");
        emitCameraAlert("fall", "critical", `🆘 ALERTE CHUTE : ${reason} (${$("camNameInput").value})`);
      }
    }, 1000);
  }

  function cancelFallCountdown() {
    clearInterval(state.fallState.countdownTimer); state.fallState.countdownTimer = null;
    $("fallOverlay").classList.remove("open"); toast("✅ Alerte annulée."); focusSoon();
  }

  // ==================== COCKPIT SURVEILLANCE (MUR TV + TÉLÉPHONE + PC) ====================
  function enterMonitorRole(shareToken = null) {
    state.role = shareToken ? "guest" : "monitor";
    state.shareToken = shareToken;
    if (!shareToken) saveConfig();
    showScreen("monitor");
    showMonitorTab("cameras");
    initBatteryMonitor();

    if (shareToken) {
      openRelayConnection(state.cloudUrl || window.location.origin, false, () => ({ type: "auth-share", shareToken }));
    } else {
      startLanDiscovery();
      if (state.cloudUrl) ensureMonitorConnectedTo(state.cloudUrl, false);
      if (!isAndroid && window.location.origin !== state.cloudUrl) ensureMonitorConnectedTo(window.location.origin, true);
      Object.values(state.pairedCameras).forEach(p => { if (p.lanUrl) ensureMonitorConnectedTo(p.lanUrl, true); });
    }
    renderMosaic();
    updateHonestStatusIndicators();
  }

  function ensureMonitorConnectedTo(httpBase, isLan) {
    return openRelayConnection(httpBase, isLan, () => ({
      type: "register-monitor", name: isAndroid ? "Cockpit Android" : "Cockpit PC",
      camTokens: Object.keys(state.pairedCameras),
    }));
  }

  function mergeRelayCameraList(relayKey, cams) {
    const seen = new Set();
    cams.forEach((c) => {
      seen.add(c.camToken);
      const existing = state.liveCameras.get(c.camToken);
      const rNew = state.relays.get(relayKey), rOld = existing ? state.relays.get(existing.relayKey) : null;
      if (!existing || existing.relayKey === relayKey || (rNew && rNew.isLan) || !rOld || !rOld.connected) {
        state.liveCameras.set(c.camToken, Object.assign({}, c, { relayKey }));
      }
      if (state.role === "monitor") {
        state.pairedCameras[c.camToken] = Object.assign(state.pairedCameras[c.camToken] || {}, {
          camToken: c.camToken, name: c.name, zone: c.zone, offlineSince: null,
          lanUrl: (rNew && rNew.isLan) ? relayKey : (state.pairedCameras[c.camToken]?.lanUrl || ""),
        });
      }
    });
    for (const [tok, info] of Array.from(state.liveCameras.entries())) {
      if (info.relayKey === relayKey && !seen.has(tok)) { state.liveCameras.delete(tok); closeMonitorPeer(tok); }
    }
    if (state.role === "monitor") saveConfig();

    const shareSel = $("shareCamSelect");
    if (shareSel) {
      shareSel.innerHTML = '<option value="*">Toutes mes caméras</option>';
      state.liveCameras.forEach(c => { const o = document.createElement("option"); o.value = c.camToken; o.textContent = c.name; shareSel.appendChild(o); });
    }
    renderMosaic();
    state.liveCameras.forEach((c, tok) => {
      if (c.meta && c.meta.camPaused) {
        closeMonitorPeer(tok);
      } else if (!state.monitorPeers.has(tok)) {
        requestWatchCamera(c);
      }
    });
  }

  function requestWatchCamera(cam) {
    state.monitorPeers.set(cam.camToken, { pc: null, stream: null, audioSender: null, relayKey: cam.relayKey, camClientId: cam.id });
    sendToRelay(cam.relayKey, { type: "watch-request", to: cam.id });
  }

  function ensureSilentAudioTrack() {
    if (state.silentTrack) return { track: state.silentTrack, stream: state.silentStream };
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      const ctx = new AC(), dest = ctx.createMediaStreamDestination(), osc = ctx.createOscillator(), g = ctx.createGain();
      g.gain.value = 0; osc.connect(g); g.connect(dest); osc.start();
      state.silentStream = dest.stream; state.silentTrack = dest.stream.getAudioTracks()[0];
      return { track: state.silentTrack, stream: state.silentStream };
    } catch (_) { return { track: null, stream: null }; }
  }

  async function handleIncomingOffer(relayKey, camClientId, camToken, sdp) {
    const tok = camToken || Array.from(state.liveCameras.values()).find(c => c.id === camClientId)?.camToken;
    if (!tok) return;
    const prev = state.monitorPeers.get(tok); if (prev && prev.pc) try { prev.pc.close(); } catch (_) {}

    const pc = new RTCPeerConnection({ iceServers: getIceServers() });
    // Séparation stricte : videoStream -> <video> (muet), audioStream -> <audio> exclusif, stream -> MediaRecorder
    const remoteStream = new MediaStream();
    const videoStream = new MediaStream();
    const audioStream = new MediaStream();
    const entry = { pc, stream: remoteStream, videoStream, audioStream, audioSender: null, relayKey, camClientId, lastBytes: 0, lastTs: 0, lastAudioBytes: 0, lastAudioTs: 0 };
    state.monitorPeers.set(tok, entry);

    pc.ontrack = (ev) => {
      remoteStream.addTrack(ev.track);
      if (ev.track.kind === "video") {
        videoStream.addTrack(ev.track);
        attachStreamToTile(tok, videoStream);
        if (state.activeFsToken === tok) { $("fsVideo").srcObject = videoStream; $("fsVideo").play().catch(() => {}); }
      } else if (ev.track.kind === "audio") {
        ev.track.enabled = true;
        audioStream.addTrack(ev.track);
        if (state.activeAudioToken === tok) {
          attachExclusiveAudioStream(tok);
        }
      }
    };
    pc.onicecandidate = (ev) => { if (ev.candidate) sendToRelay(relayKey, { type: "ice-candidate", to: camClientId, camToken: tok, candidate: ev.candidate }); };
    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === "failed" || pc.iceConnectionState === "disconnected") {
        setTimeout(() => {
          const cur = state.monitorPeers.get(tok);
          if (cur && cur.pc === pc && ["failed", "disconnected"].includes(pc.iceConnectionState)) sendToRelay(relayKey, { type: "watch-request", to: camClientId });
        }, 2200);
      }
    };
    await pc.setRemoteDescription(new RTCSessionDescription(sdp));
    if (pc.getTransceivers) {
      const audioTrans = pc.getTransceivers().find(t => (t.receiver?.track?.kind === "audio") || (t.sender?.track?.kind === "audio"));
      if (audioTrans) {
        try { audioTrans.direction = state.allowTalk ? "sendrecv" : "recvonly"; } catch (_) {}
        if (state.allowTalk) entry.audioSender = audioTrans.sender;
      }
    }
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    sendToRelay(relayKey, { type: "webrtc-answer", to: camClientId, camToken: tok, sdp: pc.localDescription });
  }

  async function handleIncomingAnswer(relayKey, peerId, sdp) {
    const e = state.cameraPeers.get(`${relayKey}|${peerId}`);
    if (e) await e.pc.setRemoteDescription(new RTCSessionDescription(sdp));
  }

  async function handleIncomingIce(relayKey, peerId, camToken, candidate) {
    const ce = state.cameraPeers.get(`${relayKey}|${peerId}`), me = camToken ? state.monitorPeers.get(camToken) : null;
    const pc = ce ? ce.pc : (me ? me.pc : null);
    if (pc && candidate) try { await pc.addIceCandidate(new RTCIceCandidate(candidate)); } catch (_) {}
  }

  function closeMonitorPeer(tok) {
    const e = state.monitorPeers.get(tok); if (!e) return;
    try { if (e.pc) e.pc.close(); } catch (_) {}
    state.monitorPeers.delete(tok);
    if (state.activeAudioToken === tok) setExclusiveAudioCamera(null);
  }
  function closeAllMonitorPeers() { for (const k of Array.from(state.monitorPeers.keys())) closeMonitorPeer(k); setExclusiveAudioCamera(null); }

  // ==================== ÉCOUTE EXCLUSIVE FAÇON POSTE DE CONTRÔLE (1 CAMÉRA À LA FOIS) ====================
  function attachExclusiveAudioStream(tok) {
    const el = $("monitorActiveAudio");
    if (!el) return false;
    if (!tok) {
      try { el.pause(); } catch (_) {}
      el.srcObject = null;
      return true;
    }
    const peer = state.monitorPeers.get(tok);
    const tracks = (peer && peer.audioStream) ? peer.audioStream.getAudioTracks() : (peer && peer.stream ? peer.stream.getAudioTracks() : []);
    if (!tracks.length) {
      el.srcObject = null;
      return false;
    }
    tracks.forEach(t => { t.enabled = true; });
    el.srcObject = peer.audioStream || new MediaStream(tracks);
    el.muted = false;
    el.volume = 1.0;
    el.play().catch(() => {});
    return true;
  }

  function updateAudioUiBadges() {
    document.querySelectorAll(".cam-tile[data-cam-token]").forEach(tile => {
      const t = tile.dataset.camToken;
      const on = state.activeAudioToken === t;
      tile.classList.toggle("audio-active", on);
      const btn = tile.querySelector("[data-snd]");
      if (btn) {
        btn.textContent = on ? "🔊 Son" : "🔇";
        btn.classList.toggle("btn-ok", on);
        btn.title = on ? "Couper le son de cette caméra" : "Écouter cette caméra (coupe les autres)";
      }
      const hud = tile.querySelector("[data-hud-snd]");
      if (hud) hud.style.display = on ? "inline-flex" : "none";
    });
    if (state.activeFsToken && $("btnFsMute")) {
      const on = state.activeAudioToken === state.activeFsToken;
      $("btnFsMute").textContent = on ? "🔊 Écoute : ON" : "🔇 Écoute : OFF";
      $("btnFsMute").classList.toggle("btn-ok", on);
    }
  }

  function setExclusiveAudioCamera(tok, silentNoTrack = false) {
    state.activeAudioToken = tok || null;
    const ok = attachExclusiveAudioStream(state.activeAudioToken);
    updateAudioUiBadges();
    if (tok && !ok && !silentNoTrack) {
      toast("⚠️ Aucun signal micro reçu de cette caméra (vérifiez la webcam USB sur la Box).");
    } else if (tok && ok && !silentNoTrack) {
      const c = state.liveCameras.get(tok);
      toast(`🔊 Écoute active : ${c ? c.name : "Caméra"}`);
    }
  }

  function toggleExclusiveAudioCamera(tok) {
    if (!tok) return;
    if (state.activeAudioToken === tok) {
      setExclusiveAudioCamera(null);
      toast("🔇 Son coupé");
    } else {
      setExclusiveAudioCamera(tok);
    }
  }

  function handleCameraTelemetry(msg) {
    const c = state.liveCameras.get(msg.camToken); if (!c) return;
    c.meta = Object.assign(c.meta || {}, msg.meta || {});
    const au = $("au-" + c.camToken); if (au && c.meta.audioLevel != null) au.style.width = c.meta.audioLevel + "%";
    const bat = $("bat-" + c.camToken); if (bat && c.meta.battery != null) bat.textContent = `${c.meta.charging ? "⚡" : "🔋"} ${c.meta.battery}%`;
    const gb = $("gps-" + c.camToken); if (gb) gb.style.display = (c.meta.gpsEnabled && c.meta.lat != null) ? "inline-flex" : "none";
    if (state.activeFsToken === c.camToken) $("btnFsMap").style.display = (c.meta.gpsEnabled && c.meta.lat != null) ? "inline-flex" : "none";
  }

  function modeBadgeLabel(mode, zone) {
    if (mode === "baby") return "👶 Bébé";
    if (mode === "senior") return "🧓 Anciens";
    if (mode === "teen") return "🎒 Ado";
    return "🛡️ " + (zone || "Sécurité");
  }

  function renderMosaic() {
    const grid = $("mosaicGrid");
    grid.className = "mosaic-grid" + (state.gridCols !== "auto" ? " cols-" + state.gridCols : "");
    const allLive = Array.from(state.liveCameras.values());
    const liveList = state.monModeFilter === "all" ? allLive : allLive.filter(c => (c.mode || "security") === state.monModeFilter);
    const offlineList = state.monModeFilter === "all" ? Object.values(state.pairedCameras).filter(p => !state.liveCameras.has(p.camToken)) : [];
    $("monCamCount").textContent = `${allLive.length} en ligne / ${Object.keys(state.pairedCameras).length}`;

    if (!liveList.length && !offlineList.length) {
      if (state.monModeFilter !== "all" && allLive.length > 0) {
        grid.innerHTML = `<div class="card" style="grid-column:1/-1; text-align:center; padding:24px;"><p class="hint" style="margin:0;">Aucune caméra active dans ce mode pour l'instant.</p></div>`;
        return;
      }
      grid.innerHTML = `<div class="card" style="grid-column:1/-1; text-align:center; padding:32px;"><div style="font-size:38px; margin-bottom:8px;">🖥️</div><h3 style="margin:0 0 6px;">Ajoutez votre 1re caméra en 5 secondes</h3><p class="hint" style="max-width:460px; margin:0 auto 14px;">Allumez votre Box TV, PC ou téléphone en Mode Caméra puis cliquez ci-dessous (1 clic en Wi-Fi, ou Code 6 chiffres en 4G/5G).</p><button class="btn btn-ok btn-lg" id="btnEmptyAddCam" type="button">+ Ajouter une caméra</button></div>`;
      const b = $("btnEmptyAddCam"); if (b) b.onclick = openAddCamModal;
      return;
    }

    grid.innerHTML = "";
    liveList.forEach((cam) => {
      const m = cam.meta || {}, bat = m.battery != null ? `${m.charging ? "⚡" : "🔋"} ${m.battery}%` : "";
      const isPaused = !!m.camPaused;
      const hasGps = m.gpsEnabled && m.lat != null;
      const rInfo = state.relays.get(cam.relayKey);
      const isAudioOn = !isPaused && state.activeAudioToken === cam.camToken;
      const tile = document.createElement("div");
      tile.className = "cam-tile" + (isAudioOn ? " audio-active" : ""); tile.tabIndex = 0;
      tile.dataset.camToken = cam.camToken;
      tile.innerHTML = `
        <div class="cam-tile-video">
          <video id="vid-${cam.camToken}" autoplay playsinline muted></video>
          ${isPaused ? `<div class="cam-paused-banner"><div style="font-size:22px;">⏸️</div><strong>Caméra désactivée</strong><div class="hint">Application active en veille</div></div>` : ""}
          <div class="hud-top">
            <span class="hud-chip">${escapeHtml(cam.name)}</span>
            <div class="row" style="gap:4px;">
              <span class="hud-chip" data-hud-snd="1" style="display:${isAudioOn ? "inline-flex" : "none"}; background:#134e3a; color:#ecfdf5;">🔊 ÉCOUTE</span>
              <span class="hud-chip">${(rInfo && rInfo.isLan) ? "Wi-Fi Direct" : "4G/5G"}</span>
            </div>
          </div>
          <div class="hud-bot">
            <span class="hud-chip" style="color:${isPaused ? "var(--warn)" : "var(--ok)"};">${isPaused ? "⏸️ VEILLE" : "● DIRECT"}</span>
            <span class="hud-chip" id="bat-${cam.camToken}">${bat}</span>
          </div>
        </div>
        <div class="cam-tile-foot">
          <div class="tile-audio"><div class="tile-audio-fill" id="au-${cam.camToken}" style="width:${m.audioLevel || 0}%"></div></div>
          <div class="row-between">
            <span class="badge">${escapeHtml(modeBadgeLabel(cam.mode, cam.zone))}</span>
            <div class="row">
              <button class="btn btn-sm ${isAudioOn ? "btn-ok" : ""}" data-snd="1" id="snd-${cam.camToken}" type="button" title="Écouter cette caméra (coupe les autres)">${isAudioOn ? "🔊 Son" : "🔇"}</button>
              <button class="btn btn-sm" id="gps-${cam.camToken}" style="display:${hasGps ? "inline-flex" : "none"};" type="button">🗺️</button>
              <button class="btn btn-accent btn-sm" data-fs="1" type="button">⛶ Agrandir</button>
            </div>
          </div>
        </div>`;
      tile.onclick = (e) => {
        const b = e.target.closest("button");
        if (b && (b.id === "gps-" + cam.camToken || b.dataset.snd === "1")) return;
        openFullscreen(cam.camToken);
      };
      tile.querySelector("[data-snd]").onclick = (e) => { e.stopPropagation(); toggleExclusiveAudioCamera(cam.camToken); };
      tile.querySelector("#gps-" + cam.camToken).onclick = (e) => { e.stopPropagation(); const c = state.liveCameras.get(cam.camToken); if (c?.meta?.lat != null) openExternalMap(c.meta.lat, c.meta.lng, c.name); };
      grid.appendChild(tile);
      const p = state.monitorPeers.get(cam.camToken);
      if (p && (p.videoStream || p.stream)) attachStreamToTile(cam.camToken, p.videoStream || p.stream);
    });

    offlineList.forEach((off) => {
      const tile = document.createElement("div"); tile.className = "cam-tile offline";
      tile.innerHTML = `<div class="cam-tile-video" style="display:flex; align-items:center; justify-content:center; flex-direction:column; gap:4px;"><div style="font-size:24px;">⚠️</div><strong style="color:#fda4af;">HORS LIGNE</strong><div class="hint">${off.offlineSince ? "Depuis " + off.offlineSince : "En attente"}</div></div><div class="cam-tile-foot"><div class="row-between"><strong>${escapeHtml(off.name || "Caméra")}</strong><button class="btn btn-ghost btn-sm" data-del="1" type="button">✕ Retirer</button></div></div>`;
      tile.querySelector("[data-del]").onclick = () => { broadcastToAllRelays({ type: "unpair-camera", camToken: off.camToken }); delete state.pairedCameras[off.camToken]; saveConfig(); renderMosaic(); updateHonestStatusIndicators(); };
      grid.appendChild(tile);
    });
  }

  function attachStreamToTile(tok, stream) {
    const v = $("vid-" + tok);
    if (v && v.srcObject !== stream) { v.srcObject = stream; v.play().catch(() => {}); }
  }

  // ==================== PLEIN ÉCRAN (SON ON AUTO + QUALITÉ 1-TAP) ====================
  function applyFsTransform() {
    const v = $("fsVideo"); v.style.transform = `scale(${state.fsZoom}) rotate(${state.fsRotate}deg)`;
    v.classList.toggle("night-vision", state.fsNight); $("fsZoomVal").textContent = `x${state.fsZoom.toFixed(1)}`;
  }

  function openFullscreen(tok) {
    const cam = state.liveCameras.get(tok), peer = state.monitorPeers.get(tok);
    if (!cam) return;
    state.activeFsToken = tok; state.fsZoom = 1.0; state.fsRotate = 0; state.fsNight = false;
    state.fsQuality = (cam.meta && cam.meta.quality) || "720p";
    setPillActive("fsQualityBar", "q", state.fsQuality); applyFsTransform();

    $("fsCamTitle").textContent = cam.name;
    $("fsRecDest").value = state.settings.defaultRecDest || "phone";
    $("btnFsMap").style.display = (cam.meta && cam.meta.gpsEnabled && cam.meta.lat != null) ? "inline-flex" : "none";
    const fsv = $("fsVideo");
    fsv.muted = true; // Le son passe par #monitorActiveAudio (flux audio séparé propre sur haut-parleur)
    if (peer && (peer.videoStream || peer.stream)) { fsv.srcObject = peer.videoStream || peer.stream; fsv.play().catch(() => {}); }
    setExclusiveAudioCamera(tok, true); // Active automatiquement l'écoute de cette caméra (et coupe toute autre)
    $("btnFsPtt").disabled = !state.allowTalk; $("btnFsTalkToggle").disabled = !state.allowTalk;
    $("fsRemoteTools").style.display = state.role === "guest" ? "none" : "flex";
    // Contrôles contextuels stricts : berceuses UNIQUEMENT en mode Bébé, silhouette UNIQUEMENT en mode Anciens, carte Ado UNIQUEMENT en mode Ado !
    const cmode = cam.mode || "security";
    if ($("fsBabyTools")) $("fsBabyTools").style.display = cmode === "baby" ? "inline-flex" : "none";
    if ($("fsSeniorTools")) $("fsSeniorTools").style.display = cmode === "senior" ? "inline-flex" : "none";
    if ($("fsTeenTools")) $("fsTeenTools").style.display = cmode === "teen" ? "inline-flex" : "none";
    $("fullscreenModal").classList.add("open");
    focusSoon($("fullscreenModal"));

    sendToRelay(cam.relayKey, { type: "cmd", to: cam.id, action: "quality-set", payload: { quality: state.fsQuality } });
    clearInterval(state.statsTimer); state.statsTimer = setInterval(updateFullscreenStats, 1500);
  }

  async function updateFullscreenStats() {
    if (!state.activeFsToken) return;
    const peer = state.monitorPeers.get(state.activeFsToken);
    if (!peer || !peer.pc || !peer.pc.getStats) return;
    try {
      const stats = await peer.pc.getStats();
      let res = "", fps = "", mbps = "", akbps = "", rtt = "", route = "P2P";
      stats.forEach((rep) => {
        if (rep.type === "inbound-rtp" && rep.kind === "video") {
          if (rep.frameWidth) res = `${rep.frameWidth}×${rep.frameHeight}`;
          if (rep.framesPerSecond) fps = `${Math.round(rep.framesPerSecond)} fps`;
          const now = rep.timestamp || Date.now();
          if (peer.lastBytes && now > peer.lastTs) mbps = `${(((rep.bytesReceived - peer.lastBytes) * 8) / ((now - peer.lastTs) * 1000)).toFixed(1)} Mbps`;
          peer.lastBytes = rep.bytesReceived; peer.lastTs = now;
        }
        if (rep.type === "inbound-rtp" && rep.kind === "audio") {
          const now = rep.timestamp || Date.now();
          if (peer.lastAudioBytes && now > peer.lastAudioTs) {
            const kb = Math.round(((rep.bytesReceived - peer.lastAudioBytes) * 8) / (now - peer.lastAudioTs));
            if (kb > 0) akbps = `🔊 ${kb} kbps`;
          }
          peer.lastAudioBytes = rep.bytesReceived; peer.lastAudioTs = now;
        }
        if (rep.type === "candidate-pair" && rep.state === "succeeded" && rep.currentRoundTripTime != null) rtt = `${Math.round(rep.currentRoundTripTime * 1000)} ms`;
        if (rep.type === "remote-candidate" && rep.candidateType === "relay") route = "TURN";
      });
      const out = [res, fps, mbps, akbps, rtt, route].filter(Boolean);
      if (out.length) $("fsStatsHud").textContent = out.join(" • ");
    } catch (_) {}
  }

  function closeFullscreen() {
    if (state.rec.active) stopStreamingRecording();
    clearInterval(state.statsTimer); state.statsTimer = null;
    setTalkActive(false); state.talkingContinuous = false; $("btnFsTalkToggle").textContent = "🗣️ Parler : OFF";
    const cam = state.liveCameras.get(state.activeFsToken);
    if (cam) sendToRelay(cam.relayKey, { type: "cmd", to: cam.id, action: "quality-mosaic" });
    state.activeFsToken = null; $("fsVideo").srcObject = null;
    $("fullscreenModal").classList.remove("open");
    focusSoon();
  }

  async function setTalkActive(enable) {
    if (!state.allowTalk || !state.activeFsToken) return;
    const peer = state.monitorPeers.get(state.activeFsToken);
    if (!peer || !peer.audioSender) return;
    if (enable) {
      try {
        if (!state.monitorMicStream) state.monitorMicStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
        const mic = state.monitorMicStream.getAudioTracks()[0]; mic.enabled = true;
        await peer.audioSender.replaceTrack(mic); $("btnFsPtt").classList.add("talking");
      } catch (_) { toast("❌ Micro refusé."); }
    } else {
      await peer.audioSender.replaceTrack(null).catch(() => {});
      $("btnFsPtt").classList.remove("talking");
    }
  }

  // ==================== AJOUT CAMÉRA & SCANNER QR ====================
  function setPairStatus(text, isError = false) {
    const el = $("pairStatusMsg");
    if (!el) return;
    el.textContent = text;
    el.style.color = isError ? "#fda4af" : "#34d399";
  }

  function openAddCamModal() {
    $("addCamModal").classList.add("open"); $("inputPairCode").value = "";
    setPairStatus("");
    startLanDiscovery(); renderLanDiscoveredList(); focusSoon($("addCamModal"));
  }
  function closeAddCamModal() {
    clearTimeout(state.pairTimeout); state.pairTimeout = null;
    $("addCamModal").classList.remove("open"); focusSoon();
  }

  async function submitPairCode(rawCode, explicitRelayUrl = null, explicitToken = null) {
    const clean = String(rawCode || "").replace(/[^0-9]/g, "");
    if (!explicitToken && clean.length !== 6) {
      setPairStatus("⚠️ Entrez les 6 chiffres affichés sur la caméra.", true);
      return;
    }
    if (clean.length === 6) {
      for (const info of state.lanDiscovered.values()) {
        if (String(info.pairCode || "").replace(/[^0-9]/g, "") === clean) { pairWithLanCamera(info); return; }
      }
    }

    const targets = [];
    if (explicitRelayUrl) targets.push({ url: explicitRelayUrl, isLan: explicitRelayUrl.includes("192.168.") || explicitRelayUrl.includes("10.") || explicitRelayUrl.includes("localhost") });
    state.lanDiscovered.forEach(info => { if (info.url && !targets.some(t => t.url === info.url)) targets.push({ url: info.url, isLan: true }); });
    if (state.cloudUrl) targets.push({ url: state.cloudUrl, isLan: false });
    if (!isAndroid && window.location.origin !== state.cloudUrl) targets.push({ url: window.location.origin, isLan: true });

    if (!targets.length) {
      setPairStatus("❌ Aucun serveur relais configuré (voir Réglages).", true);
      return;
    }

    setPairStatus("⏳ Connexion / réveil du serveur relais 4G/5G…");
    // Vérifier rapidement /health du relais Cloud (réveille Render Free si endormi et détecte vite un 404/hors-ligne !)
    const cloudTarget = targets.find(t => !t.isLan);
    if (cloudTarget && !targets.some(t => t.isLan)) {
      try {
        const ctrl = new AbortController();
        const tid = setTimeout(() => ctrl.abort(), 18000);
        const resp = await fetch(cloudTarget.url + "/health", { signal: ctrl.signal });
        clearTimeout(tid);
        if (!resp.ok) {
          setPairStatus(`❌ Serveur relais 4G/5G non déployé ou erreur HTTP ${resp.status} (${cloudTarget.url}). Déployez serveur-relais/ sur Render.`, true);
          return;
        }
      } catch (_) {
        setPairStatus(`❌ Relais 4G/5G injoignable (${cloudTarget.url}). Vérifiez qu'il est bien déployé sur Render.com ou utilisez le même Wi-Fi.`, true);
        return;
      }
    }

    setPairStatus("🔍 Recherche de la caméra avec le code " + formatCode6(clean) + "…");
    clearTimeout(state.pairTimeout);
    state.pairTimeout = setTimeout(() => {
      setPairStatus("❌ Temps dépassé : caméra non trouvée sur le relais. Vérifiez que la Box affiche bien « Cloud 4G/5G » ou « Wi-Fi + 4G/5G ».", true);
    }, 10000);

    targets.forEach((t) => {
      const r = ensureMonitorConnectedTo(t.url, t.isLan); if (!r) return;
      const sendNow = () => { if (r.ws && r.ws.readyState === WebSocket.OPEN) r.ws.send(JSON.stringify({ type: "pair-by-code", pairCode: clean, camToken: explicitToken || "" })); };
      if (r.ws && r.ws.readyState === WebSocket.OPEN) sendNow();
      else if (r.ws) { const prev = r.ws.onopen; r.ws.onopen = () => { if (prev) prev(); setTimeout(sendNow, 250); }; }
    });
  }

  window.onSynapseDeepLink = (queryStr) => {
    try {
      const params = new URLSearchParams(String(queryStr || "").replace(/^\?/, ""));
      const shortCode = params.get("c");
      const add = params.get("addcam");
      if (shortCode) {
        enterMonitorRole();
        openAddCamModal();
        $("inputPairCode").value = formatCode6(shortCode);
        submitPairCode(shortCode);
      } else if (add) {
        enterMonitorRole();
        const d = JSON.parse(decodeURIComponent(escape(atob(add))));
        if (d.r) { state.cloudUrl = d.r; $("setCloudUrl").value = d.r; saveConfig(); }
        openAddCamModal();
        submitPairCode(d.c, d.l || d.r, d.t);
      } else if (params.get("party")) {
        enterMonitorRole(); showMonitorTab("party");
        $("guestPartyCodeInput").value = params.get("party").toUpperCase();
      } else if (params.get("share")) {
        enterMonitorRole(params.get("share"));
      }
    } catch (_) {}
  };

  // ==================== ENREGISTREMENT STREAMING + PREUVES ====================
  async function startStreamingRecording() {
    const cam = state.liveCameras.get(state.activeFsToken), peer = state.monitorPeers.get(state.activeFsToken);
    if (!cam || !peer || !peer.stream) { toast("⚠️ Attendez la vidéo."); return; }
    const dest = $("fsRecDest").value || "phone";
    let mime = ""; for (const m of ["video/webm;codecs=vp8,opus", "video/webm;codecs=vp9,opus", "video/mp4", "video/webm"]) if (window.MediaRecorder && MediaRecorder.isTypeSupported(m)) { mime = m; break; }
    mime = mime || "video/webm";
    const filename = `SynapseCAM_${cam.name.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 26)}_${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.${mime.includes("mp4") ? "mp4" : "webm"}`;
    state.rec = { active: true, dest, recId: null, baseUrl: "", recorder: null, fallbackChunks: [], bytesSent: 0, uploadQueue: Promise.resolve(), timer: null, startTs: Date.now(), camName: cam.name, filename, mime };
    if (dest === "phone" && isAndroid) state.rec.baseUrl = window.location.origin + "/local/rec";
    else if (dest === "pc" || dest === "cloud") state.rec.baseUrl = (state.primaryRelayKey || state.cloudUrl || window.location.origin) + "/api/rec";

    if (state.rec.baseUrl) {
      try {
        const j = await (await fetch(state.rec.baseUrl + "/start", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ filename, camName: cam.name, address: state.settings.address, insurance: state.settings.insurance, customDir: state.settings.pcRecordDir || "", webdavUrl: dest === "cloud" ? state.settings.webdavUrl : "", webdavUser: dest === "cloud" ? state.settings.webdavUser : "", webdavPass: dest === "cloud" ? state.settings.webdavPass : "" }),
        })).json();
        if (j && j.ok && j.recId) state.rec.recId = j.recId; else state.rec.baseUrl = "";
      } catch (_) { state.rec.baseUrl = ""; }
    }
    if (isAndroid && window.SynapseAndroid.setKeepAliveService) window.SynapseAndroid.setKeepAliveService(true, `🔴 Enregistrement : ${cam.name}`);
    const recorder = new MediaRecorder(peer.stream, { mimeType: mime, videoBitsPerSecond: 3200000 });
    recorder.ondataavailable = (ev) => {
      if (!ev.data || !ev.data.size) return;
      state.rec.bytesSent += ev.data.size;
      if (state.rec.baseUrl && state.rec.recId) {
        const b = ev.data, u = `${state.rec.baseUrl}/chunk?id=${encodeURIComponent(state.rec.recId)}`;
        state.rec.uploadQueue = state.rec.uploadQueue.then(async () => { await fetch(u, { method: "POST", body: await b.arrayBuffer() }); }).catch(() => {});
      } else state.rec.fallbackChunks.push(ev.data);
    };
    recorder.onstop = () => finalizeStreamingRecording();
    recorder.start(2000); state.rec.recorder = recorder;
    $("fsRecBadge").style.display = "inline-flex"; $("btnFsRecord").textContent = "⏹️ Arrêter";
    state.rec.timer = setInterval(() => {
      $("fsRecBadge").textContent = `● REC ${formatDuration((Date.now() - state.rec.startTs) / 1000)} (${(state.rec.bytesSent / 1048576).toFixed(1)} Mo)`;
    }, 500);
    toast("🔴 Enregistrement continu démarré !");
  }

  function stopStreamingRecording() {
    if (!state.rec.active) return;
    state.rec.active = false; clearInterval(state.rec.timer);
    $("fsRecBadge").style.display = "none"; $("btnFsRecord").textContent = "⏺️ Enregistrer";
    if (state.rec.recorder && state.rec.recorder.state !== "inactive") state.rec.recorder.stop();
  }

  async function finalizeStreamingRecording() {
    await state.rec.uploadQueue;
    if (isAndroid && !state.bgAudioEnabled && !state.broadcasting && window.SynapseAndroid.setKeepAliveService) window.SynapseAndroid.setKeepAliveService(false, "");
    if (state.rec.baseUrl && state.rec.recId) {
      try {
        const j = await (await fetch(`${state.rec.baseUrl}/finish?id=${encodeURIComponent(state.rec.recId)}`, { method: "POST" })).json();
        if (j && j.ok) { toast(`✅ Preuve SHA-256 : ${j.savedPath}`, 4500); loadPersistentRecordings(); return; }
      } catch (_) {}
    }
    if (state.rec.fallbackChunks.length) {
      const b = new Blob(state.rec.fallbackChunks, { type: state.rec.mime }); triggerDownload(b, state.rec.filename);
      state.sessionRecordings.unshift({ filename: state.rec.filename, sizeKb: Math.max(1, Math.round(b.size / 1024)), mtime: Date.now(), source: "Navigateur", downloadUrl: URL.createObjectURL(b) });
      loadPersistentRecordings();
    }
  }

  async function loadPersistentRecordings() {
    const all = [...state.sessionRecordings];
    if (isAndroid) try { const j = await (await fetch(window.location.origin + "/local/rec/list")).json(); if (j?.items) all.push(...j.items); } catch (_) {}
    const sb = state.primaryRelayKey || (!isAndroid ? window.location.origin : state.cloudUrl);
    if (sb) try { const j = await (await fetch(sb + "/api/rec/list")).json(); if (j?.items) j.items.forEach(it => { it.downloadUrl = sb + it.downloadUrl; all.push(it); }); } catch (_) {}
    const wrap = $("recordingsList");
    if (!all.length) { wrap.innerHTML = '<div class="hint">Aucun enregistrement pour le moment.</div>'; return; }
    all.sort((a, b) => (b.mtime || 0) - (a.mtime || 0)); wrap.innerHTML = "";
    all.forEach((r) => {
      const d = document.createElement("div"); d.className = "rec-item";
      d.innerHTML = `<div class="row-between"><strong>🎬 ${escapeHtml(r.filename)}</strong><span class="badge ok">${escapeHtml(r.source || "Local")} • ${r.sizeKb || 0} Ko</span></div><div class="hint">${formatDateTime(new Date(r.mtime || Date.now()))} • ${escapeHtml(r.savedPath || "")}</div>${r.sha256 ? `<div class="mono">SHA-256 : ${r.sha256}</div>` : ""}<div class="row" style="margin-top:8px;">${r.downloadUrl ? `<a class="btn btn-accent btn-sm" href="${escapeHtml(r.downloadUrl)}" target="_blank" download="${escapeHtml(r.filename)}">▶️ Lire / Télécharger</a>` : ""}${r.proofText ? '<button class="btn btn-sm" data-c="1">📄 Certificat SHA-256</button>' : ""}</div>`;
      const cb = d.querySelector("[data-c]"); if (cb) cb.onclick = () => triggerDownload(new Blob([r.proofText], { type: "text/plain;charset=utf-8" }), r.filename + ".preuve-sha256.txt");
      wrap.appendChild(d);
    });
  }

  function takeTimestampedSnapshot() {
    const v = $("fsVideo"), cam = state.liveCameras.get(state.activeFsToken);
    if (!v || !v.videoWidth || !cam) return;
    const c = document.createElement("canvas"); c.width = v.videoWidth; c.height = v.videoHeight;
    const ctx = c.getContext("2d"); ctx.drawImage(v, 0, 0);
    ctx.fillStyle = "rgba(11,15,20,0.78)"; ctx.fillRect(0, 0, c.width, 34);
    ctx.fillStyle = "#34d399"; ctx.font = "bold 17px monospace";
    ctx.fillText(`SYNAPSE CAM PROTECT • ${formatDateTime()} • ${cam.name}`, 12, 23);
    c.toBlob((b) => {
      if (!b) return;
      const name = `SynapseCAM_Photo_${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.jpg`;
      if (isAndroid && window.SynapseAndroid.savePhoto) {
        const r = new FileReader(); r.onload = () => { window.SynapseAndroid.savePhoto(name, String(r.result).split(",")[1]); toast("📸 Photo enregistrée !"); }; r.readAsDataURL(b);
      } else { triggerDownload(b, name); toast("📸 Photo téléchargée !"); }
    }, "image/jpeg", 0.94);
  }

  function triggerDownload(blob, filename) {
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  }

  // ==================== GPS, ADO, SOIRÉE, PARTAGE & URGENCE ====================
  function setCameraGpsEnabled(enable) {
    state.gps.enabled = !!enable;
    $("btnToggleCamGps").textContent = `📍 Localisation GPS : ${state.gps.enabled ? "ON" : "OFF"}`;
    $("btnToggleCamGps").classList.toggle("btn-ok", state.gps.enabled);
    $("geofenceRow").style.display = state.gps.enabled ? "flex" : "none";
    $("camHudGps").style.display = state.gps.enabled ? "inline-block" : "none";
    if (!state.gps.enabled) {
      if (state.gps.watchId !== null && navigator.geolocation) { navigator.geolocation.clearWatch(state.gps.watchId); state.gps.watchId = null; }
      state.gps.lat = null; state.gps.lng = null; $("camGpsCoordText").textContent = "OFF"; pushCameraMeta(); return;
    }
    $("camGpsCoordText").textContent = "Recherche…";
    const onPos = (lat, lng) => {
      state.gps.lat = Number(lat.toFixed(6)); state.gps.lng = Number(lng.toFixed(6));
      $("camGpsCoordText").textContent = `${state.gps.lat}, ${state.gps.lng}`;
      if (state.geofenceRadius && state.gps.homeLat != null) {
        const d = haversineM(state.gps.homeLat, state.gps.homeLng, state.gps.lat, state.gps.lng);
        if (d > state.geofenceRadius && !state.gps.geoAlerted) { state.gps.geoAlerted = true; emitCameraAlert("geofence", "critical", `📍 SORTIE DE ZONE (${Math.round(d)} m) — ${$("camNameInput").value}`); }
      }
      broadcastToAllRelays({ type: "telemetry", meta: buildCameraMeta() });
    };
    if (isAndroid && window.SynapseAndroid.getLastGps) try { const g = JSON.parse(window.SynapseAndroid.getLastGps()); if (g?.ok) onPos(g.lat, g.lng); } catch (_) {}
    if (navigator.geolocation) state.gps.watchId = navigator.geolocation.watchPosition(p => onPos(p.coords.latitude, p.coords.longitude), () => {}, { enableHighAccuracy: true, maximumAge: 10000 });
  }

  function setupTeenPeriodicBeacon() {
    clearInterval(state.teenBeaconTimer);
    if (state.cameraMode !== "teen" || !state.broadcasting) return;
    if (!state.gps.enabled) setCameraGpsEnabled(true);
    state.teenBeaconTimer = setInterval(() => sendTeenBeacon("Balise GPS Ado"), state.teenIntervalMin * 60000);
  }

  function sendTeenBeacon(prefix) {
    if (!state.gps.enabled) setCameraGpsEnabled(true);
    emitCameraAlert("teen_beacon", "info", `🎒 ${prefix} — ${$("camNameInput").value}${state.battery.level != null ? " • 🔋 " + state.battery.level + "%" : ""}`);
    toast("📍 Position envoyée !");
  }

  function renderPartyState(relayKey, room) {
    if (state.party.hostCode === room.code || (!state.party.guestCode && state.role === "monitor")) {
      state.party.hostCode = room.code; $("partyHostPanel").style.display = "block";
      $("partyActiveTitle").textContent = room.title; $("partyActiveCode").textContent = room.code;
      const publicBase = state.cloudUrl || relayKey || window.location.origin;
      const url = `${publicBase}/?party=${encodeURIComponent(room.code)}`;
      $("partyShareUrl").textContent = url;
      $("partyQrBox").innerHTML = window.SynapseQR.toSvg(url, 188);
      if ($("partyQrBigBox")) {
        $("partyQrBigBox").innerHTML = window.SynapseQR.toSvg(url, 260);
        $("partyQrBigCode").textContent = room.code;
        $("partyQrBigTitle").textContent = room.title || "Retour de Soirée";
      }
      const list = $("partyGuestsList");
      if (!room.guests?.length) list.innerHTML = '<div class="hint">En attente de vos invités…</div>';
      else {
        list.innerHTML = "";
        room.guests.forEach((g) => {
          const d = document.createElement("div"); d.className = "party-guest " + (g.status || "");
          const lbl = g.status === "arrived" ? "✅ Bien rentré(e)" : g.status === "en_route" ? "🚗 En route" : g.status === "sos" ? "🆘 SOS" : "🥂 Présent";
          d.innerHTML = `<div><strong>${escapeHtml(g.name)}</strong> <span class="badge ${g.status==="arrived"?"ok":g.status==="sos"?"danger":""}">${lbl}</span><div class="hint">${g.battery != null ? "🔋 " + g.battery + "%" : ""} ${escapeHtml(g.note || "")}</div></div>${g.lat != null ? '<button class="btn btn-accent btn-sm" data-m="1">🗺️</button>' : ""}`;
          const mb = d.querySelector("[data-m]"); if (mb) mb.onclick = () => openExternalMap(g.lat, g.lng, g.name);
          list.appendChild(d);
        });
      }
    }
    if (state.party.guestCode === room.code) { $("guestPartyControls").style.display = "block"; $("guestPartyTitle").textContent = `🎉 ${room.title}`; }
  }

  function startGuestReturnGps(status, note) {
    state.party.guestStatus = status; $("guestPartyStatusBadge").textContent = status === "sos" ? "🆘 SOS" : "🚗 En route";
    const send = (lat, lng) => broadcastToAllRelays({ type: "party-update", code: state.party.guestCode, guestId: state.party.guestId, name: $("guestNameInput").value.trim() || "Invité", status, battery: state.battery.level, lat, lng, note });
    if (navigator.geolocation) {
      if (state.party.guestWatchId !== null) navigator.geolocation.clearWatch(state.party.guestWatchId);
      state.party.guestWatchId = navigator.geolocation.watchPosition(p => send(Number(p.coords.latitude.toFixed(6)), Number(p.coords.longitude.toFixed(6))), () => send(null, null), { enableHighAccuracy: true });
    } else send(null, null);
    toast(status === "sos" ? "🆘 Alerte SOS envoyée !" : "🚗 Suivi retour activé !");
  }

  function markGuestArrived() {
    if (state.party.guestWatchId !== null && navigator.geolocation) { navigator.geolocation.clearWatch(state.party.guestWatchId); state.party.guestWatchId = null; }
    state.party.guestStatus = "arrived"; $("guestPartyStatusBadge").textContent = "✅ Bien rentré(e) — GPS coupé";
    broadcastToAllRelays({ type: "party-update", code: state.party.guestCode, guestId: state.party.guestId, name: $("guestNameInput").value.trim() || "Invité", status: "arrived", battery: state.battery.level, note: "Bien rentré(e) !" });
    toast("✅ Hôte prévenu et GPS coupé !");
  }

  function handleIncomingAlert(a) {
    state.alerts.unshift(a); if (state.alerts.length > 40) state.alerts.pop();
    if (a.lat != null && a.lng != null) state.lastEmergencyGps = { lat: a.lat, lng: a.lng, label: a.cameraName || "Alerte" };
    const list = $("alertList");
    if (list) {
      list.innerHTML = "";
      state.alerts.forEach(x => {
        const d = document.createElement("div"); d.className = "alert-item " + (x.severity === "critical" ? "critical" : x.severity === "info" ? "info" : "");
        d.innerHTML = `<div><strong>${escapeHtml(x.cameraName || "")}</strong> — ${escapeHtml(x.message)}<div class="hint">${formatDateTime(new Date(x.ts || Date.now()))}</div></div>${x.lat != null ? '<button class="btn btn-accent btn-sm" data-m="1">🗺️</button>' : ""}`;
        const mb = d.querySelector("[data-m]"); if (mb) mb.onclick = () => openExternalMap(x.lat, x.lng, x.cameraName);
        list.appendChild(d);
      });
    }
    toast(`${a.severity === "critical" ? "🆘" : a.severity === "info" ? "✅" : "🔔"} ${a.message}`, 4000);
    if (isAndroid && window.SynapseAndroid.notifyAlert) window.SynapseAndroid.notifyAlert(a.cameraName || "Synapse CAM Protect", a.message, a.severity === "critical");
  }

  function onShareCreated(relayKey, msg) {
    const url = `${relayKey}/?share=${encodeURIComponent(msg.token)}`;
    $("shareUrlOut").textContent = url; $("shareQrBox").innerHTML = window.SynapseQR.toSvg(url, 150);
    $("shareCreatedBox").style.display = "block"; sendToRelay(relayKey, { type: "list-shares" });
  }

  function renderShareList(shares) {
    const w = $("activeSharesList");
    if (!shares.length) { w.innerHTML = '<div class="hint">Aucun lien actif.</div>'; return; }
    w.innerHTML = "";
    shares.forEach(s => {
      const d = document.createElement("div"); d.className = "row-between"; d.style.cssText = "padding:6px 0; border-bottom:1px solid var(--border);";
      d.innerHTML = `<div><strong>${escapeHtml(s.label)}</strong><div class="hint">${s.allowTalk ? "Voir + Parler" : "Lecture seule"}</div></div><button class="btn btn-danger btn-sm" type="button">🔒 Révoquer</button>`;
      d.querySelector("button").onclick = () => broadcastToAllRelays({ type: "revoke-share", token: s.token });
      w.appendChild(d);
    });
  }

  function updateEmergencyDisplay() {
    $("emAddressDisplay").textContent = state.settings.address || "Aucune adresse enregistrée — renseignez-la dans Réglages.";
    $("emInsuranceDisplay").textContent = state.settings.insurance ? "Assurance : " + state.settings.insurance : "";
    let gps = state.lastEmergencyGps;
    if (state.activeFsToken) { const c = state.liveCameras.get(state.activeFsToken); if (c?.meta?.lat != null) gps = { lat: c.meta.lat, lng: c.meta.lng, label: c.name }; }
    if (gps && gps.lat != null) { $("emGpsBox").style.display = "block"; $("emGpsCoords").textContent = `${gps.lat}, ${gps.lng}`; $("btnEmOpenMap").onclick = () => openExternalMap(gps.lat, gps.lng, gps.label); }
    else $("emGpsBox").style.display = "none";
  }

  function dialEmergency(num) {
    if (!num) { toast("⚠️ Numéro non configuré."); return; }
    if (isAndroid && window.SynapseAndroid.dialNumber) window.SynapseAndroid.dialNumber(num);
    else window.location.href = "tel:" + num.replace(/\s+/g, "");
  }

  function initBatteryMonitor() {
    if (initBatteryMonitor._started) return; initBatteryMonitor._started = true;
    const upd = (lvl, chg) => {
      state.battery.level = Math.round(lvl); state.battery.charging = !!chg;
      $("camBatBadge").textContent = `${chg ? "⚡" : "🔋"} ${state.battery.level}%`;
      if (state.broadcasting && !chg && state.battery.level <= 15 && !state.battery.lowAlerted) { state.battery.lowAlerted = true; emitCameraAlert("battery", "warning", `🔋 Batterie faible (${state.battery.level}%)`); }
      if (state.battery.level > 20 || chg) state.battery.lowAlerted = false;
    };
    if (isAndroid && window.SynapseAndroid.getBatteryJson) {
      const p = () => { try { const b = JSON.parse(window.SynapseAndroid.getBatteryJson()); if (b && b.level >= 0) upd(b.level, b.charging); } catch (_) {} };
      p(); setInterval(p, 30000);
    } else if (navigator.getBattery) navigator.getBattery().then(b => { const r = () => upd(b.level * 100, b.charging); r(); b.addEventListener("levelchange", r); }).catch(() => {});
  }

  window.onSynapseExternalSos = (src) => {
    toast(`🆘 SOS (${src}) !`);
    if (state.role === "camera") triggerFallCountdown(`Bouton SOS (${src})`);
    else broadcastToAllRelays({ type: "alert", kind: "sos", severity: "critical", message: `🆘 ALERTE SOS (${src})` });
  };

  // ==================== LIAISONS ÉVÉNEMENTS ====================
  function bindEvents() {
    setInterval(() => {
      const now = formatDateTime(); $("camHudTime").textContent = now.slice(11);
      if (state.activeFsToken) { const c = state.liveCameras.get(state.activeFsToken); $("fsTimestampHud").textContent = `${now} • ${c ? c.name : ""}`; }
    }, 1000);

    $("btnPickCamera").onclick = () => enterCameraRole();
    $("btnPickMonitor").onclick = () => enterMonitorRole();
    $("btnPickPartyGuest").onclick = () => { enterMonitorRole(); showMonitorTab("party"); };
    $("btnCamSwitchRole").onclick = switchRoleToPicker;
    $("btnMonSwitchRole").onclick = switchRoleToPicker;

    document.querySelectorAll(".bnav-btn").forEach(b => { b.onclick = () => showMonitorTab(b.dataset.tab); });

    // Mode Mur TV Plein Écran
    $("btnEnterTvWall").onclick = () => setTvWallMode(true);
    $("btnExitTvWall").onclick = () => setTvWallMode(false);
    document.querySelectorAll("#gridColsPills .q-pill").forEach(b => {
      b.onclick = () => { state.gridCols = b.dataset.cols; setPillActive("gridColsPills", "cols", state.gridCols); renderMosaic(); };
    });

    // Qualité 1-Tap Caméra & Plein écran
    document.querySelectorAll("#camQualityBar .q-pill").forEach(b => {
      b.onclick = () => {
        state.camQuality = b.dataset.q; setPillActive("camQualityBar", "q", state.camQuality); saveConfig();
        if (state.localRawStream) startCameraStream();
        toast("Qualité : " + QUALITY_PRESETS[state.camQuality].label);
      };
    });
    document.querySelectorAll("#fsQualityBar .q-pill").forEach(b => {
      b.onclick = () => {
        state.fsQuality = b.dataset.q; setPillActive("fsQualityBar", "q", state.fsQuality);
        const cam = state.liveCameras.get(state.activeFsToken);
        if (cam) { sendToRelay(cam.relayKey, { type: "cmd", to: cam.id, action: "quality-set", payload: { quality: state.fsQuality } }); toast("Qualité : " + QUALITY_PRESETS[state.fsQuality].label); }
      };
    });

    // Écran Caméra (double MARCHE/ARRÊT Appli + Caméra, centré 1 écran TV)
    if ($("btnAppPower")) {
      $("btnAppPower").onclick = () => {
        const next = !state.appPowerOn;
        setAppPower(next, false);
        toast(next ? "🟢 Application active (arrière-plan autorisé)" : "🔴 Application totalement arrêtée (arrière-plan coupé)");
      };
    }
    $("btnToggleBroadcast").onclick = toggleBroadcast;
    $("btnCycleVideoDevice").onclick = cycleCameraDevice;
    $("btnCamTorch").onclick = toggleTorch;
    $("btnEcoScreen").onclick = () => { state.ecoScreen = true; $("ecoCurtain").classList.add("open"); };
    $("ecoCurtain").onclick = () => { state.ecoScreen = false; $("ecoCurtain").classList.remove("open"); focusSoon(); };
    $("btnScanUsb").onclick = () => {
      const parts = [];
      if (isAndroid && window.SynapseAndroid.scanUsbDevices) {
        try {
          const r = JSON.parse(window.SynapseAndroid.scanUsbDevices());
          if (r.videoDevices?.length) parts.push("🎥 " + r.videoDevices.map(x => x.name).join(", "));
        } catch (_) {}
      }
      if (isAndroid && window.SynapseAndroid.getNativeAudioInfo) {
        try {
          const a = JSON.parse(window.SynapseAndroid.getNativeAudioInfo());
          if (a && a.ok && a.bestName) parts.push((a.hasUsbMic ? "🎙️ USB : " : "🎙️ ") + a.bestName);
        } catch (_) {}
      }
      $("usbScanResult").textContent = parts.join(" • ") || "Branchez votre webcam USB/OTG puis rescannez.";
      enumerateVideoDevices();
    };
    if ($("btnToggleNativeMic")) {
      $("btnToggleNativeMic").onclick = async () => {
        if (!isAndroid || typeof window.SynapseAndroid.getNativeAudioInfo !== "function") {
          toast("ℹ️ Sur PC/Navigateur, le micro USB est déjà géré directement.");
          return;
        }
        state.nativeUsbMicMode = !state.nativeUsbMicMode;
        $("btnToggleNativeMic").textContent = state.nativeUsbMicMode ? "🎙️ Micro USB : Natif" : "🎙️ Micro USB : Auto";
        $("btnToggleNativeMic").classList.toggle("btn-ok", state.nativeUsbMicMode);
        toast(state.nativeUsbMicMode ? "🎙️ Pilote Micro USB Natif activé…" : "🎙️ Retour en mode Micro Auto");
        if (state.localRawStream) {
          try { await startCameraStream(); } catch (_) {}
        }
      };
    }

    // Modale Options Caméra & 4 Cartes Visuelles de Modes
    const applyCameraMode = (m) => {
      state.cameraMode = m;
      setPillActive("camModePills", "mode", m);
      document.querySelectorAll("#camVisualModeGrid .mode-card").forEach(c => c.classList.toggle("active", c.dataset.vmode === m));
      ["security", "baby", "senior", "teen"].forEach(k => { $("panel-mode-" + k).style.display = k === m ? "block" : "none"; });
      const labels = { security: "🛡️ Sécurité", baby: "👶 Bébé", senior: "🧓 Anciens", teen: "🎒 Ado" };
      const btnLabels = { security: "⚙️ Réglages du mode Sécurité", baby: "⚙️ Réglages Bébé & Berceuses", senior: "⚙️ Réglages Anciens (Chute & SOS)", teen: "⚙️ Réglages Ado (GPS & Arrivée)" };
      $("camHudMode").textContent = labels[m] || "🛡️ Sécurité";
      if ($("btnOpenActiveModeSettings")) $("btnOpenActiveModeSettings").textContent = btnLabels[m] || "⚙️ Réglages";
      if (m === "security") { state.camZone = "Sécurité"; setPillActive("camZonePills", "zone", "Sécurité"); }
      if (m === "baby") { state.camZone = "Bébé"; setPillActive("camZonePills", "zone", "Bébé"); }
      if (m === "senior") { state.camZone = "Senior"; setPillActive("camZonePills", "zone", "Senior"); }
      if (m === "teen") { state.camZone = "Ado"; setPillActive("camZonePills", "zone", "Ado"); setupTeenPeriodicBeacon(); }
      refreshCameraAnalyzerLoop(); pushCameraMeta();
    };
    const openModeSettings = () => { $("camOptionsModal").classList.add("open"); focusSoon($("camOptionsModal")); };
    $("btnOpenCamOptions").onclick = openModeSettings;
    if ($("btnOpenActiveModeSettings")) $("btnOpenActiveModeSettings").onclick = openModeSettings;
    $("btnCloseCamOptions").onclick = () => { $("camOptionsModal").classList.remove("open"); focusSoon(); };
    $("camNameInput").oninput = () => { $("camTitleHead").textContent = $("camNameInput").value || "Caméra"; saveConfig(); pushCameraMeta(); };
    $("camCloudInput").onchange = () => { state.cloudUrl = normalizeHttpBase($("camCloudInput").value); $("setCloudUrl").value = state.cloudUrl; saveConfig(); };

    document.querySelectorAll("#camZonePills .q-pill").forEach(b => {
      b.onclick = () => { state.camZone = b.dataset.zone; setPillActive("camZonePills", "zone", state.camZone); saveConfig(); pushCameraMeta(); };
    });
    document.querySelectorAll("#camModePills .q-pill").forEach(b => { b.onclick = () => applyCameraMode(b.dataset.mode); });
    document.querySelectorAll("#camVisualModeGrid .mode-card").forEach(b => {
      b.onclick = () => {
        const m = b.dataset.vmode;
        const already = state.cameraMode === m;
        applyCameraMode(m);
        if (already) openModeSettings();
        else toast(`Mode activé : ${b.querySelector("strong").textContent}`);
      };
    });
    document.querySelectorAll("#monModeFilterPills .q-pill").forEach(b => {
      b.onclick = () => { state.monModeFilter = b.dataset.mfilter; setPillActive("monModeFilterPills", "mfilter", state.monModeFilter); renderMosaic(); };
    });

    $("btnToggleMotion").onclick = () => {
      state.motionEnabled = !state.motionEnabled;
      $("btnToggleMotion").textContent = `Mouvement : ${state.motionEnabled ? "ON" : "OFF"}`;
      $("btnToggleMotion").classList.toggle("btn-ok", state.motionEnabled);
      $("motionSensBox").style.display = state.motionEnabled ? "block" : "none";
      refreshCameraAnalyzerLoop();
    };
    $("btnToggleSound").onclick = () => {
      state.soundEnabled = !state.soundEnabled;
      $("btnToggleSound").textContent = `Bruit fort : ${state.soundEnabled ? "ON" : "OFF"}`;
      $("btnToggleSound").classList.toggle("btn-ok", state.soundEnabled);
    };
    document.querySelectorAll("#motionSensPills .q-pill").forEach(b => {
      b.onclick = () => { state.motionSens = Number(b.dataset.sens); setPillActive("motionSensPills", "sens", state.motionSens); };
    });

    $("btnToggleCry").onclick = () => { state.cryEnabled = !state.cryEnabled; $("btnToggleCry").textContent = `Alerte pleurs : ${state.cryEnabled ? "ON" : "OFF"}`; $("btnToggleCry").classList.toggle("btn-ok", state.cryEnabled); };
    $("btnToggleAutoLullaby").onclick = () => { state.autoLullaby = !state.autoLullaby; $("btnToggleAutoLullaby").textContent = `Berceuse auto : ${state.autoLullaby ? "ON" : "OFF"}`; $("btnToggleAutoLullaby").classList.toggle("btn-ok", state.autoLullaby); };
    $("btnPlayLullabyCam").onclick = () => { state.lullaby.play($("selectLullabyCam").value, 30); toast("🎵 Berceuse lancée"); };
    $("btnStopLullabyCam").onclick = () => state.lullaby.stop();
    $("inputCustomLullaby").onchange = (e) => {
      const f = e.target.files?.[0]; if (!f) return;
      state.lullaby.setCustomAudio(URL.createObjectURL(f), f.name);
      const sel = $("selectLullabyCam"); let o = sel.querySelector('option[value="custom"]') || document.createElement("option");
      o.value = "custom"; o.textContent = "🎧 " + f.name; if (!o.parentNode) sel.appendChild(o); sel.value = "custom";
    };
    $("btnRecordParentVoice").onclick = async () => {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: true }), ch = [], mr = new MediaRecorder(s);
        mr.ondataavailable = e => e.data.size && ch.push(e.data);
        mr.onstop = () => { s.getTracks().forEach(t => t.stop()); state.lullaby.setCustomAudio(URL.createObjectURL(new Blob(ch, { type: "audio/webm" })), "Ma voix"); $("btnRecordParentVoice").textContent = "🎙️ Enregistrer ma voix (15s)"; toast("✅ Voix enregistrée !"); };
        mr.start(); $("btnRecordParentVoice").textContent = "🔴 15s…"; setTimeout(() => mr.state === "recording" && mr.stop(), 15000);
      } catch (_) {}
    };

    $("btnToggleFall").onclick = () => { state.fallEnabled = !state.fallEnabled; $("btnToggleFall").textContent = `Détection chute : ${state.fallEnabled ? "ON" : "OFF"}`; $("btnToggleFall").classList.toggle("btn-ok", state.fallEnabled); refreshCameraAnalyzerLoop(); };
    $("btnToggleSilhouette").onclick = () => { state.privacySilhouette = !state.privacySilhouette; $("btnToggleSilhouette").textContent = `Silhouette intimité : ${state.privacySilhouette ? "ON" : "OFF"}`; $("btnToggleSilhouette").classList.toggle("btn-ok", state.privacySilhouette); refreshCameraAnalyzerLoop(); pushCameraMeta(); };
    $("btnTestFallSos").onclick = () => triggerFallCountdown("Test manuel SOS");
    $("btnCancelFall").onclick = cancelFallCountdown;

    document.querySelectorAll("#teenIntervalPills .q-pill").forEach(b => {
      b.onclick = () => { state.teenIntervalMin = Number(b.dataset.min); setPillActive("teenIntervalPills", "min", state.teenIntervalMin); setupTeenPeriodicBeacon(); };
    });
    $("btnTeenPingNow").onclick = () => sendTeenBeacon("Position manuelle");
    $("btnTeenArrived").onclick = () => sendTeenBeacon("✅ BIEN ARRIVÉ(E)");
    $("btnTeenSos").onclick = () => { if (!state.gps.enabled) setCameraGpsEnabled(true); emitCameraAlert("sos", "critical", `🆘 SOS URGENT ADO : ${$("camNameInput").value}`); };

    $("btnToggleCamGps").onclick = () => setCameraGpsEnabled(!state.gps.enabled);
    document.querySelectorAll("#geofenceRow .q-pill").forEach(b => {
      b.onclick = () => { state.geofenceRadius = Number(b.dataset.geo); setPillActive("geofenceRow", "geo", state.geofenceRadius); };
    });
    $("btnSetGeofenceHome").onclick = () => { if (state.gps.lat != null) { state.gps.homeLat = state.gps.lat; state.gps.homeLng = state.gps.lng; state.gps.geoAlerted = false; toast("📌 Centre fixé !"); } };

    // Moniteur & Ajout
    $("btnOpenAddCam").onclick = openAddCamModal;
    $("btnCloseAddCam").onclick = closeAddCamModal;
    $("btnScanLanNow").onclick = () => { startLanDiscovery(); renderLanDiscoveredList(); toast("📡 Scan Wi-Fi lancé…"); };
    $("btnPairByCode").onclick = () => submitPairCode($("inputPairCode").value);
    $("btnOpenPhoneQr").onclick = () => {
      if (isAndroid && typeof window.SynapseAndroid.openPhoneQrScanner === "function") {
        setPairStatus("📷 Scanner du téléphone ouvert — visez le QR Code sur la TV puis touchez le lien !");
        window.SynapseAndroid.openPhoneQrScanner();
      } else {
        setPairStatus("📷 Ouvrez l'appareil photo de votre téléphone et visez le QR Code sur la TV.", false);
      }
    };
    $("btnClearAlerts").onclick = () => { state.alerts = []; $("alertList").innerHTML = '<div class="hint">Aucune alerte.</div>'; };
    $("btnMonBgAudio").onclick = () => {
      state.bgAudioEnabled = !state.bgAudioEnabled; $("btnMonBgAudio").textContent = `🎧 Fond : ${state.bgAudioEnabled ? "ON" : "OFF"}`;
      if (isAndroid && window.SynapseAndroid.setKeepAliveService) window.SynapseAndroid.setKeepAliveService(state.bgAudioEnabled, "🎧 Écoute fond active");
    };

    // Plein écran
    $("btnCloseFs").onclick = closeFullscreen;
    $("btnFsRecord").onclick = () => state.rec.active ? stopStreamingRecording() : startStreamingRecording();
    $("btnFsSnapshot").onclick = takeTimestampedSnapshot;
    $("btnFsMute").onclick = () => toggleExclusiveAudioCamera(state.activeFsToken);
    $("btnFsMap").onclick = () => { const c = state.liveCameras.get(state.activeFsToken); if (c?.meta?.lat != null) openExternalMap(c.meta.lat, c.meta.lng, c.name); };
    if ($("btnFsTeenMap")) $("btnFsTeenMap").onclick = () => { const c = state.liveCameras.get(state.activeFsToken); if (c?.meta?.lat != null) openExternalMap(c.meta.lat, c.meta.lng, c.name); else toast("📍 GPS Ado non activé sur cette caméra."); };
    $("btnFsZoomIn").onclick = () => { state.fsZoom = Math.min(6, state.fsZoom + 0.5); applyFsTransform(); };
    $("btnFsZoomOut").onclick = () => { state.fsZoom = Math.max(1, state.fsZoom - 0.5); applyFsTransform(); };
    $("btnFsRotate").onclick = () => { state.fsRotate = (state.fsRotate + 90) % 360; applyFsTransform(); };
    $("btnFsNight").onclick = () => { state.fsNight = !state.fsNight; applyFsTransform(); };
    const sendFsCmd = (action, payload = {}) => { const c = state.liveCameras.get(state.activeFsToken); if (c) sendToRelay(c.relayKey, { type: "cmd", to: c.id, action, payload }); };
    $("btnRemoteTorch").onclick = () => sendFsCmd("torch-toggle");
    $("btnRemoteFlip").onclick = () => sendFsCmd("flip-camera");
    $("btnRemotePrivacy").onclick = () => sendFsCmd("privacy-toggle");
    $("btnRemoteEco").onclick = () => sendFsCmd("eco-toggle");
    $("btnRemoteLullabyPlay").onclick = () => { sendFsCmd("lullaby-play", { track: $("fsRemoteLullaby").value, minutes: 30 }); toast("🎵 Berceuse envoyée !"); };
    $("btnRemoteLullabyStop").onclick = () => sendFsCmd("lullaby-stop");
    $("btnFsRename").onclick = () => { const n = prompt("Nouveau nom :", $("fsCamTitle").textContent); if (n && n.trim()) { sendFsCmd("rename", { name: n.trim() }); $("fsCamTitle").textContent = n.trim(); } };

    const ptt = $("btnFsPtt");
    ptt.addEventListener("pointerdown", e => { e.preventDefault(); setTalkActive(true); });
    const stopP = e => { e.preventDefault(); if (!state.talkingContinuous) setTalkActive(false); };
    ptt.addEventListener("pointerup", stopP); ptt.addEventListener("pointerleave", stopP); ptt.addEventListener("pointercancel", stopP);
    $("btnFsTalkToggle").onclick = () => { state.talkingContinuous = !state.talkingContinuous; $("btnFsTalkToggle").textContent = `🗣️ Parler : ${state.talkingContinuous ? "ON" : "OFF"}`; setTalkActive(state.talkingContinuous); };

    // Soirée (toujours sur le relais Cloud 4G/5G pour que les invités puissent l'utiliser sur la route !)
    $("btnCreateParty").onclick = () => {
      const k = state.cloudUrl || state.primaryRelayKey || window.location.origin, r = ensureMonitorConnectedTo(k, false);
      const go = () => sendToRelay(k, { type: "party-create", title: $("partyTitleInput").value.trim() || "Soirée", hostName: $("partyHostInput").value.trim() || "Hôte", hours: Number($("partyDurationSelect").value || 12) });
      if (r?.ws?.readyState === WebSocket.OPEN) go(); else setTimeout(go, 800);
    };
    if ($("btnShowPartyQrBig")) $("btnShowPartyQrBig").onclick = () => { $("partyQrBigModal").classList.add("open"); focusSoon($("partyQrBigModal")); };
    if ($("btnClosePartyQrBig")) $("btnClosePartyQrBig").onclick = () => { $("partyQrBigModal").classList.remove("open"); focusSoon(); };
    $("btnCloseParty").onclick = () => state.party.hostCode && broadcastToAllRelays({ type: "party-close", code: state.party.hostCode });
    $("btnCopyPartyLink").onclick = () => { navigator.clipboard?.writeText($("partyShareUrl").textContent); toast("📋 Lien copié !"); };
    $("btnSharePartyLink").onclick = () => { const t = `🎉 Suivi retour de soirée : ${$("partyShareUrl").textContent}`; if (isAndroid && window.SynapseAndroid.shareText) window.SynapseAndroid.shareText(t); else navigator.share?.({ title: "Soirée", text: t }).catch(() => {}); };
    $("btnJoinPartyGuest").onclick = () => {
      const code = $("guestPartyCodeInput").value.trim().toUpperCase(), name = $("guestNameInput").value.trim();
      if (!code || !name) { toast("⚠️ Entrez le code et votre prénom."); return; }
      state.party.guestCode = code;
      const base = state.cloudUrl || state.primaryRelayKey || window.location.origin;
      openRelayConnection(base, false, () => ({ type: "party-join", code, name, guestId: state.party.guestId, battery: state.battery.level }));
      broadcastToAllRelays({ type: "party-join", code, name, guestId: state.party.guestId, battery: state.battery.level });
      $("guestPartyControls").style.display = "block";
    };
    $("btnGuestDepart").onclick = () => startGuestReturnGps("en_route", "En route");
    $("btnGuestArrived").onclick = markGuestArrived;
    $("btnGuestSos").onclick = () => startGuestReturnGps("sos", "Demande d'aide !");

    // Urgence & Partage
    const openEm = () => { updateEmergencyDisplay(); $("emergencyModal").classList.add("open"); focusSoon($("emergencyModal")); };
    $("btnEmergencyTop").onclick = openEm; $("btnFsEmergency").onclick = openEm;
    $("btnCloseEmergency").onclick = () => { $("emergencyModal").classList.remove("open"); focusSoon(); };
    $("btnDial17").onclick = () => dialEmergency("17"); $("btnDial112").onclick = () => dialEmergency("112");
    $("btnDial18").onclick = () => dialEmergency("18"); $("btnDialLocalPolice").onclick = () => dialEmergency(state.settings.policePhone);

    $("btnOpenShareModal").onclick = () => { $("shareModal").classList.add("open"); broadcastToAllRelays({ type: "list-shares" }); focusSoon($("shareModal")); };
    $("btnCloseShare").onclick = () => { $("shareModal").classList.remove("open"); focusSoon(); };
    $("btnShareAllowTalk").onclick = () => { state.shareAllowTalk = !state.shareAllowTalk; $("btnShareAllowTalk").textContent = `Autoriser à parler : ${state.shareAllowTalk ? "OUI" : "NON"}`; $("btnShareAllowTalk").classList.toggle("btn-ok", state.shareAllowTalk); };
    $("btnCreateShare").onclick = () => broadcastToAllRelays({ type: "create-share", camToken: $("shareCamSelect").value, ttlSec: Number($("shareDuration").value), label: $("shareLabel").value.trim() || "Proche", allowTalk: state.shareAllowTalk });
    $("btnCopyShare").onclick = () => { navigator.clipboard?.writeText($("shareUrlOut").textContent); toast("📋 Copié !"); };
    $("btnNativeShare").onclick = () => { const t = "Accès Synapse CAM Protect : " + $("shareUrlOut").textContent; if (isAndroid && window.SynapseAndroid.shareText) window.SynapseAndroid.shareText(t); else navigator.share?.({ title: "Synapse CAM Protect", text: t }).catch(() => {}); };

    // Réglages
    const saveAll = () => {
      state.cloudUrl = normalizeHttpBase($("setCloudUrl").value || DEFAULT_CLOUD_URL);
      $("camCloudInput").value = state.cloudUrl;
      state.settings.address = $("setAddress").value.trim();
      state.settings.policePhone = $("setPolicePhone").value.trim();
      state.settings.insurance = $("setInsuranceInfo").value.trim();
      state.settings.defaultRecDest = $("setDefaultRecDest").value;
      state.settings.pcRecordDir = $("setPcRecordDir").value.trim();
      state.settings.webdavUrl = $("setWebdavUrl").value.trim();
      state.settings.webdavUser = $("setWebdavUser").value.trim();
      state.settings.webdavPass = $("setWebdavPass").value;
      state.settings.turnUrl = $("setTurnUrl").value.trim();
      state.settings.turnUser = $("setTurnUser").value.trim();
      state.settings.turnPass = $("setTurnPass").value;
      $("fsRecDest").value = state.settings.defaultRecDest;
      saveConfig(); updateEmergencyDisplay();
    };
    $("btnSaveSettings").onclick = () => { saveAll(); toast("💾 Enregistré !"); };
    $("btnApplyStorageServer").onclick = async () => {
      saveAll();
      if (state.role === "monitor" && state.cloudUrl) ensureMonitorConnectedTo(state.cloudUrl, false);
      try {
        const r = await fetch(state.cloudUrl + "/api/storage-config", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ recordDir: state.settings.pcRecordDir, webdavUrl: state.settings.webdavUrl, webdavUser: state.settings.webdavUser, webdavPass: state.settings.webdavPass }) });
        toast(r.ok ? "✅ Synchronisé avec le serveur !" : "💾 Enregistré localement.");
      } catch (_) { toast("💾 Enregistré localement."); }
    };
    $("btnTestCloud").onclick = async () => {
      const u = normalizeHttpBase($("setCloudUrl").value); $("cloudTestResult").textContent = "Test…";
      try { const t0 = performance.now(), j = await (await fetch(u + "/health")).json(); $("cloudTestResult").textContent = j.ok ? `✅ Actif (${Math.round(performance.now() - t0)} ms)` : "⚠️ Erreur"; }
      catch (_) { $("cloudTestResult").textContent = "❌ Relais injoignable"; }
    };
    $("btnRefreshRecs").onclick = loadPersistentRecordings;
    $("btnPairBtSos").onclick = () => { if (isAndroid && window.SynapseAndroid.openBluetoothSettings) window.SynapseAndroid.openBluetoothSettings(); else toast("Utilisez un bouton HID Bluetooth."); };
  }

  function bootstrap() {
    const fillLul = (sel) => { sel.innerHTML = ""; window.SynapseLullabyPlayer.TRACKS.forEach(t => { const o = document.createElement("option"); o.value = t.id; o.textContent = `${t.icon} ${t.name}`; sel.appendChild(o); }); };
    fillLul($("selectLullabyCam")); fillLul($("fsRemoteLullaby"));

    loadConfig();
    bindEvents();

    const params = new URLSearchParams(window.location.search);
    if (params.get("share")) { enterMonitorRole(params.get("share")); return; }
    if (params.get("party")) { enterMonitorRole(); showMonitorTab("party"); $("guestPartyCodeInput").value = params.get("party").toUpperCase(); return; }
    if (params.get("c")) {
      enterMonitorRole();
      openAddCamModal();
      $("inputPairCode").value = formatCode6(params.get("c"));
      submitPairCode(params.get("c"));
      return;
    }
    if (params.get("addcam")) {
      enterMonitorRole();
      try { const d = JSON.parse(decodeURIComponent(escape(atob(params.get("addcam"))))); if (d.r) { state.cloudUrl = d.r; $("setCloudUrl").value = d.r; saveConfig(); } submitPairCode(d.c, d.l || d.r, d.t); } catch (_) {}
      return;
    }

    if (state._savedRole === "camera") enterCameraRole();
    else if (state._savedRole === "monitor") enterMonitorRole();
    else showScreen("role");
  }

  bootstrap();
})();
