(function (global) {
  'use strict';

  /**
   * Halo 3 Guardian Faithful Lighting, Atmosphere, Volumetric Grav-Lifts
   * and Per-Surface Shader Module (extracted from retail guardian.map).
   *
   * Source Map: 11855.07.08.20.2317.halo3_ship (levels\multi\guardian\guardian)
   *   skya[5146] fog linear RGB: (0.1686, 0.7804, 0.5804) -> #2bc794
   *   cfxs[5145] exposure: 1.25..2.50, bloom thr 1.50 / int 0.10
   *
   * Applies uniformly to all 3 Guardian maps in Aegis FPS:
   *   - guardian (halo_onlineguardian_colored.glb)
   *   - guardian_full (guardian_full.glb)
   *   - guardian_h3 (guardian_halo3_material_preview.glb)
   */

  const STORAGE_KEY_PRESET = 'aegis_fps_lighting_preset_v1';

  const QUALITY_TIERS = {
    high: {
      id: 'high',
      shadowEnabled: true,
      shadowMapSize: 1024,
      shadowBounds: 56,
      shadowNear: 8,
      shadowFar: 240,
      shadowBias: -0.0005,
      shadowNormalBias: 0.06,
      shadowRadius: 2.2,
      pixelRatioCap: 1.5,
      maxRoomLights: 4,
      useContactShadow: true,
      exposureOffset: 0.0
    },
    low: {
      id: 'low',
      shadowEnabled: false,
      shadowMapSize: 512,
      shadowBounds: 42,
      shadowNear: 10,
      shadowFar: 180,
      shadowBias: -0.0006,
      shadowNormalBias: 0.07,
      shadowRadius: 2.0,
      pixelRatioCap: 1.5,
      maxRoomLights: 2,
      useContactShadow: true,
      exposureOffset: 0.04
    }
  };

  const PRESETS = {
    classic: {
      id: 'classic',
      label: 'كلاسيكي',
      description: 'الإضاءة الحالية الدافئة للعبة'
    },
    guardian_h3: {
      id: 'guardian_h3',
      label: 'جارديان H3',
      description: 'إضاءة Halo 3 Guardian المستخرجة من guardian.map (ضباب فيروزي + إضاءة دافئة للغرف + مصاعد سماوية)',
      exposure: 1.02,
      background: 0x286b62,
      fogColor: 0x3ec8b2,
      fogDensity: 0.0024,
      sky: {
        top: '#19524c',
        mid: '#3bb5a2',
        bottom: '#68ecd6'
      },
      pmrem: [
        [0.0, '#19524c'],
        [0.32, '#3bb5a2'],
        [0.52, '#68ecd6'],
        [0.72, '#1d3627'],
        [1.0, '#0a1f1c']
      ],
      ambient: {
        color: 0x3e665f,
        intensity: 0.22
      },
      hemi: {
        skyColor: 0x9fece0,
        groundColor: 0x112218,
        intensity: 0.92
      },
      sun: {
        color: 0xd8f2e4,
        intensity: 1.26,
        position: [64, 112, -58]
      },
      rim: {
        color: 0x72dfd2,
        intensity: 0.56,
        positionFactor: [-0.85, 42, -0.85]
      },
      bounceFill: {
        color: 0x2ec8b4,
        intensity: 0.52,
        position: [-40, -52, 16]
      },
      // Strictly anchored to real fixtures matching 4K HDR Guardian footage:
      // - Focused warm amber doorway beacons (int_light_warm)
      // - Cool white-cyan recessed roof/corridor spotlights (hall_panel / centerroom_floor)
      // - Electric cobalt-cyan grav-lift plumes (light_circle_lift)
      clusterLights: {
        warmFixture: { keywords: ['int_light_warm'], color: 0xffc95e, intensity: 1.55, distance: 18, decay: 1.6, cellSize: 13, minSep: 10.5, maxHigh: 2, maxLow: 1, yOffset: -0.3 },
        liftPad: { keywords: ['light_circle_lift'], color: 0x2eb8ff, intensity: 2.35, distance: 24, decay: 1.35, cellSize: 11, minSep: 9.0, maxHigh: 2, maxLow: 1, yOffset: 2.4 },
        roofSpot: { keywords: ['hall_panel'], color: 0xcff2ff, intensity: 0.75, distance: 20, decay: 1.7, cellSize: 16, minSep: 13.0, maxHigh: 1, maxLow: 0, yOffset: 4.5 },
        centerRoom: { keywords: ['centerplatform_floor'], color: 0x9ce8ff, intensity: 0.95, distance: 22, decay: 1.45, cellSize: 16, minSep: 12.0, maxHigh: 1, maxLow: 0, yOffset: 3.4 }
      },
      roomLights: [
        { keywords: ['guardian_centerroom_floor'], color: 0xffc864, intensity: 1.55, distance: 24, yOffset: 2.6, decay: 1.5 },
        { keywords: ['guardian_floor_liftroom_a'], color: 0xffc45a, intensity: 1.45, distance: 22, yOffset: 2.8, decay: 1.5 },
        { keywords: ['guardian_hall_panel'], color: 0xffcb66, intensity: 1.35, distance: 24, yOffset: 2.0, decay: 1.5 }
      ]
    }
  };

  function getSavedPreset() {
    try {
      const saved = global.localStorage && global.localStorage.getItem(STORAGE_KEY_PRESET);
      if (saved && PRESETS[saved]) return saved;
    } catch (_) {}
    return 'guardian_h3';
  }

  function savePreset(presetId) {
    const id = PRESETS[presetId] ? presetId : 'guardian_h3';
    try {
      if (global.localStorage) global.localStorage.setItem(STORAGE_KEY_PRESET, id);
    } catch (_) {}
    return id;
  }

  function getQualityTier(quality) {
    return QUALITY_TIERS[quality === 'low' ? 'low' : 'high'];
  }

  function applyRendererConfig(renderer, quality, presetId) {
    if (!renderer) return;
    const tier = getQualityTier(quality);
    const preset = PRESETS[presetId] || PRESETS.guardian_h3;

    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    if (THREE.SRGBColorSpace && 'outputColorSpace' in renderer) {
      renderer.outputColorSpace = THREE.SRGBColorSpace;
    } else if (THREE.sRGBEncoding) {
      renderer.outputEncoding = THREE.sRGBEncoding;
    }
    renderer.shadowMap.enabled = tier.shadowEnabled;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = true;
    if (typeof renderer.setPixelRatio === 'function') {
      renderer.setPixelRatio(Math.min(global.devicePixelRatio || 1, tier.pixelRatioCap));
    }
    if (preset.exposure !== undefined) {
      renderer.toneMappingExposure = preset.exposure + tier.exposureOffset;
    }
  }

  function buildPMREMEnvironment(renderer, presetId) {
    const preset = PRESETS[presetId];
    if (!renderer || !preset || !preset.pmrem || !THREE.PMREMGenerator) return null;

    const envScene = new THREE.Scene();
    const canvas = document.createElement('canvas');
    canvas.width = 4;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    const grad = ctx.createLinearGradient(0, 0, 0, 128);
    for (const [stop, color] of preset.pmrem) {
      grad.addColorStop(stop, color);
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 4, 128);

    const envTex = new THREE.CanvasTexture(canvas);
    if (THREE.SRGBColorSpace && 'colorSpace' in envTex) envTex.colorSpace = THREE.SRGBColorSpace;
    else if (THREE.sRGBEncoding) envTex.encoding = THREE.sRGBEncoding;

    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(20, 12, 8),
      new THREE.MeshBasicMaterial({ map: envTex, side: THREE.BackSide })
    );
    envScene.add(dome);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const rt = pmrem.fromScene(envScene, 0.04);
    envTex.dispose();
    dome.geometry.dispose();
    dome.material.dispose();
    pmrem.dispose();
    return rt;
  }

  function createLightingRig(mapGroup, presetId, quality) {
    const preset = PRESETS[presetId];
    const tier = getQualityTier(quality);
    if (!mapGroup || !preset || preset.id === 'classic') return null;

    let ambient = null;
    if (preset.ambient) {
      ambient = new THREE.AmbientLight(preset.ambient.color, preset.ambient.intensity);
      mapGroup.add(ambient);
    }

    const hemi = new THREE.HemisphereLight(
      preset.hemi.skyColor,
      preset.hemi.groundColor,
      preset.hemi.intensity
    );
    mapGroup.add(hemi);

    const [sx, sy, sz] = preset.sun.position;
    const sun = new THREE.DirectionalLight(preset.sun.color, preset.sun.intensity);
    sun.position.set(sx, sy, sz);
    sun.castShadow = tier.shadowEnabled;
    sun.shadow.mapSize.set(tier.shadowMapSize, tier.shadowMapSize);
    sun.shadow.camera.left = -tier.shadowBounds;
    sun.shadow.camera.right = tier.shadowBounds;
    sun.shadow.camera.top = tier.shadowBounds;
    sun.shadow.camera.bottom = -tier.shadowBounds;
    sun.shadow.camera.near = tier.shadowNear;
    sun.shadow.camera.far = tier.shadowFar;
    sun.shadow.bias = tier.shadowBias;
    sun.shadow.normalBias = tier.shadowNormalBias;
    sun.shadow.radius = tier.shadowRadius;
    mapGroup.add(sun);
    mapGroup.add(sun.target);

    const [rx, ry, rz] = preset.rim.positionFactor;
    const rim = new THREE.DirectionalLight(preset.rim.color, preset.rim.intensity);
    rim.position.set(sx * rx, ry, sz * rz);
    mapGroup.add(rim);

    const [bx, by, bz] = preset.bounceFill.position;
    const bounceFill = new THREE.DirectionalLight(preset.bounceFill.color, preset.bounceFill.intensity);
    bounceFill.position.set(bx, by, bz);
    mapGroup.add(bounceFill);

    return {
      sun,
      sunOffset: new THREE.Vector3(sx, sy, sz),
      ambient,
      hemi,
      rim,
      bounceFill
    };
  }

  function sampleClusterPositions(meshes, keywords, cellSize = 13, minSep = 10, maxCount = 8) {
    if (!meshes || !meshes.length || !keywords || !keywords.length) return [];
    const cells = new Map();
    const v = new THREE.Vector3();

    for (const m of meshes) {
      const mat = m.material;
      const mn = String((mat && mat.name) || m.name || '').toLowerCase();
      if (!keywords.some((kw) => mn.includes(kw))) continue;
      const posAttr = m.geometry && m.geometry.attributes && m.geometry.attributes.position;
      if (!posAttr) continue;
      const stride = Math.max(1, Math.floor(posAttr.count / 900));
      for (let i = 0; i < posAttr.count; i += stride) {
        v.fromBufferAttribute(posAttr, i).applyMatrix4(m.matrixWorld);
        const key = `${Math.round(v.x / cellSize)},${Math.round(v.y / (cellSize * 0.7))},${Math.round(v.z / cellSize)}`;
        let c = cells.get(key);
        if (!c) {
          c = { sx: 0, sy: 0, sz: 0, n: 0, minY: v.y };
          cells.set(key, c);
        }
        c.sx += v.x; c.sy += v.y; c.sz += v.z; c.n++;
        if (v.y < c.minY) c.minY = v.y;
      }
    }

    const sorted = Array.from(cells.values())
      .sort((a, b) => b.n - a.n)
      .map((c) => new THREE.Vector3(c.sx / c.n, c.sy / c.n, c.sz / c.n));

    const picked = [];
    for (const p of sorted) {
      if (picked.length >= maxCount) break;
      let tooClose = false;
      for (const prev of picked) {
        if (prev.distanceTo(p) < minSep) { tooClose = true; break; }
      }
      if (!tooClose) picked.push(p);
    }
    return picked;
  }

  function makeSpotGlowTexture(hexColor) {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const ctx = c.getContext('2d');
    const col = new THREE.Color(hexColor);
    const r = Math.round(col.r * 255), g = Math.round(col.g * 255), b = Math.round(col.b * 255);
    const grad = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0.0, 'rgba(255,255,255,0.98)');
    grad.addColorStop(0.28, `rgba(${r},${g},${b},0.72)`);
    grad.addColorStop(0.65, `rgba(${r},${g},${b},0.20)`);
    grad.addColorStop(1.0, `rgba(${r},${g},${b},0.0)`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  }

  function addSpotBeacon(mapGroup, pos, tex, size = 1.6, opacity = 0.88) {
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({
      map: tex,
      transparent: true,
      opacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    }));
    sp.position.set(pos.x, pos.y, pos.z);
    sp.scale.set(size, size, 1);
    sp.renderOrder = 2;
    mapGroup.add(sp);
    return sp;
  }

  /**
   * Detects the real world-space positions of all grav-lift pads (light_circle_lift)
   * on the Guardian GLB map, attaches electric cobalt-cyan volumetric plasma beams,
   * and returns directional parabolic launch descriptors aiming toward the center platform.
   */
  function attachGravLifts(mapGroup, meshes) {
    if (!mapGroup || !meshes || !meshes.length) return [];
    const pts = sampleClusterPositions(meshes, ['light_circle_lift'], 10, 9, 4);
    const centerPts = sampleClusterPositions(meshes, ['centerplatform_floor'], 16, 12, 1);
    const targetCtr = centerPts[0] || new THREE.Vector3(0, 50, 27);
    const lifts = [];

    for (const p of pts) {
      const dx = targetCtr.x - p.x;
      const dz = targetCtr.z - p.z;
      const hLen = Math.hypot(dx, dz) || 1;
      const dirX = dx / hLen;
      const dirZ = dz / hLen;
      const radius = 2.6;
      const height = 13.0;
      const geo = new THREE.CylinderGeometry(radius * 0.72, radius * 1.12, height, 28, 1, true);
      geo.translate(0, height * 0.5, 0);

      const mat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        uniforms: {
          uColor: { value: new THREE.Color(0x2fb8ff) },
          uTime: { value: 0 }
        },
        vertexShader: [
          'varying vec2 vUv;',
          'varying vec3 vNormal;',
          'varying vec3 vViewDir;',
          'void main() {',
          '  vUv = uv;',
          '  vec4 mv = modelViewMatrix * vec4(position, 1.0);',
          '  vNormal = normalize(normalMatrix * normal);',
          '  vViewDir = normalize(-mv.xyz);',
          '  gl_Position = projectionMatrix * mv;',
          '}'
        ].join('\n'),
        fragmentShader: [
          'uniform vec3 uColor;',
          'uniform float uTime;',
          'varying vec2 vUv;',
          'varying vec3 vNormal;',
          'varying vec3 vViewDir;',
          'void main() {',
          '  float core = pow(abs(dot(normalize(vNormal), normalize(vViewDir))), 1.9);',
          '  float verticalFade = pow(1.0 - vUv.y, 1.65);',
          '  float baseRing = exp(-vUv.y * 8.5) * 1.15;',
          '  float scan = 0.78 + 0.22 * sin((vUv.y * 16.0 - uTime * 3.6));',
          '  float alpha = (core * 0.72 + baseRing * 0.48 * core) * verticalFade * scan * 0.88;',
          '  vec3 col = mix(uColor, vec3(0.76, 0.96, 1.0), baseRing * 0.48);',
          '  gl_FragColor = vec4(col * alpha, alpha);',
          '}'
        ].join('\n')
      });

      const beam = new THREE.Mesh(geo, mat);
      beam.position.set(p.x, p.y - 0.1, p.z);
      beam.renderOrder = 3;
      mapGroup.add(beam);

      lifts.push({
        x: p.x,
        y: p.y,
        z: p.z,
        radius: 3.1,
        boostVy: 16.2,
        boostVx: dirX * 17.5,
        boostVz: dirZ * 17.5,
        uniforms: mat.uniforms
      });
    }
    return lifts;
  }

  function attachRoomLights(mapGroup, findLandmarkSpot, presetId, quality, meshes) {
    const preset = PRESETS[presetId];
    const tier = getQualityTier(quality);
    if (!mapGroup || !preset) return [];

    const added = [];
    const isLow = tier.id === 'low';

    if (preset.clusterLights && meshes && meshes.length > 0) {
      for (const [, cfg] of Object.entries(preset.clusterLights)) {
        const cap = isLow ? cfg.maxLow : cfg.maxHigh;
        const pts = sampleClusterPositions(meshes, cfg.keywords, cfg.cellSize, cfg.minSep, cap);
        for (const p of pts) {
          if (added.length >= tier.maxRoomLights) break;
          const pl = new THREE.PointLight(cfg.color, cfg.intensity, cfg.distance, cfg.decay || 1.4);
          pl.position.set(p.x, p.y + (cfg.yOffset || 0), p.z);
          pl.castShadow = false;
          mapGroup.add(pl);
          added.push(pl);
        }
      }

      if (added.length > 0) return added;
    }

    if (!findLandmarkSpot || !preset.roomLights) return added;
    const defs = preset.roomLights.slice(0, tier.maxRoomLights);
    for (const def of defs) {
      const spot = findLandmarkSpot(def.keywords);
      if (!spot) continue;
      const pl = new THREE.PointLight(def.color, def.intensity, def.distance, def.decay || 1.45);
      pl.position.set(spot.x, spot.y + (def.yOffset || 2.8), spot.z);
      pl.castShadow = false;
      mapGroup.add(pl);
      added.push(pl);
    }
    return added;
  }

  /**
   * Per-surface material pipeline matching the verified Halo 3 Guardian shader table:
   *  - Tree/stump blends stay OPAQUE RGB (no alphaTest artifacts!).
   *  - centerplatform_metalunderglass stays solid brushed metal (NOT glass!).
   *  - Arch & ring light panels use controlled icy-cyan emissive (never blown-out flat white!).
   *  - int_light_warm uses rich amber-gold emissive for real doorway contrast.
   */
  function applyGuardianMaterials(meshes, presetId) {
    const isH3 = presetId === 'guardian_h3';

    for (const m of meshes) {
      const mat = m.material;
      if (!mat) continue;
      const mn = String(mat.name || '').toLowerCase();

      if (mn.includes('int_light_warm')) {
        mat.emissive = new THREE.Color(0xffc45a);
        mat.emissiveIntensity = isH3 ? 3.2 : 2.1;
        mat.envMapIntensity = 0.7;
      } else if (mn.includes('light_circle_lift')) {
        mat.emissive = new THREE.Color(0x45dcff);
        mat.emissiveIntensity = isH3 ? 2.4 : 1.7;
        mat.roughness = 0.30;
        mat.metalness = 0.35;
        mat.envMapIntensity = 0.85;
      } else if (mn.includes('mancannon_trim')) {
        mat.emissive = new THREE.Color(0x34a8d4);
        mat.emissiveIntensity = mat.emissiveMap ? 0.65 : 0.0;
        mat.roughness = 0.34;
        mat.metalness = 0.56;
        mat.envMapIntensity = 0.9;
      } else if (mn.includes('ringplatform_light') || mn.includes('braces_light')) {
        // Keep texture detail visible — never blow out solid white when emissiveMap is absent!
        mat.emissive = new THREE.Color(0x4bc2e6);
        mat.emissiveIntensity = mat.emissiveMap ? (isH3 ? 0.85 : 0.55) : 0.0;
        mat.roughness = 0.38;
        mat.metalness = 0.42;
        mat.envMapIntensity = 0.82;
      } else if (mn.includes('treehanger_illum')) {
        mat.emissive = new THREE.Color(0x6dd6f5);
        mat.emissiveIntensity = isH3 ? 0.95 : 0.65;
        mat.roughness = 0.64;
        mat.metalness = 0.22;
        mat.transparent = false;
        mat.alphaTest = 0;
        mat.side = THREE.FrontSide;
        mat.envMapIntensity = 0.42;
      } else if (mn.includes('treehanger_side')) {
        mat.emissive = new THREE.Color(0x5ec2e0);
        mat.emissiveIntensity = isH3 ? 0.55 : 0.35;
        mat.roughness = 0.66;
        mat.metalness = 0.22;
        mat.transparent = false;
        mat.alphaTest = 0;
        mat.envMapIntensity = 0.40;
      } else if (mn.includes('centerplatform_metalunderglass')) {
        // Solid metal under glass — NOT transparent!
        mat.emissive = new THREE.Color(0x58d0ff);
        if (mat.emissiveMap) mat.emissiveIntensity = isH3 ? 1.15 : 0.85;
        mat.transparent = false;
        mat.depthWrite = true;
        mat.roughness = 0.58;
        mat.metalness = 0.32;
        mat.envMapIntensity = 0.48;
      } else if (mn.includes('glass')) {
        mat.color = new THREE.Color(0x8cd9d6);
        mat.opacity = isH3 ? 0.40 : 0.36;
        mat.roughness = 0.22;
        mat.metalness = 0.08;
        mat.envMapIntensity = 0.65;
        mat.transparent = true;
        mat.depthWrite = false;
        mat.side = THREE.DoubleSide;
      } else if (mn.includes('tree_a_blend') || mn.includes('tree_stump')) {
        // Restore clean original Halo 3 mossy bark/rock texture (zero tiled leaf wallpaper, zero protruding random bushes)
        mat.roughness = 0.94;
        mat.metalness = 0.0;
        mat.transparent = false;
        mat.alphaTest = 0;
        mat.depthWrite = true;
        mat.side = THREE.FrontSide;
        mat.envMapIntensity = 0.22;
      } else if (mn.includes('leaf') || mn.includes('leaves') || mn.includes('foliage') || mn.includes('canopy')) {
        mat.roughness = 0.90;
        mat.metalness = 0.0;
        mat.envMapIntensity = 0.42;
        mat.side = THREE.DoubleSide;
        if (mat.map && !mat.transparent) mat.alphaTest = 0.35;
      } else if (mn.includes('hall_panel') || mn.includes('panel_wall') || mn.includes('waste_panel') || mn.includes('wall_a') || mn.includes('arch_int') || mn.includes('panel_simple') || mn.includes('doorjam')) {
        mat.roughness = 0.88;
        mat.metalness = 0.06;
        mat.envMapIntensity = 0.20;
      } else if (mn.includes('floor') || mn.includes('ramp') || mn.includes('tile')) {
        mat.roughness = 0.90;
        mat.metalness = 0.04;
        mat.envMapIntensity = 0.18;
      } else if (mn.includes('floor_trim_strip')) {
        // Subtle glowing ice-blue edge trim along walkway curbs (matte surrounding metal)
        mat.emissive = new THREE.Color(0x6cd8f5);
        mat.emissiveIntensity = isH3 ? 0.24 : 0.16;
        mat.roughness = 0.72;
        mat.metalness = 0.18;
        mat.envMapIntensity = 0.26;
      } else if (mn.includes('railings_a')) {
        // emissiveMap on railings_a is a tiny 1/255 avg LED strip mask — keep ONLY the strips glowing crisply
        mat.emissive = new THREE.Color(0xa6f2ff);
        if (mat.emissiveMap) mat.emissiveIntensity = isH3 ? 8.5 : 5.5;
        mat.roughness = 0.72;
        mat.metalness = 0.18;
        mat.envMapIntensity = 0.26;
      } else if (mn.includes('braces_side')) {
        // emissiveMap on braces_side is ~27/255 avg strip mask
        mat.emissive = new THREE.Color(0x8be4ff);
        if (mat.emissiveMap) mat.emissiveIntensity = isH3 ? 3.4 : 2.2;
        mat.roughness = 0.72;
        mat.metalness = 0.18;
        mat.envMapIntensity = 0.26;
      } else if (mn.includes('trim') || mn.includes('metal') || mn.includes('columns') || mn.includes('railing') || mn.includes('mast')) {
        if (mat.emissiveMap) {
          mat.emissive = new THREE.Color(0x70d8f5);
          mat.emissiveIntensity = isH3 ? 1.4 : 0.9;
        }
        mat.roughness = 0.74;
        mat.metalness = 0.18;
        mat.envMapIntensity = 0.26;
      } else {
        mat.roughness = Math.max(mat.roughness || 0.88, 0.86);
        mat.metalness = Math.min(mat.metalness || 0.08, 0.10);
        mat.envMapIntensity = 0.20;
      }
      mat.needsUpdate = true;
    }
  }

  let _cachedContactTex = null;
  function createContactShadow(radius = 0.75, opacity = 0.34) {
    if (!_cachedContactTex) {
      const size = 64;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      const g = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
      g.addColorStop(0, 'rgba(10, 20, 18, 0.85)');
      g.addColorStop(0.55, 'rgba(10, 20, 18, 0.35)');
      g.addColorStop(1, 'rgba(10, 20, 18, 0.0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, size, size);
      _cachedContactTex = new THREE.CanvasTexture(canvas);
    }
    const geo = new THREE.PlaneGeometry(radius * 2, radius * 2);
    const mat = new THREE.MeshBasicMaterial({
      map: _cachedContactTex,
      transparent: true,
      opacity,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.renderOrder = 1;
    return mesh;
  }

  /**
   * Builds curved 3D arching leaf-fan clusters from the real alpha-cutout textures
   * extracted from ~/Downloads/plants_ready.glb and instances them along the ledges
   * and trunk crevices of guardian_tree_a_blend / guardian_tree_stump_blend.
   */
  function attachTrunkPlants(mapGroup, meshes) {
    if (!mapGroup || !meshes || !meshes.length || !THREE.GLTFLoader || !THREE.InstancedMesh) return null;

    let seed = 42073;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    // Sample vertical & slightly sloped trunk faces inside the visible playable arena band
    const vA = new THREE.Vector3(), vB = new THREE.Vector3(), vC = new THREE.Vector3();
    const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), nrm = new THREE.Vector3();
    const ctr = new THREE.Vector3();
    const centerPts = sampleClusterPositions(meshes, ['centerplatform_floor'], 16, 12, 1);
    const mid = centerPts[0] || new THREE.Vector3(4.5, 50, 27);
    const liftPts = sampleClusterPositions(meshes, ['light_circle_lift'], 10, 9, 4);

    const isClearZone = (p) => {
      if (Math.hypot(p.x - mid.x, p.z - mid.z) < 13.5 && p.y > mid.y - 5 && p.y < mid.y + 8) return true;
      for (const lp of liftPts) {
        if (Math.hypot(p.x - lp.x, p.z - lp.z) < 4.5 && Math.abs(p.y - lp.y) < 5) return true;
      }
      return false;
    };

    const candidates = [];
    for (const m of meshes) {
      const mn = String((m.material && m.material.name) || m.name || '').toLowerCase();
      if (!mn.includes('tree_a_blend') && !mn.includes('tree_stump_blend')) continue;
      const geo = m.geometry;
      const pos = geo && geo.attributes && geo.attributes.position;
      if (!pos) continue;
      const idx = geo.index;
      const triCount = idx ? ((idx.count / 3) | 0) : ((pos.count / 3) | 0);
      const stride = Math.max(1, Math.floor(triCount / 5500));

      for (let t = 0; t < triCount; t += stride) {
        const i0 = idx ? idx.getX(t * 3) : t * 3;
        const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
        const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
        vA.fromBufferAttribute(pos, i0);
        vB.fromBufferAttribute(pos, i1);
        vC.fromBufferAttribute(pos, i2);
        e1.subVectors(vB, vA);
        e2.subVectors(vC, vA);
        nrm.crossVectors(e1, e2);
        if (nrm.lengthSq() < 1e-6) continue;
        nrm.normalize();

        // Keep vertical trunk walls and steep sides where ivy curtains drape naturally
        if (Math.abs(nrm.y) > 0.52) continue;
        ctr.copy(vA).add(vB).add(vC).multiplyScalar(1 / 3).applyMatrix4(m.matrixWorld);
        if (ctr.y < mid.y - 18 || ctr.y > mid.y + 38) continue;
        if (isClearZone(ctr)) continue;

        candidates.push({ pos: ctr.clone(), normal: nrm.clone() });
      }
    }

    // Shuffle and thin with minimum separation so curtains drape densely without overlapping on the exact same spot
    for (let i = candidates.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const tmp = candidates[i]; candidates[i] = candidates[j]; candidates[j] = tmp;
    }

    const treeMeshes = meshes.filter((m) => {
      const mn = String((m.material && m.material.name) || m.name || '').toLowerCase();
      return mn.includes('tree_a_blend') || mn.includes('tree_stump_blend');
    });

    // Ray-verify that BOTH left and right sides of an ivy curtain are backed by solid bark
    // (eliminates 100% of flat curtains floating out into empty sky off narrow branches!)
    const rc = new THREE.Raycaster();
    const rightVec = new THREE.Vector3();
    const probeOrigin = new THREE.Vector3();
    const probeDir = new THREE.Vector3();
    const upVec = new THREE.Vector3(0, 1, 0);

    const isBackedByBark = (pos, horizNrm, halfW) => {
      rightVec.crossVectors(upVec, horizNrm).normalize();
      probeDir.copy(horizNrm).negate();
      rc.far = 2.6;
      for (const side of [-halfW * 0.78, 0, halfW * 0.78]) {
        probeOrigin.copy(pos).addScaledVector(horizNrm, 0.9).addScaledVector(rightVec, side);
        rc.set(probeOrigin, probeDir);
        const hits = rc.intersectObjects(treeMeshes, false);
        if (!hits.length) return false;
      }
      return true;
    };

    const spots = [];
    const minSepSq = 2.2 * 2.2;
    const maxCount = 160;
    const horizCheck = new THREE.Vector3();
    for (const c of candidates) {
      if (spots.length >= maxCount) break;
      let tooClose = false;
      for (const prev of spots) {
        if (prev.pos.distanceToSquared(c.pos) < minSepSq) { tooClose = true; break; }
      }
      if (tooClose) continue;
      horizCheck.set(c.normal.x, 0, c.normal.z);
      if (horizCheck.lengthSq() < 1e-4) continue;
      horizCheck.normalize();
      const w = 2.4 + rand() * 1.4;
      const h = 2.8 + rand() * 1.8;
      // Only place ivy where the ENTIRE top/center width is genuinely backed by solid trunk bark
      if (!isBackedByBark(c.pos, horizCheck, w * 0.5)) continue;
      spots.push({ pos: c.pos, normal: c.normal, horizNrm: horizCheck.clone(), w, h });
    }

    if (!spots.length) return null;

    const container = new THREE.Group();
    container.name = 'guardian_real_ivy';
    mapGroup.add(container);

    const loader = new THREE.GLTFLoader();
    loader.load(
      '/assets/props/guardian_ivy.glb?v=1',
      (gltf) => {
        // Find the single ivy mesh inside the GLB
        let ivyMesh = null;
        gltf.scene.updateMatrixWorld(true);
        gltf.scene.traverse((o) => { if (!ivyMesh && o.isMesh) ivyMesh = o; });
        if (!ivyMesh || !ivyMesh.geometry) return;

        // Bake its scene transform, center it, and normalize so it stands upright facing +Z (1x1 units)
        const geo = ivyMesh.geometry.clone();
        geo.applyMatrix4(ivyMesh.matrixWorld);
        geo.computeBoundingBox();
        const box = geo.boundingBox;
        const size = new THREE.Vector3();
        const ctrBox = new THREE.Vector3();
        box.getSize(size);
        box.getCenter(ctrBox);
        geo.translate(-ctrBox.x, -ctrBox.y, -ctrBox.z);

        // Identify the thinnest axis (sheet normal) and rotate it to +Z if needed
        if (size.y <= size.x && size.y <= size.z) {
          geo.rotateX(Math.PI / 2);
          geo.computeBoundingBox();
          geo.boundingBox.getSize(size);
        } else if (size.x <= size.y && size.x <= size.z) {
          geo.rotateY(Math.PI / 2);
          geo.computeBoundingBox();
          geo.boundingBox.getSize(size);
        }
        const scaleNorm = 1.0 / Math.max(size.x, size.y, 0.001);
        geo.scale(scaleNorm, scaleNorm, scaleNorm);
        geo.computeVertexNormals();

        const srcMat = ivyMesh.material;
        const mat = new THREE.MeshStandardMaterial({
          map: srcMat.map || null,
          normalMap: srcMat.normalMap || null,
          color: new THREE.Color(0x8aa072),
          alphaTest: 0.38,
          transparent: false,
          depthWrite: true,
          side: THREE.DoubleSide,
          roughness: 0.88,
          metalness: 0.0,
          envMapIntensity: 0.24
        });

        const im = new THREE.InstancedMesh(geo, mat, spots.length);
        im.receiveShadow = true;
        im.castShadow = false;

        const dummy = new THREE.Object3D();
        const lookAtPos = new THREE.Vector3();
        const horizNrm = new THREE.Vector3();

        spots.forEach((s, i) => {
          // Hug the solid trunk bark closely (+0.12m) — top-anchored hanging drapes
          dummy.position.copy(s.pos).addScaledVector(s.horizNrm, 0.12);
          lookAtPos.copy(dummy.position).add(s.horizNrm);
          dummy.lookAt(lookAtPos);
          dummy.rotateZ((rand() - 0.5) * 0.16);
          dummy.scale.set(rand() < 0.5 ? s.w : -s.w, s.h, 1.0);
          dummy.updateMatrix();
          im.setMatrixAt(i, dummy.matrix);
        });
        im.instanceMatrix.needsUpdate = true;
        container.add(im);
      },
      undefined,
      (err) => { console.warn('Could not load guardian_ivy.glb:', err); }
    );

    return container;
  }

  global.GuardianLighting = {
    STORAGE_KEY_PRESET,
    QUALITY_TIERS,
    PRESETS,
    getSavedPreset,
    savePreset,
    getQualityTier,
    applyRendererConfig,
    buildPMREMEnvironment,
    createLightingRig,
    attachRoomLights,
    attachGravLifts,
    attachTrunkPlants,
    applyGuardianMaterials,
    createContactShadow
  };
})(window);
