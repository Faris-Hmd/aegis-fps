(function () {
  'use strict';

  const MAP_META = {
    meadow: {
      title: 'الشلال',
      desc: 'وادي واسع، جسور علوية، أبراج مراقبة ومبانٍ قابلة للدخول والاختباء.',
      img: '/img/fps-map-meadow.webp'
    },
    guardian_full: {
      title: 'جارديان',
      desc: 'ساحة غابات معلّقة متعددة الطوابق مع مصاعد جاذبية وضباب فيروزي وإضاءة Halo 3.',
      img: '/img/fps-map-guardian.webp'
    },
    haven: {
      title: 'هيفن',
      desc: 'مجمع خيال علمي متماثل وسريع الإيقاع مثالي لمواجهات الفريق.',
      img: '/img/fps-map-haven.webp'
    },
    arena: {
      title: 'أرينا',
      desc: 'حلبة قتال عالية الدقة مع غطاء تكتيكي متوازن واشتباكات متواصلة.',
      img: '/img/fps-map-arena.webp'
    },
    blockout: {
      title: 'بلوك أوت',
      desc: 'تضاريس صخرية مفتوحة ومرتفعات تكتيكية مثالية للقنص والمناورة السريعة.',
      img: '/img/fps-map-blockout.webp?v=2'
    }
  };

  function enterFullscreenLandscape() {
    try {
      const el = document.documentElement;
      const req = el.requestFullscreen || el.webkitRequestFullscreen || el.msRequestFullscreen;
      if (!document.fullscreenElement && req) {
        const res = req.call(el);
        if (res && typeof res.then === 'function') {
          res.then(() => {
            try { screen.orientation?.lock?.('landscape')?.catch?.(() => {}); } catch (_) {}
          }).catch(() => {});
        }
      } else {
        try { screen.orientation?.lock?.('landscape')?.catch?.(() => {}); } catch (_) {}
      }
    } catch (_) {}
  }

  function initLobbyUI() {
    if (/AegisFpsApk/i.test(navigator.userAgent) || new URLSearchParams(location.search).get('apk') === '1') {
      document.documentElement.classList.add('is-apk');
    }
    const root = document.getElementById('overlay-start');
    const backdrop = document.getElementById('al-backdrop');
    const backBtn = document.getElementById('btn-step-back');
    const mapTitle = document.getElementById('al-map-title');
    const mapDesc = document.getElementById('al-map-desc');
    const homeName = document.getElementById('home-name-input');
    const lanName = document.getElementById('lan-name-input');
    const settingsModal = document.getElementById('al-settings-modal');

    // Sync player name between home input, LAN input & localStorage
    const savedName = localStorage.getItem('aegis_fps_lan_name') || '';
    if (homeName) homeName.value = savedName;
    if (lanName) lanName.value = savedName;
    const syncName = (val) => {
      const clean = String(val || '').slice(0, 18);
      if (homeName && homeName.value !== clean) homeName.value = clean;
      if (lanName && lanName.value !== clean) lanName.value = clean;
      if (clean.trim()) localStorage.setItem('aegis_fps_lan_name', clean.trim());
    };
    homeName?.addEventListener('input', () => syncName(homeName.value));
    lanName?.addEventListener('input', () => syncName(lanName.value));

    const requirePlayerName = () => {
      const n = (homeName?.value || lanName?.value || '').trim();
      if (!n) {
        if (root?.dataset.step === 'home') homeName?.focus();
        else lanName?.focus();
        return false;
      }
      syncName(n);
      return true;
    };

    // Auto fullscreen + landscape lock on first touch gesture
    let firstGestureDone = false;
    window.addEventListener('pointerdown', () => {
      if (firstGestureDone) return;
      firstGestureDone = true;
      if ('ontouchstart' in window || navigator.maxTouchPoints > 0) {
        enterFullscreenLandscape();
      }
    }, { once: true, passive: true });
    document.getElementById('btn-rotate-fullscreen')?.addEventListener('click', enterFullscreenLandscape);

    // Step Navigation
    const setStep = (step) => {
      if (!root) return;
      root.dataset.step = step;
      if (backBtn) backBtn.classList.toggle('al-hidden', step === 'home');
    };
    setStep('home');

    const syncMapHero = (mapId) => {
      const meta = MAP_META[mapId] || MAP_META.meadow;
      if (backdrop) backdrop.style.backgroundImage = `url('${meta.img}')`;
      if (mapTitle) mapTitle.textContent = meta.title;
      if (mapDesc) mapDesc.textContent = meta.desc;
    };
    syncMapHero(document.querySelector('.al-map-card-lg.active')?.dataset.map || 'meadow');

    document.querySelectorAll('.map-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const m = btn.dataset.map;
        if (m && MAP_META[m]) syncMapHero(m);
      });
    });

    // Home -> Solo
    document.getElementById('btn-choose-solo')?.addEventListener('click', () => {
      if (window.FpsMiniGame) window.FpsMiniGame.playMode = 'solo';
      setStep('solo');
    });

    // Home -> LAN (requires name)
    document.getElementById('btn-choose-lan')?.addEventListener('click', () => {
      if (!requirePlayerName()) return;
      if (window.FpsMiniGame) {
        window.FpsMiniGame.playMode = 'pvp';
        window.FpsMiniGame.sendLan?.({ type: 'fps_list' });
      }
      setStep('lan');
    });

    // Back button behavior
    backBtn?.addEventListener('click', () => {
      const step = root?.dataset.step;
      if (step === 'lobby') {
        document.getElementById('btn-lan-leave')?.click();
        setStep('lan');
      } else {
        setStep('home');
      }
    });

    // Hook called by game.js whenever LAN room state updates
    window._onFpsLanLobbyChange = (room) => {
      if (room) {
        setStep('lobby');
        if (room.map && MAP_META[room.map]) syncMapHero(room.map);
      } else if (root?.dataset.step === 'lobby') {
        setStep('lan');
      }
    };

    // Host-only PvP / Co-op toggle inside the LAN room
    document.querySelectorAll('#lobby-mode-seg .al-seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        const mode = btn.dataset.lmode === 'coop' ? 'coop' : 'pvp';
        const game = window.FpsMiniGame;
        if (!game || !game.lan?.room || game.lan.room.hostId !== game.lan.playerId) return;
        game.playMode = mode;
        game.sendLan({ type: 'fps_settings', mode });
      });
    });

    // Solo mode toggle (Survival / Timed)
    document.querySelectorAll('#al-solo-mode-seg .al-seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const gm = btn.dataset.gamemode === 'timed' ? 'timed' : 'survival';
        document.querySelectorAll('#al-solo-mode-seg .al-seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
        if (window.FpsMiniGame) window.FpsMiniGame.gameMode = gm;
      });
    });

    // PWA Service Worker & Install prompt button
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
    let deferredInstallPrompt = null;
    const installBtn = document.getElementById('btn-install-app');
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      installBtn?.classList.remove('al-hidden');
    });
    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      installBtn?.classList.add('al-hidden');
    });
    installBtn?.addEventListener('click', async () => {
      if (!deferredInstallPrompt) return;
      try {
        deferredInstallPrompt.prompt();
        await deferredInstallPrompt.userChoice;
      } catch (_) {}
      deferredInstallPrompt = null;
      installBtn.classList.add('al-hidden');
    });

    // Auto live-reload on dev edits (pushed immediately to phone & desktop browsers)
    if (typeof EventSource === 'function') {
      try {
        const es = new EventSource('/api/live-reload');
        es.addEventListener('reload', () => {
          location.reload();
        });
      } catch (_) {}
    }

    // Also switch back to LAN browser when leaving room
    document.getElementById('btn-lan-leave')?.addEventListener('click', () => setStep('lan'));

    // Settings Modal
    const openSettings = () => settingsModal?.classList.remove('hidden');
    const closeSettings = () => settingsModal?.classList.add('hidden');
    document.getElementById('btn-open-settings')?.addEventListener('click', openSettings);
    document.getElementById('btn-close-settings')?.addEventListener('click', closeSettings);
    settingsModal?.addEventListener('click', (e) => {
      if (e.target === settingsModal) closeSettings();
    });

    // Close settings modal when opening HUD editor
    document.getElementById('btn-edit-hud')?.addEventListener('click', closeSettings);

    // Graphics quality
    document.querySelectorAll('#al-gfx-seg .al-seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const q = btn.dataset.gfx === 'low' ? 'low' : 'high';
        document.querySelectorAll('#al-gfx-seg .al-seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
        localStorage.setItem('aegis_sector9_gfx', q);
        if (window.FpsMiniGame) {
          window.FpsMiniGame.gfxQuality = q;
          window.FpsMiniGame.applyGraphicsSettings?.();
        }
      });
    });

    // Global Halo 3 UI sound effects for buttons, tabs, map cards, and navigation
    const getUiAudio = () => {
      if (window.aegisAudio) return window.aegisAudio;
      if (window.FpsMiniGame?.audio) return window.FpsMiniGame.audio;
      if (window.SciFiAudio) {
        try {
          window.aegisAudio = new window.SciFiAudio();
          return window.aegisAudio;
        } catch (_) {}
      }
      return null;
    };

    const isCombatBtn = (el) =>
      !!el.closest('#touch-controls, #equip-prompt, #btn-weapon-switch');

    const classifyUiBtn = (btn) => {
      const id = btn.id || '';
      if (
        id === 'btn-step-back' ||
        id === 'btn-close-settings' ||
        id === 'btn-lan-leave' ||
        id === 'btn-exit-pause' ||
        id === 'btn-home-over' ||
        id === 'btn-resume'
      ) return 'back';
      if (
        id === 'btn-start' ||
        id === 'btn-lan-start' ||
        id === 'btn-lan-create' ||
        id === 'btn-retry'
      ) return 'start';
      if (
        btn.classList.contains('map-btn') ||
        btn.classList.contains('al-seg-btn') ||
        btn.classList.contains('lan-tab') ||
        btn.classList.contains('al-rail-btn')
      ) return 'tab';
      return 'click';
    };

    document.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('button, [role="button"]') : null;
      if (!btn || btn.disabled || isCombatBtn(btn)) return;
      const audio = getUiAudio();
      if (audio && audio.playUi) audio.playUi(classifyUiBtn(btn));
    }, true);

    document.addEventListener('pointerenter', (e) => {
      if (e.pointerType !== 'mouse') return;
      const btn = e.target && e.target.closest ? e.target.closest('button, [role="button"]') : null;
      if (!btn || btn.disabled || isCombatBtn(btn)) return;
      const audio = window.aegisAudio || window.FpsMiniGame?.audio;
      if (audio && audio.ctx && audio.ctx.state === 'running' && audio.playUi) {
        audio.playUi('hover');
      }
    }, true);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initLobbyUI);
  } else {
    initLobbyUI();
  }
})();
