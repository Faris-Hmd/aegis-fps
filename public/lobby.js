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

    document.addEventListener('click', (ev) => {
      const btn = ev.target && ev.target.closest ? ev.target.closest('.map-btn') : null;
      if (!btn || ev.target.closest('.al-map-del-btn')) return;
      const m = btn.dataset.map;
      if (m && MAP_META[m]) syncMapHero(m);
    });

    // === Custom GLB Map Importer (Server API + IndexedDB APK fallback) ===
    const CMAP_DB = 'aegis-custom-maps';
    const CMAP_STORE = 'maps';
    const localBlobUrls = new Map();
    const escapeAttr = (s) => String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    const openDb = () => new Promise((resolve, reject) => {
      if (!window.indexedDB) { reject(new Error('IndexedDB unavailable')); return; }
      const req = indexedDB.open(CMAP_DB, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(CMAP_STORE)) req.result.createObjectStore(CMAP_STORE, { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const idbList = async () => {
      try {
        const db = await openDb();
        return await new Promise((resolve, reject) => {
          const r = db.transaction(CMAP_STORE, 'readonly').objectStore(CMAP_STORE).getAll();
          r.onsuccess = () => resolve(r.result || []);
          r.onerror = () => reject(r.error);
        });
      } catch (_) { return []; }
    };
    const idbSave = async (entry) => {
      const db = await openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(CMAP_STORE, 'readwrite');
        tx.objectStore(CMAP_STORE).put(entry);
        tx.oncomplete = () => resolve(entry);
        tx.onerror = () => reject(tx.error);
      });
    };
    const idbDelete = async (id) => {
      const db = await openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(CMAP_STORE, 'readwrite');
        tx.objectStore(CMAP_STORE).delete(id);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      });
    };
    const bufToBase64 = (buf) => {
      const bytes = new Uint8Array(buf);
      let bin = '';
      const step = 0x8000;
      for (let i = 0; i < bytes.length; i += step) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
      }
      return btoa(bin);
    };

    const BUILTIN_IDS = new Set(['meadow', 'guardian_full', 'haven', 'arena', 'blockout']);
    async function refreshCustomMaps(selectId = null) {
      let serverMaps = [];
      try {
        const resp = await fetch('/api/custom-maps', { cache: 'no-store' });
        if (resp.ok && (resp.headers.get('content-type') || '').includes('application/json')) {
          const data = await resp.json();
          if (Array.isArray(data.maps)) serverMaps = data.maps.map((m) => ({ ...m, storage: 'server' }));
        }
      } catch (_) {}

      const localRaw = await idbList();
      const localMaps = localRaw.map((m) => {
        let blobUrl = localBlobUrls.get(m.id);
        if (!blobUrl && m.glbBuffer) {
          blobUrl = URL.createObjectURL(new Blob([m.glbBuffer], { type: 'model/gltf-binary' }));
          localBlobUrls.set(m.id, blobUrl);
        }
        return {
          id: m.id,
          name: m.name,
          desc: m.desc || 'خريطة GLB مستوردة مع تصادم تلقائي.',
          glbUrl: blobUrl,
          thumb: m.thumb || '/img/fps-map-blockout.webp?v=2',
          maxDim: Number(m.maxDim) || 180,
          storage: 'local'
        };
      }).filter((m) => m.glbUrl);

      const allCustom = [...serverMaps, ...localMaps];
      for (const k of Object.keys(MAP_META)) {
        if (!BUILTIN_IDS.has(k)) delete MAP_META[k];
      }
      for (const m of allCustom) {
        MAP_META[m.id] = {
          title: m.name,
          desc: m.desc || 'خريطة GLB مستوردة مع تصادم تلقائي.',
          img: m.thumb || '/img/fps-map-blockout.webp?v=2'
        };
      }
      window.AegisCustomMaps?.register(allCustom);

      document.querySelectorAll('.custom-map-card, .pause-custom-map-btn').forEach((el) => el.remove());
      document.querySelectorAll('.al-map-grid-lg').forEach((grid) => {
        for (const m of allCustom) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'map-btn al-map-card-lg custom-map-card';
          btn.dataset.map = m.id;
          btn.innerHTML = `<span class="al-map-del-btn" data-del-id="${escapeAttr(m.id)}" data-storage="${m.storage}" title="حذف الخريطة">×</span><img src="${escapeAttr(m.thumb || '/img/fps-map-blockout.webp?v=2')}" alt="${escapeAttr(m.name)}" draggable="false"><span class="al-mc-meta"><strong>${escapeAttr(m.name)}</strong></span>`;
          grid.appendChild(btn);
        }
      });
      document.querySelectorAll('.pause-map-switch').forEach((row) => {
        for (const m of allCustom) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'map-btn pause-custom-map-btn';
          btn.dataset.map = m.id;
          btn.textContent = m.name;
          row.appendChild(btn);
        }
      });

      if (window.FpsMiniGame) {
        window.FpsMiniGame.mapBtns = Array.from(document.querySelectorAll('.map-btn'));
      }
      if (selectId && MAP_META[selectId]) {
        syncMapHero(selectId);
        document.querySelectorAll('.map-btn').forEach((b) => b.classList.toggle('active', b.dataset.map === selectId));
        if (window.FpsMiniGame && typeof window.FpsMiniGame._switchRoomMap === 'function') {
          window.FpsMiniGame._switchRoomMap(selectId);
        }
      }
    }
    refreshCustomMaps();

    document.addEventListener('click', async (ev) => {
      const del = ev.target && ev.target.closest ? ev.target.closest('.al-map-del-btn') : null;
      if (!del) return;
      ev.stopPropagation();
      ev.preventDefault();
      const id = del.dataset.delId;
      const isLocal = del.dataset.storage === 'local';
      if (!id) return;
      try {
        if (isLocal) {
          await idbDelete(id);
          const u = localBlobUrls.get(id);
          if (u) { URL.revokeObjectURL(u); localBlobUrls.delete(id); }
        } else {
          await fetch(`/api/custom-maps/${encodeURIComponent(id)}`, { method: 'DELETE' });
        }
        await refreshCustomMaps();
        if (window.FpsMiniGame && window.FpsMiniGame.currentMap === id) {
          window.FpsMiniGame._switchRoomMap('meadow');
          syncMapHero('meadow');
        }
      } catch (_) {}
    });

    const importModal = document.getElementById('al-import-map-modal');
    const importName = document.getElementById('import-map-name');
    const importFile = document.getElementById('import-map-file');
    const importThumb = document.getElementById('import-map-thumb');
    const importMaxDim = document.getElementById('import-map-maxdim');
    const importPreview = document.getElementById('import-map-preview');
    const importStatus = document.getElementById('import-map-status');
    const btnSaveImport = document.getElementById('btn-save-import-map');

    let pendingGlb = null;
    let customThumbUrl = null;

    const resetImport = () => {
      pendingGlb = null;
      customThumbUrl = null;
      if (importName) importName.value = '';
      if (importFile) importFile.value = '';
      if (importThumb) importThumb.value = '';
      if (importMaxDim) importMaxDim.value = '180';
      if (importPreview) importPreview.src = '/img/fps-map-blockout.webp?v=2';
      if (importStatus) importStatus.textContent = 'اختر ملف .glb — التصادم والأرضية يُضبطان تلقائياً';
      if (btnSaveImport) btnSaveImport.disabled = true;
    };

    document.getElementById('btn-open-import-map')?.addEventListener('click', () => {
      resetImport();
      importModal?.classList.remove('hidden');
    });
    document.getElementById('btn-close-import-map')?.addEventListener('click', () => importModal?.classList.add('hidden'));
    document.getElementById('btn-cancel-import-map')?.addEventListener('click', () => importModal?.classList.add('hidden'));

    importFile?.addEventListener('change', async () => {
      const f = importFile.files?.[0];
      if (!f) return;
      if (importStatus) importStatus.textContent = 'جاري تجهيز الخريطة وإنشاء المعاينة...';
      if (btnSaveImport) btnSaveImport.disabled = true;
      try {
        const buf = await f.arrayBuffer();
        const autoThumb = window.AegisCustomMaps?.captureThumbnail
          ? await window.AegisCustomMaps.captureThumbnail(buf.slice(0))
          : null;
        pendingGlb = { buffer: buf, base64: bufToBase64(buf), autoThumb };
        if (importName && !importName.value.trim()) {
          importName.value = f.name.replace(/\.(glb|gltf)$/i, '').replace(/[_-]+/g, ' ').slice(0, 40);
        }
        if (importPreview) importPreview.src = customThumbUrl || autoThumb || '/img/fps-map-blockout.webp?v=2';
        const mb = (buf.byteLength / (1024 * 1024)).toFixed(1);
        if (importStatus) importStatus.textContent = `جاهزة للحفظ (${mb} MB) • التصادم تلقائي`;
        if (btnSaveImport) btnSaveImport.disabled = false;
      } catch (err) {
        pendingGlb = null;
        if (importStatus) importStatus.textContent = 'تعذر قراءة الملف: ' + (err?.message || '');
      }
    });

    importThumb?.addEventListener('change', () => {
      const f = importThumb.files?.[0];
      if (!f) {
        customThumbUrl = null;
        if (importPreview) importPreview.src = pendingGlb?.autoThumb || '/img/fps-map-blockout.webp?v=2';
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        customThumbUrl = String(reader.result || '');
        if (importPreview) importPreview.src = customThumbUrl;
      };
      reader.readAsDataURL(f);
    });

    btnSaveImport?.addEventListener('click', async () => {
      if (!pendingGlb) return;
      const name = (importName?.value || '').trim();
      if (!name) {
        if (importStatus) importStatus.textContent = 'اكتب اسم الخريطة أولاً';
        importName?.focus();
        return;
      }
      const maxDim = Number(importMaxDim?.value) || 180;
      const thumbDataUrl = customThumbUrl || pendingGlb.autoThumb || null;
      btnSaveImport.disabled = true;
      if (importStatus) importStatus.textContent = 'جاري حفظ الخريطة...';

      let savedId = null;
      try {
        const resp = await fetch('/api/custom-maps', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name,
            glbBase64: pendingGlb.base64,
            thumbDataUrl,
            maxDim
          })
        });
        if (resp.ok && (resp.headers.get('content-type') || '').includes('application/json')) {
          const data = await resp.json();
          if (data.ok && data.map?.id) savedId = data.map.id;
        }
      } catch (_) {}

      if (!savedId) {
        try {
          const id = `local_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
          await idbSave({
            id,
            name,
            desc: 'خريطة GLB مستوردة مع تصادم تلقائي.',
            glbBuffer: pendingGlb.buffer,
            thumb: thumbDataUrl || '/img/fps-map-blockout.webp?v=2',
            maxDim,
            createdAt: Date.now()
          });
          savedId = id;
        } catch (err) {
          if (importStatus) importStatus.textContent = 'خطأ في الحفظ: ' + (err?.message || '');
          btnSaveImport.disabled = false;
          return;
        }
      }

      importModal?.classList.add('hidden');
      await refreshCustomMaps(savedId);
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
    // The game always runs next to its server, so an offline cache only adds work between them
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistrations().then((list) => list.forEach((r) => r.unregister())).catch(() => {});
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

    // Show the saved choices (phones default to the performance tier)
    const syncSeg = (id, attr, value) => document.querySelectorAll(`#${id} .al-seg-btn`)
      .forEach((b) => b.classList.toggle('active', b.dataset[attr] === value));
    const isPhone = /Android|iPhone|iPad|iPod|AegisFpsApk/i.test(navigator.userAgent);
    syncSeg('al-gfx-seg', 'gfx', localStorage.getItem('aegis_sector9_gfx') || (isPhone ? 'low' : 'high'));
    syncSeg('al-fps-seg', 'fps', localStorage.getItem('aegis_sector9_fps') === '1' ? '1' : '0');

    document.querySelectorAll('#al-fps-seg .al-seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncSeg('al-fps-seg', 'fps', btn.dataset.fps);
        localStorage.setItem('aegis_sector9_fps', btn.dataset.fps);
        if (window.FpsMiniGame) window.FpsMiniGame.showFps = btn.dataset.fps === '1';
      });
    });

    // Edge smoothing is fixed when the 3D view is created, so changing it reloads the page
    const aaOn = window.FpsMiniGame?.renderer?.getContext().getContextAttributes()?.antialias;
    syncSeg('al-aa-seg', 'aa', aaOn ? '1' : '0');
    document.querySelectorAll('#al-aa-seg .al-seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.classList.contains('active')) return;
        localStorage.setItem('aegis_sector9_aa', btn.dataset.aa);
        location.reload();
      });
    });

    // Android app only: screen refresh rate, applied at once and remembered
    if (window.AegisScreen) {
      const hz = localStorage.getItem('aegis_sector9_hz') || '0';
      window.AegisScreen.setRefreshRate(Number(hz));
      syncSeg('al-hz-seg', 'hz', hz);
      document.querySelectorAll('#al-hz-seg .al-seg-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          syncSeg('al-hz-seg', 'hz', btn.dataset.hz);
          localStorage.setItem('aegis_sector9_hz', btn.dataset.hz);
          window.AegisScreen.setRefreshRate(Number(btn.dataset.hz));
        });
      });
    } else {
      document.querySelectorAll('.apk-only').forEach((el) => { el.style.display = 'none'; });
    }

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
