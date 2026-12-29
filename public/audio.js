(function () {
  'use strict';

  const SFX_MANIFEST = {
    ar_fire: [
      '/sfx/ar_fire_1.mp3',
      '/sfx/ar_fire_2.mp3',
      '/sfx/ar_fire_3.mp3',
      '/sfx/ar_fire_4.mp3'
    ],
    ar_reload: ['/sfx/ar_reload.mp3'],
    ar_ready: ['/sfx/ar_ready.mp3'],
    br_zoom_in: ['/sfx/br_zoom_in.mp3'],
    br_zoom_out: ['/sfx/br_zoom_out.mp3'],
    br_dryfire: ['/sfx/br_dryfire.mp3'],
    enemy_fire: [
      '/sfx/enemy_fire_1.mp3',
      '/sfx/enemy_fire_2.mp3'
    ],
    shotgun_fire: [
      '/sfx/shotgun_fire_1.mp3',
      '/sfx/shotgun_fire_2.mp3',
      '/sfx/shotgun_fire_3.mp3'
    ],
    shotgun_ready: ['/sfx/shotgun_ready.mp3'],
    shotgun_reload: ['/sfx/shotgun_reload.mp3'],
    shotgun_shell: ['/sfx/shotgun_shell.mp3'],
    ammo_pickup: ['/sfx/ammo_pickup.mp3'],
    pickup_health: ['/sfx/pickup_health.mp3'],
    sniper_fire: [
      '/sfx/sniper_fire_1.mp3',
      '/sfx/sniper_fire_2.mp3',
      '/sfx/sniper_fire_3.mp3'
    ],
    sniper_ready: ['/sfx/sniper_ready.mp3'],
    sniper_reload: ['/sfx/sniper_reload.mp3'],
    sniper_zoom_in: ['/sfx/sniper_zoom_in.mp3'],
    sniper_zoom_out: ['/sfx/sniper_zoom_out.mp3'],
    respawn_countdown: ['/sfx/respawn_countdown.mp3'],
    player_respawn: ['/sfx/player_respawn.mp3'],
    timer_beep: ['/sfx/timer_beep.mp3'],
    shield_hit: ['/sfx/shield_hit.mp3'],
    shield_low: ['/sfx/shield_low.mp3'],
    shield_depleted: ['/sfx/shield_depleted.mp3'],
    shield_charge: ['/sfx/shield_charge.mp3'],
    ui_click: ['/sfx/ui_click.mp3'],
    ui_back: ['/sfx/ui_back.mp3'],
    ui_start: ['/sfx/ui_start.mp3'],
    ui_hover: ['/sfx/ui_hover.mp3'],
    ui_tab: ['/sfx/ui_tab.mp3'],
    explosion: [
      '/sfx/explosion_1.mp3',
      '/sfx/explosion_2.mp3'
    ],
    vehicle_idle: ['/sfx/vehicle_idle.mp3'],
    vehicle_fast: ['/sfx/vehicle_fast.mp3'],
    step_concrete_walk: [
      '/sfx/footstep_concrete_walk_1.mp3',
      '/sfx/footstep_concrete_walk_2.mp3',
      '/sfx/footstep_concrete_walk_3.mp3',
      '/sfx/footstep_concrete_walk_4.mp3'
    ],
    step_concrete_run: [
      '/sfx/footstep_concrete_run_1.mp3',
      '/sfx/footstep_concrete_run_2.mp3',
      '/sfx/footstep_concrete_run_3.mp3',
      '/sfx/footstep_concrete_run_4.mp3'
    ],
    step_concrete_land: [
      '/sfx/footstep_concrete_land_1.mp3',
      '/sfx/footstep_concrete_land_2.mp3',
      '/sfx/footstep_concrete_land_3.mp3'
    ],
    step_dirt_walk: [
      '/sfx/footstep_dirt_walk_1.mp3',
      '/sfx/footstep_dirt_walk_2.mp3',
      '/sfx/footstep_dirt_walk_3.mp3',
      '/sfx/footstep_dirt_walk_4.mp3'
    ],
    step_dirt_run: [
      '/sfx/footstep_dirt_run_1.mp3',
      '/sfx/footstep_dirt_run_2.mp3',
      '/sfx/footstep_dirt_run_3.mp3',
      '/sfx/footstep_dirt_run_4.mp3'
    ],
    step_dirt_land: [
      '/sfx/footstep_dirt_land_1.mp3',
      '/sfx/footstep_dirt_land_2.mp3',
      '/sfx/footstep_dirt_land_3.mp3'
    ]
  };

  class SciFiAudio {
    constructor() {
      this.ctx = null;
      this.master = null;
      this.weaponBus = null;
      this.vehicleBus = null;
      this.noiseBuf = null;
      this.muted = false;
      this.weaponVolume = 0.85;
      this.vehicleVolume = 0.65;
      this.buffers = {};
      this.lastVariant = {};
      this._preloading = false;
      this._vehSrc = null;
      this._vehGain = null;
      this._vehFastSrc = null;
      this._vehFastGain = null;
      this._vehFilter = null;
      this._vehSmoothSpeed = 0;
      this._vehLastUpdate = 0;
      this._vehActive = false;
      this._shieldLoops = { low: null, depleted: null, charge: null };
      this._respawnTimers = [];
      this._lastUiHover = 0;
      window.aegisAudio = this;
    }

    unlock() {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        this.ctx = new AudioCtx();
        this.master = this.ctx.createGain();
        this.master.gain.value = this.muted ? 0 : 0.62;
        this.master.connect(this.ctx.destination);

        this.weaponBus = this.ctx.createGain();
        this.weaponBus.gain.value = this.weaponVolume;
        this.weaponBus.connect(this.master);

        this.vehicleBus = this.ctx.createGain();
        this.vehicleBus.gain.value = this.vehicleVolume;
        this.vehicleBus.connect(this.master);

        this._buildNoiseBuffer();
        this._preloadSamples();
      }
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
    }

    _preloadSamples() {
      if (this._preloading || !this.ctx) return;
      this._preloading = true;
      const ctx = this.ctx;
      Object.entries(SFX_MANIFEST).forEach(([key, urls]) => {
        this.buffers[key] = [];
        urls.forEach((url) => {
          fetch(url)
            .then((res) => (res.ok ? res.arrayBuffer() : null))
            .then((arr) => (arr ? ctx.decodeAudioData(arr) : null))
            .then((decoded) => {
              if (decoded) this.buffers[key].push(decoded);
            })
            .catch(() => {});
        });
      });
    }

    _getBus(busName) {
      if (busName === 'vehicle') return this.vehicleBus || this.master;
      return this.weaponBus || this.master;
    }

    _playSample(key, opts) {
      const list = this.buffers[key];
      if (!list || list.length === 0) return false;
      const o = opts || {};
      let idx = 0;
      if (list.length > 1) {
        idx = Math.floor(Math.random() * list.length);
        if (idx === this.lastVariant[key]) {
          idx = (idx + 1) % list.length;
        }
        this.lastVariant[key] = idx;
      }
      const src = this.ctx.createBufferSource();
      src.buffer = list[idx];
      const baseRate = o.rate || 1.0;
      const jitter = o.rateJitter || 0;
      src.playbackRate.value = jitter > 0 ? baseRate + (Math.random() * 2 - 1) * jitter : baseRate;

      const gain = this.ctx.createGain();
      gain.gain.value = o.gain != null ? o.gain : 0.8;
      src.connect(gain);
      gain.connect(this._getBus(o.bus || 'weapon'));
      const startTime = this.ctx.currentTime + (o.delay || 0);
      src.start(startTime);
      return true;
    }

    _buildNoiseBuffer() {
      const sampleRate = this.ctx.sampleRate;
      const len = sampleRate * 1.2;
      const buf = this.ctx.createBuffer(1, len, sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      this.noiseBuf = buf;
    }

    setWeaponVolume(vol) {
      this.weaponVolume = Math.max(0, Math.min(1, Number(vol) || 0));
      if (this.weaponBus && this.ctx) {
        this.weaponBus.gain.setTargetAtTime(this.weaponVolume, this.ctx.currentTime, 0.02);
      }
    }

    setVehicleVolume(vol) {
      this.vehicleVolume = Math.max(0, Math.min(1, Number(vol) || 0));
      if (this.vehicleBus && this.ctx) {
        this.vehicleBus.gain.setTargetAtTime(this.vehicleVolume, this.ctx.currentTime, 0.02);
      }
    }

    setMuted(muted) {
      this.muted = !!muted;
      if (this.master && this.ctx) {
        this.master.gain.setTargetAtTime(this.muted ? 0 : 0.62, this.ctx.currentTime, 0.02);
      }
    }

    toggleMute() {
      this.setMuted(!this.muted);
      return this.muted;
    }

    _ready() {
      return !!(this.ctx && this.master && !this.muted && this.ctx.state === 'running');
    }

    _ensureVehicleLoop() {
      if (!this.ctx || !this.vehicleBus) return;
      if (!this._vehFilter) {
        const filter = this.ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = 2200;
        filter.Q.value = 0.7;
        filter.connect(this.vehicleBus);
        this._vehFilter = filter;
      }

      if (!this._vehSrc) {
        const idleList = this.buffers.vehicle_idle;
        if (idleList && idleList.length > 0) {
          const buf = idleList[0];
          const src = this.ctx.createBufferSource();
          src.buffer = buf;
          src.loop = true;
          src.loopStart = 0.03;
          src.loopEnd = Math.max(0.5, buf.duration - 0.04);
          src.playbackRate.value = 0.88;

          const gain = this.ctx.createGain();
          gain.gain.value = 0.0001;
          src.connect(gain);
          gain.connect(this._vehFilter);
          src.start(this.ctx.currentTime, src.loopStart);

          this._vehSrc = src;
          this._vehGain = gain;
        }
      }

      if (!this._vehFastSrc) {
        const fastList = this.buffers.vehicle_fast;
        if (fastList && fastList.length > 0) {
          const buf = fastList[0];
          const src = this.ctx.createBufferSource();
          src.buffer = buf;
          src.loop = true;
          src.loopStart = 0.03;
          src.loopEnd = Math.max(0.5, buf.duration - 0.04);
          src.playbackRate.value = 0.88;

          const gain = this.ctx.createGain();
          gain.gain.value = 0.0001;
          src.connect(gain);
          gain.connect(this._vehFilter);
          src.start(this.ctx.currentTime, src.loopStart);

          this._vehFastSrc = src;
          this._vehFastGain = gain;
        }
      }
    }

    updateVehicleEngine(speedNorm, active, boosted = false) {
      this._vehActive = !!active;
      if (!this.ctx || !this.vehicleBus) return;
      const t = this.ctx.currentTime;
      const dt = this._vehLastUpdate > 0 ? Math.min(0.15, Math.max(0.001, t - this._vehLastUpdate)) : 0.016;
      this._vehLastUpdate = t;

      if (!active || this.muted || this.ctx.state !== 'running' || this.vehicleVolume <= 0.001) {
        this._vehSmoothSpeed = 0;
        if (this._vehGain) this._vehGain.gain.setTargetAtTime(0, t, 0.09);
        if (this._vehFastGain) this._vehFastGain.gain.setTargetAtTime(0, t, 0.09);
        return;
      }

      this._ensureVehicleLoop();
      if (!this._vehSrc && !this._vehFastSrc) return;

      const targetSpeed = Math.max(0, Math.min(1, Number(speedNorm) || 0));
      // Smooth acceleration (responsive) and deceleration (natural coast-down)
      const rate = targetSpeed > this._vehSmoothSpeed ? 3.2 : 2.1;
      this._vehSmoothSpeed += (targetSpeed - this._vehSmoothSpeed) * Math.min(1, dt * rate);
      const s = this._vehSmoothSpeed;

      // Equal-power smoothstep crossfade from 0-6s idle loop to 8-15s high-speed loop
      const rawMix = Math.max(0, Math.min(1, (s - 0.12) / 0.68));
      const boostMix = boosted ? 1 : rawMix;
      const smoothMix = boostMix * boostMix * (3 - 2 * boostMix);
      const idleWeight = Math.cos(smoothMix * Math.PI * 0.5);
      const fastWeight = Math.sin(smoothMix * Math.PI * 0.5);

      const overall = 0.52 + s * 0.48 + (boosted ? 0.15 : 0);
      const idleGain = idleWeight * overall * 0.82;
      const fastGain = fastWeight * overall * 1.0;

      if (this._vehGain && this._vehSrc) {
        this._vehGain.gain.setTargetAtTime(this._vehFastSrc ? idleGain : overall * 0.85, t, 0.14);
        this._vehSrc.playbackRate.setTargetAtTime(0.88 + s * 0.30 + (boosted ? 0.10 : 0), t, 0.18);
      }
      if (this._vehFastGain && this._vehFastSrc) {
        this._vehFastGain.gain.setTargetAtTime(this._vehSrc ? fastGain : overall, t, 0.14);
        this._vehFastSrc.playbackRate.setTargetAtTime(0.86 + s * 0.38 + (boosted ? 0.12 : 0), t, 0.18);
      }
      if (this._vehFilter) {
        const cutoff = 2200 + s * 9800 + (boosted ? 3000 : 0);
        this._vehFilter.frequency.setTargetAtTime(Math.min(16000, cutoff), t, 0.16);
      }
    }

    stopVehicleEngine() {
      this._vehActive = false;
      this._vehSmoothSpeed = 0;
      if (!this.ctx) return;
      const t = this.ctx.currentTime;
      if (this._vehGain) this._vehGain.gain.setTargetAtTime(0, t, 0.08);
      if (this._vehFastGain) this._vehFastGain.gain.setTargetAtTime(0, t, 0.08);
    }

    playPulseShot() {
      if (!this._ready()) return;
      if (this._playSample('ar_fire', { gain: 0.75, rateJitter: 0.05, bus: 'weapon' })) return;

      const t = this.ctx.currentTime;
      const bus = this._getBus('weapon');
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(840 + Math.random() * 110, t);
      osc.frequency.exponentialRampToValueAtTime(115, t + 0.11);

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(4200, t);
      filter.frequency.exponentialRampToValueAtTime(480, t + 0.11);
      filter.Q.value = 2.2;

      gain.gain.setValueAtTime(0.28, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
      osc.connect(filter); filter.connect(gain); gain.connect(bus);
      osc.start(t); osc.stop(t + 0.13);
    }

    playShotgunBlast() {
      if (!this._ready()) return;
      if (this._playSample('shotgun_fire', { gain: 0.92, rateJitter: 0.04, bus: 'weapon' })) return;

      const t = this.ctx.currentTime;
      const bus = this._getBus('weapon');
      if (this.noiseBuf) {
        const src = this.ctx.createBufferSource();
        src.buffer = this.noiseBuf;
        const filter = this.ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(950, t);
        filter.frequency.exponentialRampToValueAtTime(180, t + 0.24);
        filter.Q.value = 0.8;

        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.55, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.26);

        src.connect(filter);
        filter.connect(g);
        g.connect(bus);
        src.start(t);
        src.stop(t + 0.27);
      }

      const osc = this.ctx.createOscillator();
      const og = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(190, t);
      osc.frequency.exponentialRampToValueAtTime(42, t + 0.22);
      og.gain.setValueAtTime(0.55, t);
      og.gain.exponentialRampToValueAtTime(0.001, t + 0.23);
      osc.connect(og);
      og.connect(bus);
      osc.start(t);
      osc.stop(t + 0.24);
    }

    playRailgunShot() {
      if (!this._ready()) return;
      if (this._playSample('sniper_fire', { gain: 0.95, rateJitter: 0.03, bus: 'weapon' })) return;

      const t = this.ctx.currentTime;
      const bus = this._getBus('weapon');
      const osc1 = this.ctx.createOscillator();
      const g1 = this.ctx.createGain();
      osc1.type = 'sawtooth';
      osc1.frequency.setValueAtTime(1280, t);
      osc1.frequency.exponentialRampToValueAtTime(68, t + 0.36);
      g1.gain.setValueAtTime(0.32, t);
      g1.gain.exponentialRampToValueAtTime(0.001, t + 0.38);

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(4800, t);
      filter.frequency.exponentialRampToValueAtTime(220, t + 0.36);
      osc1.connect(filter);
      filter.connect(g1);
      g1.connect(bus);
      osc1.start(t);
      osc1.stop(t + 0.4);
    }

    playEnemyShot() {
      if (!this._ready()) return;
      if (this._playSample('enemy_fire', { gain: 0.26, rateJitter: 0.08, bus: 'weapon' })) return;

      const t = this.ctx.currentTime;
      const bus = this._getBus('weapon');
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(420, t);
      osc.frequency.exponentialRampToValueAtTime(160, t + 0.08);
      g.gain.setValueAtTime(0.07, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
      osc.connect(g);
      g.connect(bus);
      osc.start(t);
      osc.stop(t + 0.1);
    }

    playHitmarker(isCrit) {
      if (!this._ready()) return;
      const t = this.ctx.currentTime;
      const bus = this._getBus('weapon');
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(isCrit ? 2100 : 1320, t);
      osc.frequency.exponentialRampToValueAtTime(isCrit ? 1150 : 720, t + 0.06);
      g.gain.setValueAtTime(isCrit ? 0.32 : 0.18, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.065);
      osc.connect(g); g.connect(bus);
      osc.start(t); osc.stop(t + 0.07);
      if (isCrit) {
        const ding = this.ctx.createOscillator();
        const dg = this.ctx.createGain();
        ding.type = 'sine';
        ding.frequency.setValueAtTime(2860, t + 0.035);
        dg.gain.setValueAtTime(0.22, t + 0.035);
        dg.gain.exponentialRampToValueAtTime(0.001, t + 0.17);
        ding.connect(dg); dg.connect(bus);
        ding.start(t + 0.035); ding.stop(t + 0.18);
      }
    }

    playExplosion() {
      if (!this._ready()) return;
      if (this._playSample('explosion', { gain: 0.92, rateJitter: 0.06, bus: 'weapon' })) return;

      const t = this.ctx.currentTime;
      const bus = this._getBus('weapon');
      if (this.noiseBuf) {
        const src = this.ctx.createBufferSource();
        src.buffer = this.noiseBuf;
        const filter = this.ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(820, t);
        filter.frequency.exponentialRampToValueAtTime(90, t + 0.42);
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.42, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
        src.connect(filter);
        filter.connect(g);
        g.connect(bus);
        src.start(t);
        src.stop(t + 0.46);
      }
      const osc = this.ctx.createOscillator();
      const og = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(125, t);
      osc.frequency.exponentialRampToValueAtTime(28, t + 0.36);
      og.gain.setValueAtTime(0.4, t);
      og.gain.exponentialRampToValueAtTime(0.001, t + 0.38);
      osc.connect(og);
      og.connect(bus);
      osc.start(t);
      osc.stop(t + 0.4);
    }

    playPlayerHit() {
      if (!this._ready()) return;
      if (this._playSample('shield_hit', { gain: 0.72, rateJitter: 0.04, bus: 'weapon' })) return;
      const t = this.ctx.currentTime;
      const bus = this._getBus('weapon');
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(180, t);
      osc.frequency.exponentialRampToValueAtTime(65, t + 0.14);
      g.gain.setValueAtTime(0.28, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.15);
      osc.connect(g);
      g.connect(bus);
      osc.start(t);
      osc.stop(t + 0.16);
    }

    playReload(weaponId) {
      if (!this._ready()) return;
      if (weaponId === 'shotgun') {
        const ok1 = this._playSample('shotgun_shell', { gain: 0.72, rateJitter: 0.04, delay: 0.04, bus: 'weapon' });
        this._playSample('shotgun_shell', { gain: 0.72, rateJitter: 0.04, delay: 0.38, bus: 'weapon' });
        const ok2 = this._playSample('shotgun_reload', { gain: 0.82, rateJitter: 0.03, delay: 0.76, bus: 'weapon' });
        if (ok1 || ok2) return;
      } else if (weaponId === 'railgun') {
        const ok1 = this._playSample('sniper_reload', { gain: 0.72, rate: 0.92, delay: 0.02, bus: 'weapon' });
        const ok2 = this._playSample('sniper_ready', { gain: 0.80, rateJitter: 0.03, delay: 0.65, bus: 'weapon' });
        if (ok1 || ok2) return;
      } else {
        if (this._playSample('ar_reload', { gain: 0.78, rateJitter: 0.03, bus: 'weapon' })) return;
      }

      const t = this.ctx.currentTime;
      const bus = this._getBus('weapon');
      if (this.noiseBuf) {
        const s1 = this.ctx.createBufferSource();
        s1.buffer = this.noiseBuf;
        const f1 = this.ctx.createBiquadFilter();
        f1.type = 'bandpass'; f1.frequency.setValueAtTime(1900, t); f1.Q.value = 3.0;
        const g1 = this.ctx.createGain();
        g1.gain.setValueAtTime(0.26, t);
        g1.gain.exponentialRampToValueAtTime(0.001, t + 0.055);
        s1.connect(f1); f1.connect(g1); g1.connect(bus);
        s1.start(t); s1.stop(t + 0.06);
      }
      [440, 660, 990, 1320].forEach((freq, i) => {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = 'triangle';
        const st = t + 0.26 + i * 0.065;
        osc.frequency.setValueAtTime(freq, st);
        g.gain.setValueAtTime(0.14, st);
        g.gain.exponentialRampToValueAtTime(0.001, st + 0.09);
        osc.connect(g); g.connect(bus);
        osc.start(st); osc.stop(st + 0.095);
      });
    }

    playSwitch(weaponId) {
      if (!this._ready()) return;
      const key = weaponId === 'shotgun' ? 'shotgun_ready'
        : weaponId === 'railgun' ? 'sniper_ready'
        : 'ar_ready';
      if (this._playSample(key, { gain: 0.68, rateJitter: 0.04, bus: 'weapon' })) return;

      const t = this.ctx.currentTime;
      const bus = this._getBus('weapon');
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(480, t);
      osc.frequency.exponentialRampToValueAtTime(860, t + 0.05);
      g.gain.setValueAtTime(0.12, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
      osc.connect(g);
      g.connect(bus);
      osc.start(t);
      osc.stop(t + 0.065);
    }

    playPickup(kind = 'shield') {
      if (!this._ready()) return;
      const t = this.ctx.currentTime;
      const bus = this._getBus('weapon');
      if (kind === 'ammo') {
        if (this._playSample('ammo_pickup', { gain: 0.82, rateJitter: 0.04, bus: 'weapon' })) return;
        [520, 780, 1040].forEach((freq, i) => {
          const osc = this.ctx.createOscillator();
          const g = this.ctx.createGain();
          osc.type = 'triangle';
          const st = t + 0.03 + i * 0.055;
          osc.frequency.setValueAtTime(freq, st);
          g.gain.setValueAtTime(0.19, st);
          g.gain.exponentialRampToValueAtTime(0.001, st + 0.14);
          osc.connect(g); g.connect(bus);
          osc.start(st); osc.stop(st + 0.15);
        });
        return;
      }
      if (kind === 'shield' || kind === 'health') {
        if (this._playSample('pickup_health', { gain: 0.72, rateJitter: 0.03, bus: 'weapon' })) return;
      }
      if (kind === 'boost') {
        const sweep = this.ctx.createOscillator();
        const sg = this.ctx.createGain();
        sweep.type = 'sawtooth';
        sweep.frequency.setValueAtTime(220, t);
        sweep.frequency.exponentialRampToValueAtTime(1320, t + 0.28);
        const sf = this.ctx.createBiquadFilter();
        sf.type = 'lowpass'; sf.frequency.setValueAtTime(2600, t);
        sg.gain.setValueAtTime(0.18, t);
        sg.gain.exponentialRampToValueAtTime(0.001, t + 0.32);
        sweep.connect(sf); sf.connect(sg); sg.connect(bus);
        sweep.start(t); sweep.stop(t + 0.34);
      }
      const notes = kind === 'boost' ? [523.25, 783.99, 1046.5, 1567.98] : [587.33, 880, 1174.66];
      notes.forEach((freq, i) => {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = 'sine';
        const st = t + i * 0.055;
        osc.frequency.setValueAtTime(freq, st);
        g.gain.setValueAtTime(0.18, st);
        g.gain.exponentialRampToValueAtTime(0.001, st + 0.22);
        osc.connect(g); g.connect(bus);
        osc.start(st); osc.stop(st + 0.23);
      });
    }

    _ensureShieldLoop(name) {
      if (!this.ctx || !this.weaponBus) return null;
      if (this._shieldLoops[name]) return this._shieldLoops[name];
      const key = name === 'low' ? 'shield_low' : name === 'depleted' ? 'shield_depleted' : 'shield_charge';
      const list = this.buffers[key];
      if (!list || list.length === 0) return null;
      const buf = list[0];
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const gain = this.ctx.createGain();
      gain.gain.value = 0.0001;
      src.connect(gain);
      gain.connect(this.weaponBus);
      src.start(this.ctx.currentTime);
      this._shieldLoops[name] = { src, gain };
      return this._shieldLoops[name];
    }

    updateShieldAudio(shieldPct, recharging, active) {
      if (!this.ctx || !this.weaponBus) return;
      const t = this.ctx.currentTime;
      const canPlay = active && !this.muted && this.ctx.state === 'running';
      const pct = Math.max(0, Math.min(1, Number(shieldPct) || 0));

      const wantDepleted = canPlay && !recharging && pct > 0 && pct <= 0.16;
      const wantLow = canPlay && !recharging && pct > 0.16 && pct <= 0.35;
      const wantCharge = canPlay && recharging && pct < 0.995;

      const setLoop = (name, want, targetGain, tau = 0.06) => {
        if (want) {
          const lp = this._ensureShieldLoop(name);
          if (lp) lp.gain.gain.setTargetAtTime(targetGain, t, tau);
        } else if (this._shieldLoops[name]) {
          this._shieldLoops[name].gain.gain.setTargetAtTime(0, t, 0.05);
        }
      };

      setLoop('depleted', wantDepleted, 0.68);
      setLoop('low', wantLow, 0.55);
      setLoop('charge', wantCharge, 0.36, 0.08);
    }

    stopShieldAudio() {
      if (!this.ctx) return;
      const t = this.ctx.currentTime;
      Object.values(this._shieldLoops).forEach((lp) => {
        if (lp && lp.gain) lp.gain.gain.setTargetAtTime(0, t, 0.04);
      });
    }

    playZoom(weaponId, zoomIn) {
      if (!this._ready()) return;
      if (weaponId === 'railgun') {
        this._playSample(zoomIn ? 'sniper_zoom_in' : 'sniper_zoom_out', { gain: 0.58, bus: 'weapon' });
      } else if (weaponId === 'pulse') {
        this._playSample(zoomIn ? 'br_zoom_in' : 'br_zoom_out', { gain: 0.50, bus: 'weapon' });
      }
    }

    playUi(kind = 'click') {
      if (!this.ctx) this.unlock();
      if (!this.ctx || this.muted) return;
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      const key = kind === 'back' ? 'ui_back'
        : kind === 'start' ? 'ui_start'
        : kind === 'hover' ? 'ui_hover'
        : kind === 'tab' ? 'ui_tab'
        : 'ui_click';
      const gain = kind === 'hover' ? 0.14
        : kind === 'start' ? 0.42
        : kind === 'back' ? 0.34
        : kind === 'tab' ? 0.28
        : 0.32;
      if (kind === 'hover') {
        const now = performance.now();
        if (now - this._lastUiHover < 55) return;
        this._lastUiHover = now;
      }
      this._playSample(key, { gain, bus: 'weapon' });
    }

    playDryFire() {
      if (!this._ready()) return;
      this._playSample('br_dryfire', { gain: 0.65, rateJitter: 0.04, bus: 'weapon' });
    }

    playRespawnCountdown() {
      if (!this._ready()) return;
      this._playSample('respawn_countdown', { gain: 0.68, bus: 'weapon' });
    }

    playRespawn() {
      if (!this._ready()) return;
      this.clearRespawnTimer();
      this._playSample('player_respawn', { gain: 0.78, bus: 'weapon' });
    }

    playTimerBeep() {
      if (!this._ready()) return;
      this._playSample('timer_beep', { gain: 0.55, bus: 'weapon' });
    }

    // Silent wait, then one beep per second for the last 3 seconds; playRespawn() sounds on respawn
    scheduleRespawnCountdown(seconds) {
      this.clearRespawnTimer();
      for (let left = Math.min(3, seconds); left >= 1; left--) {
        this._respawnTimers.push(setTimeout(() => {
          if (left === 1) this.playRespawnCountdown();
          else this.playTimerBeep();
        }, (seconds - left) * 1000));
      }
    }

    clearRespawnTimer() {
      if (this._respawnTimers && this._respawnTimers.length) {
        this._respawnTimers.forEach((id) => clearTimeout(id));
        this._respawnTimers = [];
      }
    }

    playFootstep(surface = 'concrete', sprinting = false, speedNorm = 1) {
      if (!this._ready()) return;
      const surf = surface === 'dirt' ? 'dirt' : 'concrete';
      const key = sprinting ? `step_${surf}_run` : `step_${surf}_walk`;
      const volBase = sprinting ? 0.42 : 0.28;
      const gain = volBase * Math.max(0.55, Math.min(1.15, speedNorm));
      const played = this._playSample(key, {
        gain,
        rate: sprinting ? 1.04 : 0.96,
        rateJitter: 0.06,
        bus: 'weapon'
      });
      if (!played) {
        const fallbackKey = surf === 'dirt' ? 'step_dirt_run' : 'step_concrete_run';
        this._playSample(fallbackKey, { gain: gain * 0.85, rate: 0.94, rateJitter: 0.06, bus: 'weapon' });
      }
    }

    playLand(surface = 'concrete', intensity = 1) {
      if (!this._ready()) return;
      const surf = surface === 'dirt' ? 'dirt' : 'concrete';
      const key = `step_${surf}_land`;
      const gain = 0.46 * Math.max(0.45, Math.min(1.25, intensity));
      this._playSample(key, {
        gain,
        rate: 0.98,
        rateJitter: 0.05,
        bus: 'weapon'
      });
    }

    playJumpBoost() {
      if (!this._ready()) return;
      const t = this.ctx.currentTime;
      const bus = this._getBus('vehicle');
      if (this.noiseBuf) {
        const src = this.ctx.createBufferSource();
        src.buffer = this.noiseBuf;
        const f = this.ctx.createBiquadFilter();
        f.type = 'bandpass';
        f.frequency.setValueAtTime(420, t);
        f.frequency.exponentialRampToValueAtTime(1600, t + 0.18);
        f.Q.value = 1.4;
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.24, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.20);
        src.connect(f); f.connect(g); g.connect(bus);
        src.start(t); src.stop(t + 0.21);
      }
      const osc = this.ctx.createOscillator();
      const og = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(110, t);
      osc.frequency.exponentialRampToValueAtTime(290, t + 0.16);
      og.gain.setValueAtTime(0.18, t);
      og.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
      osc.connect(og); og.connect(bus);
      osc.start(t); osc.stop(t + 0.19);
    }

    playWaveStart() {
      if (!this._ready()) return;
      const t = this.ctx.currentTime;
      const bus = this._getBus('weapon');
      [220, 277.2, 329.6, 440].forEach((freq, i) => {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = 'triangle';
        const st = t + i * 0.09;
        osc.frequency.setValueAtTime(freq, st);
        g.gain.setValueAtTime(0.14, st);
        g.gain.exponentialRampToValueAtTime(0.001, st + 0.45);
        osc.connect(g);
        g.connect(bus);
        osc.start(st);
        osc.stop(st + 0.48);
      });
    }
  }

  window.SciFiAudio = SciFiAudio;
})();
