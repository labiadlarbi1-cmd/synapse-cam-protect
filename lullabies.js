/**
 * Synapse CAM v1.0 — Moteur de Berceuses & Sons Apaisants (100 % hors-ligne & libre de droits)
 * Génère des sons doux en temps réel via Web Audio API + lecture de fichiers audio perso / voix parent.
 */
class SynapseLullabyPlayer {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.currentTrack = null;
    this.volume = 0.55;
    this.isPlaying = false;
    this._loopTimer = null;
    this._stopTimer = null;
    this._activeNodes = [];
    this._customEl = null;
    this.customAudioUrl = null;
    this.customAudioName = null;
    this.onStateChange = null;
  }

  static get TRACKS() {
    return [
      { id: "brahms", name: "Boîte à musique (Berceuse de Brahms)", icon: "🎵", desc: "Mélodie classique douce, libre de droits" },
      { id: "twinkle", name: "Étoile scintillante (Berceuse douce)", icon: "⭐", desc: "Notes cristallines apaisantes" },
      { id: "whitenoise", name: "Bruit blanc apaisant", icon: "🌬️", desc: "Son continu type cocon utérin" },
      { id: "rain", name: "Pluie douce d'été", icon: "🌧️", desc: "Bruit rose filtré calme et régulier" },
      { id: "heartbeat", name: "Battement de cœur maternel (60 BPM)", icon: "💓", desc: "Rythme lent rassurant" },
    ];
  }

  _ensureCtx() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.volume;
      this.masterGain.connect(this.ctx.destination);
    }
    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
  }

  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, Number(v)));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.08);
    }
    if (this._customEl) {
      this._customEl.volume = this.volume;
    }
    this._emit();
  }

  setCustomAudio(url, name) {
    this.customAudioUrl = url;
    this.customAudioName = name || "Audio personnalisé";
    this._emit();
  }

  play(trackId, minutes = 20) {
    this.stop(true);
    this.currentTrack = trackId;
    this.isPlaying = true;

    if (trackId === "custom" && this.customAudioUrl) {
      this._customEl = new Audio(this.customAudioUrl);
      this._customEl.loop = true;
      this._customEl.volume = this.volume;
      this._customEl.play().catch(() => {});
    } else {
      this._ensureCtx();
      if (trackId === "brahms") this._startMelody(this._brahmsNotes(), 430);
      else if (trackId === "twinkle") this._startMelody(this._twinkleNotes(), 480);
      else if (trackId === "whitenoise") this._startNoise("white", 680);
      else if (trackId === "rain") this._startNoise("pink", 1250);
      else if (trackId === "heartbeat") this._startHeartbeat();
      else this._startMelody(this._brahmsNotes(), 430);
    }

    if (minutes && Number(minutes) > 0) {
      this._stopTimer = setTimeout(() => this.stop(), Number(minutes) * 60 * 1000);
    }
    this._emit();
  }

  stop(silent = false) {
    if (this._loopTimer) { clearInterval(this._loopTimer); this._loopTimer = null; }
    if (this._stopTimer) { clearTimeout(this._stopTimer); this._stopTimer = null; }
    this._activeNodes.forEach(n => {
      try { if (n.stop) n.stop(); } catch (_) {}
      try { n.disconnect(); } catch (_) {}
    });
    this._activeNodes = [];
    if (this._customEl) {
      try { this._customEl.pause(); this._customEl.currentTime = 0; } catch (_) {}
      this._customEl = null;
    }
    this.isPlaying = false;
    if (!silent) this._emit();
  }

  _emit() {
    if (typeof this.onStateChange === "function") {
      this.onStateChange({
        isPlaying: this.isPlaying,
        track: this.currentTrack,
        volume: this.volume,
        hasCustom: !!this.customAudioUrl,
        customName: this.customAudioName,
      });
    }
  }

  _playBellNote(freq, durSec) {
    if (!this.ctx || !freq) return;
    const now = this.ctx.currentTime;
    const osc1 = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc1.type = "sine";
    osc2.type = "triangle";
    osc1.frequency.setValueAtTime(freq, now);
    osc2.frequency.setValueAtTime(freq * 2, now);

    const g2 = this.ctx.createGain();
    g2.gain.value = 0.14;
    osc2.connect(g2);
    osc1.connect(g);
    g2.connect(g);
    g.connect(this.masterGain);

    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(0.32, now + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, now + durSec);

    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + durSec + 0.05);
    osc2.stop(now + durSec + 0.05);
  }

  _brahmsNotes() {
    // Berceuse de Brahms (Wiegenlied) en Do majeur (Hz)
    const E4=329.63, F4=349.23, G4=392.00, A4=440.00, B4=493.88, C5=523.25, D5=587.33, E5=659.25, F5=698.46, G5=783.99;
    return [
      E4, E4, G4, 0, E4, E4, G4, 0,
      E4, G4, C5, B4, A4, A4, G4, 0,
      D4_FIX(293.66), E4, F4, D4_FIX(293.66), D4_FIX(293.66), E4, F4, 0,
      D4_FIX(293.66), F4, B4, A4, G4, B4, C5, 0,
      C5, C5, C5, 0, A4, F4, G4, 0,
      E4, C4_FIX(261.63), F4, G4, A4, G4, 0, 0,
      C5, C5, C5, 0, A4, F4, G4, 0,
      E4, C4_FIX(261.63), F4, E4, D4_FIX(293.66), C4_FIX(261.63), 0, 0
    ];
    function D4_FIX(v) { return v; }
    function C4_FIX(v) { return v; }
  }

  _twinkleNotes() {
    const C4=261.63, D4=293.66, E4=329.63, F4=349.23, G4=392.00, A4=440.00;
    return [
      C4, C4, G4, G4, A4, A4, G4, 0,
      F4, F4, E4, E4, D4, D4, C4, 0,
      G4, G4, F4, F4, E4, E4, D4, 0,
      G4, G4, F4, F4, E4, E4, D4, 0,
      C4, C4, G4, G4, A4, A4, G4, 0,
      F4, F4, E4, E4, D4, D4, C4, 0
    ];
  }

  _startMelody(notes, stepMs) {
    let idx = 0;
    const tick = () => {
      if (!this.isPlaying) return;
      const f = notes[idx % notes.length];
      if (f > 0) this._playBellNote(f, (stepMs / 1000) * 2.4);
      idx++;
    };
    tick();
    this._loopTimer = setInterval(tick, stepMs);
  }

  _startNoise(kind, cutoffHz) {
    const sampleRate = this.ctx.sampleRate;
    const len = sampleRate * 4;
    const buf = this.ctx.createBuffer(1, len, sampleRate);
    const out = buf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      if (kind === "pink") {
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.0168980;
        out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.06;
        b6 = white * 0.115926;
      } else {
        out[i] = white * 0.25;
      }
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const filter = this.ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = cutoffHz;
    src.connect(filter);
    filter.connect(this.masterGain);
    src.start();
    this._activeNodes.push(src, filter);
  }

  _startHeartbeat() {
    const pulse = (delay, freq, gainVal) => {
      const now = this.ctx.currentTime + delay;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now);
      osc.frequency.exponentialRampToValueAtTime(34, now + 0.18);
      g.gain.setValueAtTime(0.0001, now);
      g.gain.exponentialRampToValueAtTime(gainVal, now + 0.025);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);
      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.25);
    };
    const beat = () => {
      if (!this.isPlaying) return;
      pulse(0.0, 74, 0.55);
      pulse(0.24, 62, 0.38);
    };
    beat();
    this._loopTimer = setInterval(beat, 1000);
  }
}

window.SynapseLullabyPlayer = SynapseLullabyPlayer;
