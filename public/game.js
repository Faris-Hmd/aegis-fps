(function () {
  'use strict';

  // Soft shadows by default read the shadow map many times per pixel. Four blended reads look close and cost far less.
  THREE.ShaderChunk.shadowmap_pars_fragment = THREE.ShaderChunk.shadowmap_pars_fragment.replace(
    /#elif defined\( SHADOWMAP_TYPE_PCF_SOFT \)[\s\S]*?#elif defined\( SHADOWMAP_TYPE_VSM \)/,
    `#elif defined( SHADOWMAP_TYPE_PCF_SOFT )
      vec2 texel = vec2( 1.0 ) / shadowMapSize;
      vec2 cell = shadowCoord.xy * shadowMapSize - 0.5;
      vec2 f = fract( cell );
      vec2 uv0 = ( floor( cell ) + 0.5 ) * texel;
      shadow = mix(
        mix( texture2DCompare( shadowMap, uv0, shadowCoord.z ), texture2DCompare( shadowMap, uv0 + vec2( texel.x, 0.0 ), shadowCoord.z ), f.x ),
        mix( texture2DCompare( shadowMap, uv0 + vec2( 0.0, texel.y ), shadowCoord.z ), texture2DCompare( shadowMap, uv0 + texel, shadowCoord.z ), f.x ),
        f.y );
    #elif defined( SHADOWMAP_TYPE_VSM )`
  );

  // Edge smoothing (4x) is one of the most expensive settings on Intel built-in graphics, so it starts off there
  function wantsAntialias(quality) {
    const saved = localStorage.getItem('aegis_sector9_aa');
    if (saved === '1' || saved === '0') return saved === '1';
    if (quality !== 'high') return false;
    try {
      const gl = document.createElement('canvas').getContext('webgl');
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const name = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return !/intel/i.test(name);
    } catch (_) { return true; }
  }

  const STORAGE_KEY_BEST = 'aegis_sector9_best_score';
  const STORAGE_KEY_SENS = 'aegis_sector9_sens_v2';
  const STORAGE_KEY_MAP = 'aegis_sector9_map';
  const STORAGE_KEY_TOUCH = 'aegis_sector9_touch';
  const STORAGE_KEY_GFX = 'aegis_sector9_gfx';
  const STORAGE_KEY_CH = 'aegis_sector9_ch';
  const STORAGE_KEY_VOL_WEAPON = 'aegis_sector9_vol_weapon';

  const ARENA_HALF = 140; // 280 x 280 massive compound arena with enterable buildings
  const PLAYER_HEIGHT = 1.78;
  const PLAYER_RADIUS = 0.65;
  const GRAVITY = 10.5;
  const JUMP_VEL = 8.4;
  const TIMED_SECONDS = 180;
  const RESPAWN_SECONDS = 10; // keep in step with RESPAWN_MS in both LAN servers

  // Viewmodel poses (prominent crisp Halo 1P weapon placement & centered ADS aiming)
  const VM_REST_POS = { x: 0.20, y: -0.17, z: -0.45 };
  const VM_REST_ROT = { x: -0.02, y: -0.08, z: 0.01 };
  const VM_ADS_POS = { x: 0.0, y: -0.125, z: -0.37 };
  const VM_ADS_ROT = { x: 0.0, y: 0.0, z: 0.0 };
  const VM_HIP_FOV = 46;
  const VM_ADS_FOV = 40;

  const WORLD_HIP_FOV = 68;

  const DIFFICULTIES = {
    easy:   { label: 'EASY', hpMult: 0.72, dmgMult: 0.65, spawnMult: 1.25 },
    normal: { label: 'NORMAL', hpMult: 1.0,  dmgMult: 1.0,  spawnMult: 1.0  },
    hard:   { label: 'HARD', hpMult: 1.38, dmgMult: 1.35, spawnMult: 0.78 }
  };

  const WEAPONS = [
    {
      id: 'pulse',
      name: 'MK-IX ENERGY BLASTER',
      short: 'BLASTER',
      damage: 24,
      headMult: 1.9,
      fireRate: 0.12,
      magSize: 28,
      reloadTime: 1.15,
      pellets: 1,
      spread: 0.009,
      adsSpread: 0.002,
      adsFov: 54,
      range: 170,
      color: 0x38e0ff,
      recoilPitch: 0.011,
      recoilKick: 0.055,
      auto: true,
      pierce: false
    },
    {
      id: 'shotgun',
      name: 'M-12 ENERGY SHOTGUN',
      short: 'SHOTGUN',
      damage: 19,
      headMult: 1.5,
      fireRate: 0.62,
      magSize: 8,
      reloadTime: 1.45,
      pellets: 6,
      spread: 0.068,
      adsSpread: 0.042,
      adsFov: 58,
      range: 56,
      color: 0xffb84d,
      recoilPitch: 0.038,
      recoilKick: 0.155,
      auto: false,
      pierce: false
    },
    {
      id: 'railgun',
      name: 'HELIOS RAILGUN SNIPER',
      short: 'RAILGUN',
      damage: 132,
      headMult: 2.25,
      fireRate: 0.92,
      magSize: 5,
      reloadTime: 1.7,
      pellets: 1,
      spread: 0.003,
      adsSpread: 0.0004,
      adsFov: 28,
      range: 210,
      color: 0xc084fc,
      recoilPitch: 0.046,
      recoilKick: 0.19,
      auto: false,
      pierce: true
    }
  ];

  const CUSTOM_MAP_REGISTRY = new Map();
  function isValidMapId(id) {
    return ['meadow', 'guardian', 'guardian_full', 'guardian_h3', 'haven', 'arena', 'blockout'].includes(id)
      || CUSTOM_MAP_REGISTRY.has(id);
  }
  function getCustomMapMeta(id) {
    const m = CUSTOM_MAP_REGISTRY.get(id);
    if (!m) return null;
    return {
      key: `custom_${m.id}`,
      url: m.glbUrl,
      opts: { maxDim: Number(m.maxDim) || 180 },
      label: `جاري تحميل ${m.name}...`
    };
  }

  // Assets present in public/assets/models/ (HD Meadow-City pack) + public/models/
  const AVAILABLE_GLBS = {
    groundTile: '/assets/models/environment/meadow_city_ground_tile.glb',
    pineHd: '/assets/mint_cc0/pine_tree_mint.glb',
    bunkerHd: '/assets/mint_cc0/bunker_hq.glb',
    barracksHd: '/assets/mint_cc0/barracks_hd.glb',
    armyBase: '/assets/mint_cc0/army_base_map.glb',
    ruinsBuilding: '/assets/mint_cc0/ruins_building.glb',
    medPack: '/assets/maps/mediterranean_asset_pack.glb',
    creekMap: '/assets/maps/creek_falls_world_maps.glb',
    guardianMap: '/assets/maps/halo_onlineguardian_colored.glb',
    guardianFullMap: '/assets/maps/guardian_full.glb?v=2',
    guardianH3Map: '/assets/maps/guardian_halo3_material_preview.glb?v=1',
    havenMap: '/assets/maps/halo_4multiplayerdefaulthaven_colored.glb?v=4',
    orbitalMap: '/assets/maps/halo_3multiplayermythicorbital_colored.glb',
    arenaMap: '/assets/maps/arena_hd.glb?v=1',
    blockoutMap: '/assets/maps/level_blockout.glb?v=1',
    watchtowerHd: '/assets/models/buildings/scifi_watchtower.glb',
    catwalkHd: '/assets/models/buildings/scifi_catwalk_bridge.glb',
    drone: '/assets/lod/drone.glb',
    spider: '/assets/models/characters/spider_walker_hd.glb',
    ammoPod: '/assets/lod/pickup_ammo.glb',
    healthPod: '/assets/lod/pickup_medkit.glb',
    shieldPod: '/assets/lod/pickup_shield.glb',
    boostPod: '/assets/lod/pickup_core.glb',
    blaster: '/assets/weapons/halo_battle_rifle.glb',
    shotgun: '/assets/weapons/halo_shotgun.glb',
    railgun: '/assets/weapons/halo_sniper_rifle.glb',
    // Light copies for weapons on the ground and in other players' hands
    blasterLod: '/assets/lod/rifle.glb',
    shotgunLod: '/assets/lod/shotgun.glb',
    railgunLod: '/assets/lod/sniper.glb',
    turret: '/models/fps/laser-turret.glb',
    masterChiefAnim: '/assets/lod/soldier.glb',
    spartanRig: '/assets/models/characters/tactical_trooper_rigged.glb',
    coverHeavy: '/assets/mint_cc0/concrete_barrier_mint.glb',
    coverJersey: '/assets/mint_cc0/concrete_barrier_mint.glb',
    stoneWall: '/models/obstacles/hd_fortified_stone_wall.glb',
    sandbags: '/assets/mint_cc0/sandbag_wall_mint.glb',
    crates: '/assets/mint_cc0/military_crate_mint.glb',
    barrels: '/assets/mint_cc0/steel_barrel_mint.glb',
    boulder: '/assets/mint_cc0/cliff_rock_mint.glb',
    pine: '/assets/mint_cc0/pine_tree_mint.glb',
    oak: '/assets/mint_cc0/oak_tree_mint.glb'
  };

  const SHARED_GEOS = new Set();
  const SHARED_TEXS = new Set();

  function registerSharedAssets(root) {
    if (!root) return;
    root.traverse((obj) => {
      if (obj.geometry) SHARED_GEOS.add(obj.geometry);
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const mat of mats) {
          if (!mat) continue;
          for (const key of Object.keys(mat)) {
            const val = mat[key];
            if (val && val.isTexture) SHARED_TEXS.add(val);
          }
        }
      }
    });
  }

  function disposeObject3D(root, forceShared = false) {
    if (!root) return;
    const disposedGeos = new Set();
    const disposedMats = new Set();
    const disposedTex = new Set();
    root.traverse((obj) => {
      if (obj.geometry && !disposedGeos.has(obj.geometry) && (forceShared || !SHARED_GEOS.has(obj.geometry))) {
        disposedGeos.add(obj.geometry);
        obj.geometry.dispose();
      }
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const mat of mats) {
          if (!mat || disposedMats.has(mat)) continue;
          disposedMats.add(mat);
          for (const key of Object.keys(mat)) {
            const val = mat[key];
            if (val && val.isTexture && !disposedTex.has(val) && (forceShared || !SHARED_TEXS.has(val))) {
              disposedTex.add(val);
              val.dispose();
            }
          }
          mat.dispose();
        }
      }
    });
  }

  // Fast 2D XZ Spatial Grid for high-poly GLB arena maps (replaces brute-force 500k-tri Raycaster)
  class MapSpatialIndex {
    constructor(meshes, cellSize = 4.0) {
      this.cellSize = cellSize;
      this.invCell = 1.0 / cellSize;
      this.floorCells = new Map();
      this.wallCells = new Map();
      this.allCells = new Map();

      let totalTris = 0;
      for (const m of meshes) {
        const g = m.geometry;
        if (!g || !g.attributes || !g.attributes.position) continue;
        totalTris += g.index ? (g.index.count / 3) | 0 : (g.attributes.position.count / 3) | 0;
      }

      // 11 floats per tri: ax, ay, az, bx, by, bz, cx, cy, cz, minY, maxY
      const data = new Float32Array(totalTris * 11);
      const vA = new THREE.Vector3();
      const vB = new THREE.Vector3();
      const vC = new THREE.Vector3();
      const e1 = new THREE.Vector3();
      const e2 = new THREE.Vector3();
      const nrm = new THREE.Vector3();

      let triIdx = 0;
      const floorBuckets = new Map();
      const wallBuckets = new Map();
      const allBuckets = new Map();

      const addToBucket = (map, key, idx) => {
        let arr = map.get(key);
        if (!arr) { arr = []; map.set(key, arr); }
        arr.push(idx);
      };

      // Keep solid walkable Guardian tree-trunk & rock-cliff blends + grated walkway trim strips + glass decks!
      const skipFloorRe = /(railing|doorjam|panel_tech_trim|panel_trim|mancannon_trim|wall_a|leaf|leaves|foliage|canopy|branch|bush|grass|water|sky|cloud|light_panel)/i;
      const keepFloorRe = /(floor_a|floor_trim_strip|trim_strip|centerplatform_floor|centerroom_floor|liftroom_a|minilift_floor|floor_ramp|floor_tile|deck|ground|platform|ramp|road|pave|plaza|stair|step|tree_a_blend|tree_stump_blend|centerplatform_glass|glass_platform|metalunderglass|outside_finger|braces)/i;

      for (const m of meshes) {
        const g = m.geometry;
        if (!g || !g.attributes || !g.attributes.position) continue;
        const mMat = m.material;
        const mn = (mMat && mMat.name ? mMat.name : m.name || '').toLowerCase();
        const allowMeshAsFloor = keepFloorRe.test(mn) || !skipFloorRe.test(mn);
        const pos = g.attributes.position;
        const idxAttr = g.index;
        const mat = m.matrixWorld;
        const count = idxAttr ? idxAttr.count : pos.count;

        for (let i = 0; i + 2 < count; i += 3) {
          const i0 = idxAttr ? idxAttr.getX(i) : i;
          const i1 = idxAttr ? idxAttr.getX(i + 1) : i + 1;
          const i2 = idxAttr ? idxAttr.getX(i + 2) : i + 2;

          vA.fromBufferAttribute(pos, i0).applyMatrix4(mat);
          vB.fromBufferAttribute(pos, i1).applyMatrix4(mat);
          vC.fromBufferAttribute(pos, i2).applyMatrix4(mat);

          e1.subVectors(vB, vA);
          e2.subVectors(vC, vA);
          nrm.crossVectors(e1, e2);
          const lenSq = nrm.lengthSq();
          if (lenSq < 1e-10) continue;
          const absNy = Math.abs(nrm.y) / Math.sqrt(lenSq);

          const minY = Math.min(vA.y, vB.y, vC.y);
          const maxY = Math.max(vA.y, vB.y, vC.y);
          const o = triIdx * 11;
          data[o] = vA.x; data[o + 1] = vA.y; data[o + 2] = vA.z;
          data[o + 3] = vB.x; data[o + 4] = vB.y; data[o + 5] = vB.z;
          data[o + 6] = vC.x; data[o + 7] = vC.y; data[o + 8] = vC.z;
          data[o + 9] = minY; data[o + 10] = maxY;

          const minGx = Math.floor(Math.min(vA.x, vB.x, vC.x) * this.invCell);
          const maxGx = Math.floor(Math.max(vA.x, vB.x, vC.x) * this.invCell);
          const minGz = Math.floor(Math.min(vA.z, vB.z, vC.z) * this.invCell);
          const maxGz = Math.floor(Math.max(vA.z, vB.z, vC.z) * this.invCell);

          const isFloor = allowMeshAsFloor && absNy >= 0.48;
          const isWall = absNy < 0.68;

          for (let gx = minGx; gx <= maxGx; gx++) {
            for (let gz = minGz; gz <= maxGz; gz++) {
              const key = ((gx + 2048) << 12) | ((gz + 2048) & 0xfff);
              addToBucket(allBuckets, key, triIdx);
              if (isFloor) addToBucket(floorBuckets, key, triIdx);
              if (isWall) addToBucket(wallBuckets, key, triIdx);
            }
          }
          triIdx++;
        }
      }

      this.data = data;
      for (const [k, arr] of floorBuckets) this.floorCells.set(k, new Int32Array(arr));
      for (const [k, arr] of wallBuckets) this.wallCells.set(k, new Int32Array(arr));
      for (const [k, arr] of allBuckets) this.allCells.set(k, new Int32Array(arr));
    }

    _key(gx, gz) {
      return ((gx + 2048) << 12) | ((gz + 2048) & 0xfff);
    }

    getFloorY(x, z, probeTop, maxDrop = 28) {
      const gx = Math.floor(x * this.invCell);
      const gz = Math.floor(z * this.invCell);
      const cell = this.floorCells.get(this._key(gx, gz));
      if (!cell) return null;

      const d = this.data;
      const minAllowY = probeTop - maxDrop;
      let bestY = -Infinity;

      for (let i = 0; i < cell.length; i++) {
        const o = cell[i] * 11;
        if (d[o + 10] < minAllowY || d[o + 9] > probeTop) continue;

        const ax = d[o], az = d[o + 2];
        const bx = d[o + 3], bz = d[o + 5];
        const cx = d[o + 6], cz = d[o + 8];

        const v0x = cx - ax, v0z = cz - az;
        const v1x = bx - ax, v1z = bz - az;
        const v2x = x - ax, v2z = z - az;

        const denom = v0x * v1z - v0z * v1x;
        if (Math.abs(denom) < 1e-9) continue;
        const invDenom = 1.0 / denom;
        const u = (v2x * v1z - v2z * v1x) * invDenom;
        if (u < -0.015 || u > 1.015) continue;
        const v = (v0x * v2z - v0z * v2x) * invDenom;
        if (v < -0.015 || u + v > 1.015) continue;

        const ay = d[o + 1];
        const y = ay + u * (d[o + 7] - ay) + v * (d[o + 4] - ay);
        if (y <= probeTop && y >= minAllowY && y > bestY) {
          bestY = y;
        }
      }
      return bestY > -Infinity ? bestY : null;
    }

    _intersectTri(o, ox, oy, oz, dx, dy, dz, maxDist) {
      const d = this.data;
      const ax = d[o], ay = d[o + 1], az = d[o + 2];
      const e1x = d[o + 3] - ax, e1y = d[o + 4] - ay, e1z = d[o + 5] - az;
      const e2x = d[o + 6] - ax, e2y = d[o + 7] - ay, e2z = d[o + 8] - az;

      const px = dy * e2z - dz * e2y;
      const py = dz * e2x - dx * e2z;
      const pz = dx * e2y - dy * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (Math.abs(det) < 1e-8) return Infinity;
      const invDet = 1.0 / det;

      const tx = ox - ax, ty = oy - ay, tz = oz - az;
      const u = (tx * px + ty * py + tz * pz) * invDet;
      if (u < 0 || u > 1) return Infinity;

      const qx = ty * e1z - tz * e1y;
      const qy = tz * e1x - tx * e1z;
      const qz = tx * e1y - ty * e1x;
      const v = (dx * qx + dy * qy + dz * qz) * invDet;
      if (v < 0 || u + v > 1) return Infinity;

      const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
      return (t > 1e-4 && t < maxDist) ? t : Infinity;
    }

    raycastWalls(ox, oy, oz, dx, dz, maxDist) {
      const ex = ox + dx * maxDist;
      const ez = oz + dz * maxDist;
      const minGx = Math.floor(Math.min(ox, ex) * this.invCell);
      const maxGx = Math.floor(Math.max(ox, ex) * this.invCell);
      const minGz = Math.floor(Math.min(oz, ez) * this.invCell);
      const maxGz = Math.floor(Math.max(oz, ez) * this.invCell);

      const d = this.data;
      let best = maxDist;
      for (let gx = minGx; gx <= maxGx; gx++) {
        for (let gz = minGz; gz <= maxGz; gz++) {
          const cell = this.wallCells.get(this._key(gx, gz));
          if (!cell) continue;
          for (let i = 0; i < cell.length; i++) {
            const o = cell[i] * 11;
            if (oy < d[o + 9] || oy > d[o + 10]) continue;
            const t = this._intersectTri(o, ox, oy, oz, dx, 0, dz, best);
            if (t < best) best = t;
          }
        }
      }
      return best < maxDist ? best : Infinity;
    }

    raycastAll(ox, oy, oz, dx, dy, dz, maxDist) {
      let gx = Math.floor(ox * this.invCell);
      let gz = Math.floor(oz * this.invCell);
      const stepX = dx >= 0 ? 1 : -1;
      const stepZ = dz >= 0 ? 1 : -1;
      const tDeltaX = Math.abs(dx) > 1e-8 ? Math.abs(this.cellSize / dx) : 1e9;
      const tDeltaZ = Math.abs(dz) > 1e-8 ? Math.abs(this.cellSize / dz) : 1e9;
      let tMaxX = Math.abs(dx) > 1e-8
        ? (((dx >= 0 ? (gx + 1) * this.cellSize : gx * this.cellSize) - ox) / dx)
        : 1e9;
      let tMaxZ = Math.abs(dz) > 1e-8
        ? (((dz >= 0 ? (gz + 1) * this.cellSize : gz * this.cellSize) - oz) / dz)
        : 1e9;

      const d = this.data;
      let best = maxDist;
      let bestTri = -1;
      let tCur = 0;
      const maxSteps = Math.ceil(maxDist * this.invCell) + 4;

      for (let step = 0; step < maxSteps && tCur <= best; step++) {
        const cell = this.allCells.get(this._key(gx, gz));
        if (cell) {
          const tEnd = Math.min(best, tMaxX, tMaxZ);
          const y0 = oy + dy * tCur;
          const y1 = oy + dy * tEnd;
          const segMinY = Math.min(y0, y1) - 0.1;
          const segMaxY = Math.max(y0, y1) + 0.1;
          for (let i = 0; i < cell.length; i++) {
            const o = cell[i] * 11;
            if (d[o + 10] < segMinY || d[o + 9] > segMaxY) continue;
            const t = this._intersectTri(o, ox, oy, oz, dx, dy, dz, best);
            if (t < best) { best = t; bestTri = o; }
          }
        }
        if (tMaxX < tMaxZ) {
          tCur = tMaxX;
          tMaxX += tDeltaX;
          gx += stepX;
        } else {
          tCur = tMaxZ;
          tMaxZ += tDeltaZ;
          gz += stepZ;
        }
      }

      if (best < maxDist) {
        return {
          distance: best,
          tri: bestTri,
          point: new THREE.Vector3(ox + dx * best, oy + dy * best, oz + dz * best)
        };
      }
      return null;
    }

    // Surface normal of a raycastAll hit, turned to face the shooter
    hitNormal(hit, dir, out) {
      const d = this.data, o = hit.tri;
      const ax = d[o + 3] - d[o], ay = d[o + 4] - d[o + 1], az = d[o + 5] - d[o + 2];
      const bx = d[o + 6] - d[o], by = d[o + 7] - d[o + 1], bz = d[o + 8] - d[o + 2];
      out.set(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx).normalize();
      return out.dot(dir) > 0 ? out.negate() : out;
    }
  }

  class SciFiFpsController {
    constructor() {
      this.disposed = false;
      this.rafId = null;
      this.hintFadeTimer = null;
      this.listeners = [];
      this.localTextures = new Set();

      // DOM refs
      this.canvas = document.getElementById('game-canvas');
      this.radarCanvas = document.getElementById('radar-canvas');
      this.radarCtx = this.radarCanvas ? this.radarCanvas.getContext('2d') : null;
      this.enemyHudLayer = document.getElementById('enemy-hud-layer');

      this.hudEl = document.getElementById('hud');
      this.controlStrip = document.getElementById('control-strip');
      this.overlayStart = document.getElementById('overlay-start');
      this.overlayPause = document.getElementById('overlay-pause');
      this.overlayGameOver = document.getElementById('overlay-gameover');
      this.loadingOverlay = document.getElementById('fps-loading');
      this.loadingBar = document.getElementById('fps-loading-bar');
      this.loadingPct = document.getElementById('fps-loading-pct');
      this.loadingSub = document.getElementById('fps-loading-sub');
      this.btnStart = document.getElementById('btn-start');
      this._loadingMapId = null;
      this._loadReadyToken = 0;

      this.hudModeLabel = document.getElementById('hud-mode-label');
      this.hudWave = document.getElementById('hud-wave');
      this.hudEnemies = document.getElementById('hud-enemies');
      this.hudScore = document.getElementById('hud-score');
      this.hudCombo = document.getElementById('hud-combo');
      this.hudKills = document.getElementById('hud-kills');
      this.hudBoostPill = document.getElementById('hud-boost-pill');
      this.hudBoostSec = document.getElementById('hud-boost-sec');
      this.haloShieldWrap = document.getElementById('halo-shield-wrap');
      this.haloShieldFill = document.getElementById('halo-shield-fill');
      this.haloHpFill = document.getElementById('halo-hp-fill');
      this.hudAmmoPips = document.getElementById('hud-ammo-pips');
      this._lastPipsKey = '';
      this.hudWeaponName = document.getElementById('hud-weapon-name');
      this.hudAmmo = document.getElementById('hud-ammo');
      this.hudAmmoMax = document.getElementById('hud-ammo-max');
      this.hudAmmoHint = document.getElementById('hud-ammo-hint');
      this.hudReloadWrap = document.getElementById('hud-reload-wrap');
      this.hudReloadBar = document.getElementById('hud-reload-bar');
      this.equipPrompt = document.getElementById('equip-prompt');
      this.equipPromptText = document.getElementById('equip-prompt-text');
      this.btnWeaponSwitch = document.getElementById('btn-weapon-switch');
      this.btnWeaponSwitchText = document.getElementById('btn-weapon-switch-text');
      this.awDot = document.getElementById('aw-dot');
      this.awName = document.getElementById('aw-name');
      this.mapBtns = Array.from(document.querySelectorAll('.map-btn'));

      this.crosshairEl = document.getElementById('crosshair');
      this.hitmarkerEl = document.getElementById('hitmarker');
      this.railScopeEl = document.getElementById('rail-scope');
      this.waveBanner = document.getElementById('wave-banner');
      this.waveBannerSub = document.getElementById('wave-banner-sub');
      this.waveBannerTitle = document.getElementById('wave-banner-title');
      this.killBanner = document.getElementById('kill-banner');
      this.fxDamage = document.getElementById('fx-damage');
      this.fxHeal = document.getElementById('fx-heal');
      this.fxSpeed = document.getElementById('fx-speed');
      this.fxSpeedLines = document.getElementById('fx-speed-lines');
      this.fxBoost = document.getElementById('fx-boost');

      this.sensSlider = document.getElementById('sens-slider');
      this.sensVal = document.getElementById('sens-val');
      this.sensSliderPause = document.getElementById('sens-slider-pause');
      this.sensValPause = document.getElementById('sens-val-pause');
      this.weaponVolSlider = document.getElementById('weapon-vol-slider');
      this.weaponVolVal = document.getElementById('weapon-vol-val');
      this.weaponVolSliderPause = document.getElementById('weapon-vol-slider-pause');
      this.weaponVolValPause = document.getElementById('weapon-vol-val-pause');
      this.btnMute = document.getElementById('btn-mute');
      this.btnMutePause = document.getElementById('btn-mute-pause');
      this.btnFullscreen = document.getElementById('btn-fullscreen');
      this.btnFullscreenPause = document.getElementById('btn-fullscreen-pause');
      this.assetStatusEl = document.getElementById('asset-status');
      this.highScoreLine = document.getElementById('high-score-line');
      this.radarLabel = document.getElementById('radar-label');
      this.btnCamToggle = document.getElementById('btn-cam-toggle');
      this.hudLanPill = document.getElementById('hud-lan-pill');

      // LAN Party DOM
      this.lanTabs = Array.from(document.querySelectorAll('.lan-tab'));
      this.lanControlsEl = document.getElementById('lan-controls');
      this.lanNameInput = document.getElementById('lan-name-input');
      this.lanCodeInput = document.getElementById('lan-code-input');
      this.btnLanCreate = document.getElementById('btn-lan-create');
      this.btnLanJoin = document.getElementById('btn-lan-join');
      this.lanStatusMsg = document.getElementById('lan-status-msg');
      this.lanRoomsList = document.getElementById('lan-rooms-list');
      this.lanLobbyCard = document.getElementById('lan-lobby-card');
      this.lanLobbyCode = document.getElementById('lan-lobby-code');
      this.lanLobbyMode = document.getElementById('lan-lobby-mode');
      this.lanLobbyUrl = document.getElementById('lan-lobby-url');
      this.lanLobbyPlayers = document.getElementById('lan-lobby-players');
      this.btnLanStart = document.getElementById('btn-lan-start');
      this.btnLanLeave = document.getElementById('btn-lan-leave');

      // Touch DOM
      this.touchControlsEl = document.getElementById('touch-controls');
      this.joyZone = document.getElementById('joy-zone');
      this.joyBase = document.getElementById('joy-base');
      this.joyKnob = document.getElementById('joy-knob');
      this.aimZone = document.getElementById('aim-zone');
      this.btnTouchFire = document.getElementById('btn-touch-fire');
      this.btnTouchFireLeft = document.getElementById('btn-touch-fire-left');
      this.btnTouchSprint = document.getElementById('btn-touch-sprint');
      this.touchSprint = false;
      this.btnTouchAds = document.getElementById('btn-touch-ads');
      this.btnTouchJump = document.getElementById('btn-touch-jump');
      this.btnTouchReload = document.getElementById('btn-touch-reload');

      this.audio = new window.SciFiAudio();

      // Settings state
      const savedMap = localStorage.getItem(STORAGE_KEY_MAP);
      this.currentMap = ['meadow', 'guardian_full', 'haven', 'arena', 'blockout'].includes(savedMap) ? savedMap : ((savedMap === 'guardian' || savedMap === 'guardian_h3') ? 'guardian_full' : 'meadow');
      this.hudLayoutKey = 'aegis_fps_hud_layout_v1';
      this.hudLayout = this.loadHudLayout();
      this.hudEditing = false;
      this.hudEditReturnOverlay = null;
      this.hudEditSelectedKey = null;
      this.gameMode = 'survival';
      this.difficulty = 'normal';
      this.bestScore = Number(localStorage.getItem(STORAGE_KEY_BEST) || 0);
      this.sensitivity = Number(localStorage.getItem(STORAGE_KEY_SENS) || 0.6);
      this.touchPref = localStorage.getItem(STORAGE_KEY_TOUCH) || 'auto';
      // Phones start on the performance tier until the player picks one
      const isPhone = /Android|iPhone|iPad|iPod|AegisFpsApk/i.test(navigator.userAgent);
      this.gfxQuality = localStorage.getItem(STORAGE_KEY_GFX) || (isPhone ? 'low' : 'high');
      this.showFps = localStorage.getItem('aegis_sector9_fps') === '1';
      this.lightingPreset = window.GuardianLighting ? window.GuardianLighting.getSavedPreset() : 'guardian_h3';
      this.chColor = localStorage.getItem(STORAGE_KEY_CH) || '#38e0ff';
      const savedWeaponVol = localStorage.getItem(STORAGE_KEY_VOL_WEAPON);
      this.weaponVolume = savedWeaponVol !== null ? Math.max(0, Math.min(1, Number(savedWeaponVol))) : 0.85;
      this.audio.setWeaponVolume(this.weaponVolume);

      // Dual-pass Three.js renderer & scenes (progressive WebGL fallback for software/low-GPU browsers)
      const tryCreateRenderer = () => {
        const attempts = [
          () => new THREE.WebGLRenderer({
            canvas: this.canvas,
            antialias: wantsAntialias(this.gfxQuality),
            powerPreference: 'high-performance',
            failIfMajorPerformanceCaveat: false
          }),
          () => new THREE.WebGLRenderer({
            canvas: this.canvas,
            antialias: false,
            failIfMajorPerformanceCaveat: false
          }),
          () => {
            const ctxOpts = { antialias: false, failIfMajorPerformanceCaveat: false };
            const gl = this.canvas.getContext('webgl2', ctxOpts)
              || this.canvas.getContext('webgl', ctxOpts)
              || this.canvas.getContext('experimental-webgl', ctxOpts);
            if (!gl) throw new Error('No WebGL context available in this browser/tab.');
            return new THREE.WebGLRenderer({ canvas: this.canvas, context: gl });
          }
        ];
        let lastErr = null;
        for (const attempt of attempts) {
          try { return attempt(); } catch (e) { lastErr = e; }
        }
        throw lastErr;
      };
      this.renderer = tryCreateRenderer();
      this.renderer.autoClear = false;
      this.renderer.debug.checkShaderErrors = false; // the check blocks until the GPU finishes compiling
      this.renderer.info.autoReset = false; // count both render passes per frame
      this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.02;
      if (THREE.sRGBEncoding) this.renderer.outputEncoding = THREE.sRGBEncoding;

      const aspect = window.innerWidth / Math.max(1, window.innerHeight);
      this.worldScene = new THREE.Scene();
      this.worldCamera = new THREE.PerspectiveCamera(WORLD_HIP_FOV, aspect, 0.2, 540);
      this.worldCamera.rotation.order = 'YXZ';
      this.worldScene.add(this.worldCamera);

      this.weaponScene = new THREE.Scene();
      this.weaponCamera = new THREE.PerspectiveCamera(VM_HIP_FOV, aspect, 0.02, 15);
      this.weaponScene.add(this.weaponCamera);

      // Studio 3-point viewmodel lighting + dedicated PMREM environment so metallic 1P weapons read as rich gunmetal
      this.weaponScene.add(new THREE.HemisphereLight(0xf2e8dc, 0x5c534a, 1.05));
      const vmKey = new THREE.DirectionalLight(0xffe6c8, 1.25);
      vmKey.position.set(2.0, 2.6, 2.4);
      this.weaponScene.add(vmKey);
      const vmRim = new THREE.DirectionalLight(0xc2d8f8, 0.72);
      vmRim.position.set(-2.2, 1.2, -1.2);
      this.weaponScene.add(vmRim);
      this._vmRim = vmRim;
      this._setupWeaponEnvironment();

      this.weaponGroup = new THREE.Group();
      this.weaponGroup.position.set(VM_REST_POS.x, VM_REST_POS.y, VM_REST_POS.z);
      this.weaponGroup.rotation.set(VM_REST_ROT.x, VM_REST_ROT.y, VM_REST_ROT.z);
      this.weaponCamera.add(this.weaponGroup);

      this.muzzleFlashMesh = this._createMuzzleFlash();
      this.muzzleFlashMesh.visible = false;
      this.weaponGroup.add(this.muzzleFlashMesh);

      this.muzzleLight = new THREE.PointLight(0x38e0ff, 0, 5.5, 2);
      this.muzzleLight.position.set(0.0, 0.04, -0.58);
      this.weaponGroup.add(this.muzzleLight);

      this.mapGroup = new THREE.Group();
      this.worldScene.add(this.mapGroup);
      this._initFx();

      this.applyGraphicsSettings();

      // Asset caches
      this.gltfLoader = THREE.GLTFLoader ? new THREE.GLTFLoader() : null;
      this.texLoader = new THREE.TextureLoader();
      this.modelCache = new Map();
      this.texCache = new Map();
      this.assets = {
        groundTile: null,
        pineHd: null,
        bunkerHd: null,
        barracksHd: null,
        armyBase: null,
        ruinsBuilding: null,
        medPack: null,
        creekMap: null,
        guardianMap: null,
        guardianFullMap: null,
        guardianH3Map: null,
        havenMap: null,
        orbitalMap: null,
        arenaMap: null,
        blockoutMap: null,
        watchtowerHd: null,
        catwalkHd: null,
        drone: null,
        spider: null,
        ammoPod: null,
        healthPod: null,
        shieldPod: null,
        boostPod: null,
        blaster: null,
        blasterLod: null,
        shotgunLod: null,
        railgunLod: null,
        shotgun: null,
        railgun: null,
        turret: null,
        spartanRig: null,
        masterChiefAnim: null,
        proRifleAnims: null,
        masterChief: null
      };

      // World geometry data
      this.colliders = [];
      this.walkablePlatforms = [];
      this.ramps = [];
      this.hills = [];
      this.mapCollisionMeshes = [];
      this.mapSpatialIndex = null;
      this.mapBounds = null;
      this.arenaSpawnPoints = [];
      this.voidKillY = -16;
      this._downRay = new THREE.Raycaster();
      this._downOrigin = new THREE.Vector3();
      this._downDir = new THREE.Vector3(0, -1, 0);
      this._wallRay = new THREE.Raycaster();
      this._wallOrigin = new THREE.Vector3();
      this._wallNormalMat = new THREE.Matrix3();
      this._wallNormal = new THREE.Vector3();
      this._wallDirs = [
        new THREE.Vector3(1, 0, 0), new THREE.Vector3(-1, 0, 0),
        new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, -1),
        new THREE.Vector3(0.707, 0, 0.707), new THREE.Vector3(-0.707, 0, 0.707),
        new THREE.Vector3(0.707, 0, -0.707), new THREE.Vector3(-0.707, 0, -0.707)
      ];
      this.obstacleMeshes = [];
      this.mapSpatialIndex = null;
      this.arenaSpawnPoints = [];
      this.overheadShips = [];
      this.centerTurret = null;
      this.pickupPads = [];
      this.weaponPickups = [];
      this.nearbyWeaponPickup = null;

      // Weapons
      this.weaponModels = [null, null, null];
      this._weaponModelApplied = [false, false, false];
      this.adsBlend = 0;

      // Game state
      this.mode = 'start';
      this.playMode = 'solo'; // 'solo' | 'pvp' | 'coop'
      this.cameraMode = 'first'; // 'first' (1P weapon viewmodel) | 'third' (Master Chief chase)
      this._wingCannonSide = 1;
      this._trailAccum = 0;
      this._speedBlend = 0;
      this.localAvatar = null;
      this.remotePlayers = new Map(); // id -> remote player object
      this.lan = {
        ws: null,
        connected: false,
        playerId: null,
        room: null,
        lanUrl: '',
        sendAccum: 0,
        listTimer: null
      };
      this.player = null;
      this.enemies = [];
      this.enemyProjectiles = [];
      this.dropPickups = [];

      this.keys = new Set();
      this.mouseDown = false;
      this.mouseRight = false;
      this.touchFireHeld = false;
      this.touchJumpHeld = false;
      this.joyVec = { x: 0, y: 0 };
      this.joyOrigin = { x: 0, y: 0 };
      this.joyTouchId = null;
      this.shieldFullTimer = 0;
      this.aimTouchId = null;
      this.aimLast = { x: 0, y: 0 };
      this.fireTouchId = null;
      this.fireTouchLast = { x: 0, y: 0 };
      this.lastPointerX = null;
      this.lastPointerY = null;
      this.pointerLockedOnce = false;

      this.lastShotTime = 0;
      this.hitmarkerTimer = 0;
      this.bannerTimer = 0;
      this.killBannerTimer = 0;
      this.muzzleFlashTimer = 0;
      this.damageFlash = 0;
      this.healFlash = 0;
      this.screenShake = 0;
      this.wavePending = false;
      this.waveIntermission = 0;
      this.waveToSpawn = 0;
      this.spawnCooldown = 0;
      this.timedRemaining = TIMED_SECONDS;
      this.totalShots = 0;
      this.totalHits = 0;
      this.totalHeadshots = 0;
      this.combo = 1;
      this.comboTimer = 0;
      this.animTime = 0;
      this.prevTime = performance.now();

      this.raycaster = new THREE.Raycaster();
      this._projVec = new THREE.Vector3();
      this._tmpVecA = new THREE.Vector3();
      this._tmpVecB = new THREE.Vector3();
      this._tmpQuat = new THREE.Quaternion();
      this._tmpMat = new THREE.Matrix4();
      this._upAxis = new THREE.Vector3(0, 1, 0);

      this.boot();
    }

    addListener(target, type, fn, opts) {
      if (!target) return;
      target.addEventListener(type, fn, opts);
      this.listeners.push({ target, type, fn, opts });
    }

    applyGraphicsSettings() {
      const isHigh = this.gfxQuality === 'high';
      this._autoRes = null;
      if (this._vmRim) this._vmRim.visible = isHigh;
      if (this.muzzleLight) this.muzzleLight.visible = isHigh;
      if (window.GuardianLighting) {
        window.GuardianLighting.applyRendererConfig(this.renderer, this.gfxQuality, this.lightingPreset);
      } else {
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
        this.renderer.shadowMap.enabled = isHigh;
        this.renderer.shadowMap.autoUpdate = false;
        this.renderer.shadowMap.needsUpdate = true;
      }
      this.renderer.setSize(window.innerWidth, window.innerHeight);
      this.applyMapMaterialTier();
      // Let a live low -> high switch bring map shadows back without a reload
      if (this.sunLight) this.sunLight.castShadow = isHigh;
      this.mapGroup.traverse((o) => {
        if (o.userData.castsShadow !== undefined) o.castShadow = isHigh && o.userData.castsShadow;
      });
    }

    // Block Out rock is fully matte, so Phong with the same textures looks nearly identical to PBR at a much lower cost.
    // Struggling phones drop to per-vertex lighting as the last step of automatic quality.
    applyMapMaterialTier() {
      const flat = Boolean(this._autoRes && this._autoRes.step >= 3);
      for (const m of this._blockoutMeshes || []) {
        if (!m.material || Array.isArray(m.material)) continue;
        const d = m.userData;
        if (!d.srcMat) d.srcMat = m.material;
        const src = d.srcMat;
        const base = { name: src.name, map: src.map, vertexColors: src.vertexColors, side: src.side };
        if (!d.phong) {
          d.phong = new THREE.MeshPhongMaterial({ ...base, normalMap: src.normalMap, normalScale: src.normalScale, specular: 0x000000, shininess: 1 });
          d.phong.color.copy(src.color).multiplyScalar(1.12); // stands in for the faint sky reflection PBR added
        }
        if (flat && !d.lambert) d.lambert = new THREE.MeshLambertMaterial({ ...base, color: d.phong.color });
        m.material = flat ? d.lambert : d.phong;
      }
    }

    // Performance tier: lower the 3D resolution while the phone is under 55 FPS, raise it when there is room.
    // If a lower resolution does not help, the processor is the limit, so restore it.
    updateAutoResolution(now) {
      if (this.gfxQuality !== 'low' || this.mode !== 'playing') { this._autoResSince = 0; return; }
      const a = this._autoRes || (this._autoRes = { step: 0, slow: 0, good: 0, wait: 10, hold: 0, before: 0 });
      if (!this._autoResSince) { this._autoResSince = now; this._autoResFrames = 0; return; }
      this._autoResFrames += 1;
      const elapsed = now - this._autoResSince;
      if (elapsed < 1000) return;
      const fps = this._autoResFrames * 1000 / elapsed;
      this._autoResSince = now;
      this._autoResFrames = 0;
      if (elapsed > 1600) return; // tab was hidden or a one-off stall
      const scales = [1, 0.85, 0.72, 0.72];
      const set = (step) => {
        a.step = step;
        a.slow = a.good = 0;
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5) * scales[step]);
        this.applyMapMaterialTier();
      };
      if (a.hold > 0) { a.hold -= 1; return; }
      if (fps < 55) { a.slow += 1; a.good = 0; } else { a.good += 1; a.slow = 0; }
      if (a.before && a.slow + a.good >= 2) {
        const helped = fps > a.before * 1.06;
        a.before = 0;
        if (!helped) { set(a.step - 1); a.hold = 45; return; }
      }
      if (a.slow >= 2 && !a.before && a.step < scales.length - 1) {
        a.before = fps;
        set(a.step + 1);
      } else if (a.good >= a.wait && a.step > 0) {
        a.wait = Math.min(120, a.wait * 2); // avoid flipping back and forth
        set(a.step - 1);
      }
    }

    // GPU time, sampled on 1 frame in 20 and never on phones: reading it can stall the frame
    _gpuTimer(begin) {
      if (begin && (this._gpuTick = (this._gpuTick || 0) + 1) % 20 !== 0) return;
      if (this._isPhone === undefined) this._isPhone = /Android|iPhone|iPad|iPod|AegisFpsApk/i.test(navigator.userAgent);
      if (this._isPhone) return;
      const gl = this.renderer.getContext();
      if (this._gpuExt === undefined) {
        this._gpuExt = gl.createQuery ? gl.getExtension('EXT_disjoint_timer_query_webgl2') : null;
      }
      const ext = this._gpuExt;
      if (!ext) return;
      if (begin) {
        if (this._gpuQuery) {
          if (!gl.getQueryParameter(this._gpuQuery, gl.QUERY_RESULT_AVAILABLE)) return;
          if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) {
            const ms = gl.getQueryParameter(this._gpuQuery, gl.QUERY_RESULT) / 1e6;
            this._gpuMs = this._gpuMs === undefined ? ms : this._gpuMs * 0.7 + ms * 0.3;
          }
        } else {
          this._gpuQuery = gl.createQuery();
        }
        gl.beginQuery(ext.TIME_ELAPSED_EXT, this._gpuQuery);
        this._gpuOpen = true;
      } else if (this._gpuOpen) {
        gl.endQuery(ext.TIME_ELAPSED_EXT);
        this._gpuOpen = false;
      }
    }

    updateFpsCounter(now, cpuMs) {
      if (!this.showFps) {
        if (this._fpsEl) this._fpsEl.style.display = 'none';
        return;
      }
      if (!this._fpsEl) {
        this._fpsEl = document.createElement('div');
        this._fpsEl.id = 'fps-counter';
        this._fpsEl.dir = 'ltr';
        this._fpsEl.style.cssText = 'position:fixed;left:50%;bottom:4px;transform:translateX(-50%);z-index:9999;pointer-events:none;white-space:nowrap;font:11px monospace;color:#7CFC9A;background:#0008;padding:2px 6px;border-radius:4px';
        document.body.appendChild(this._fpsEl);
        this._fpsFrames = 0;
        this._cpuSum = 0;
        this._fpsSince = now;
      }
      this._fpsEl.style.display = 'block';
      this._fpsFrames += 1;
      this._cpuSum += cpuMs;
      const elapsed = now - this._fpsSince;
      if (elapsed >= 500) {
        const r = this.renderer.info.render;
        const gpu = this._gpuMs === undefined ? '' : ` | GPU ${this._gpuMs.toFixed(1)}ms`;
        const res = Math.round(this.renderer.getPixelRatio() * 100);
        const hz = window.AegisScreen ? `/${window.AegisScreen.getRefreshRate()}Hz` : '';
        this._fpsEl.textContent = `${Math.round(this._fpsFrames * 1000 / elapsed)} FPS${hz} | CPU ${(this._cpuSum / this._fpsFrames).toFixed(1)}ms${gpu} | ${r.calls} draws | ${Math.round(r.triangles / 1000)}K tris | res ${res}%`;
        this._fpsFrames = 0;
        this._cpuSum = 0;
        this._fpsSince = now;
      }
    }

    setLightingPreset(presetId) {
      const next = window.GuardianLighting ? window.GuardianLighting.savePreset(presetId) : (presetId === 'classic' ? 'classic' : 'guardian_h3');
      this.lightingPreset = next;
      this._envGeneratedFor = null;
      document.querySelectorAll('#pause-lighting-seg .al-seg-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.lighting === next);
      });
      if (this.currentMap) {
        const keepPos = this.player ? this.player.pos.clone() : null;
        const keepYaw = this.player ? this.player.yaw : 0;
        const keepPitch = this.player ? this.player.pitch : 0;
        this.buildMap(this.currentMap);
        if (keepPos && this.player) {
          this.player.pos.copy(keepPos);
          this.player.yaw = keepYaw;
          this.player.pitch = keepPitch;
        }
      }
    }

    loadGltf(url) {
      if (!this.gltfLoader || this.disposed) return Promise.resolve(null);
      const cacheKey = `gltf:${url}`;
      if (this.modelCache.has(cacheKey)) return this.modelCache.get(cacheKey);
      const p = new Promise((resolve) => {
        this.gltfLoader.load(
          url,
          (gltf) => {
            if (gltf && gltf.scene) registerSharedAssets(gltf.scene);
            resolve(this.disposed ? null : gltf);
          },
          undefined,
          (err) => {
            console.error('[FPS] Failed to load gltf:', url, err);
            this.modelCache.delete(cacheKey);
            resolve(null);
          }
        );
      });
      this.modelCache.set(cacheKey, p);
      return p;
    }

    loadModel(url) {
      if (!this.gltfLoader || this.disposed) return Promise.resolve(null);
      if (this.modelCache.has(url)) return this.modelCache.get(url);
      const p = new Promise((resolve) => {
        this.gltfLoader.load(
          url,
          (gltf) => {
            if (gltf && gltf.scene) registerSharedAssets(gltf.scene);
            resolve(this.disposed ? null : gltf.scene);
          },
          undefined,
          (err) => {
            console.error('[FPS] Failed to load model:', url, err);
            this.modelCache.delete(url);
            resolve(null);
          }
        );
      });
      this.modelCache.set(url, p);
      return p;
    }

    loadTexture(url, rx = 1, ry = 1, isColor = true) {
      const key = `${url}|${rx}|${ry}|${isColor}`;
      if (this.texCache.has(key)) return this.texCache.get(key);
      const tex = this.texLoader.load(url);
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(rx, ry);
      if (this.renderer && this.renderer.capabilities && typeof this.renderer.capabilities.getMaxAnisotropy === 'function') {
        const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
        if (maxAniso > 1) tex.anisotropy = Math.min(8, maxAniso);
      }
      if (isColor) {
        if (THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace;
        else if (THREE.sRGBEncoding) tex.encoding = THREE.sRGBEncoding;
      }
      this.texCache.set(key, tex);
      this.localTextures.add(tex);
      return tex;
    }

    normalizeClone(template, { height = null, maxDim = null, scale: fixedScale = null, rotY = 0, alignBottom = true, castShadow = true, receiveShadow = true, maxEmissive = null, tintHex = null } = {}) {
      const root = new THREE.Group();
      let hasSkinned = false;
      template.traverse((c) => { if (c.isSkinnedMesh) hasSkinned = true; });
      const clone = hasSkinned ? this._cloneSkinnedObject(template) : template.clone(true);
      clone.rotation.y = rotY;
      clone.traverse((child) => {
        if (child.isMesh) {
          child.castShadow = castShadow && this.gfxQuality === 'high';
          child.receiveShadow = receiveShadow;
          if (child.isSkinnedMesh) child.frustumCulled = false;
          if (child.material) {
            const mat = child.material.clone();
            if (mat.map) {
              if (THREE.SRGBColorSpace) mat.map.colorSpace = THREE.SRGBColorSpace;
              else if (THREE.sRGBEncoding) mat.map.encoding = THREE.sRGBEncoding;
            }
            if (mat.emissiveMap) {
              if (THREE.SRGBColorSpace) mat.emissiveMap.colorSpace = THREE.SRGBColorSpace;
              else if (THREE.sRGBEncoding) mat.emissiveMap.encoding = THREE.sRGBEncoding;
            }
            if (maxEmissive !== null && typeof mat.emissiveIntensity === 'number') {
              mat.emissiveIntensity = Math.min(mat.emissiveIntensity, maxEmissive);
            }
            if (tintHex !== null && mat.color) {
              mat.color.lerp(new THREE.Color(tintHex), 0.42);
            }
            child.material = mat;
          }
        }
      });
      clone.updateMatrixWorld(true);
      const box = new THREE.Box3();
      if (hasSkinned) {
        const vTmp = new THREE.Vector3();
        clone.traverse((child) => {
          if (!child.isMesh || !child.geometry || !child.geometry.attributes || !child.geometry.attributes.position) return;
          if (child.isSkinnedMesh && child.skeleton) {
            child.skeleton.update();
            const pos = child.geometry.attributes.position;
            const stride = Math.max(1, Math.floor(pos.count / 400));
            for (let i = 0; i < pos.count; i += stride) {
              vTmp.fromBufferAttribute(pos, i);
              if (typeof child.boneTransform === 'function') {
                child.boneTransform(i, vTmp);
              }
              vTmp.applyMatrix4(child.matrixWorld);
              box.expandByPoint(vTmp);
            }
          } else {
            box.expandByObject(child);
          }
        });
        if (box.isEmpty()) box.setFromObject(clone);
      } else {
        box.setFromObject(clone);
      }
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      box.getSize(size);
      box.getCenter(center);

      let scale = 1;
      if (height && size.y > 0.001) scale = height / size.y;
      else if (maxDim) {
        const mx = Math.max(size.x, size.y, size.z);
        if (mx > 0.001) scale = maxDim / mx;
      } else if (fixedScale !== null && Number.isFinite(fixedScale) && fixedScale > 0) {
        scale = fixedScale;
      }
      clone.scale.setScalar(scale);
      clone.position.x -= center.x * scale;
      clone.position.z -= center.z * scale;
      clone.position.y -= alignBottom ? box.min.y * scale : center.y * scale;
      root.add(clone);
      return root;
    }

    // Soft fiery glow plus two crossed flame tongues along the barrel, all from one painted texture
    _createMuzzleFlash() {
      const S = 128;
      const cv = document.createElement('canvas');
      cv.width = S * 2; cv.height = S;
      const cx = cv.getContext('2d');
      cx.globalCompositeOperation = 'lighter';
      const blob = (x, y, rad, rgb, a) => {
        const g = cx.createRadialGradient(x, y, 0, x, y, rad);
        g.addColorStop(0, `rgba(${rgb},${a})`);
        g.addColorStop(0.45, `rgba(${rgb},${a * 0.35})`);
        g.addColorStop(1, `rgba(${rgb},0)`);
        cx.fillStyle = g;
        cx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
      };
      // Left half: front view, an uneven ball of gas around a white-hot core
      blob(64, 64, 62, '255,110,25', 0.35);
      for (let i = 0; i < 16; i++) {
        const a = Math.random() * 6.28, d = 10 + Math.random() * 24;
        blob(64 + Math.cos(a) * d, 64 + Math.sin(a) * d, 9 + Math.random() * 13, '255,140,45', 0.3);
      }
      blob(64, 64, 30, '255,205,120', 0.8);
      blob(64, 64, 15, '255,250,225', 1);
      // Right half: side view, a tongue that narrows away from the barrel
      for (let i = 0; i < 26; i++) {
        const t = i / 25;
        const rad = 20 * Math.pow(1 - t, 0.7) + 4;
        blob(S + 22 + t * 82, 64 + (Math.random() - 0.5) * 12 * (1 - t), rad, t < 0.35 ? '255,215,140' : '255,125,35', 0.5 * (1 - t * 0.75));
      }
      const tex = new THREE.CanvasTexture(cv);
      if (THREE.sRGBEncoding) tex.encoding = THREE.sRGBEncoding;
      const pos = [], uv = [];
      const quad = (a, b, c, d, u0, u1) => {
        pos.push(...a, ...b, ...c, ...a, ...c, ...d);
        uv.push(u0, 0, u1, 0, u1, 1, u0, 0, u1, 1, u0, 1);
      };
      const k = 0.075, L = 0.2, h = 0.042;
      quad([-k, -k, 0], [k, -k, 0], [k, k, 0], [-k, k, 0], 0, 0.5);
      quad([0, -h, 0.02], [0, -h, -L], [0, h, -L], [0, h, 0.02], 0.5, 1);
      quad([-h, 0, 0.02], [-h, 0, -L], [h, 0, -L], [h, 0, 0.02], 0.5, 1);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
        map: tex, transparent: true, blending: THREE.AdditiveBlending,
        depthWrite: false, side: THREE.DoubleSide, toneMapped: false
      }));
      m.position.set(0, 0.03, -0.52);
      return m;
    }

    // Find the barrel tip once per model, so the flash sits on the real nozzle
    _findMuzzle(model) {
      this.weaponGroup.updateMatrixWorld(true);
      const inv = this.weaponGroup.matrixWorld.clone().invert();
      const v = new THREE.Vector3(), mat = new THREE.Matrix4();
      const scan = (fn) => model.traverse((o) => {
        const pos = o.isMesh && o.visible && o.geometry.attributes.position;
        if (!pos) return;
        mat.multiplyMatrices(inv, o.matrixWorld);
        for (let i = 0; i < pos.count; i++) fn(v.fromBufferAttribute(pos, i).applyMatrix4(mat));
      });
      let minZ = Infinity;
      scan((q) => { if (q.z < minZ) minZ = q.z; });
      const tip = new THREE.Box3();
      scan((q) => { if (q.z < minZ + 0.02) tip.expandByPoint(q); });
      const out = tip.getCenter(new THREE.Vector3());
      out.z = minZ - 0.01;
      return out;
    }

    _createSparkPool(parent, max, gravity) {
      const mesh = new THREE.InstancedMesh(new THREE.OctahedronGeometry(1, 0), new THREE.MeshBasicMaterial({ toneMapped: false }), max);
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.visible = false;
      mesh.count = 0;
      parent.add(mesh);
      // Per spark: x y z, vx vy vz, life, maxLife, size, r g b
      return { mesh, max, gravity, n: 0, d: new Float32Array(max * 12), o: new THREE.Object3D(), c: new THREE.Color() };
    }

    // Sparks share one instanced mesh per scene and impact marks another: nothing is created while playing
    _initFx() {
      const M = 32;
      this.sparks = this._createSparkPool(this.worldScene, 128, 14);
      this.gunSparks = this._createSparkPool(this.weaponGroup, 24, 3);

      const cv = document.createElement('canvas');
      cv.width = cv.height = 32;
      const cx = cv.getContext('2d');
      const g = cx.createRadialGradient(16, 16, 1, 16, 16, 15);
      // Dark hole, pale chipped rim, soot
      g.addColorStop(0, 'rgba(4,3,3,1)');
      g.addColorStop(0.3, 'rgba(8,6,5,0.98)');
      g.addColorStop(0.42, 'rgba(70,56,44,0.45)');
      g.addColorStop(0.58, 'rgba(30,22,17,0.5)');
      g.addColorStop(1, 'rgba(20,15,12,0)');
      cx.fillStyle = g;
      cx.fillRect(0, 0, 32, 32);
      const marks = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.34, 0.34), new THREE.MeshBasicMaterial({
        map: new THREE.CanvasTexture(cv), transparent: true, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
      }), M);
      marks.frustumCulled = false;
      marks.visible = false;
      marks.count = 0;
      this.worldScene.add(marks);
      this.impactMarks = { mesh: marks, max: M, next: 0, o: new THREE.Object3D() };
    }

    _spark(x, y, z, vx, vy, vz, colorHex, life, size, s = this.sparks) {
      if (s.n >= s.max) return;
      s.c.setHex(colorHex);
      const i = s.n++ * 12, d = s.d;
      d[i] = x; d[i + 1] = y; d[i + 2] = z;
      d[i + 3] = vx; d[i + 4] = vy; d[i + 5] = vz;
      d[i + 6] = d[i + 7] = life; d[i + 8] = size;
      d[i + 9] = s.c.r; d[i + 10] = s.c.g; d[i + 11] = s.c.b;
    }

    // Sparks fly around dir (a surface normal or barrel direction), or upward when it is omitted
    spawnParticles(pos, colorHex, count = 8, speed = 8, dir = null) {
      for (let i = 0; i < count; i++) {
        const k = speed * (0.5 + Math.random() * 0.8);
        const dx = (dir ? dir.x : 0) * 0.9 + (Math.random() - 0.5) * 1.5;
        const dy = (dir ? dir.y * 0.9 : 0.6) + (Math.random() - 0.5) * 1.5;
        const dz = (dir ? dir.z : 0) * 0.9 + (Math.random() - 0.5) * 1.5;
        // Start just off the surface so half the streak is not buried in it
        const x = pos.x + dx * 0.05, y = pos.y + dy * 0.05, z = pos.z + dz * 0.05;
        this._spark(x, y, z, dx * k, dy * k, dz * k, colorHex, 0.16 + Math.random() * 0.22, 0.005 + Math.random() * 0.005);
      }
    }

    // Shot landing on rock or metal: hot flash, sparks, and a few slow chips
    spawnWallHit(pos, normal, count = 6) {
      const q = this._tmpVecB.copy(pos).addScaledVector(normal, 0.03);
      this._spark(q.x, q.y, q.z, 0, 0.5, 0, 0xfff0c4, 0.08, 0.035);
      this.spawnParticles(q, 0xffb45a, count, 6, normal);
      for (let i = 0; i < 3; i++) {
        this._spark(q.x, q.y, q.z, normal.x * 1.6 + (Math.random() - 0.5) * 2, normal.y * 1.6 + 1 + Math.random(), normal.z * 1.6 + (Math.random() - 0.5) * 2, 0xa98a68, 0.4, 0.02);
      }
      this.addImpactMark(pos, normal);
    }

    // Shot landing on a player or enemy: a small flash and sparks at that spot only
    spawnBodyHit(pos, dir, isHead) {
      const back = this._tmpVecB.copy(dir).negate();
      this._spark(pos.x + back.x * 0.05, pos.y + back.y * 0.05, pos.z + back.z * 0.05, 0, 0.5, 0, 0xfff0c4, 0.1, isHead ? 0.055 : 0.04);
      this.spawnParticles(pos, isHead ? 0xffb84d : 0xff3b30, isHead ? 14 : 10, 5, back);
    }

    addImpactMark(pos, normal) {
      const m = this.impactMarks, o = m.o;
      o.position.copy(pos).addScaledVector(normal, 0.015);
      o.lookAt(o.position.x + normal.x, o.position.y + normal.y, o.position.z + normal.z);
      o.rotateZ(Math.random() * 6.28);
      // Slightly larger far away, so it stays visible to the shooter
      o.scale.setScalar((0.2 + Math.random() * 0.06) * Math.min(2, Math.max(1, pos.distanceTo(this.worldCamera.position) / 10)));
      o.updateMatrix();
      m.mesh.setMatrixAt(m.next, o.matrix);
      m.mesh.instanceMatrix.needsUpdate = true;
      m.next = (m.next + 1) % m.max;
      m.mesh.count = Math.max(m.mesh.count, m.next || m.max);
      m.mesh.visible = true;
    }

    clearFx() {
      for (const s of [this.sparks, this.gunSparks]) { s.n = 0; s.mesh.visible = false; }
      this.impactMarks.next = 0;
      this.impactMarks.mesh.count = 0;
      this.impactMarks.mesh.visible = false;
    }

    _updateFx(dt) {
      this._updateSparks(this.sparks, dt, this.worldCamera.position);
      this._updateSparks(this.gunSparks, dt, null);
    }

    _updateSparks(s, dt, eye) {
      const d = s.d, o = s.o;
      for (let k = s.n - 1; k >= 0; k--) {
        const i = k * 12;
        d[i + 6] -= dt;
        if (d[i + 6] <= 0) { // move the last live spark into this slot
          s.n--;
          if (k !== s.n) d.copyWithin(i, s.n * 12, s.n * 12 + 12);
          continue;
        }
        d[i + 4] -= s.gravity * dt;
        d[i] += d[i + 3] * dt; d[i + 1] += d[i + 4] * dt; d[i + 2] += d[i + 5] * dt;
      }
      s.mesh.visible = s.n > 0;
      if (!s.n) return;
      for (let k = 0; k < s.n; k++) {
        const i = k * 12;
        const f = d[i + 6] / d[i + 7];
        // Thicker with distance, or far sparks would be thinner than a pixel
        const far = eye ? Math.max(1, Math.hypot(d[i] - eye.x, d[i + 1] - eye.y, d[i + 2] - eye.z) / 5) : 1;
        const w = d[i + 8] * (0.35 + 0.65 * f) * Math.min(5, far);
        const speed = Math.hypot(d[i + 3], d[i + 4], d[i + 5]);
        o.position.set(d[i], d[i + 1], d[i + 2]);
        o.lookAt(d[i] + d[i + 3], d[i + 1] + d[i + 4], d[i + 2] + d[i + 5]);
        o.scale.set(w, w, w + speed * 0.018 * f); // stretched along its flight
        o.updateMatrix();
        s.mesh.setMatrixAt(k, o.matrix);
        s.mesh.instanceColor.setXYZ(k, d[i + 9], d[i + 10], d[i + 11]);
      }
      s.mesh.count = s.n;
      s.mesh.instanceMatrix.needsUpdate = true;
      s.mesh.instanceColor.needsUpdate = true;
    }

    _buildSciFiShotgunModel() {
      const g = new THREE.Group();
      const bodyMat = new THREE.MeshStandardMaterial({ color: 0x2a333e, metalness: 0.65, roughness: 0.36 });
      const plateMat = new THREE.MeshStandardMaterial({ color: 0xbec8d1, metalness: 0.4, roughness: 0.38 });
      const accentMat = new THREE.MeshStandardMaterial({
        color: 0xffb84d,
        emissive: 0xff9a1f,
        emissiveIntensity: 0.9,
        metalness: 0.2,
        roughness: 0.3
      });

      const receiver = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.14, 0.48), bodyMat);
      g.add(receiver);

      const upperShroud = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.06, 0.44), plateMat);
      upperShroud.position.set(0, 0.065, -0.06);
      g.add(upperShroud);

      const bGeo = new THREE.CylinderGeometry(0.024, 0.026, 0.46, 10);
      bGeo.rotateX(Math.PI / 2);
      const b1 = new THREE.Mesh(bGeo, bodyMat);
      b1.position.set(-0.032, 0.025, -0.36);
      const b2 = new THREE.Mesh(bGeo, bodyMat);
      b2.position.set(0.032, 0.025, -0.36);
      g.add(b1, b2);

      const pump = new THREE.Mesh(new THREE.BoxGeometry(0.135, 0.07, 0.22), bodyMat);
      pump.position.set(0, -0.045, -0.26);
      g.add(pump);

      const cell = new THREE.Mesh(new THREE.BoxGeometry(0.145, 0.032, 0.24), accentMat);
      cell.position.set(0, 0.02, -0.14);
      g.add(cell);

      const stock = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.11, 0.22), bodyMat);
      stock.position.set(0, -0.02, 0.31);
      g.add(stock);

      const sight = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.045, 0.09), plateMat);
      sight.position.set(0, 0.11, -0.02);
      g.add(sight);

      return g;
    }

    _buildSciFiRailgunModel() {
      const g = new THREE.Group();
      const chassisMat = new THREE.MeshStandardMaterial({ color: 0x202736, metalness: 0.72, roughness: 0.32 });
      const armorMat = new THREE.MeshStandardMaterial({ color: 0xd0d8e2, metalness: 0.35, roughness: 0.35 });
      const coreMat = new THREE.MeshStandardMaterial({
        color: 0xc084fc,
        emissive: 0x9333ea,
        emissiveIntensity: 1.05,
        metalness: 0.1,
        roughness: 0.25
      });

      const body = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.14, 0.56), chassisMat);
      g.add(body);

      const sidePlateL = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.1, 0.42), armorMat);
      sidePlateL.position.set(-0.06, 0.01, -0.04);
      const sidePlateR = sidePlateL.clone();
      sidePlateR.position.x = 0.06;
      g.add(sidePlateL, sidePlateR);

      // Twin electromagnetic rails
      const railTop = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.028, 0.66), armorMat);
      railTop.position.set(0, 0.048, -0.48);
      const railBot = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.028, 0.66), armorMat);
      railBot.position.set(0, -0.022, -0.48);
      g.add(railTop, railBot);

      const core = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.028, 0.62), coreMat);
      core.position.set(0, 0.013, -0.46);
      g.add(core);

      // Capacitor fins
      for (let i = 0; i < 4; i++) {
        const fin = new THREE.Mesh(new THREE.BoxGeometry(0.095, 0.09, 0.022), chassisMat);
        fin.position.set(0, 0.013, -0.28 - i * 0.12);
        g.add(fin);
      }

      // Precision optic scope
      const scopeGeo = new THREE.CylinderGeometry(0.032, 0.036, 0.28, 12);
      scopeGeo.rotateX(Math.PI / 2);
      const scope = new THREE.Mesh(scopeGeo, chassisMat);
      scope.position.set(0, 0.115, -0.02);
      g.add(scope);

      const lens = new THREE.Mesh(
        new THREE.CircleGeometry(0.026, 12),
        new THREE.MeshBasicMaterial({ color: 0x9333ea })
      );
      lens.position.set(0, 0.115, -0.161);
      lens.rotation.y = Math.PI;
      g.add(lens);

      return g;
    }

    buildWeaponModels() {
      // Slot 0: fallback until GLB loads
      const blasterFallback = new THREE.Group();
      const bodyMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.35, roughness: 0.38 });
      const darkMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.72, roughness: 0.32 });
      const glowMat = new THREE.MeshStandardMaterial({
        color: 0x38e0ff, emissive: 0x0ea5e9, emissiveIntensity: 1.0, roughness: 0.25
      });
      blasterFallback.add(new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.14, 0.56), bodyMat));
      const grip = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.16, 0.1), darkMat);
      grip.position.set(0, -0.12, 0.12);
      blasterFallback.add(grip);
      const strip = new THREE.Mesh(new THREE.BoxGeometry(0.118, 0.024, 0.34), glowMat);
      strip.position.set(0, 0.015, -0.14);
      blasterFallback.add(strip);

      this.weaponModels[0] = blasterFallback;
      this.weaponModels[1] = this._buildSciFiShotgunModel();
      this.weaponModels[2] = this._buildSciFiRailgunModel();

      this.weaponModels.forEach((m, i) => {
        m.visible = i === 0;
        this.weaponGroup.add(m);
      });
    }

    _createDigitTex(digit, colorHex) {
      const c = document.createElement('canvas');
      c.width = 128; c.height = 128;
      const ctx = c.getContext('2d');
      ctx.fillStyle = 'rgba(0, 12, 24, 0.90)';
      ctx.fillRect(0, 0, 128, 128);
      ctx.save();
      ctx.translate(64, 66);
      ctx.scale(0.62, 1.0); // fits Assault Rifle quad u=[0.25..0.75] cleanly without clipping
      ctx.shadowColor = colorHex;
      ctx.shadowBlur = 12;
      ctx.fillStyle = colorHex;
      ctx.font = 'bold 92px "Courier New", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(digit), 0, 0);
      ctx.restore();
      const tex = new THREE.CanvasTexture(c);
      if (THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace;
      else if (THREE.sRGBEncoding) tex.encoding = THREE.sRGBEncoding;
      tex.flipY = true;
      tex.needsUpdate = true;
      return tex;
    }

    _createBrAmmoTex(val, colorHex) {
      const c = document.createElement('canvas');
      c.width = 256; c.height = 256;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#04121f';
      ctx.fillRect(0, 0, 256, 256);
      // Subtle glowing LCD bezel inside BR screen UV band (v=[0.234..0.766])
      ctx.fillStyle = '#072238';
      ctx.fillRect(8, 56, 240, 144);
      ctx.strokeStyle = 'rgba(56, 242, 255, 0.35)';
      ctx.lineWidth = 4;
      ctx.strokeRect(10, 58, 236, 140);
      ctx.shadowColor = colorHex;
      ctx.shadowBlur = 14;
      ctx.fillStyle = colorHex;
      ctx.font = 'bold 116px "Courier New", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(val).padStart(2, '0'), 128, 132);
      const tex = new THREE.CanvasTexture(c);
      if (THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace;
      else if (THREE.sRGBEncoding) tex.encoding = THREE.sRGBEncoding;
      tex.flipY = true;
      tex.needsUpdate = true;
      return tex;
    }

    _setupArAmmoScreen(rifleModel) {
      if (!rifleModel) return;
      let tensMesh = null;
      let onesMesh = null;
      let brScreenMesh = null;
      rifleModel.traverse((c) => {
        if (!c.isMesh) return;
        const nm = (c.name || '').replace(/[^a-zA-Z0-9_]/g, '').toLowerCase();
        const mnm = (c.material && c.material.name ? c.material.name : '').replace(/[^a-zA-Z0-9_]/g, '').toLowerCase();
        if (nm.includes('tens001') || mnm.includes('tens001')) tensMesh = c;
        else if (nm.includes('ones001') || mnm.includes('ones001')) onesMesh = c;
        else if (nm.includes('ammocounter') || mnm.includes('ammocounter')) brScreenMesh = c;
        else if (nm.includes('text_text') || mnm === 'text') c.visible = false; // hide static "00" on Battle Rifle
      });
      this._arAmmoDisplay = null;
      if (brScreenMesh) {
        this._brAmmoTexCache = new Map();
        const screenMat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
        brScreenMesh.material = screenMat;
        this._arAmmoDisplay = { mode: 'br', screenMat, lastKey: '' };
      } else if (tensMesh && onesMesh) {
        this._arDigitTexCache = new Map();
        const tensMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.98, depthWrite: false, side: THREE.DoubleSide });
        const onesMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.98, depthWrite: false, side: THREE.DoubleSide });
        tensMesh.material = tensMat;
        onesMesh.material = onesMat;
        this._arAmmoDisplay = { mode: 'ar', tensMat, onesMat, lastKey: '' };
      }
      if (!this._arAmmoDisplay) return;
      const curAmmo = this.player ? this.player.ammo[0] : WEAPONS[0].magSize;
      this._updateArAmmoDisplay(curAmmo, WEAPONS[0].magSize);
    }

    _prewarmAmmoScreen() {
      if (!this._arAmmoDisplay || this._ammoWarm) return;
      this._ammoWarm = true;
      const max = WEAPONS[0].magSize;
      for (let i = 0; i <= max; i++) {
        this._updateArAmmoDisplay(i, max);
        const map = this._arAmmoDisplay.screenMat && this._arAmmoDisplay.screenMat.map;
        if (map) this.renderer.initTexture(map);
      }
    }

    _updateArAmmoDisplay(curAmmo, maxAmmo) {
      if (!this._arAmmoDisplay) return;
      const val = Math.max(0, Math.min(99, curAmmo | 0));
      const ratio = maxAmmo > 0 ? val / maxAmmo : 1;
      const colorHex = ratio <= 0.16 ? '#ff3b5c' : ratio <= 0.35 ? '#fbbf24' : '#38f2ff';
      const key = `${val}|${colorHex}`;
      if (this._arAmmoDisplay.lastKey === key) return;
      this._arAmmoDisplay.lastKey = key;

      if (this._arAmmoDisplay.mode === 'br') {
        if (!this._brAmmoTexCache.has(key)) this._brAmmoTexCache.set(key, this._createBrAmmoTex(val, colorHex));
        const mat = this._arAmmoDisplay.screenMat;
        if (!mat.map) mat.needsUpdate = true;
        mat.map = this._brAmmoTexCache.get(key);
        return;
      }

      const tens = Math.floor(val / 10);
      const ones = val % 10;
      const getTex = (d) => {
        const tk = `${d}|${colorHex}`;
        if (!this._arDigitTexCache.has(tk)) this._arDigitTexCache.set(tk, this._createDigitTex(d, colorHex));
        return this._arDigitTexCache.get(tk);
      };
      this._arAmmoDisplay.tensMat.map = getTex(tens);
      this._arAmmoDisplay.tensMat.needsUpdate = true;
      this._arAmmoDisplay.onesMat.map = getTex(ones);
      this._arAmmoDisplay.onesMat.needsUpdate = true;
    }

    _setupWeaponEnvironment() {
      if (!THREE.PMREMGenerator || !this.renderer || !this.weaponScene) return;
      try {
        const envScene = new THREE.Scene();
        const ec = document.createElement('canvas');
        ec.width = 4; ec.height = 128;
        const ectx = ec.getContext('2d');
        const eg = ectx.createLinearGradient(0, 0, 0, 128);
        eg.addColorStop(0.0, '#6e7f96');
        eg.addColorStop(0.45, '#948f88');
        eg.addColorStop(0.55, '#665e56');
        eg.addColorStop(1.0, '#302b27');
        ectx.fillStyle = eg;
        ectx.fillRect(0, 0, 4, 128);
        const envTex = new THREE.CanvasTexture(ec);
        if (THREE.sRGBEncoding) envTex.encoding = THREE.sRGBEncoding;
        envScene.add(new THREE.Mesh(
          new THREE.SphereGeometry(20, 12, 8),
          new THREE.MeshBasicMaterial({ map: envTex, side: THREE.BackSide })
        ));
        // Softbox panels for crisp metallic edge highlights on barrels, rails, and scopes
        const addSoftbox = (color, pos, rot, w, h) => {
          const panel = new THREE.Mesh(
            new THREE.PlaneGeometry(w, h),
            new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide })
          );
          panel.position.set(pos[0], pos[1], pos[2]);
          panel.rotation.set(rot[0], rot[1], rot[2]);
          envScene.add(panel);
        };
        addSoftbox(0xffe8c8, [8, 10, 6], [Math.PI * 0.35, -Math.PI * 0.3, 0], 9, 5);
        addSoftbox(0xb8d4f4, [-9, 6, 8], [Math.PI * 0.25, Math.PI * 0.3, 0], 7, 4);
        addSoftbox(0xdce6f2, [0, 12, -8], [Math.PI * 0.45, 0, 0], 10, 3.5);

        const pmrem = new THREE.PMREMGenerator(this.renderer);
        const rt = pmrem.fromScene(envScene, 0.04);
        if (this._weaponEnvRT) this._weaponEnvRT.dispose();
        this._weaponEnvRT = rt;
        this.weaponScene.environment = rt.texture;
        envTex.dispose();
        pmrem.dispose();
      } catch (_) {}
    }

    _stripBattleRifleScope(rifleModel) {
      if (!rifleModel) return;
      const scopeNames = new Set(['otherbase0', 'upperpartstop0', 'basepartstop0']);
      rifleModel.traverse((c) => {
        if (!c.isMesh && !c.isGroup && !c.isObject3D) return;
        const nm = String(c.name || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
        if (scopeNames.has(nm) || (c.isMesh && (nm.startsWith('otherbase') || nm.startsWith('upperpartstop') || nm.startsWith('basepartstop')))) {
          c.visible = false;
        }
      });
    }

    _enhanceWeaponMaterials(obj, { isViewmodel = false } = {}) {
      if (!obj) return;
      const maxAniso = (this.renderer && this.renderer.capabilities && typeof this.renderer.capabilities.getMaxAnisotropy === 'function')
        ? Math.min(8, this.renderer.capabilities.getMaxAnisotropy())
        : 4;
      obj.traverse((child) => {
        if (!child.isMesh || !child.material || !child.material.isMeshStandardMaterial) return;
        const mat = child.material;
        const mnm = String(mat.name || '').toLowerCase();
        if (mnm.includes('ammocounter') || mnm === 'text') return;
        if (mat.userData && mat.userData._weaponEnhanced) return;
        if (!mat.userData) mat.userData = {};
        mat.userData._weaponEnhanced = true;

        // Keep the model's own gunmetal textures; only lift the exposure evenly so detail stays readable
        if (mat.color) mat.color.setScalar(1.6);
        mat.metalness = 0.88;
        mat.side = THREE.FrontSide; // the hidden inner faces cost as much as the visible ones
        mat.envMapIntensity = isViewmodel ? 1.5 : 1.2;
        const texKeys = ['map', 'normalMap', 'metalnessMap', 'roughnessMap', 'emissiveMap'];
        for (const k of texKeys) {
          const tex = mat[k];
          if (tex && tex.isTexture && tex.anisotropy < maxAniso) {
            tex.anisotropy = maxAniso;
            tex.needsUpdate = true;
          }
        }
        mat.needsUpdate = true;
      });
    }

    attachBlasterGLB() {
      if (this.disposed) return;
      const configs = [
        // 1P viewmodel faces -Z (keep uniform 1:1 proportions so textures & geometry are never stretched):
        // - Halo Battle Rifle: muzzle along -X -> rotY = -PI/2 maps -X to -Z
        // - Halo 3 Shotgun: muzzle along +Z -> rotY = PI maps +Z to -Z
        // - Halo Sniper Rifle: muzzle along +Z -> rotY = PI maps +Z to -Z
        { idx: 0, tpl: this.assets.blaster, maxDim: 1.04, rotY: -Math.PI / 2 },
        { idx: 1, tpl: this.assets.shotgun, maxDim: 0.96, rotY: Math.PI },
        { idx: 2, tpl: this.assets.railgun, maxDim: 1.14, rotY: Math.PI }
      ];
      const activeIdx = this.player ? this.player.weaponIdx : 0;
      configs.forEach(({ idx, tpl, maxDim, rotY }) => {
        if (!tpl || this._weaponModelApplied[idx]) return;
        if (this.weaponModels[idx]) {
          this.weaponGroup.remove(this.weaponModels[idx]);
          disposeObject3D(this.weaponModels[idx]);
        }
        const model = this.normalizeClone(tpl, {
          maxDim,
          rotY,
          alignBottom: false,
          castShadow: false,
          receiveShadow: false,
          maxEmissive: 1.4
        });
        this._enhanceWeaponMaterials(model, { isViewmodel: true });
        if (idx === 0) {
          this._stripBattleRifleScope(model);
          this._setupArAmmoScreen(model);
        }
        this.weaponModels[idx] = model;
        this._weaponModelApplied[idx] = true;
        this.weaponGroup.add(this.weaponModels[idx]);
        (this._muzzlePos = this._muzzlePos || [])[idx] = this._findMuzzle(model);
      });
      this.weaponModels.forEach((m, i) => {
        if (m) m.visible = i === activeIdx;
      });
    }

    _setLoadingOverlay(visible, pct = 0, subtitle = '') {
      if (this.loadingOverlay) {
        this.loadingOverlay.classList.toggle('hidden', !visible);
      }
      if (visible) {
        const clamped = Math.max(0, Math.min(100, Math.round(pct)));
        if (this.loadingBar) this.loadingBar.style.width = `${clamped}%`;
        if (this.loadingPct) this.loadingPct.textContent = `${clamped}%`;
        if (this.loadingSub && subtitle) this.loadingSub.textContent = subtitle;
      }
    }

    _preloadImageUrl(url) {
      return new Promise((resolve) => {
        const img = new Image();
        img.decoding = 'async';
        const done = () => resolve();
        img.addEventListener('load', () => {
          if (typeof img.decode === 'function') img.decode().then(done, done);
          else done();
        }, { once: true });
        img.addEventListener('error', done, { once: true });
        img.src = url;
      });
    }

    ensureReadyForMap(mapId, opts = {}) {
      const showOverlay = opts.showOverlay !== false;
      const targetMap = isValidMapId(mapId)
        ? mapId
        : (this.currentMap || 'meadow');
      const token = ++this._loadReadyToken;
      this._loadingMapId = targetMap;

      const mapMeta = {
        meadow: { key: 'creekMap', url: AVAILABLE_GLBS.creekMap, opts: { maxDim: 145 }, label: 'Creek Falls' },
        guardian: { key: 'guardianMap', url: AVAILABLE_GLBS.guardianMap, opts: { fixedScale: 0.9 }, label: 'Halo Guardian' },
        guardian_full: { key: 'guardianFullMap', url: AVAILABLE_GLBS.guardianFullMap, opts: { fixedScale: 0.9 }, label: 'Guardian Full (New)' },
        guardian_h3: { key: 'guardianH3Map', url: AVAILABLE_GLBS.guardianH3Map, opts: { fixedScale: 0.9 }, label: 'Guardian H3 Preview' },
        haven: { key: 'havenMap', url: AVAILABLE_GLBS.havenMap, opts: { fixedScale: 0.9 }, label: 'Halo Haven' },
        arena: { key: 'arenaMap', url: AVAILABLE_GLBS.arenaMap, opts: { fixedScale: 0.9 }, label: 'Arena HD' },
        blockout: { key: 'blockoutMap', url: AVAILABLE_GLBS.blockoutMap, opts: { maxDim: 180 }, label: 'Level Blockout' }
      }[targetMap] || getCustomMapMeta(targetMap);

      const tasks = [];

      // Load retargeted Mixamo Pro Rifle Pack animation bundle (11 clips, 164KB JSON)
      if (!this.assets.proRifleAnims) {
        tasks.push({
          label: 'تجهيز حركات المقاتل',
          promise: fetch('/assets/animations/pro_rifle_clips.json?v=2')
            .then((r) => (r.ok ? r.json() : null))
            .then((data) => {
              if (data && data.clips && !this.disposed) {
                this.assets.proRifleAnims = data;
                this._upgradePlayerAvatars();
              }
            })
            .catch((err) => console.warn('[FPS] Pro Rifle Pack load failed:', err))
        });
      }

      // Priority 1: Player rigs, enemies, pickups, weapons
      const p1Specs = [
        ['masterChiefAnim', AVAILABLE_GLBS.masterChiefAnim, 'gltf', () => this._upgradePlayerAvatars()],
        ['spartanRig', AVAILABLE_GLBS.spartanRig, 'model', () => this._upgradePlayerAvatars()],
        ['drone', AVAILABLE_GLBS.drone, 'model', null],
        ['spider', AVAILABLE_GLBS.spider, 'model', null],
        ['ammoPod', AVAILABLE_GLBS.ammoPod, 'model', () => this._upgradeAmmoPickups()],
        ['healthPod', AVAILABLE_GLBS.healthPod, 'model', () => this._upgradeAmmoPickups()],
        ['shieldPod', AVAILABLE_GLBS.shieldPod, 'model', () => this._upgradeAmmoPickups()],
        ['boostPod', AVAILABLE_GLBS.boostPod, 'model', () => this._upgradeAmmoPickups()],
        ['blaster', AVAILABLE_GLBS.blaster, 'model', () => this.attachBlasterGLB()],
        ['blasterLod', AVAILABLE_GLBS.blasterLod, 'model', () => { this._upgradeWeaponPickups(); this._upgradePlayerAvatars(); }],
        ['shotgun', AVAILABLE_GLBS.shotgun, 'model', () => this.attachBlasterGLB()],
        ['shotgunLod', AVAILABLE_GLBS.shotgunLod, 'model', () => { this._upgradeWeaponPickups(); this._upgradePlayerAvatars(); }],
        ['railgun', AVAILABLE_GLBS.railgun, 'model', () => this.attachBlasterGLB()],
        ['railgunLod', AVAILABLE_GLBS.railgunLod, 'model', () => { this._upgradeWeaponPickups(); this._upgradePlayerAvatars(); }]
      ];

      for (const [key, url, kind, onLoaded] of p1Specs) {
        if (this.assets[key]) continue;
        const loader = kind === 'gltf' ? this.loadGltf(url) : this.loadModel(url);
        tasks.push({
          label: 'تجهيز الشخصيات والأسلحة والمركبات',
          promise: loader.then((res) => {
            if (res && !this.disposed) {
              this.assets[key] = res;
              if (onLoaded) onLoaded();
            }
          })
        });
      }

      // Active map GLB (or city environment props & textures)
      if (mapMeta) {
        if (!this.assets[mapMeta.key]) {
          tasks.push({
            label: `تحميل خريطة ${mapMeta.label}`,
            promise: this.loadModel(mapMeta.url).then((m) => {
              if (m && !this.disposed) {
                this.assets[mapMeta.key] = m;
              }
            })
          });
        }
      } else {
        const cityProps = [
          ['pineHd', AVAILABLE_GLBS.pineHd],
          ['bunkerHd', AVAILABLE_GLBS.bunkerHd],
          ['barracksHd', AVAILABLE_GLBS.barracksHd],
          ['armyBase', AVAILABLE_GLBS.armyBase],
          ['ruinsBuilding', AVAILABLE_GLBS.ruinsBuilding],
          ['medPack', AVAILABLE_GLBS.medPack],
          ['watchtowerHd', AVAILABLE_GLBS.watchtowerHd],
          ['catwalkHd', AVAILABLE_GLBS.catwalkHd],
          ['turret', AVAILABLE_GLBS.turret]
        ];
        for (const [k, url] of cityProps) {
          if (this.assets[k]) continue;
          tasks.push({
            label: 'تحميل مباني المدينة',
            promise: this.loadModel(url).then((m) => {
              if (m && !this.disposed) this.assets[k] = m;
            })
          });
        }
        [
          '/textures/city/wall_albedo.webp',
          '/textures/city/wall_normal.webp',
          '/textures/city/cover_albedo.webp',
          '/textures/city/cover_normal.webp',
          '/textures/city/ground_albedo.webp',
          '/textures/city/ground_normal.webp',
          '/textures/city/ground_roughness.webp',
          '/textures/city/path_albedo.webp',
          '/textures/city/path_normal.webp',
          '/textures/rocky_night/diff.jpg',
          '/textures/rocky_night/normal.webp',
          '/textures/rocky_night/arm.jpg',
          '/textures/rocky_night/disp.png'
        ].forEach((u) => tasks.push({ label: 'تحميل خامات المدينة', promise: this._preloadImageUrl(u) }));
      }

      // HUD icons & Cairo font
      if (!this._hudAssetsPreloaded) {
        this._hudAssetsPreloaded = true;
        [
          '/assets/ui/fps-hud/hud_fire.png',
          '/assets/ui/fps-hud/hud_jump.png',
          '/assets/ui/fps-hud/hud_reload.png',
          '/assets/ui/fps-hud/hud_scope.png',
          '/assets/ui/fps-hud/hud_sprint.png'
        ].forEach((u) => tasks.push({ label: 'تجهيز واجهة التحكم', promise: this._preloadImageUrl(u) }));
        if (document.fonts && typeof document.fonts.ready?.then === 'function') {
          tasks.push({ label: 'تحميل الخطوط', promise: document.fonts.ready });
        }
      }

      const mountIfReady = () => {
        if (this.disposed || token !== this._loadReadyToken) return;
        if (mapMeta && this.assets[mapMeta.key] && this.currentMap === targetMap) {
          this._mountGlbWorldMap(targetMap, this.assets[mapMeta.key], mapMeta.opts);
        } else if (!mapMeta && this.currentMap === 'city') {
          this._attachDeferredEnvAssets();
        }
      };

      if (tasks.length === 0) {
        mountIfReady();
        if (showOverlay) this._setLoadingOverlay(false);
        return Promise.resolve();
      }

      const total = tasks.length;
      let done = 0;
      const startLabel = mapMeta ? `جاري تحميل خريطة ${mapMeta.label}...` : 'جاري تحميل خريطة المدينة...';
      if (showOverlay) this._setLoadingOverlay(true, 0, startLabel);

      const tracked = tasks.map((t) =>
        Promise.resolve(t.promise)
          .catch((err) => console.error('Asset preload error:', err))
          .finally(() => {
            done += 1;
            const pct = Math.min(100, Math.round((done / total) * 100));
            if (showOverlay && !this.disposed && token === this._loadReadyToken) {
              this._setLoadingOverlay(true, pct, `${t.label} (${done}/${total})`);
            } else if (!this.disposed && this.assetStatusEl) {
              this.assetStatusEl.textContent = `جاري التحميل... ${pct}%`;
            }
          })
      );

      return Promise.all(tracked).then(async () => {
        if (this.disposed || token !== this._loadReadyToken) return;
        clearTimeout(this._preloadTimer);
        mountIfReady();
        if (this.assetStatusEl) {
          this.assetStatusEl.textContent = this._allMapsWarmed ? '✓ جميع الأصول جاهزة' : 'جاري تحميل الخرائط...';
        }
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        if (showOverlay && !this.disposed && token === this._loadReadyToken) {
          this._setLoadingOverlay(false);
        }
      });
    }

    preloadAllAssets() {
      // Load core assets + active map quietly in the background while player is in the main menu
      const readyPromise = this.ensureReadyForMap(this.currentMap, { showOverlay: false });
      this._assetsPromise = readyPromise;

      // On desktop, warm the other playable maps quietly in background.
      // On phones, keep startup snappy & memory light by loading other maps on demand.
      const isMobile = Boolean(this.isTouchDevice || /Android|iPhone|iPad|iPod|AegisFpsApk/i.test(navigator.userAgent));
      if (isMobile) {
        readyPromise.then(() => {
          if (!this.disposed) this._allMapsWarmed = true;
        });
        return readyPromise;
      }

      readyPromise.then(async () => {
        if (this.disposed) return;
        const arenaMaps = [
          ['creekMap', AVAILABLE_GLBS.creekMap, 'Creek Falls'],
          ['guardianFullMap', AVAILABLE_GLBS.guardianFullMap, 'Guardian'],
          ['havenMap', AVAILABLE_GLBS.havenMap, 'Haven'],
          ['arenaMap', AVAILABLE_GLBS.arenaMap, 'Arena HD'],
          ['blockoutMap', AVAILABLE_GLBS.blockoutMap, 'Level Blockout']
        ];
        const remaining = arenaMaps.filter(([k]) => !this.assets[k]);
        let done = 0;
        for (const [k, url, label] of remaining) {
          if (this.disposed) return;
          if (!this.assets[k]) {
            if (this.assetStatusEl) {
              this.assetStatusEl.textContent = `جاري تحميل خريطة ${label}... (${done}/${remaining.length})`;
            }
            const loaded = await this.loadModel(url).catch(() => null);
            if (loaded && !this.disposed) {
              this.assets[k] = loaded;
            }
            done += 1;
            await new Promise((r) => setTimeout(r, 80));
          }
        }
        if (!this.disposed) {
          this._allMapsWarmed = true;
          if (this.assetStatusEl) {
            this.assetStatusEl.textContent = '✓ جميع الأصول جاهزة';
          }
        }
      });
      return readyPromise;
    }

    // --- Map Clearing & Helpers ---
    clearMap() {
      if (this.sunLight) { this.sunLight.shadow.dispose(); this.sunLight = null; }
      while (this.mapGroup.children.length > 0) {
        const child = this.mapGroup.children[0];
        this.mapGroup.remove(child);
        disposeObject3D(child);
      }
      this.colliders = [];
      this.walkablePlatforms = [];
      this.ramps = [];
      this.hills = [];
      this.obstacleMeshes = [];
      this._blockoutMeshes = null;
      this.mapSpatialIndex = null;
      this.arenaSpawnPoints = [];
      this.overheadShips = [];
      this.centerTurret = null;
      this.pickupPads = [];
      this.weaponPickups = [];
      this.nearbyWeaponPickup = null;
    }

    addSolidBox(cx, cz, sx, sy, sz, mat, baseY = 0, invisible = false) {
      let mesh;
      if (!invisible && mat) {
        mesh = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), mat);
        mesh.position.set(cx, baseY + sy / 2, cz);
        mesh.castShadow = this.gfxQuality === 'high';
        mesh.receiveShadow = true;
        this.mapGroup.add(mesh);
        this.obstacleMeshes.push(mesh);
      } else {
        mesh = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), new THREE.MeshBasicMaterial({ visible: false }));
        mesh.position.set(cx, baseY + sy / 2, cz);
        this.mapGroup.add(mesh);
        this.obstacleMeshes.push(mesh);
      }
      this.colliders.push({
        minX: cx - sx / 2,
        maxX: cx + sx / 2,
        minZ: cz - sz / 2,
        maxZ: cz + sz / 2,
        minY: baseY,
        maxY: baseY + sy
      });
      return mesh;
    }

    addWalkableDeck(cx, cz, sx, sz, topY, thickness, mat) {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(sx, thickness, sz), mat);
      mesh.position.set(cx, topY - thickness / 2, cz);
      mesh.castShadow = this.gfxQuality === 'high';
      mesh.receiveShadow = true;
      this.mapGroup.add(mesh);
      this.obstacleMeshes.push(mesh);
      this.walkablePlatforms.push({
        minX: cx - sx / 2,
        maxX: cx + sx / 2,
        minZ: cz - sz / 2,
        maxZ: cz + sz / 2,
        bottomY: topY - thickness,
        topY
      });
      // Also register the deck slab itself as a horizontal/vertical collider so you can't clip through its sides
      this.colliders.push({
        minX: cx - sx / 2,
        maxX: cx + sx / 2,
        minZ: cz - sz / 2,
        maxZ: cz + sz / 2,
        minY: topY - thickness,
        maxY: topY
      });
      return mesh;
    }

    addRamp(cx, cz, width, length, lowY, highY, axis, dir, mat) {
      const rise = highY - lowY;
      const hyp = Math.hypot(length, rise);
      const angle = Math.atan2(rise, length);
      const sx = axis === 'x' ? hyp : width;
      const sz = axis === 'z' ? hyp : width;
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(sx, 0.3, sz), mat);
      mesh.position.set(cx, (lowY + highY) / 2 - 0.15, cz);
      if (axis === 'z') mesh.rotation.x = dir > 0 ? -angle : angle;
      else mesh.rotation.z = dir > 0 ? angle : -angle;
      mesh.castShadow = this.gfxQuality === 'high';
      mesh.receiveShadow = true;
      this.mapGroup.add(mesh);
      this.obstacleMeshes.push(mesh);

      this.ramps.push({
        minX: cx - (axis === 'x' ? length / 2 : width / 2),
        maxX: cx + (axis === 'x' ? length / 2 : width / 2),
        minZ: cz - (axis === 'z' ? length / 2 : width / 2),
        maxZ: cz + (axis === 'z' ? length / 2 : width / 2),
        axis,
        dir,
        lowY,
        highY
      });
    }

    addCatwalkBridge(x1, z1, x2, z2, topY, width, deckMat, railMat) {
      const dx = x2 - x1;
      const dz = z2 - z1;
      const len = Math.hypot(dx, dz);
      const cx = (x1 + x2) / 2;
      const cz = (z1 + z2) / 2;
      const horiz = Math.abs(dx) >= Math.abs(dz);
      const sx = horiz ? len : width;
      const sz = horiz ? width : len;

      this.addWalkableDeck(cx, cz, sx, sz, topY, 0.36, deckMat);

      // Railings along sides
      const rH = 0.95;
      const rT = 0.14;
      if (horiz) {
        this.addSolidBox(cx, cz - width / 2 + rT / 2, len, rH, rT, railMat, topY);
        this.addSolidBox(cx, cz + width / 2 - rT / 2, len, rH, rT, railMat, topY);
      } else {
        this.addSolidBox(cx - width / 2 + rT / 2, cz, rT, rH, len, railMat, topY);
        this.addSolidBox(cx + width / 2 - rT / 2, cz, rT, rH, len, railMat, topY);
      }

      // Support pillars underneath
      const count = Math.max(2, Math.floor(len / 10));
      for (let i = 1; i < count; i++) {
        const t = i / count;
        const px = x1 + dx * t;
        const pz = z1 + dz * t;
        if (horiz) {
          this.addSolidBox(px, pz - width / 2 + 0.3, 0.55, topY - 0.3, 0.55, railMat, 0);
          this.addSolidBox(px, pz + width / 2 - 0.3, 0.55, topY - 0.3, 0.55, railMat, 0);
        } else {
          this.addSolidBox(px - width / 2 + 0.3, pz, 0.55, topY - 0.3, 0.55, railMat, 0);
          this.addSolidBox(px + width / 2 - 0.3, pz, 0.55, topY - 0.3, 0.55, railMat, 0);
        }
      }
    }

    addHangarBuilding(cx, cz, w, d, roofY, rampSide, wallMat, deckMat, metalMat, accentColor) {
      const t = 0.65;
      // Corner reinforced columns (open ground-floor bay for indoor combat)
      [[-w / 2 + 0.8, -d / 2 + 0.8], [w / 2 - 0.8, -d / 2 + 0.8], [-w / 2 + 0.8, d / 2 - 0.8], [w / 2 - 0.8, d / 2 - 0.8]].forEach(([ox, oz]) => {
        this.addSolidBox(cx + ox, cz + oz, 1.6, roofY - 0.35, 1.6, wallMat, 0);
      });

      // Back solid wall (outer perimeter side)
      if (cx < 0) this.addSolidBox(cx - w / 2 + t / 2, cz, t, roofY - 0.35, d - 1.6, wallMat, 0);
      else this.addSolidBox(cx + w / 2 - t / 2, cz, t, roofY - 0.35, d - 1.6, wallMat, 0);

      // Interior cover crate/barrier
      this.addSolidBox(cx, cz - 3, 2.8, 1.35, 0.9, metalMat, 0);
      this.addSolidBox(cx, cz + 3, 2.8, 1.35, 0.9, metalMat, 0);

      // 2nd-floor walkable roof deck
      this.addWalkableDeck(cx, cz, w, d, roofY, 0.45, deckMat);

      // Sloped architectural roof overhang on back edge
      const overhang = new THREE.Mesh(
        new THREE.BoxGeometry(w * 0.42, 0.38, d * 0.92),
        metalMat
      );
      overhang.position.set(cx + (cx < 0 ? -w * 0.25 : w * 0.25), roofY + 2.8, cz);
      overhang.rotation.z = cx < 0 ? 0.16 : -0.16;
      overhang.castShadow = this.gfxQuality === 'high';
      this.mapGroup.add(overhang);

      // Rooftop parapet cover walls
      const pH = 1.05;
      if (rampSide !== 'n') this.addSolidBox(cx, cz - d / 2 + t / 2, w, pH, t, wallMat, roofY);
      if (rampSide !== 's') this.addSolidBox(cx, cz + d / 2 - t / 2, w, pH, t, wallMat, roofY);
      if (rampSide !== 'w') this.addSolidBox(cx - w / 2 + t / 2, cz, t, pH, d, wallMat, roofY);
      if (rampSide !== 'e') this.addSolidBox(cx + w / 2 - t / 2, cz, t, pH, d, wallMat, roofY);

      // Subtle trim strip
      const trim = new THREE.Mesh(
        new THREE.BoxGeometry(w + 0.16, 0.12, d + 0.16),
        new THREE.MeshBasicMaterial({ color: accentColor, transparent: true, opacity: 0.65 })
      );
      trim.position.set(cx, roofY + 0.04, cz);
      this.mapGroup.add(trim);

      // Walkable ramp leading up
      const rampLen = 10.5;
      const rampW = 3.4;
      if (rampSide === 's') this.addRamp(cx, cz + d / 2 + rampLen / 2 - 0.2, rampW, rampLen, 0, roofY, 'z', -1, deckMat);
      else if (rampSide === 'n') this.addRamp(cx, cz - d / 2 - rampLen / 2 + 0.2, rampW, rampLen, 0, roofY, 'z', 1, deckMat);
    }

    addWatchtower(x, z, h, woodMat, metalMat) {
      const g = new THREE.Group();
      const legGeo = new THREE.BoxGeometry(0.42, h, 0.42);
      [[-1.6, -1.6], [1.6, -1.6], [-1.6, 1.6], [1.6, 1.6]].forEach(([ox, oz]) => {
        const leg = new THREE.Mesh(legGeo, woodMat);
        leg.position.set(ox, h / 2, oz);
        g.add(leg);
      });
      const deck = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.35, 4.4), woodMat);
      deck.position.y = h;
      g.add(deck);
      const rail = new THREE.Mesh(new THREE.BoxGeometry(4.5, 0.9, 4.5), woodMat);
      rail.position.y = h + 0.55;
      g.add(rail);
      const roof = new THREE.Mesh(new THREE.ConeGeometry(3.6, 2.0, 4), metalMat);
      roof.position.y = h + 3.1;
      roof.rotation.y = Math.PI / 4;
      g.add(roof);
      g.position.set(x, 0, z);
      this.mapGroup.add(g);
    }

    addBeaconPillar(x, z, colHex) {
      const g = new THREE.Group();
      const base = new THREE.Mesh(
        new THREE.CylinderGeometry(0.45, 0.62, 0.8, 8),
        new THREE.MeshStandardMaterial({ color: 0x3b444f, metalness: 0.6, roughness: 0.4 })
      );
      base.position.y = 0.4;
      g.add(base);
      const shaft = new THREE.Mesh(
        new THREE.CylinderGeometry(0.18, 0.24, 3.6, 8),
        new THREE.MeshStandardMaterial({ color: 0x8b95a1, metalness: 0.5, roughness: 0.38 })
      );
      shaft.position.y = 2.6;
      g.add(shaft);
      const beacon = new THREE.Mesh(
        new THREE.CylinderGeometry(0.24, 0.24, 0.48, 8),
        new THREE.MeshBasicMaterial({ color: colHex })
      );
      beacon.position.y = 4.4;
      g.add(beacon);
      g.position.set(x, 0, z);
      this.mapGroup.add(g);
    }

    _createPickupVisual(kind) {
      const colors = { shield: 0x38e0ff, health: 0x38f29c, ammo: 0xffb84d, boost: 0xc084fc };
      const col = colors[kind] || 0x38e0ff;
      const mesh = new THREE.Group();
      const glowMat = new THREE.MeshStandardMaterial({ color: col, emissive: col, emissiveIntensity: 0.95, metalness: 0.3, roughness: 0.25 });
      const darkMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.7, roughness: 0.35 });
      const halo = new THREE.Mesh(
        new THREE.TorusGeometry(0.54, 0.032, 8, 24),
        new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.85 })
      );
      halo.rotation.x = Math.PI / 3;
      mesh.add(halo);

      if (kind === 'ammo' && this.assets.ammoPod) {
        const pod = this.normalizeClone(this.assets.ammoPod, { maxDim: 1.05, alignBottom: false, castShadow: false, receiveShadow: false, maxEmissive: 1.8 });
        mesh.add(pod);
        mesh.userData.hdPickup = true;
      } else if (kind === 'health' && this.assets.healthPod) {
        const pod = this.normalizeClone(this.assets.healthPod, { maxDim: 1.02, alignBottom: false, castShadow: false, receiveShadow: false, maxEmissive: 1.8 });
        mesh.add(pod);
        mesh.userData.hdPickup = true;
      } else if (kind === 'shield' && this.assets.shieldPod) {
        const pod = this.normalizeClone(this.assets.shieldPod, { maxDim: 1.08, alignBottom: false, castShadow: false, receiveShadow: false, maxEmissive: 1.8 });
        mesh.add(pod);
        mesh.userData.hdPickup = true;
      } else if (kind === 'boost' && this.assets.boostPod) {
        const pod = this.normalizeClone(this.assets.boostPod, { maxDim: 1.05, alignBottom: false, castShadow: false, receiveShadow: false, maxEmissive: 2.0 });
        mesh.add(pod);
        mesh.userData.hdPickup = true;
      } else if (kind === 'health') {
        const vBar = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.68, 0.18), glowMat);
        const hBar = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.22, 0.18), glowMat);
        mesh.add(vBar, hBar);
      } else if (kind === 'shield') {
        const hex = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.32, 0.14, 6), glowMat);
        hex.rotation.x = Math.PI / 2;
        const inner = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.03, 8, 6), darkMat);
        mesh.add(hex, inner);
      } else if (kind === 'ammo') {
        const crate = new THREE.Mesh(new THREE.BoxGeometry(0.64, 0.42, 0.44), darkMat);
        const band = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.12, 0.48), glowMat);
        const cell1 = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.48, 8), glowMat);
        cell1.position.set(-0.16, 0.08, 0);
        const cell2 = cell1.clone();
        cell2.position.set(0.16, 0.08, 0);
        mesh.add(crate, band, cell1, cell2);
      } else {
        const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.36, 0), glowMat);
        core.scale.set(0.75, 1.35, 0.75);
        const halo2 = halo.clone();
        halo2.rotation.x = -Math.PI / 3;
        mesh.add(core, halo2);
      }
      return mesh;
    }

    _upgradeAmmoPickups() {
      if (this.disposed) return;
      for (const pad of this.pickupPads) {
        if (pad.mesh?.userData?.hdPickup) continue;
        const ready =
          (pad.kind === 'ammo' && this.assets.ammoPod) ||
          (pad.kind === 'health' && this.assets.healthPod) ||
          (pad.kind === 'shield' && this.assets.shieldPod) ||
          (pad.kind === 'boost' && this.assets.boostPod);
        if (!ready) continue;
        const wasVisible = pad.mesh.visible;
        const pos = pad.mesh.position.clone();
        this.mapGroup.remove(pad.mesh);
        disposeObject3D(pad.mesh);
        pad.mesh = this._createPickupVisual(pad.kind);
        pad.mesh.position.copy(pos);
        pad.mesh.visible = wasVisible;
        this.mapGroup.add(pad.mesh);
      }
    }

    addEnergyPad(x, y, z, kind) {
      const colors = { shield: 0x38e0ff, health: 0x38f29c, ammo: 0xffb84d, boost: 0xc084fc };
      const col = colors[kind] || 0x38e0ff;

      const padGroup = new THREE.Group();
      const base = new THREE.Mesh(
        new THREE.CylinderGeometry(1.05, 1.28, 0.16, 8),
        new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.72, roughness: 0.34 })
      );
      base.position.y = 0.08;
      padGroup.add(base);

      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.68, 0.94, 24),
        new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide, transparent: true, opacity: 0.9 })
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.175;
      padGroup.add(ring);

      const beam = new THREE.Mesh(
        new THREE.CylinderGeometry(0.42, 0.72, 1.85, 12, 1, true),
        new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.14, side: THREE.DoubleSide, depthWrite: false })
      );
      beam.position.y = 1.05;
      padGroup.add(beam);

      padGroup.position.set(x, y, z);
      this.mapGroup.add(padGroup);

      const mesh = this._createPickupVisual(kind);
      mesh.position.set(x, y + 1.15, z);
      this.mapGroup.add(mesh);

      this.pickupPads.push({ x, y, z, kind, timer: 0, active: true, mesh, padMesh: ring, beam });
    }

    _upgradeWeaponPickups() {
      if (this.disposed || !this.weaponPickups) return;
      for (const wp of this.weaponPickups) {
        const hasAsset = (wp.weaponIdx === 0 && this.assets.blasterLod) ||
          (wp.weaponIdx === 1 && this.assets.shotgunLod) ||
          (wp.weaponIdx === 2 && this.assets.railgunLod);
        if (!hasAsset || wp._hdApplied) continue;
        this.mapGroup.remove(wp.mesh);
        disposeObject3D(wp.mesh);
        wp.mesh = this._createWeaponPickupVisual(wp.weaponIdx);
        wp.mesh.position.set(wp.x, wp.y + 1.12, wp.z);
        wp._hdApplied = true;
        this.mapGroup.add(wp.mesh);
      }
    }

    _createWeaponPickupVisual(weaponIdx) {
      let mesh;
      if (weaponIdx === 1 && this.assets.shotgunLod) {
        mesh = this.normalizeClone(this.assets.shotgunLod, { maxDim: 1.45, rotY: Math.PI / 2, alignBottom: false, castShadow: false, receiveShadow: false, maxEmissive: 1.6 });
        this._enhanceWeaponMaterials(mesh, { isViewmodel: false });
      } else if (weaponIdx === 2 && this.assets.railgunLod) {
        mesh = this.normalizeClone(this.assets.railgunLod, { maxDim: 1.9, rotY: 0, alignBottom: false, castShadow: false, receiveShadow: false, maxEmissive: 1.8 });
        this._enhanceWeaponMaterials(mesh, { isViewmodel: false });
      } else if (weaponIdx === 0 && this.assets.blasterLod) {
        mesh = this.normalizeClone(this.assets.blasterLod, { maxDim: 1.4, rotY: 0, alignBottom: false, castShadow: false, receiveShadow: false, maxEmissive: 1.8 });
        this._enhanceWeaponMaterials(mesh, { isViewmodel: false });
      } else if (weaponIdx === 1) {
        mesh = this._buildSciFiShotgunModel();
        mesh.scale.setScalar(1.55);
      } else if (weaponIdx === 2) {
        mesh = this._buildSciFiRailgunModel();
        mesh.scale.setScalar(1.55);
      } else {
        mesh = new THREE.Mesh(
          new THREE.BoxGeometry(0.18, 0.2, 0.8),
          new THREE.MeshStandardMaterial({ color: 0x38e0ff, emissive: 0x0ea5e9, emissiveIntensity: 0.9 })
        );
      }
      return mesh;
    }

    addWeaponPickup(x, y, z, weaponIdx) {
      const w = WEAPONS[weaponIdx];
      const padGroup = new THREE.Group();
      const base = new THREE.Mesh(
        new THREE.CylinderGeometry(1.0, 1.18, 0.16, 8),
        new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.72, roughness: 0.34 })
      );
      base.position.y = 0.08;
      padGroup.add(base);

      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.68, 0.9, 24),
        new THREE.MeshBasicMaterial({ color: w.color, side: THREE.DoubleSide, transparent: true, opacity: 0.92 })
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.175;
      padGroup.add(ring);
      padGroup.position.set(x, y, z);
      this.mapGroup.add(padGroup);

      const mesh = this._createWeaponPickupVisual(weaponIdx);
      mesh.position.set(x, y + 1.05, z);
      this.mapGroup.add(mesh);

      this.weaponPickups.push({ x, y, z, weaponIdx, mesh, ring });
    }

    equipNearbyWeapon() {
      if (!this.player || !this.nearbyWeaponPickup) return;
      const pk = this.nearbyWeaponPickup;
      if (pk.weaponIdx === this.player.weaponIdx) return;

      const prevIdx = this.player.weaponIdx;
      const nextIdx = pk.weaponIdx;

      // Swap pedestal weapon to the player's previous weapon
      this.mapGroup.remove(pk.mesh);
      disposeObject3D(pk.mesh);
      pk.weaponIdx = prevIdx;
      pk.ring.material.color.setHex(WEAPONS[prevIdx].color);
      pk.mesh = this._createWeaponPickupVisual(prevIdx);
      pk.mesh.position.set(pk.x, pk.y + 1.05, pk.z);
      this.mapGroup.add(pk.mesh);

      // Give player fresh magazine on newly equipped weapon
      this.player.ammo[nextIdx] = WEAPONS[nextIdx].magSize;
      this.selectWeapon(nextIdx, false);
      this.nearbyWeaponPickup = null;
      this.showKillBanner(`EQUIPPED ${WEAPONS[nextIdx].short}`);
      this.updateHUD();
    }

    addMountainRidges(baseColor, ridgeColor) {
      // Dramatic snow-capped Alpine Valley mountain walls (V-shaped pass opening ahead into warm mist!)
      const buildAlpineRing = (innerR, outerR, maxH, segs, seed, snowLine, valleyOpen) => {
        const geo = new THREE.PlaneGeometry(1, 1, segs, 10);
        const pos = geo.attributes.position;
        const colors = new Float32Array(pos.count * 3);
        const isCity = this.currentMap === 'city';
        const cForest = new THREE.Color(isCity ? 0x162130 : 0x243b20);
        const cRock   = new THREE.Color(isCity ? 0x2c3b4f : 0x3d4d59);
        const cSnow   = new THREE.Color(isCity ? 0x5a6d82 : 0xb8cad8);
        const tmp = new THREE.Color();

        for (let i = 0; i < pos.count; i++) {
          const u = pos.getX(i) + 0.5;
          const v = pos.getY(i) + 0.5;
          const angle = u * Math.PI * 2;
          const r = THREE.MathUtils.lerp(innerR, outerR, v);

          // V-shaped valley pass at -Z (angle ~ -PI/2 => sin(angle) ~ -1): lower pass ahead, towering peaks left/right!
          const sinA = Math.sin(angle);
          const cosA = Math.cos(angle);
          const flankBoost = valleyOpen ? (0.55 + 0.85 * Math.abs(cosA) + (sinA > 0 ? 0.25 : 0)) : 1.0;

          // Sharp ridged alpine noise (1 - |sin|) for jagged rocky crags instead of round hills
          const ridge1 = 1.0 - Math.abs(Math.sin(angle * 6 + seed));
          const ridge2 = 1.0 - Math.abs(Math.sin(angle * 13 - seed * 1.4 + v * 2.5));
          const ridge3 = 1.0 - Math.abs(Math.cos(angle * 27 + seed * 2.1 - v * 4.2));
          const profile = Math.sin(v * Math.PI);
          const hNorm = Math.pow(profile, 1.15) * (0.35 + ridge1 * 0.42 + ridge2 * 0.28 + ridge3 * 0.14) * flankBoost;
          const y = hNorm * maxH - 3.0;

          pos.setXYZ(i, cosA * r, y, sinA * r);

          // Alpine elevation coloring: dark pine base -> slate granite cliffs -> snowfields on peaks
          if (hNorm < 0.34) {
            tmp.copy(cForest).lerp(cRock, hNorm / 0.34);
          } else if (hNorm < snowLine) {
            tmp.copy(cRock).lerp(cSnow, Math.pow((hNorm - 0.34) / Math.max(0.05, snowLine - 0.34), 1.8) * 0.35);
          } else {
            const sn = Math.min(1, (hNorm - snowLine) / 0.28);
            tmp.copy(cRock).lerp(cSnow, 0.35 + sn * 0.65);
          }
          colors[i * 3] = tmp.r;
          colors[i * 3 + 1] = tmp.g;
          colors[i * 3 + 2] = tmp.b;
        }

        geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
        geo.computeVertexNormals();
        const mat = new THREE.MeshStandardMaterial({
          vertexColors: true,
          roughness: 0.92,
          metalness: 0.03,
          side: THREE.DoubleSide
        });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.receiveShadow = false;
        this.mapGroup.add(mesh);
      };

      // Inner forested valley slopes (rich dark pine-green, no snow washout)
      buildAlpineRing(155, 230, 36, 128, 1.2, 1.35, true);
      // Distant stylized slate-blue alpine ridge peaks (snow tips only at very top)
      buildAlpineRing(215, 345, 92, 144, 3.8, 0.96, true);
    }

    // Real enterable tactical building: walk INSIDE through wide doorways to hide, shoot from cover, or ramp to roof!
    addEnterableBuilding(cx, cz, w, d, h, wallMat, deckMat, railMat, accentHex, doorSide = 's', rampSide = 'e') {
      const t = 0.85;
      const doorW = 5.4;
      const winH = 1.65;

      const buildWallWithDoor = (axis, fixedCoord, length, hasDoor) => {
        const isZ = axis === 'z';
        if (!hasDoor) {
          const pierW = Math.max(2, (length - 6.0) / 2);
          if (isZ) {
            this.addSolidBox(cx - length / 2 + pierW / 2, fixedCoord, pierW, h, t, wallMat, 0);
            this.addSolidBox(cx + length / 2 - pierW / 2, fixedCoord, pierW, h, t, wallMat, 0);
            this.addSolidBox(cx, fixedCoord, 6.0, 1.35, t, wallMat, 0);
            this.addSolidBox(cx, fixedCoord, 6.0, Math.max(0.8, h - 1.35 - winH), t, wallMat, 1.35 + winH);
          } else {
            this.addSolidBox(fixedCoord, cz - length / 2 + pierW / 2, t, h, pierW, wallMat, 0);
            this.addSolidBox(fixedCoord, cz + length / 2 - pierW / 2, t, h, pierW, wallMat, 0);
            this.addSolidBox(fixedCoord, cz, t, 1.35, 6.0, wallMat, 0);
            this.addSolidBox(fixedCoord, cz, t, Math.max(0.8, h - 1.35 - winH), 6.0, wallMat, 1.35 + winH);
          }
          return;
        }
        const sideW = Math.max(1.5, (length - doorW) / 2);
        const lintelH = Math.max(0.9, h - 3.6);
        if (isZ) {
          this.addSolidBox(cx - length / 2 + sideW / 2, fixedCoord, sideW, h, t, wallMat, 0);
          this.addSolidBox(cx + length / 2 - sideW / 2, fixedCoord, sideW, h, t, wallMat, 0);
          this.addSolidBox(cx, fixedCoord, doorW, lintelH, t, wallMat, 3.6);
        } else {
          this.addSolidBox(fixedCoord, cz - length / 2 + sideW / 2, t, h, sideW, wallMat, 0);
          this.addSolidBox(fixedCoord, cz + length / 2 - sideW / 2, t, h, sideW, wallMat, 0);
          this.addSolidBox(fixedCoord, cz, t, lintelH, doorW, wallMat, 3.6);
        }
      };

      buildWallWithDoor('z', cz - d / 2, w, doorSide === 'n' || doorSide === 'ns');
      buildWallWithDoor('z', cz + d / 2, w, doorSide === 's' || doorSide === 'ns');
      buildWallWithDoor('x', cx - w / 2, d, doorSide === 'w' || doorSide === 'ew');
      buildWallWithDoor('x', cx + w / 2, d, doorSide === 'e' || doorSide === 'ew');

      this.addWalkableDeck(cx, cz, w + 0.8, d + 0.8, h, 0.5, deckMat);
      if (rampSide !== 'n') this.addSolidBox(cx, cz - d / 2 + 0.3, w, 1.05, 0.55, railMat, h);
      if (rampSide !== 's') this.addSolidBox(cx, cz + d / 2 - 0.3, w, 1.05, 0.55, railMat, h);
      if (rampSide !== 'w') this.addSolidBox(cx - w / 2 + 0.3, cz, 0.55, 1.05, d, railMat, h);
      if (rampSide !== 'e') this.addSolidBox(cx + w / 2 - 0.3, cz, 0.55, 1.05, d, railMat, h);

      const trim = new THREE.Mesh(
        new THREE.BoxGeometry(w + 1.0, 0.14, d + 1.0),
        new THREE.MeshBasicMaterial({ color: accentHex, transparent: true, opacity: 0.78 })
      );
      trim.position.set(cx, h + 0.05, cz);
      this.mapGroup.add(trim);

      this.addSolidBox(cx, cz, 3.8, 1.35, 1.1, wallMat, 0);
      const interiorGlow = new THREE.Mesh(
        new THREE.BoxGeometry(w * 0.45, 0.12, 0.35),
        new THREE.MeshBasicMaterial({ color: accentHex })
      );
      interiorGlow.position.set(cx, h - 0.58, cz);
      this.mapGroup.add(interiorGlow);

      // Stepped concrete foundation pad (gives the building real grounded weight)
      const padMat = new THREE.MeshStandardMaterial({ color: 0x525651, roughness: 0.9, metalness: 0.08 });
      const foundation = new THREE.Mesh(new THREE.BoxGeometry(w + 3.4, 0.16, d + 3.4), padMat);
      foundation.position.set(cx, 0.02, cz);
      foundation.receiveShadow = true;
      this.mapGroup.add(foundation);

      // Architectural corner pilasters (breaks up flat concrete box silhouettes)
      const pilMat = new THREE.MeshStandardMaterial({ color: 0x2c333b, roughness: 0.55, metalness: 0.55 });
      [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([sx, sz]) => {
        const pil = new THREE.Mesh(new THREE.BoxGeometry(1.15, h + 0.35, 1.15), pilMat);
        pil.position.set(cx + sx * (w / 2 - 0.15), (h + 0.35) / 2, cz + sz * (d / 2 - 0.15));
        pil.castShadow = this.gfxQuality === 'high';
        pil.receiveShadow = true;
        this.mapGroup.add(pil);
      });

      // Doorway hazard header strips + subtle exterior bulkhead lights
      const hazardMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b });
      const addDoorTrim = (x, z, rotY) => {
        const strip = new THREE.Mesh(new THREE.BoxGeometry(doorW + 0.4, 0.22, 0.98), hazardMat);
        strip.position.set(x, 3.68, z);
        strip.rotation.y = rotY;
        this.mapGroup.add(strip);
      };
      if (doorSide === 'n' || doorSide === 'ns') addDoorTrim(cx, cz - d / 2, 0);
      if (doorSide === 's' || doorSide === 'ns') addDoorTrim(cx, cz + d / 2, 0);
      if (doorSide === 'w' || doorSide === 'ew') addDoorTrim(cx - w / 2, cz, Math.PI / 2);
      if (doorSide === 'e' || doorSide === 'ew') addDoorTrim(cx + w / 2, cz, Math.PI / 2);

      // Interior atmospheric PointLight (makes walking indoors feel distinct from sunlight outside)
      const roomLight = new THREE.PointLight(accentHex, 1.35, Math.max(w, d) * 1.15, 1.6);
      roomLight.position.set(cx, h - 1.15, cz);
      this.mapGroup.add(roomLight);

      // Lived-in interior tactical console + glowing monitor
      const deskMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.65, metalness: 0.45 });
      const desk = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.95, 1.15), deskMat);
      desk.position.set(cx - w * 0.26, 0.475, cz - d * 0.24);
      desk.castShadow = this.gfxQuality === 'high';
      desk.receiveShadow = true;
      this.mapGroup.add(desk);
      this.addSolidBox(cx - w * 0.26, cz - d * 0.24, 3.2, 1.0, 1.15, null, 0, true);
      const screen = new THREE.Mesh(
        new THREE.BoxGeometry(1.5, 0.72, 0.08),
        new THREE.MeshBasicMaterial({ color: accentHex })
      );
      screen.position.set(cx - w * 0.26, 1.38, cz - d * 0.24);
      this.mapGroup.add(screen);

      // Interior floor zone stripe
      const floorStripe = new THREE.Mesh(
        new THREE.PlaneGeometry(w - 2.6, 0.42),
        new THREE.MeshBasicMaterial({ color: accentHex, transparent: true, opacity: 0.35 })
      );
      floorStripe.rotation.x = -Math.PI / 2;
      floorStripe.position.set(cx, 0.11, cz);
      this.mapGroup.add(floorStripe);

      // Lived-in interior Mint CC0 props (crates & barrels tucked into corners)
      this.placePropGLB(AVAILABLE_GLBS.crates, cx + w * 0.28, cz - d * 0.25, { height: 1.55, placeRotY: 0.25 }, { sx: 1.5, sy: 1.55, sz: 1.5 });
      this.placePropGLB(AVAILABLE_GLBS.barrels, cx + w * 0.3, cz + d * 0.24, { height: 1.25, placeRotY: 0.8 }, { sx: 1.0, sy: 1.25, sz: 1.0 });
      this.placePropGLB(AVAILABLE_GLBS.crates, cx - w * 0.28, cz + d * 0.26, { height: 1.2, placeRotY: -0.4 }, { sx: 1.25, sy: 1.2, sz: 1.25 });

      // Rooftop HVAC unit + comms radio mast with red aviation beacon
      const hvac = new THREE.Mesh(new THREE.BoxGeometry(3.4, 1.45, 2.2), pilMat);
      hvac.position.set(cx - w * 0.22, h + 0.725, cz - d * 0.18);
      hvac.castShadow = this.gfxQuality === 'high';
      hvac.receiveShadow = true;
      this.mapGroup.add(hvac);
      const hvacGrate = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.75, 0.08), new THREE.MeshStandardMaterial({ color: 0x15191e, roughness: 0.9 }));
      hvacGrate.position.set(cx - w * 0.22, h + 0.75, cz - d * 0.18 + 1.12);
      this.mapGroup.add(hvacGrate);

      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.16, 7.2, 6), pilMat);
      mast.position.set(cx + w * 0.32, h + 3.6, cz - d * 0.28);
      this.mapGroup.add(mast);
      const beaconTip = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 8), new THREE.MeshBasicMaterial({ color: 0xff3b5c }));
      beaconTip.position.set(cx + w * 0.32, h + 7.25, cz - d * 0.28);
      this.mapGroup.add(beaconTip);

      const rLen = 11.5;
      const rW = 3.4;
      if (rampSide === 'e') this.addRamp(cx + w / 2 + rLen / 2 - 0.2, cz, rW, rLen, 0, h, 'x', -1, deckMat);
      else if (rampSide === 'w') this.addRamp(cx - w / 2 - rLen / 2 + 0.2, cz, rW, rLen, 0, h, 'x', 1, deckMat);
      else if (rampSide === 's') this.addRamp(cx, cz + d / 2 + rLen / 2 - 0.2, rW, rLen, 0, h, 'z', -1, deckMat);
      else this.addRamp(cx, cz - d / 2 - rLen / 2 + 0.2, rW, rLen, 0, h, 'z', 1, deckMat);
    }

    // Real 3D rolling terrain heightfield for Meadow (0 for City) — drives terrain mesh, physics, props, grass & enemies
    getTerrainHeight(x, z) {
      if (this.currentMap === 'city') return 0;
      const dist = Math.hypot(x, z);
      // Keep immediate spawn/center road smooth (gentle), ramp up rolling hills naturally toward flanks & perimeter
      const roadClear = Math.min(1, Math.max(0, (Math.abs(x) - 5.5) / 14));
      const flankRamp = Math.min(1, Math.max(0, (dist - 16) / 62));
      const macro =
        Math.sin(x * 0.032 + 0.4) * Math.cos(z * 0.028 - 0.3) * 2.6 +
        Math.sin((x + z) * 0.021) * 1.45;
      const mid =
        Math.sin(x * 0.085 - z * 0.06) * 0.55 +
        Math.cos(x * 0.055 + z * 0.095) * 0.42;
      const rimLift = Math.pow(Math.max(0, (dist - 78) / 62), 1.8) * 7.5;
      return (macro * flankRamp + mid * (0.35 + 0.65 * roadClear)) * (0.25 + 0.75 * roadClear) + rimLift;
    }

    placePropGLB(url, x, z, opts = {}, colliderSize = null) {
      const baseY = opts.y !== undefined ? opts.y : this.getTerrainHeight(x, z);
      this.loadModel(url).then((tpl) => {
        if (!tpl || this.disposed) return;
        const obj = this.normalizeClone(tpl, opts);
        obj.position.set(x, baseY - 0.08, z);
        obj.rotation.y = opts.placeRotY || 0;
        this.mapGroup.add(obj);
      });
      if (colliderSize) {
        this.addSolidBox(x, z, colliderSize.sx, colliderSize.sy, colliderSize.sz, null, baseY, true);
      }
    }

    addSkyDome(topHex, midHex, botHex) {
      const c = document.createElement('canvas');
      c.width = 512; c.height = 256;
      const ctx = c.getContext('2d');
      const g = ctx.createLinearGradient(0, 0, 0, 256);
      g.addColorStop(0.0, topHex);
      g.addColorStop(0.46, midHex);
      g.addColorStop(0.74, botHex);
      g.addColorStop(1.0, botHex);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 512, 256);

      // Soft bright morning cloud wisps near the upper horizon
      ctx.fillStyle = 'rgba(255, 250, 240, 0.12)';
      for (let i = 0; i < 14; i++) {
        ctx.beginPath();
        ctx.ellipse((i * 41 + 20) % 512, 96 + (i % 4) * 14, 48 + (i % 3) * 18, 9 + (i % 2) * 5, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      // Subtle holographic sci-fi tactical sky-grid & topo contours in the upper dome
      ctx.strokeStyle = 'rgba(120, 224, 255, 0.16)';
      ctx.lineWidth = 1;
      for (let x = 0; x <= 512; x += 32) {
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, 124); ctx.stroke();
      }
      for (let y = 16; y <= 112; y += 24) {
        ctx.beginPath();
        for (let x = 0; x <= 512; x += 8) {
          const wy = y + Math.sin(x * 0.03 + y) * 5 + Math.cos(x * 0.07 - y * 0.5) * 3;
          if (x === 0) ctx.moveTo(x, wy);
          else ctx.lineTo(x, wy);
        }
        ctx.stroke();
      }

      const tex = new THREE.CanvasTexture(c);
      if (THREE.sRGBEncoding) tex.encoding = THREE.sRGBEncoding;
      this.localTextures.add(tex);
      this.mapGroup.add(new THREE.Mesh(
        new THREE.SphereGeometry(460, 32, 20),
        new THREE.MeshBasicMaterial({ map: tex, side: THREE.BackSide, fog: false })
      ));
    }

    _attachDeferredEnvAssets() {
      if (this.disposed || this.currentMap === 'city' || this._deferredEnvAttached) return;
      this._deferredEnvAttached = true;
    }

    _mountGlbWorldMap(mapId, tpl, { maxDim = 145, fixedScale = null } = {}) {
      if (this.disposed || this.currentMap !== mapId || !tpl || this._creekMounted) return;
      this._creekMounted = true;

      if (this._fallbackFloor) {
        this.mapGroup.remove(this._fallbackFloor);
        disposeObject3D(this._fallbackFloor);
        this._fallbackFloor = null;
      }

      const worldObj = this.normalizeClone(tpl, {
        maxDim: fixedScale !== null ? null : maxDim,
        scale: fixedScale,
        alignBottom: true,
        castShadow: true,
        receiveShadow: true
      });
      worldObj.updateMatrixWorld(true);
      const meshes = [];
      worldObj.traverse((c) => {
        if (c.isMesh) {
          meshes.push(c);
        }
      });

      const noShadowRe = /(glass|water|sky|cloud|light_panel|int_light|braces_light|ringplatform_light|light_circle|illum|screen|sign|tree_a_blend|leaf|leaves|foliage|canopy|palm)/i;
      const isHighGfx = this.gfxQuality === 'high';
      for (const m of meshes) {
        const mat = m.material;
        const mn = String((mat && mat.name) || m.name || '').toLowerCase();
        const isTrans = !!(mat && (mat.transparent || (typeof mat.opacity === 'number' && mat.opacity < 0.9)));
        m.userData.castsShadow = !isTrans && !noShadowRe.test(mn);
        m.castShadow = isHighGfx && m.userData.castsShadow;
        m.receiveShadow = true;
      }

      // Keep original embedded Halo GLB textures and sharpen them with anisotropic filtering.
      const maxAniso = (this.renderer && this.renderer.capabilities && typeof this.renderer.capabilities.getMaxAnisotropy === 'function')
        ? Math.min(8, this.renderer.capabilities.getMaxAnisotropy())
        : 1;
      for (const m of meshes) {
        const mat = m.material;
        if (!mat) continue;
        if (mat.map && maxAniso > 1) mat.map.anisotropy = maxAniso;
        if (mat.normalMap && maxAniso > 1) mat.normalMap.anisotropy = maxAniso;
      }

      // Calibrate PBR response on original textures so floors & walls look natural under the improved lighting/shadows.
      if (mapId === 'blockout' || CUSTOM_MAP_REGISTRY.has(mapId)) {
        const wb = new THREE.Box3().setFromObject(worldObj);
        this.mapBounds = {
          minX: wb.min.x,
          maxX: wb.max.x,
          minZ: wb.min.z,
          maxZ: wb.max.z
        };
      }
      if (mapId === 'haven') {
        for (const m of meshes) {
          const mat = m.material;
          if (!mat) continue;
          const mn = String(mat.name || '').toLowerCase();
          if (mn === 'floor') {
            if (mat.color) mat.color.multiplyScalar(0.76);
            mat.roughnessMap = null;
            mat.metalnessMap = null;
            mat.roughness = 0.92;
            mat.metalness = 0.05;
            mat.envMapIntensity = 0.16;
          } else if (mn === 'wall') {
            if (mat.color) mat.color.multiplyScalar(0.74);
            mat.roughnessMap = null;
            mat.metalnessMap = null;
            mat.roughness = 0.90;
            mat.metalness = 0.04;
            mat.envMapIntensity = 0.16;
          } else if (mn === 'accent') {
            if (mat.color) mat.color.multiplyScalar(0.78);
            mat.roughnessMap = null;
            mat.metalnessMap = null;
            mat.roughness = 0.84;
            mat.metalness = 0.10;
            mat.envMapIntensity = 0.22;
          } else if (mn === 'dark') {
            if (mat.color) mat.color.multiplyScalar(0.78);
            mat.roughnessMap = null;
            mat.metalnessMap = null;
            mat.roughness = 0.68;
            mat.metalness = 0.28;
            mat.envMapIntensity = 0.26;
          } else if (mn === 'blue') {
            if (mat.color) mat.color.multiplyScalar(0.84);
            mat.roughnessMap = null;
            mat.metalnessMap = null;
            mat.roughness = 0.68;
            mat.metalness = 0.24;
            mat.envMapIntensity = 0.26;
          } else if (mn === 'light') {
            mat.emissiveIntensity = 1.1;
            mat.envMapIntensity = 0.25;
          } else if (mn === 'glass') {
            mat.opacity = 0.32;
            mat.roughness = 0.14;
            mat.metalness = 0.18;
            mat.envMapIntensity = 0.45;
            mat.transparent = true;
            mat.depthWrite = false;
          } else {
            mat.envMapIntensity = 0.24;
          }
          mat.needsUpdate = true;
        }
      } else if (mapId === 'arena') {
        const floorBox = new THREE.Box3();
        let hasFloorMesh = false;
        for (const m of meshes) {
          const mat = m.material;
          if (!mat) continue;
          const mn = String(mat.name || '').toLowerCase();
          if (mn === 'floor') {
            mat.roughnessMap = null;
            mat.metalnessMap = null;
            mat.roughness = 0.90;
            mat.metalness = 0.06;
            mat.envMapIntensity = 0.42;
            mat.side = THREE.DoubleSide;
            if (mat.emissiveMap) mat.emissiveIntensity = 0.95;
            floorBox.expandByObject(m);
            hasFloorMesh = true;
          } else if (mn === 'wall') {
            mat.roughnessMap = null;
            mat.metalnessMap = null;
            mat.roughness = 0.86;
            mat.metalness = 0.06;
            mat.envMapIntensity = 0.44;
            if (mat.emissiveMap) mat.emissiveIntensity = 0.95;
          } else if (mn === 'orange') {
            mat.roughnessMap = null;
            mat.metalnessMap = null;
            mat.roughness = 0.84;
            mat.metalness = 0.05;
            mat.envMapIntensity = 0.36;
          } else if (mn === 'dark') {
            mat.roughnessMap = null;
            mat.metalnessMap = null;
            mat.roughness = 0.82;
            mat.metalness = 0.14;
            mat.envMapIntensity = 0.52;
            if (mat.emissiveMap) mat.emissiveIntensity = 0.95;
          } else if (mn === 'light_panel') {
            mat.roughness = 0.78;
            mat.metalness = 0.0;
            mat.envMapIntensity = 0.34;
          } else {
            mat.envMapIntensity = 0.38;
          }
          mat.needsUpdate = true;
        }
        if (hasFloorMesh && !floorBox.isEmpty()) {
          this.mapBounds = {
            minX: floorBox.min.x,
            maxX: floorBox.max.x,
            minZ: floorBox.min.z,
            maxZ: floorBox.max.z
          };
        }
      } else if (mapId === 'blockout' || CUSTOM_MAP_REGISTRY.has(mapId)) {
        for (const m of meshes) {
          const mat = m.material;
          if (!mat) continue;
          if ('roughness' in mat) mat.roughness = 0.90;
          if ('metalness' in mat) mat.metalness = 0.04;
          if ('envMapIntensity' in mat) mat.envMapIntensity = 0.28;
          mat.side = THREE.DoubleSide;
          mat.needsUpdate = true;
        }
        // Imported maps keep their own materials: a prebaked map would be lit twice by Lambert
        if (mapId === 'blockout') {
          this._blockoutMeshes = meshes;
          this.applyMapMaterialTier();
        }
      } else if (mapId === 'guardian' || mapId === 'guardian_full' || mapId === 'guardian_h3') {
        if (window.GuardianLighting) {
          window.GuardianLighting.applyGuardianMaterials(meshes, this.lightingPreset);
        }
      }

      const worldBox = new THREE.Box3().setFromObject(worldObj);
      const worldCenter = new THREE.Vector3();
      worldBox.getCenter(worldCenter);

      // Estimate the dominant playable floor elevation via area-weighted upward-facing triangle histogram.
      // Skips foliage/tree/blend/glass meshes (e.g. Halo Guardian tree canopy at Y=154) and ignores skybox spires (e.g. Haven Y=-694..+1574).
      const skipFloorRe = /(tree|leaf|leaves|foliage|blend|canopy|stump|branch|bush|grass|glass|water|sky|cloud|light_panel|ceiling|roof)/i;
      const boostFloorRe = /(floor|deck|tile|ground|platform|ramp|road|pave|plaza)/i;
      const yBins = new Map();
      const vA = new THREE.Vector3();
      const vB = new THREE.Vector3();
      const vC = new THREE.Vector3();
      const e1 = new THREE.Vector3();
      const e2 = new THREE.Vector3();
      const triNrm = new THREE.Vector3();
      const floorSamples = [];
      for (const m of meshes) {
        const g = m.geometry;
        if (!g || !g.attributes || !g.attributes.position) continue;
        const mat = m.material;
        const mn = (mat && mat.name ? mat.name : m.name || '').toLowerCase();
        if (skipFloorRe.test(mn) || (mat && (mat.transparent || (typeof mat.opacity === 'number' && mat.opacity < 0.9)))) continue;
        const floorWeight = boostFloorRe.test(mn) ? 3.0 : 1.0;
        const pos = g.attributes.position;
        const idxAttr = g.index;
        const triCount = idxAttr ? ((idxAttr.count / 3) | 0) : ((pos.count / 3) | 0);
        if (triCount <= 0) continue;
        const stride = Math.max(1, Math.floor(triCount / 2500));
        const matW = m.matrixWorld;
        for (let t = 0; t < triCount; t += stride) {
          const i = t * 3;
          const i0 = idxAttr ? idxAttr.getX(i) : i;
          const i1 = idxAttr ? idxAttr.getX(i + 1) : i + 1;
          const i2 = idxAttr ? idxAttr.getX(i + 2) : i + 2;
          vA.fromBufferAttribute(pos, i0).applyMatrix4(matW);
          vB.fromBufferAttribute(pos, i1).applyMatrix4(matW);
          vC.fromBufferAttribute(pos, i2).applyMatrix4(matW);
          e1.subVectors(vB, vA);
          e2.subVectors(vC, vA);
          triNrm.crossVectors(e1, e2);
          const len = triNrm.length();
          if (len < 1e-6) continue;
          if (Math.abs(triNrm.y) / len < 0.65) continue;
          const area = len * 0.5 * stride * floorWeight;
          const my = (vA.y + vB.y + vC.y) / 3;
          const mx = (vA.x + vB.x + vC.x) / 3;
          const mz = (vA.z + vB.z + vC.z) / 3;
          const bin = Math.round(my / 2) * 2;
          yBins.set(bin, (yBins.get(bin) || 0) + area);
          floorSamples.push(mx, my, mz, area);
        }
      }
      let dominantY = worldCenter.y;
      let bestBinArea = -1;
      for (const [bin, area] of yBins) {
        if (area > bestBinArea) {
          bestBinArea = area;
          dominantY = bin;
        }
      }
      let sumW = 0, sumX = 0, sumZ = 0;
      for (let i = 0; i < floorSamples.length; i += 4) {
        const sy = floorSamples[i + 1];
        if (Math.abs(sy - dominantY) <= 14) {
          const w = floorSamples[i + 3];
          sumW += w;
          sumX += floorSamples[i] * w;
          sumZ += floorSamples[i + 2] * w;
        }
      }
      const floorCx = sumW > 0 ? sumX / sumW : worldCenter.x;
      const floorCz = sumW > 0 ? sumZ / sumW : worldCenter.z;

      // Collect priority probe points directly from the map's floor/center-platform meshes
      const priorityPts = [];
      const tmpBox = new THREE.Box3();
      const tmpSize = new THREE.Vector3();
      const tmpCtr = new THREE.Vector3();
      const floorKeywords = ['centerplatform_floor', 'centerroom_floor', 'floortile', 'floor_a', 'floor'];
      for (const kw of floorKeywords) {
        for (const m of meshes) {
          const mn = (m.material && m.material.name ? m.material.name : m.name || '').toLowerCase();
          if (!mn.includes(kw)) continue;
          tmpBox.setFromObject(m);
          tmpBox.getSize(tmpSize);
          tmpBox.getCenter(tmpCtr);
          if (tmpSize.y > 180) continue; // ignore giant skybox-spanning merged meshes
          priorityPts.push([tmpCtr.x, tmpCtr.z]);
          priorityPts.push([tmpCtr.x + 4, tmpCtr.z], [tmpCtr.x - 4, tmpCtr.z], [tmpCtr.x, tmpCtr.z + 4], [tmpCtr.x, tmpCtr.z - 4]);
        }
      }
      const gridPts = [];
      for (let ox = -28; ox <= 28; ox += 5.5) {
        for (let oz = -28; oz <= 28; oz += 5.5) {
          if (Math.hypot(ox, oz) <= 34) gridPts.push([floorCx + ox, floorCz + oz]);
        }
      }
      const probePts = [
        ...priorityPts,
        ...gridPts,
        [floorCx, floorCz], [0, 0], [0, 14], [0, -14], [14, 0], [-14, 0]
      ];

      // Gather multiple candidate walkable surfaces across playable decks (avoid picking cramped lowest shafts)
      const rayCastPass = (originY, rayFar, filterY, filterTol, maxFound = 48) => {
        const found = [];
        for (const [px, pz] of probePts) {
          if (found.length >= maxFound) break;
          if (found.some((s) => Math.hypot(s.x - px, s.z - pz) < 3.0)) continue;
          this._downOrigin.set(px, originY, pz);
          this._downRay.set(this._downOrigin, this._downDir);
          this._downRay.far = rayFar;
          const hits = this._downRay.intersectObjects(meshes, false);
          for (let hi = 0; hi < hits.length; hi++) {
            const h = hits[hi];
            if (filterY !== null && Math.abs(h.point.y - filterY) > filterTol) continue;
            const hMat = h.object && h.object.material;
            const hName = (hMat && hMat.name ? hMat.name : (h.object && h.object.name) || '').toLowerCase();
            if (skipFloorRe.test(hName)) continue;
            let ny = 1;
            if (h.face) {
              this._wallNormalMat.getNormalMatrix(h.object.matrixWorld);
              this._wallNormal.copy(h.face.normal).applyMatrix3(this._wallNormalMat).normalize();
              ny = Math.abs(this._wallNormal.y);
            }
            const prevAbove = hi > 0 ? hits[hi - 1].point.y - h.point.y : 999;
            if (ny >= 0.65 && prevAbove >= 3.2) {
              found.push({ x: px, y: h.point.y, z: pz, isFloorNamed: boostFloorRe.test(hName) });
              // Keep checking lower decks only if plenty of vertical separation (>= 4.5m)
              if (found.length >= maxFound) break;
              let hasLower = false;
              for (let hj = hi + 1; hj < hits.length; hj++) {
                if (h.point.y - hits[hj].point.y >= 4.5) { hasLower = true; break; }
              }
              if (!hasLower) break;
            }
          }
        }
        return found;
      };

      // Pass 1: focused near the dominant playable floor elevation (tight ceiling bound avoids outer balconies/rooftops)
      let validSpawns = rayCastPass(dominantY + 8, 20, dominantY, 8, 64);
      // Pass 2: slightly wider band if map has multi-story decks
      if (validSpawns.length < 8) {
        const wider = rayCastPass(dominantY + 14, 34, dominantY, 13, 64);
        for (const pt of wider) {
          if (validSpawns.length >= 64) break;
          if (!validSpawns.some((s) => Math.hypot(s.x - pt.x, s.z - pt.z) < 3.0 && Math.abs(s.y - pt.y) < 3.0)) {
            validSpawns.push(pt);
          }
        }
      }
      // Pass 3: fallback across the entire vertical span of the GLB
      if (validSpawns.length < 4) {
        const fullTop = worldBox.max.y + 20;
        const fullFar = (worldBox.max.y - worldBox.min.y) + 40;
        const extra = rayCastPass(fullTop, fullFar, null, Infinity, 48);
        for (const pt of extra) {
          if (validSpawns.length >= 64) break;
          if (!validSpawns.some((s) => Math.hypot(s.x - pt.x, s.z - pt.z) < 3.0 && Math.abs(s.y - pt.y) < 3.0)) {
            validSpawns.push(pt);
          }
        }
      }

      // Temporarily align map vertically to dominantY so MapSpatialIndex queries stay near Y=0
      const baseAnchorY = validSpawns.length > 0 ? dominantY : (worldCenter.y);
      worldObj.position.y -= baseAnchorY;
      worldObj.updateMatrixWorld(true);
      for (const s of validSpawns) s.y -= baseAnchorY;
      this.mapGroup.add(worldObj);
      this.mapCollisionMeshes = meshes;
      if (this.renderer && this.renderer.shadowMap && this.renderer.shadowMap.enabled) {
        this.renderer.shadowMap.needsUpdate = true;
      }
      this.mapSpatialIndex = new MapSpatialIndex(meshes, 4.0);

      // Score every candidate spawn strictly for wide, solid, central playable decks (never narrow outer ledges/rooftops).
      // Cap headroom reward at 6m so open-sky outer rooftops do not outrank spacious indoor atrium floors!
      const scoreOpenSpot = (x, y, z, isFloorNamed = false) => {
        if (!this.mapSpatialIndex) return { minClear: 3, avgClear: 3, headroom: 6, floorOk: true, bestYaw: 0, score: 0 };
        const rayMax = 10.0;
        let minClear = rayMax;
        let sumClear = 0;
        let maxDirDist = -1;
        let bestYaw = 0;
        for (let i = 0; i < this._wallDirs.length; i++) {
          const d = this._wallDirs[i];
          const hit = this.mapSpatialIndex.raycastWalls(x, y + 1.15, z, d.x, d.z, rayMax);
          const dist = Math.min(rayMax, hit);
          if (dist < minClear) minClear = dist;
          if (dist > maxDirDist) {
            maxDirDist = dist;
            bestYaw = Math.atan2(-d.x, -d.z);
          }
          sumClear += dist;
        }
        const avgClear = sumClear / Math.max(1, this._wallDirs.length);
        const ceilHit = this.mapSpatialIndex.raycastAll(x, y + 0.5, z, 0, 1, 0, 12.0);
        const headroom = ceilHit ? ceilHit.distance : 12.0;
        let floorHits = 0;
        const patchOff = [
          [1.8, 0], [-1.8, 0], [0, 1.8], [0, -1.8],
          [2.1, 2.1], [-2.1, 2.1], [2.1, -2.1], [-2.1, -2.1]
        ];
        for (const [ox, oz] of patchOff) {
          const fy = this.mapSpatialIndex.getFloorY(x + ox, z + oz, y + 1.8, 3.6);
          if (fy !== null && Math.abs(fy - y) <= 1.1) floorHits++;
        }
        // Require a true wide solid deck (all 8 surrounding floor probes solid) — disqualifies floating pods/balconies!
        const floorOk = floorHits === 8;
        const distCtr = Math.hypot(x - floorCx, z - floorCz);
        const nearMainDeck = Math.abs(y) <= 3.5 ? 2.5 : 0;
        const score = minClear * 1.5 + avgClear * 0.7 + Math.min(headroom, 6.0) * 0.45 + nearMainDeck + (isFloorNamed ? 2.0 : 0) - distCtr * 0.14;
        return { minClear, avgClear, headroom, floorOk, floorHits, distCtr, bestYaw, score };
      };

      const scoredSpawns = validSpawns.map((pt) => ({ ...pt, ...scoreOpenSpot(pt.x, pt.y, pt.z, pt.isFloorNamed) }));
      scoredSpawns.sort((a, b) => {
        if (a.floorOk !== b.floorOk) return a.floorOk ? -1 : 1;
        if (!a.floorOk && a.floorHits !== b.floorHits) return b.floorHits - a.floorHits;
        const aOpen = (a.minClear >= 2.8 && a.headroom >= 3.2) ? 1 : 0;
        const bOpen = (b.minClear >= 2.8 && b.headroom >= 3.2) ? 1 : 0;
        if (aOpen !== bOpen) return bOpen - aOpen;
        return b.score - a.score;
      });
      const openFiltered = [];
      for (const s of scoredSpawns) {
        if (openFiltered.length >= 10) break;
        if (openFiltered.some((o) => Math.hypot(o.x - s.x, o.z - s.z) < 12.0)) continue;
        openFiltered.push(s);
      }
      if (openFiltered.length < 4) {
        for (const s of scoredSpawns) {
          if (openFiltered.length >= 8) break;
          if (openFiltered.some((o) => Math.hypot(o.x - s.x, o.z - s.z) < 5.5)) continue;
          openFiltered.push(s);
        }
      }
      if (openFiltered.length > 0) {
        validSpawns = openFiltered;
      }
      const chosenSpawn = validSpawns[0] || null;
      if (chosenSpawn && Math.abs(chosenSpawn.y) > 0.001) {
        const shift = -chosenSpawn.y;
        worldObj.position.y += shift;
        worldObj.updateMatrixWorld(true);
        for (const s of validSpawns) s.y += shift;
        // Shift spatial index in-place (instant, zero rebuild)
        const sd = this.mapSpatialIndex.data;
        for (let o = 0; o < sd.length; o += 11) {
          sd[o + 1] += shift;
          sd[o + 4] += shift;
          sd[o + 7] += shift;
          sd[o + 9] += shift;
          sd[o + 10] += shift;
        }
      }
      const minSpawnY = validSpawns.length > 0 ? Math.min(...validSpawns.map((s) => s.y)) : 0;
      this.arenaSpawnPoints = validSpawns;
      this.voidKillY = Math.min(-16, minSpawnY - 14);
      const finalChosenSpawn = chosenSpawn;

      if (this.assetStatusEl) {
        const labels = {
          meadow: '✓ Creek Falls Ready',
          guardian: '✓ Halo Guardian Ready',
          guardian_full: '✓ Guardian Full (New) Ready',
          guardian_h3: '✓ Guardian H3 Preview Ready',
          haven: '✓ Halo Haven Ready',
          arena: '✓ Arena Ready',
          blockout: '✓ Level Blockout Ready'
        };
        this.assetStatusEl.textContent = labels[mapId] || '✓ Map Ready';
      }

      if (this.player) {
        if (finalChosenSpawn) {
          this.player.pos.set(finalChosenSpawn.x, finalChosenSpawn.y + PLAYER_HEIGHT + 0.15, finalChosenSpawn.z);
          this.player.vel.set(0, 0, 0);
          if (Number.isFinite(finalChosenSpawn.bestYaw)) {
            this.player.yaw = finalChosenSpawn.bestYaw;
          }
        } else {
          const py = this.getFloorHeightAt(this.player.pos.x, this.player.pos.z, this.player.pos.y, this.player.pos.y);
          if (py > -500) this.player.pos.y = py + PLAYER_HEIGHT;
        }
      }
      const findLandmarkSpot = (keywords) => {
        for (const kw of keywords) {
          for (const m of meshes) {
            const mn = (m.material && m.material.name ? m.material.name : m.name || '').toLowerCase();
            if (!mn.includes(kw)) continue;
            tmpBox.setFromObject(m);
            tmpBox.getCenter(tmpCtr);
            const probeTop = tmpBox.max.y + 3.0;
            // Try exact center, then small offsets if center is over a gap
            const offsets = [[0, 0], [2, 0], [-2, 0], [0, 2], [0, -2], [3.5, 0], [-3.5, 0]];
            for (const [ox, oz] of offsets) {
              const fy = this.mapSpatialIndex.getFloorY(tmpCtr.x + ox, tmpCtr.z + oz, probeTop, 25);
              if (fy !== null) return { x: tmpCtr.x + ox, y: fy, z: tmpCtr.z + oz };
            }
          }
        }
        return null;
      };

      const placePad = (pad, spot) => {
        pad.x = spot.x; pad.y = spot.y; pad.z = spot.z;
        if (pad.mesh) pad.mesh.position.set(spot.x, spot.y + 1.05, spot.z);
        if (pad.padMesh && pad.padMesh.parent) pad.padMesh.parent.position.set(spot.x, spot.y, spot.z);
      };
      const placeWeapon = (wp, spot) => {
        wp.x = spot.x; wp.y = spot.y; wp.z = spot.z;
        if (wp.mesh) wp.mesh.position.set(spot.x, spot.y + 1.05, spot.z);
        if (wp.ring && wp.ring.parent) wp.ring.parent.position.set(spot.x, spot.y, spot.z);
      };
      this._placePadFn = placePad;
      this._placeWeaponFn = placeWeapon;

      if (mapId === 'guardian' || mapId === 'guardian_full' || mapId === 'guardian_h3') {
        // Warm room lights & cool cyan lift lights anchored to Guardian's real room/hall geometry
        if (window.GuardianLighting && this.lightingPreset === 'guardian_h3') {
          window.GuardianLighting.attachRoomLights(this.mapGroup, findLandmarkSpot, this.lightingPreset, this.gfxQuality, meshes);
        } else {
          const addRoomLight = (keywords, color, intensity, distance, yOffset = 2.6, xOff = 0, zOff = 0) => {
            const spot = findLandmarkSpot(keywords);
            if (!spot) return;
            const pl = new THREE.PointLight(color, intensity, distance, 1.35);
            pl.position.set(spot.x + xOff, spot.y + yOffset, spot.z + zOff);
            pl.castShadow = false;
            this.mapGroup.add(pl);
          };
          addRoomLight(['guardian_centerroom_floor'], 0xffdfb0, 1.75, 28, 3.0);
          addRoomLight(['guardian_floor_liftroom_a'], 0xffe2ba, 1.65, 26, 3.2);
          addRoomLight(['guardian_floor_ramp'], 0xffd7a3, 1.45, 28, 3.6);
          addRoomLight(['guardian_centerplatform_floor'], 0xd9ecde, 1.15, 26, 3.8);
          addRoomLight(['guardian_treehanger_illum'], 0xc8e4d8, 1.35, 30, 2.2);
          addRoomLight(['guardian_hall_panel'], 0xffe0b5, 1.55, 30, 2.0);
          addRoomLight(['light_circle_lift'], 0xd0e8f5, 1.35, 24, 2.4);
        }

        // Attach real grav-lift pads + core-bright volumetric cyan plasma beams on Guardian
        if (window.GuardianLighting && window.GuardianLighting.attachGravLifts) {
          this._gravLifts = window.GuardianLighting.attachGravLifts(this.mapGroup, meshes);
        } else {
          this._gravLifts = [];
        }

        // Attach instanced curved 3D tropical leaf clusters (real textures from plants_ready.glb) onto trunk ledges
        if (window.GuardianLighting && window.GuardianLighting.attachTrunkPlants) {
          window.GuardianLighting.attachTrunkPlants(this.mapGroup, meshes);
        }

        // Combine Guardian landmark spots with valid arena spots, shuffled for variety while staying well-separated
        const landmarkPads = [
          findLandmarkSpot(['guardian_glass_platform', 'guardian_centerplatform_glass']),
          findLandmarkSpot(['guardian_floor_ramp']),
          findLandmarkSpot(['guardian_centerplatform_floor']),
          findLandmarkSpot(['guardian_mancannon_trim', 'guardian_floor_a']),
          findLandmarkSpot(['guardian_minilift_floor', 'guardian_treehanger_illum']),
          findLandmarkSpot(['guardian_centerroom_floor']),
          findLandmarkSpot(['guardian_floor_liftroom_a'])
        ].filter(Boolean);
        this._guardianLandmarkPool = landmarkPads;
      } else {
        this._guardianLandmarkPool = [];
        this._gravLifts = [];
      }

      // Randomize weapon pickups, pickup pads, and Warthogs across valid distinct arena spots
      this._randomizeItemsAndVehicles(validSpawns);

      // Relocate any enemies spawned during GLB load strictly AWAY from the player (never on player's spawn!)
      if (this.enemies && this.enemies.length > 0 && validSpawns.length > 0) {
        const px = this.player ? this.player.pos.x : validSpawns[0].x;
        const pz = this.player ? this.player.pos.z : validSpawns[0].z;
        const sortedFar = [...validSpawns].sort((a, b) => Math.hypot(b.x - px, b.z - pz) - Math.hypot(a.x - px, a.z - pz));
        const farPool = sortedFar.filter((s) => Math.hypot(s.x - px, s.z - pz) >= 14.0);
        const enemyPool = farPool.length > 0 ? farPool : sortedFar.slice(0, Math.max(1, sortedFar.length - 1));
        this.enemies.forEach((e, idx) => {
          const sp = enemyPool[idx % enemyPool.length];
          const ey = e.type === 'drone' ? (sp.y + 4.5 + Math.random() * 1.5) : sp.y;
          e.yBase = ey;
          e.group.position.set(sp.x, ey, sp.z);
        });
      }
    }

    _randomizeItemsAndVehicles(spawnSpots = this.arenaSpawnPoints) {
      if (!spawnSpots || spawnSpots.length === 0) return;
      const placePad = this._placePadFn || ((pad, spot) => {
        pad.x = spot.x; pad.y = spot.y; pad.z = spot.z;
        if (pad.mesh) pad.mesh.position.set(spot.x, spot.y + 1.05, spot.z);
        if (pad.padMesh && pad.padMesh.parent) pad.padMesh.parent.position.set(spot.x, spot.y, spot.z);
      });
      const placeWeapon = this._placeWeaponFn || ((wp, spot) => {
        wp.x = spot.x; wp.y = spot.y; wp.z = spot.z;
        if (wp.mesh) wp.mesh.position.set(spot.x, spot.y + 1.05, spot.z);
        if (wp.ring && wp.ring.parent) wp.ring.parent.position.set(spot.x, spot.y, spot.z);
      });

      const shuffle = (arr) => {
        const a = [...arr];
        for (let i = a.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          const tmp = a[i]; a[i] = a[j]; a[j] = tmp;
        }
        return a;
      };

      const rawPool = [
        ...(this._guardianLandmarkPool || []),
        ...spawnSpots.slice(1)
      ];
      // Also probe a shuffled jittered spot near valid floor spots so locations vary each round
      const jitterPool = [];
      if (this.mapSpatialIndex) {
        for (const base of shuffle(spawnSpots)) {
          const jx = base.x + (Math.random() - 0.5) * 6.5;
          const jz = base.z + (Math.random() - 0.5) * 6.5;
          const fy = this.mapSpatialIndex.getFloorY(jx, jz, base.y + 3.0, 6.0);
          if (fy !== null && Math.abs(fy - base.y) <= 2.2) {
            jitterPool.push({ x: jx, y: fy, z: jz, minClear: base.minClear });
          }
        }
      }
      const candidates = [...shuffle(rawPool), ...shuffle(jitterPool)];
      const usedSpots = [{ x: spawnSpots[0].x, z: spawnSpots[0].z }];
      const pickRandomDistinct = (minDist = 6.0, fallbackIdx = 0) => {
        for (const cand of candidates) {
          if (usedSpots.every((u) => Math.hypot(u.x - cand.x, u.z - cand.z) >= minDist)) {
            usedSpots.push({ x: cand.x, z: cand.z });
            return cand;
          }
        }
        if (candidates.length > 0) {
          const cand = candidates[fallbackIdx % candidates.length];
          usedSpots.push({ x: cand.x, z: cand.z });
          return cand;
        }
        return spawnSpots[fallbackIdx % spawnSpots.length];
      };

      this.pickupPads.forEach((pad, idx) => {
        const spot = pickRandomDistinct(5.5, idx);
        if (spot) placePad(pad, spot);
      });
      this.weaponPickups.forEach((wp, idx) => {
        const spot = pickRandomDistinct(6.5, idx + 3);
        if (spot) placeWeapon(wp, spot);
      });
    }

    _mountCreekWorldMap() {
      if (this.currentMap === 'meadow' && this.assets.creekMap) {
        this._mountGlbWorldMap('meadow', this.assets.creekMap, { maxDim: 145 });
      }
    }

    buildMap(mapId) {
      this._deferredEnvAttached = false;
      this._creekMounted = false;
      this._fallbackFloor = null;
      this.mapCollisionMeshes = [];
      this.mapSpatialIndex = null;
      this.mapBounds = null;
      this.arenaSpawnPoints = [];
      this.voidKillY = -16;
      this.currentMap = isValidMapId(mapId) ? mapId : 'meadow';
      this._builtMapId = this.currentMap;
      localStorage.setItem(STORAGE_KEY_MAP, this.currentMap);
      this.clearMap();
      const radarNames = {
        meadow: 'الشلال · CREEK FALLS',
        guardian: 'جارديان · HALO GUARDIAN',
        guardian_full: 'جارديان جديد · GUARDIAN FULL',
        guardian_h3: 'جارديان H3 · HALO 3 PREVIEW',
        haven: 'هيفن · HALO HAVEN',
        arena: 'أرينا · ARENA HD',
        blockout: 'بلوك أوت · LEVEL BLOCKOUT'
      };
      if (this.radarLabel) {
        const cm = CUSTOM_MAP_REGISTRY.get(this.currentMap);
        this.radarLabel.textContent = radarNames[this.currentMap] || (cm ? `${cm.name} · CUSTOM GLB` : 'الشلال · CREEK FALLS');
      }

      const isCity = this.currentMap === 'city';
      const isArena = this.currentMap === 'arena';
      const isHaven = this.currentMap === 'haven';
      const isOrbital = this.currentMap === 'orbital';
      const isGlbWorld = !isCity;

      const isGuardian = this.currentMap === 'guardian' || this.currentMap === 'guardian_full' || this.currentMap === 'guardian_h3';
      const useGuardianH3 = isGuardian && window.GuardianLighting && this.lightingPreset === 'guardian_h3';
      const h3Preset = useGuardianH3 ? window.GuardianLighting.PRESETS.guardian_h3 : null;

      // Rich warm golden-hour skies & balanced atmospheric fog (or Halo 3 Guardian misty teal forest haze!)
      if (isCity) {
        this.worldScene.background = new THREE.Color(0x191f2c);
        this.worldScene.fog = new THREE.FogExp2(0x282630, 0.0024);
        this.addSkyDome('#0f1628', '#333044', '#8c5a44');
      } else if (isGuardian && h3Preset) {
        this.worldScene.background = new THREE.Color(h3Preset.background);
        this.worldScene.fog = new THREE.FogExp2(h3Preset.fogColor, h3Preset.fogDensity);
        this.addSkyDome(h3Preset.sky.top, h3Preset.sky.mid, h3Preset.sky.bottom);
      } else if (isGuardian) {
        this.worldScene.background = new THREE.Color(0x4c6352);
        this.worldScene.fog = new THREE.FogExp2(0x6e6f5c, 0.0014);
        this.addSkyDome('#1f3d30', '#6c7d5c', '#e6c697');
      } else if (isHaven) {
        this.worldScene.background = new THREE.Color(0x4f6880);
        this.worldScene.fog = new THREE.FogExp2(0x7c7b78, 0.00105);
        this.addSkyDome('#1d3a5c', '#6c859e', '#dfc099');
      } else if (isOrbital) {
        this.worldScene.background = new THREE.Color(0x131928);
        this.worldScene.fog = new THREE.FogExp2(0x212230, 0.0014);
        this.addSkyDome('#0a0f1d', '#242c44', '#5c4b47');
      } else if (isArena) {
        this.worldScene.background = new THREE.Color(0x3a3b46);
        this.worldScene.fog = new THREE.FogExp2(0x5b4a42, 0.00115);
        this.addSkyDome('#1c2a44', '#8a5d48', '#f0bf86');
      } else {
        this.worldScene.background = new THREE.Color(0x88a2b5);
        this.worldScene.fog = new THREE.FogExp2(0xbfa98e, 0.0015);
        this.addSkyDome('#244f7a', '#8c9eb0', '#f0c592');
      }

      // Balanced per-map exposure for crisp sunlit highlights & deep readable shadows
      if (useGuardianH3) {
        window.GuardianLighting.applyRendererConfig(this.renderer, this.gfxQuality, this.lightingPreset);
      } else {
        this.renderer.toneMappingExposure = isHaven ? 0.96 : isGuardian ? 1.06 : isOrbital ? 1.06 : isArena ? 1.04 : 0.96;
      }

      // Rich procedural PMREM environment map per map so HD metallic sci-fi panels catch realistic sky/ground reflections
      const envCacheKey = `${this.currentMap}:${this.lightingPreset}`;
      if (THREE.PMREMGenerator && this._envGeneratedFor !== envCacheKey) {
        try {
          if (useGuardianH3) {
            const rt = window.GuardianLighting.buildPMREMEnvironment(this.renderer, this.lightingPreset);
            if (rt) {
              if (this._envRT) this._envRT.dispose();
              this._envRT = rt;
              this.worldScene.environment = rt.texture;
              this._envGeneratedFor = envCacheKey;
            }
          } else {
          const envScene = new THREE.Scene();
          const ec = document.createElement('canvas');
          ec.width = 4; ec.height = 128;
          const ectx = ec.getContext('2d');
          const eg = ectx.createLinearGradient(0, 0, 0, 128);
          if (isHaven) {
            eg.addColorStop(0.0, '#1e4268');
            eg.addColorStop(0.42, '#7d9ab5');
            eg.addColorStop(0.54, '#e6cba5');
            eg.addColorStop(1.0, '#3a352f');
          } else if (isGuardian) {
            eg.addColorStop(0.0, '#2e5c4a');
            eg.addColorStop(0.42, '#92aa8e');
            eg.addColorStop(0.55, '#f0d2a2');
            eg.addColorStop(1.0, '#5a5344');
          } else if (isArena) {
            eg.addColorStop(0.0, '#2e4568');
            eg.addColorStop(0.44, '#9a7a64');
            eg.addColorStop(0.56, '#ebb982');
            eg.addColorStop(1.0, '#4a413a');
          } else if (isOrbital) {
            eg.addColorStop(0.0, '#12203a');
            eg.addColorStop(0.48, '#4e5d74');
            eg.addColorStop(0.62, '#755c4a');
            eg.addColorStop(1.0, '#1e1c1e');
          } else if (isCity) {
            eg.addColorStop(0.0, '#0e1526');
            eg.addColorStop(0.5, '#4c3e3c');
            eg.addColorStop(1.0, '#161312');
          } else {
            eg.addColorStop(0.0, '#264b70');
            eg.addColorStop(0.44, '#8b999e');
            eg.addColorStop(0.56, '#dfba8a');
            eg.addColorStop(1.0, '#322e24');
          }
          ectx.fillStyle = eg;
          ectx.fillRect(0, 0, 4, 128);
          const envTex = new THREE.CanvasTexture(ec);
          if (THREE.SRGBColorSpace) envTex.colorSpace = THREE.SRGBColorSpace;
          else if (THREE.sRGBEncoding) envTex.encoding = THREE.sRGBEncoding;
          envScene.add(new THREE.Mesh(
            new THREE.SphereGeometry(20, 12, 8),
            new THREE.MeshBasicMaterial({ map: envTex, side: THREE.BackSide })
          ));
          const pmrem = new THREE.PMREMGenerator(this.renderer);
          const rt = pmrem.fromScene(envScene, 0.03);
          if (this._envRT) this._envRT.dispose();
          this._envRT = rt;
          this.worldScene.environment = rt.texture;
          envTex.dispose();
          pmrem.dispose();
          this._envGeneratedFor = envCacheKey;
          }
        } catch (_) {}
      }

      if (useGuardianH3) {
        const rig = window.GuardianLighting.createLightingRig(this.mapGroup, this.lightingPreset, this.gfxQuality);
        if (rig) {
          this.sunLight = rig.sun;
          this._sunOffset = rig.sunOffset;
        }
      } else {
      // Hemisphere sky/ground bounce for clear shaded interiors with strong directional contrast
      this.mapGroup.add(new THREE.HemisphereLight(
        isHaven ? 0xcde2f7 : (isGuardian ? 0xd8ead6 : (isOrbital ? 0x9ab4d6 : (isCity ? 0x9aa4c2 : 0xe4e8f0))),
        isHaven ? 0x4a453f : (isGuardian ? 0x6f6956 : (isOrbital ? 0x2c2928 : (isArena ? 0x524b44 : (isCity ? 0x261f1b : 0x3d3326)))),
        isHaven ? 0.52 : (isGuardian ? 0.92 : (isOrbital ? 0.62 : (isArena ? 0.78 : (isCity ? 0.38 : 0.52))))
      ));

      // Higher-elevation directional key sun (42-47°) casting crisp architectural shadows across decks & ramps
      const sunPos = isHaven
        ? [-56, 72, -48]
        : isGuardian
          ? [-62, 74, -40]
          : isOrbital
            ? [-45, 58, 52]
            : isArena
              ? [-60, 62, -46]
              : [-72, 60, -48];
      const sun = new THREE.DirectionalLight(
        isHaven ? 0xfff0dc : (isGuardian ? 0xffe4bc : (isOrbital ? 0xddeaff : (isArena ? 0xffe0b2 : (isCity ? 0xffc078 : 0xffdfaa)))),
        isHaven ? 1.72 : (isGuardian ? 1.28 : (isOrbital ? 1.45 : (isArena ? 1.58 : (isCity ? 1.32 : 1.55))))
      );
      sun.position.set(sunPos[0], sunPos[1], sunPos[2]);
      sun.castShadow = this.gfxQuality === 'high';
      sun.shadow.mapSize.set(1024, 1024);
      sun.shadow.camera.left = -56;
      sun.shadow.camera.right = 56;
      sun.shadow.camera.top = 56;
      sun.shadow.camera.bottom = -56;
      sun.shadow.camera.near = 8;
      sun.shadow.camera.far = 240;
      sun.shadow.bias = isGuardian ? -0.0005 : -0.00035;
      sun.shadow.normalBias = isGuardian ? 0.06 : 0.04;
      sun.shadow.radius = isGuardian ? 3.5 : 2.2;
      this.mapGroup.add(sun);
      this.mapGroup.add(sun.target);
      this.sunLight = sun;
      this._sunOffset = new THREE.Vector3(sunPos[0], sunPos[1], sunPos[2]);

      // Balanced rim fill opposite the sun for strong silhouette separation on players & metallic panels
      const rim = new THREE.DirectionalLight(
        isHaven ? 0xdfb88a : (isGuardian ? 0xaec4b4 : (isOrbital ? 0xffb978 : (isArena ? 0xd4b698 : (isCity ? 0x997866 : 0xe0b282)))),
        isHaven ? 0.34 : (isGuardian ? 0.58 : (isOrbital ? 0.48 : (isArena ? 0.50 : 0.32)))
      );
      rim.position.set(-sunPos[0] * 0.85, 34, -sunPos[2] * 0.85);
      this.mapGroup.add(rim);
      if (isArena || isGuardian || isOrbital) {
        // Soft lower bounce fill so stair risers, catwalk undersides and deep alcoves stay legible
        const bounceFill = new THREE.DirectionalLight(
          isOrbital ? 0x9cb2cc : isGuardian ? 0xd6cfb8 : 0xc8d2de,
          isArena ? 0.38 : isGuardian ? 0.48 : 0.26
        );
        bounceFill.position.set(42, -16, 68);
        this.mapGroup.add(bounceFill);
      }
      }

      // Shared PBR textured architectural materials (no flat matte grey blocks!)
      const alloyWallMat = new THREE.MeshStandardMaterial({
        color: isCity ? 0x6c7a8a : 0x9aa096,
        map: this.loadTexture(isCity ? '/textures/city/wall_albedo.webp' : '/textures/meadow/wall_albedo.webp', 3, 2, true),
        normalMap: this.loadTexture(isCity ? '/textures/city/wall_normal.webp' : '/textures/meadow/wall_normal.webp', 3, 2, false),
        roughness: 0.78,
        metalness: 0.22
      });
      const deckMat = new THREE.MeshStandardMaterial({
        color: isCity ? 0x526070 : 0x6d756e,
        map: this.loadTexture(isCity ? '/textures/city/cover_albedo.webp' : '/textures/meadow/cover_albedo.webp', 4, 4, true),
        normalMap: this.loadTexture(isCity ? '/textures/city/cover_normal.webp' : '/textures/meadow/cover_normal.webp', 4, 4, false),
        roughness: 0.58,
        metalness: 0.42
      });
      const railMat = new THREE.MeshStandardMaterial({
        color: 0x333a40,
        roughness: 0.55,
        metalness: 0.6
      });
      const woodMat = new THREE.MeshStandardMaterial({
        color: 0x5e4933,
        roughness: 0.88,
        metalness: 0.05
      });

      if (isGlbWorld) {
        this._fallbackFloor = null;

        const mapCfg = {
          meadow: { key: 'creekMap', url: AVAILABLE_GLBS.creekMap, opts: { maxDim: 145 }, label: 'جاري تحميل Creek Falls...' },
          guardian: { key: 'guardianMap', url: AVAILABLE_GLBS.guardianMap, opts: { fixedScale: 0.9 }, label: 'جاري تحميل Halo Guardian (32MB)...' },
          guardian_full: { key: 'guardianFullMap', url: AVAILABLE_GLBS.guardianFullMap, opts: { fixedScale: 0.9 }, label: 'جاري تحميل Guardian Full (19MB)...' },
          guardian_h3: { key: 'guardianH3Map', url: AVAILABLE_GLBS.guardianH3Map, opts: { fixedScale: 0.9 }, label: 'جاري تحميل Guardian H3 (19MB)...' },
          haven: { key: 'havenMap', url: AVAILABLE_GLBS.havenMap, opts: { fixedScale: 0.9 }, label: 'جاري تحميل Halo Haven (9.5MB)...' },
          arena: { key: 'arenaMap', url: AVAILABLE_GLBS.arenaMap, opts: { fixedScale: 0.9 }, label: 'جاري تحميل Arena (11MB)...' },
          blockout: { key: 'blockoutMap', url: AVAILABLE_GLBS.blockoutMap, opts: { maxDim: 180 }, label: 'جاري تحميل Level Blockout (4.5MB)...' }
        }[this.currentMap] || getCustomMapMeta(this.currentMap);

        if (mapCfg) {
          if (this.assets[mapCfg.key]) {
            this._mountGlbWorldMap(this.currentMap, this.assets[mapCfg.key], mapCfg.opts);
          } else {
            if (this.assetStatusEl) this.assetStatusEl.textContent = mapCfg.label;
            const targetMapId = this.currentMap;
            this.loadModel(mapCfg.url).then((m) => {
              if (!m) {
                if (!this.disposed && this.currentMap === targetMapId && this.assetStatusEl) {
                  this.assetStatusEl.textContent = `⚠ فشل تحميل ${targetMapId}`;
                }
                return;
              }
              this.assets[mapCfg.key] = m;
              if (!this.disposed && this.currentMap === targetMapId) {
                this._mountGlbWorldMap(targetMapId, m, mapCfg.opts);
              }
            });
          }
        }

        this.addEnergyPad(0, 0, 2, 'shield');
        this.addEnergyPad(-10, 0, 12, 'ammo');
        this.addEnergyPad(10, 0, 12, 'health');
        this.addEnergyPad(-22, 0, -2, 'ammo');
        this.addEnergyPad(22, 0, -2, 'boost');
        this.addWeaponPickup(-7.5, 0, 20.5, 1);
        this.addWeaponPickup(7.5, 0, 20.5, 2);
        return;
      }

      // Ground: City map paved arena
      const floorGeo = isCity
        ? new THREE.PlaneGeometry(ARENA_HALF * 2, ARENA_HALF * 2)
        : new THREE.PlaneGeometry(ARENA_HALF * 2, ARENA_HALF * 2, 140, 140);
      floorGeo.rotateX(-Math.PI / 2);
      if (!isCity) {
        const fPos = floorGeo.attributes.position;
        for (let i = 0; i < fPos.count; i++) {
          const vx = fPos.getX(i);
          const vz = fPos.getZ(i);
          fPos.setY(i, this.getTerrainHeight(vx, vz));
        }
        floorGeo.computeVertexNormals();
      }
      const floor = new THREE.Mesh(
        floorGeo,
        isCity
          ? new THREE.MeshStandardMaterial({
              color: 0xd8e0ea,
              map: this.loadTexture('/textures/city/ground_albedo.webp', 24, 24, true),
              normalMap: this.loadTexture('/textures/city/ground_normal.webp', 24, 24, false),
              roughnessMap: this.loadTexture('/textures/city/ground_roughness.webp', 24, 24, false),
              roughness: 0.94,
              metalness: 0.14
            })
          : new THREE.MeshStandardMaterial({
              color: 0xffffff,
              map: this.loadTexture('/textures/rocky_night/diff.jpg', 34, 34, true),
              normalMap: this.loadTexture('/textures/rocky_night/normal.webp', 34, 34, false),
              normalScale: new THREE.Vector2(1.4, 1.4),
              roughnessMap: this.loadTexture('/textures/rocky_night/arm.jpg', 34, 34, false),
              displacementMap: this.loadTexture('/textures/rocky_night/disp.png', 34, 34, false),
              displacementScale: 0.28,
              displacementBias: -0.12,
              roughness: 1.0,
              metalness: 0.02
            })
      );
      floor.position.y = 0;
      floor.receiveShadow = true;
      floor.castShadow = !isCity && this.gfxQuality === 'high';
      this.mapGroup.add(floor);

      const outerGround = new THREE.Mesh(
        new THREE.PlaneGeometry(1400, 1400),
        isCity
          ? new THREE.MeshStandardMaterial({ color: 0x1c2530, roughness: 1.0 })
          : new THREE.MeshStandardMaterial({
              color: 0xffffff,
              map: this.loadTexture('/textures/rocky_night/diff.jpg', 170, 170, true),
              roughness: 0.98,
              metalness: 0.0
            })
      );
      outerGround.rotation.x = -Math.PI / 2;
      outerGround.position.y = isCity ? -0.08 : -2.2;
      this.mapGroup.add(outerGround);

      // Courtyard paved road paths (City only; Meadow uses the feathered natural dirt valley track!)
      if (isCity) {
        const pathMat = new THREE.MeshStandardMaterial({
          map: this.loadTexture(isCity ? '/textures/city/path_albedo.webp' : '/textures/meadow/path_albedo.webp', 2, 18, true),
          normalMap: this.loadTexture(isCity ? '/textures/city/path_normal.webp' : '/textures/meadow/path_normal.webp', 2, 18, false),
          roughness: 0.94
        });
        const pNS = new THREE.Mesh(new THREE.PlaneGeometry(8, ARENA_HALF * 2), pathMat);
        pNS.rotation.x = -Math.PI / 2; pNS.position.y = 0.02; this.mapGroup.add(pNS);
        const pEW = new THREE.Mesh(new THREE.PlaneGeometry(ARENA_HALF * 2, 8), pathMat);
        pEW.rotation.x = -Math.PI / 2; pEW.position.y = 0.02; this.mapGroup.add(pEW);
      }

      // Invisible perimeter bounds at ±140 (framed naturally by pine/oak forest & granite cliffs instead of ugly grey box walls!)
      const wH = 6.0, wT = 2.4, span = ARENA_HALF * 2 + wT;
      this.addSolidBox(0, -ARENA_HALF - wT / 2, span, wH, wT, isCity ? alloyWallMat : null, 0, !isCity);
      this.addSolidBox(0, ARENA_HALF + wT / 2, span, wH, wT, isCity ? alloyWallMat : null, 0, !isCity);
      this.addSolidBox(-ARENA_HALF - wT / 2, 0, wT, wH, span, isCity ? alloyWallMat : null, 0, !isCity);
      this.addSolidBox(ARENA_HALF + wT / 2, 0, wT, wH, span, isCity ? alloyWallMat : null, 0, !isCity);

      if (isCity) {
        // City map retains urban multi-level hangars, overlooks & catwalks
        this.addHangarBuilding(-38, -6, 16, 26, 4.6, 's', alloyWallMat, deckMat, railMat, 0x38e0ff);
        this.addHangarBuilding(38, -6, 16, 26, 4.6, 's', alloyWallMat, deckMat, railMat, 0xffb84d);
        this.addWalkableDeck(0, -38, 34, 14, 4.6, 0.55, deckMat);
        [[-15, -32], [15, -32], [-6, -32], [6, -32], [-15, -44], [15, -44]].forEach(([px, pz]) => {
          this.addSolidBox(px, pz, 1.8, 4.2, 1.8, alloyWallMat, 0);
        });
        this.addSolidBox(-11, -31.4, 11, 1.15, 0.7, alloyWallMat, 4.6);
        this.addSolidBox(11, -31.4, 11, 1.15, 0.7, alloyWallMat, 4.6);
        this.addRamp(-22, -38, 3.6, 11.5, 0, 4.6, 'x', 1, deckMat);
        this.addRamp(22, -38, 3.6, 11.5, 0, 4.6, 'x', -1, deckMat);
        this.addCatwalkBridge(-30, -16, -17, -34, 4.6, 3.2, deckMat, railMat);
        this.addCatwalkBridge(30, -16, 17, -34, 4.6, 3.2, deckMat, railMat);
      } else {
        // Clean open Meadow valley (no random extra ruin/base clutter)
      }

      // Mounted Auto-Turret Landmark
      if (this.assets.turret) {
        const tObj = this.normalizeClone(this.assets.turret, { height: 3.8, alignBottom: true });
        tObj.position.set(0, 0, -34);
        this.mapGroup.add(tObj);
        this.addSolidBox(0, -34, 4.2, 3.8, 4.2, null, 0, true);
        this.centerTurret = tObj;
      }

      // === CENTRAL COURTYARD & OUTER FLANK MINT CC0 COVER ===
      const coverUrl = isCity ? AVAILABLE_GLBS.coverJersey : AVAILABLE_GLBS.coverHeavy;
      [[0, -12, 0], [0, 14, 0], [-14, 0, Math.PI / 2], [14, 0, Math.PI / 2], [-18, -22, 0.3], [18, -22, -0.3],
       [0, -52, 0], [0, 62, 0], [-66, 0, Math.PI / 2], [66, 0, Math.PI / 2]].forEach(([x, z, rot]) => {
        this.placePropGLB(coverUrl, x, z, { maxDim: 5.4, placeRotY: rot },
          Math.abs(rot - Math.PI / 2) < 0.2 ? { sx: 1.5, sy: 1.85, sz: 5.2 } : { sx: 5.2, sy: 1.85, sz: 1.5 });
      });

      [[-10, 26, 0.15], [10, 26, -0.15], [-24, 18, 0.4], [24, 18, -0.4], [-10, -24, 0], [10, -24, 0],
       [-58, -24, 0.2], [58, -24, -0.2], [-58, 24, -0.2], [58, 24, 0.2],
       [-28, 42, 0.1], [28, 42, -0.1], [-28, -56, 0], [28, -56, 0]].forEach(([x, z, rot]) => {
        this.placePropGLB(AVAILABLE_GLBS.sandbags, x, z, { maxDim: 4.9, placeRotY: rot },
          { sx: 3.9, sy: 1.38, sz: 2.05 });
      });

      [[-20, 4], [20, 4], [-22, -6], [22, -6], [-8, 34], [8, 34], [-42, 26], [42, 26]].forEach(([x, z]) => {
        this.placePropGLB(AVAILABLE_GLBS.crates, x, z, { height: 2.1, placeRotY: Math.random() * Math.PI },
          { sx: 2.2, sy: 2.1, sz: 2.2 });
      });

      // === ZONE 7: NATURAL FEATHERED DIRT TRACK THROUGH THE ALPINE VALLEY (Zero hard rectangular road edges!) ===
      if (!isCity) {
        const rc = document.createElement('canvas');
        rc.width = 256; rc.height = 256;
        const rctx = rc.getContext('2d');
        const rg = rctx.createLinearGradient(0, 0, 256, 0);
        rg.addColorStop(0.0, 'rgba(138, 118, 92, 0.0)');
        rg.addColorStop(0.18, 'rgba(138, 118, 92, 0.72)');
        rg.addColorStop(0.32, 'rgba(110, 92, 70, 0.92)'); // left wheel rut
        rg.addColorStop(0.50, 'rgba(148, 132, 104, 0.78)'); // grassy center strip
        rg.addColorStop(0.68, 'rgba(110, 92, 70, 0.92)'); // right wheel rut
        rg.addColorStop(0.82, 'rgba(138, 118, 92, 0.72)');
        rg.addColorStop(1.0, 'rgba(138, 118, 92, 0.0)');
        rctx.fillStyle = rg;
        rctx.fillRect(0, 0, 256, 256);
        // Subtle gravel speckle
        for (let i = 0; i < 650; i++) {
          const rx = 38 + Math.random() * 180;
          const ry = Math.random() * 256;
          rctx.fillStyle = Math.random() < 0.5 ? 'rgba(85,72,56,0.22)' : 'rgba(195,180,152,0.18)';
          rctx.fillRect(rx, ry, 2 + Math.random() * 3, 2 + Math.random() * 4);
        }
        const dirtTex = new THREE.CanvasTexture(rc);
        dirtTex.wrapS = THREE.ClampToEdgeWrapping;
        dirtTex.wrapT = THREE.RepeatWrapping;
        dirtTex.repeat.set(1, 24);
        if (THREE.sRGBEncoding) dirtTex.encoding = THREE.sRGBEncoding;
        this.localTextures.add(dirtTex);

        const roadMat = new THREE.MeshStandardMaterial({
          map: dirtTex,
          transparent: true,
          depthWrite: false,
          roughness: 0.96,
          metalness: 0.02
        });
        // Terrain-conforming dirt track (subdivided & height-snapped to 3D hills!)
        const addRoad = (x, z, sx, sz, rotY = 0) => {
          const rGeo = new THREE.PlaneGeometry(sx, sz, 6, 80);
          rGeo.rotateX(-Math.PI / 2);
          const cosR = Math.cos(rotY), sinR = Math.sin(rotY);
          const rPos = rGeo.attributes.position;
          for (let i = 0; i < rPos.count; i++) {
            const lx = rPos.getX(i), lz = rPos.getZ(i);
            const wx = x + lx * cosR + lz * sinR;
            const wz = z - lx * sinR + lz * cosR;
            rPos.setXYZ(i, wx, this.getTerrainHeight(wx, wz) + 0.06, wz);
          }
          rGeo.computeVertexNormals();
          const r = new THREE.Mesh(rGeo, roadMat);
          r.receiveShadow = true;
          this.mapGroup.add(r);
        };
        addRoad(0, 0, 9.2, 260, 0.08);
        addRoad(0, 8, 7.2, 220, Math.PI / 2 - 0.06);
      }

      this.addEnergyPad(-82, 0, -78, 'health');
      this.addEnergyPad(82, 0, -78, 'ammo');
      this.addEnergyPad(-82, 0, 78, 'shield');
      this.addEnergyPad(82, 0, 78, 'boost');
      this.addEnergyPad(-104, 0, 0, 'ammo');
      this.addEnergyPad(104, 0, 0, 'health');

      [[-52, -98], [52, -98], [-52, 98], [52, 98], [-118, -48], [118, -48], [-118, 48], [118, 48]].forEach(([rx, rz]) => {
        this.placePropGLB(AVAILABLE_GLBS.boulder, rx, rz, { height: 5.5 + Math.random() * 2.5, placeRotY: Math.random() * Math.PI },
          { sx: 5.2, sy: 5.0, sz: 5.2 });
      });
      [[-68, -22], [68, -22], [-68, 22], [68, 22], [-34, 86], [34, 86], [-34, -86], [34, -86]].forEach(([bx, bz]) => {
        this.placePropGLB(AVAILABLE_GLBS.barrels, bx, bz, { height: 1.65, placeRotY: Math.random() * Math.PI },
          { sx: 1.5, sy: 1.65, sz: 1.5 });
      });

      // High-detail Mint CC0 Bunkers (19.7k tris) & Military Barracks (19k tris)
      if (!isCity && this.assets.bunkerHd) {
        [
          [-46, -112, 0],
          [46, -112, Math.PI],
          [-118, -98, 0.3],
          [118, -98, -0.3]
        ].forEach(([bx, bz, rotY]) => {
          const bObj = this.normalizeClone(this.assets.bunkerHd, { height: 7.4, rotY, alignBottom: true, castShadow: true, receiveShadow: true });
          bObj.position.set(bx, 0, bz);
          this.mapGroup.add(bObj);
          const rot90 = Math.abs(Math.sin(rotY)) > 0.5;
          this.addSolidBox(bx, bz, rot90 ? 10.0 : 12.6, 7.4, rot90 ? 12.6 : 10.0, null, 0, true);
        });
      }
      if (!isCity && this.assets.barracksHd) {
        [
          [-62, 54, Math.PI * 0.5],
          [62, 54, -Math.PI * 0.5]
        ].forEach(([bx, bz, rotY]) => {
          const bObj = this.normalizeClone(this.assets.barracksHd, { height: 8.6, rotY, alignBottom: true, castShadow: true, receiveShadow: true });
          bObj.position.set(bx, 0, bz);
          this.mapGroup.add(bObj);
          this.addSolidBox(bx, bz, 12.0, 8.6, 14.0, null, 0, true);
        });
      }
      if (!isCity && this.assets.catwalkHd) {
        [
          [-26, -24, 0],
          [26, -24, 0],
          [-48, 26, Math.PI / 2],
          [48, 26, Math.PI / 2]
        ].forEach(([cx, cz, rotY]) => {
          const cObj = this.normalizeClone(this.assets.catwalkHd, { rotY, alignBottom: true, castShadow: true, receiveShadow: true });
          cObj.position.set(cx, 0, cz);
          this.mapGroup.add(cObj);
        });
      }

      // Watchtowers perched on expanded perimeter ridge (use HD GLB watchtower when available)
      if (!isCity && this.assets.watchtowerHd) {
        [[-74, -72, Math.PI * 0.25], [74, -72, -Math.PI * 0.25], [-74, 72, Math.PI * 0.75], [74, 72, -Math.PI * 0.75]].forEach(([tx, tz, rotY]) => {
          const wObj = this.normalizeClone(this.assets.watchtowerHd, { rotY, alignBottom: true, castShadow: true, receiveShadow: true });
          wObj.position.set(tx, 0, tz);
          this.mapGroup.add(wObj);
          this.addSolidBox(tx, tz, 5.0, 9.98, 5.0, null, 0, true);
        });
      } else {
        this.addWatchtower(-74, -72, 9.2, woodMat, railMat);
        this.addWatchtower(74, -72, 9.8, woodMat, railMat);
        this.addWatchtower(-74, 72, 8.6, woodMat, railMat);
        this.addWatchtower(74, 72, 8.6, woodMat, railMat);
      }

      // Distant mountains (City only; Meadow uses the Qwantani Night 4K starry horizon!)
      if (isCity) {
        this.addMountainRidges(0x263547, 0x3b4d63);
      }

      // Surrounding HD pine & oak trees along courtyard edges & perimeter
      if (!isCity) {
        const courtyardPines = [
          [-24, -14], [24, -14], [-28, 12], [28, 12], [-18, 32], [18, 32],
          [-56, -18], [56, -18], [-56, 8], [56, 8], [-16, -66], [16, -66],
          [-70, -34], [70, -34], [-70, 34], [70, 34], [-36, 70], [36, 70]
        ];
        if (this.assets.pineHd) {
          courtyardPines.forEach(([px, pz]) => {
            const pObj = this.normalizeClone(this.assets.pineHd, {
              height: 6.8 + Math.random() * 3.4,
              rotY: Math.random() * Math.PI * 2,
              alignBottom: true,
              castShadow: true,
              receiveShadow: true
            });
            pObj.position.set(px, this.getTerrainHeight(px, pz) - 0.18, pz);
            this.mapGroup.add(pObj);
          });
        }
        for (let i = 0; i < 56; i++) {
          const a = (i / 56) * Math.PI * 2;
          const dist = 92 + (i % 3) * 10;
          const tpl = this.assets.pineHd;
          if (tpl && i % 3 !== 0) {
            const pObj = this.normalizeClone(tpl, {
              height: 9.5 + (i % 4) * 2.8,
              rotY: a * 1.3,
              alignBottom: true,
              castShadow: false,
              receiveShadow: true
            });
            const tx = Math.cos(a) * dist, tz = Math.sin(a) * dist;
            pObj.position.set(tx, this.getTerrainHeight(tx, tz) - 0.25, tz);
            this.mapGroup.add(pObj);
          } else {
            const url = i % 3 === 0 ? AVAILABLE_GLBS.oak : AVAILABLE_GLBS.pine;
            this.placePropGLB(url, Math.cos(a) * dist, Math.sin(a) * dist, { height: 9.5 + (i % 4) * 2.8, placeRotY: a });
          }
        }
      }

      // Energy Pickup Pads (Central Courtyard + Hangar roofs + North Bunker)
      this.addEnergyPad(0, 0, 2, 'shield');
      this.addEnergyPad(-10, 0, 12, 'ammo');
      this.addEnergyPad(10, 0, 12, 'health');
      this.addEnergyPad(-22, 0, -2, 'ammo');
      this.addEnergyPad(22, 0, -2, 'shield');
      this.addEnergyPad(-38, 4.6, -6, 'boost');
      this.addEnergyPad(38, 4.6, -6, 'ammo');

      // Single-weapon pickup stations (walk near & press E / tap EQUIP)
      this.addWeaponPickup(-7.5, 0, 20.5, 1); // Shotgun (west courtyard clear of sandbags)
      this.addWeaponPickup(7.5, 0, 20.5, 2);  // Railgun (east courtyard clear of sandbags)
      this.addWeaponPickup(0, 4.6, -34, 2); // Railgun (north bunker overlook)
      this.addWeaponPickup(-38, 4.6, -2, 1); // Shotgun (west hangar roof)
      this.addEnergyPad(0, 4.6, -34, 'boost');
    }

    // --- Enemy Archetypes (Zero debug circles, crisp screen-space health bars) ---
    _buildSpiderWalkerMesh() {
      const g = new THREE.Group();
      const armorMat = new THREE.MeshStandardMaterial({ color: 0x3b424c, metalness: 0.65, roughness: 0.35 });
      const accentMat = new THREE.MeshStandardMaterial({ color: 0xd97706, metalness: 0.4, roughness: 0.45 });
      const eyeMat = new THREE.MeshBasicMaterial({ color: 0xff3b5c });

      const body = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.7, 1.8), armorMat);
      body.position.y = 1.15;
      body.castShadow = this.gfxQuality === 'high';
      g.add(body);

      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.65, 0.8, 0.42, 6), accentMat);
      cap.position.set(0, 1.62, -0.05);
      g.add(cap);

      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 10), eyeMat);
      eye.position.set(0, 1.2, 0.9);
      g.add(eye);

      const legs = [];
      const legOffsets = [[-0.85, 0.65], [0.85, 0.65], [-0.85, -0.65], [0.85, -0.65]];
      legOffsets.forEach(([ox, oz]) => {
        const legPivot = new THREE.Group();
        legPivot.position.set(ox, 1.05, oz);
        const upper = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.2, 0.95), armorMat);
        upper.position.set(ox > 0 ? 0.35 : -0.35, 0.1, 0);
        upper.rotation.y = ox > 0 ? Math.PI / 2 : -Math.PI / 2;
        legPivot.add(upper);

        const lower = new THREE.Mesh(new THREE.BoxGeometry(0.16, 1.2, 0.16), armorMat);
        lower.position.set(ox > 0 ? 0.78 : -0.78, -0.45, 0);
        lower.rotation.z = ox > 0 ? -0.18 : 0.18;
        legPivot.add(lower);
        g.add(legPivot);
        legs.push(legPivot);
      });
      g.userData.legs = legs;
      return g;
    }

    _attachQuadRotors(droneGroup) {
      const rotors = [];
      const ringMat = new THREE.MeshBasicMaterial({ color: 0x38e0ff, side: THREE.DoubleSide });
      const ductMat = new THREE.MeshStandardMaterial({ color: 0x475569, metalness: 0.6, roughness: 0.35 });
      const positions = [
        [-0.92, 0.18, 0.86],
        [0.92, 0.18, 0.86],
        [-0.92, 0.18, -0.86],
        [0.92, 0.18, -0.86]
      ];
      if (!this._rotorGeo) {
        const flat = new THREE.Matrix4().makeRotationX(Math.PI / 2);
        this._rotorGeo = {
          duct: new THREE.TorusGeometry(0.46, 0.06, 6, 14).applyMatrix4(flat),
          ring: new THREE.RingGeometry(0.35, 0.42, 14).applyMatrix4(flat),
          blade: new THREE.BoxGeometry(0.76, 0.02, 0.09)
        };
        for (const k of Object.values(this._rotorGeo)) SHARED_GEOS.add(k);
      }
      // One draw call for the 4 ducts and one for the 4 rings
      const ducts = new THREE.InstancedMesh(this._rotorGeo.duct, ductMat, 4);
      const rings = new THREE.InstancedMesh(this._rotorGeo.ring, ringMat, 4);
      const bladeMat = new THREE.MeshBasicMaterial({ color: 0xcfe8ff, transparent: true, opacity: 0.75 });
      const at = new THREE.Matrix4();
      positions.forEach(([rx, ry, rz], idx) => {
        at.makeTranslation(rx, ry, rz);
        ducts.setMatrixAt(idx, at);
        rings.setMatrixAt(idx, at);
        const blade = new THREE.Mesh(this._rotorGeo.blade, bladeMat);
        blade.position.set(rx, ry, rz);
        blade.userData.blade = blade;
        droneGroup.add(blade);
        rotors.push(blade);
      });
      ducts.frustumCulled = rings.frustumCulled = false;
      droneGroup.add(ducts, rings);
      return rotors;
    }

    _attachWalkShader(obj, { strideAmp = 0.44, bobAmp = 0.055, torsoTwist = 0.14, hipRatio = 0.48 } = {}) {
      const uniforms = {
        uWalkPhase: { value: 0 },
        uWalkAmp: { value: 0 },
        uStrideAmp: { value: strideAmp },
        uBobAmp: { value: bobAmp },
        uTorsoTwist: { value: torsoTwist },
        uMinY: { value: -1.0 },
        uMaxY: { value: 1.0 },
        uHipY: { value: 0.0 }
      };
      obj.traverse((child) => {
        if (!child.isMesh || !child.geometry || !child.material) return;
        if (!child.geometry.boundingBox) child.geometry.computeBoundingBox();
        const bb = child.geometry.boundingBox;
        if (bb) {
          uniforms.uMinY.value = bb.min.y;
          uniforms.uMaxY.value = bb.max.y;
          uniforms.uHipY.value = bb.min.y + (bb.max.y - bb.min.y) * hipRatio;
        }
        const mat = child.material;
        mat.customProgramCacheKey = () => 'fajr-biped-walk-v1';
        mat.onBeforeCompile = (shader) => {
          shader.uniforms.uWalkPhase = uniforms.uWalkPhase;
          shader.uniforms.uWalkAmp = uniforms.uWalkAmp;
          shader.uniforms.uStrideAmp = uniforms.uStrideAmp;
          shader.uniforms.uBobAmp = uniforms.uBobAmp;
          shader.uniforms.uTorsoTwist = uniforms.uTorsoTwist;
          shader.uniforms.uMinY = uniforms.uMinY;
          shader.uniforms.uMaxY = uniforms.uMaxY;
          shader.uniforms.uHipY = uniforms.uHipY;
          shader.vertexShader = `
            uniform float uWalkPhase;
            uniform float uWalkAmp;
            uniform float uStrideAmp;
            uniform float uBobAmp;
            uniform float uTorsoTwist;
            uniform float uMinY;
            uniform float uMaxY;
            uniform float uHipY;
          ` + shader.vertexShader;
          shader.vertexShader = shader.vertexShader.replace(
            '#include <begin_vertex>',
            `
            #include <begin_vertex>
            if (uWalkAmp > 0.001) {
              float hSpan = max(0.001, uMaxY - uMinY);
              float ny = clamp((transformed.y - uMinY) / hSpan, 0.0, 1.0);
              // Leg stride below hip
              float legW = smoothstep(0.50, 0.34, ny);
              float sideSign = smoothstep(-0.04, 0.04, transformed.x) * 2.0 - 1.0;
              float swing = sin(uWalkPhase) * sideSign;
              float legAngle = swing * uStrideAmp * uWalkAmp * legW;
              float dy = transformed.y - uHipY;
              float dz = transformed.z;
              float cs = cos(legAngle);
              float sn = sin(legAngle);
              transformed.y = uHipY + dy * cs - dz * sn;
              transformed.z = dy * sn + dz * cs;
              // Foot lift during forward swing
              float footW = smoothstep(0.28, 0.02, ny);
              transformed.y += max(0.0, swing) * hSpan * 0.06 * uWalkAmp * footW;
              // Upper body counter-twist & sprint lean
              float torsoW = smoothstep(0.46, 0.72, ny);
              float twist = -sin(uWalkPhase) * uTorsoTwist * uWalkAmp * torsoW;
              float tcs = cos(twist);
              float tsn = sin(twist);
              float tx = transformed.x;
              float tz = transformed.z;
              transformed.x = tx * tcs - tz * tsn;
              transformed.z = tx * tsn + tz * tcs;
              transformed.z += max(0.0, transformed.y - uHipY) * 0.09 * uWalkAmp * torsoW;
              // Whole-body vertical walk bob
              transformed.y += abs(sin(uWalkPhase)) * hSpan * uBobAmp * uWalkAmp;
            }
            `
          );
        };
        mat.needsUpdate = true;
      });
      return uniforms;
    }

    _extractBipedRig(root) {
      const pelvis = root.getObjectByName('Pelvis') || null;
      return {
        pelvis,
        pelvisBaseY: pelvis ? pelvis.position.y : 0,
        torso: root.getObjectByName('Torso') || root.getObjectByName('Torso_Head') || root.getObjectByName('Scout_Torso') || null,
        head: root.getObjectByName('Head') || null,
        armL: root.getObjectByName('Arm_L') || null,
        armR: root.getObjectByName('Arm_R') || null,
        weaponMount: root.getObjectByName('Weapon_Mount') || null,
        legL: root.getObjectByName('Leg_L') || root.getObjectByName('Scout_Leg_L') || null,
        shinL: root.getObjectByName('Shin_L') || null,
        legR: root.getObjectByName('Leg_R') || root.getObjectByName('Scout_Leg_R') || null,
        shinR: root.getObjectByName('Shin_R') || null
      };
    }

    _animateArticulatedBiped(rig, walkPhase, walkAmp, { onGround = true, aimPitch = 0, recoil = 0, strafeLean = 0, strideAmp = 0.68 } = {}) {
      if (!rig) return;
      const clampedPitch = Math.max(-0.55, Math.min(0.55, aimPitch));
      if (!onGround) {
        if (rig.legL) rig.legL.rotation.x = -0.44;
        if (rig.shinL) rig.shinL.rotation.x = 0.78;
        if (rig.legR) rig.legR.rotation.x = 0.30;
        if (rig.shinR) rig.shinR.rotation.x = 0.58;
        if (rig.torso) {
          rig.torso.rotation.x = 0.16;
          rig.torso.rotation.y = 0;
          rig.torso.rotation.z = strafeLean;
        }
      } else {
        const swing = Math.sin(walkPhase);
        const cosP = Math.cos(walkPhase);
        if (rig.legL) rig.legL.rotation.x = swing * strideAmp * walkAmp;
        if (rig.legR) rig.legR.rotation.x = -swing * strideAmp * walkAmp;
        // Real knee flexion during leg lift/back-swing
        if (rig.shinL) rig.shinL.rotation.x = Math.max(0, -cosP) * 0.92 * walkAmp;
        if (rig.shinR) rig.shinR.rotation.x = Math.max(0, cosP) * 0.92 * walkAmp;
        if (rig.pelvis) {
          rig.pelvis.position.y = rig.pelvisBaseY + Math.abs(cosP) * 0.055 * walkAmp;
        }
        if (rig.torso) {
          rig.torso.rotation.x = 0.13 * walkAmp + Math.sin(this.animTime * 2.4) * 0.015 * (1 - walkAmp);
          rig.torso.rotation.y = -swing * 0.16 * walkAmp;
          rig.torso.rotation.z = strafeLean;
        }
        if (rig.armR) {
          rig.armR.rotation.x = -0.14 - clampedPitch * 0.55 - recoil * 0.9 + swing * 0.10 * walkAmp;
        }
        if (rig.armL) {
          rig.armL.rotation.x = -0.12 - clampedPitch * 0.45 - swing * 0.18 * walkAmp;
        }
      }
      if (rig.head) {
        rig.head.rotation.x = -clampedPitch * 0.55;
      }
    }

    _animateCrispBodyMotion(visualRoot, handGun, walkPhase, walkAmp, { onGround = true, aimPitch = 0, recoil = 0, strafeLean = 0 } = {}) {
      if (!visualRoot) return;
      if (!onGround) {
        visualRoot.position.y = 0.08;
        visualRoot.rotation.x = 0.14;
        visualRoot.rotation.y = 0;
        visualRoot.rotation.z = strafeLean;
      } else {
        const swing = Math.sin(walkPhase);
        const stepBounce = Math.abs(Math.cos(walkPhase));
        visualRoot.position.y = stepBounce * 0.085 * walkAmp;
        visualRoot.rotation.x = 0.12 * walkAmp - recoil * 0.35;
        visualRoot.rotation.y = swing * 0.075 * walkAmp;
        visualRoot.rotation.z = strafeLean + swing * 0.045 * walkAmp;
      }
      if (handGun) {
        handGun.rotation.x = Math.max(-0.5, Math.min(0.5, -aimPitch * 0.6)) - recoil * 0.65;
        handGun.position.y = 1.26 + (onGround ? Math.abs(Math.cos(walkPhase)) * 0.07 * walkAmp : 0.06);
      }
    }

    handleInteract() {
      if (!this.player || this.player.alive === false) return;
      if (this.nearbyWeaponPickup) {
        this.equipNearbyWeapon();
      }
    }

    _setAvatarVehicleVariant(avatar, weaponIdx = 0) {
      if (!avatar || !avatar.handWeapons) return;
      const idx = Math.max(0, Math.min(2, weaponIdx | 0));
      avatar.activeVariantIdx = idx;
      for (let i = 0; i < avatar.handWeapons.length; i++) {
        if (avatar.handWeapons[i]) avatar.handWeapons[i].visible = (i === idx);
      }
    }

    _cloneSkinnedObject(source) {
      // Proper deep clone for THREE.SkinnedMesh so each player instance has an independent Skeleton & bones
      const sourceLookup = new Map();
      const cloneLookup = new Map();
      const clone = source.clone(true);

      const walkPair = (a, b) => {
        sourceLookup.set(b, a);
        cloneLookup.set(a, b);
        if (a.children && b.children) {
          const n = Math.min(a.children.length, b.children.length);
          for (let i = 0; i < n; i++) walkPair(a.children[i], b.children[i]);
        }
      };
      walkPair(source, clone);

      clone.traverse((node) => {
        if (!node.isSkinnedMesh) return;
        const srcMesh = sourceLookup.get(node);
        if (!srcMesh || !srcMesh.skeleton) return;
        const newBones = srcMesh.skeleton.bones.map((b) => cloneLookup.get(b) || b);
        const newInvs = srcMesh.skeleton.boneInverses.map((m) => m.clone());
        node.bind(new THREE.Skeleton(newBones, newInvs), srcMesh.bindMatrix.clone());
        node.frustumCulled = false;
      });
      return clone;
    }

    _extractMasterChiefRig(root) {
      // Three.js GLTFLoader sanitizes node names (strips '.' dots, e.g. 'thigh.L_58' -> 'thighL_58', 'spine.003_49' -> 'spine003_49')
      const byNorm = new Map();
      root.traverse((obj) => {
        if (!obj.name) return;
        byNorm.set(obj.name, obj);
        byNorm.set(obj.name.replace(/[^a-zA-Z0-9_]/g, ''), obj);
      });
      const find = (nm) => byNorm.get(nm) || byNorm.get(nm.replace(/[^a-zA-Z0-9_]/g, '')) || null;
      const boneNames = {
        pelvis: 'spine_64',
        spine1: 'spine.001_51',
        spine2: 'spine.002_50',
        torso: 'spine.003_49',
        head: 'spine.006_0',
        shoulderL: 'shoulder.L_25',
        upperArmL: 'upper_arm.L_24',
        forearmL: 'forearm.L_23',
        shoulderR: 'shoulder.R_48',
        upperArmR: 'upper_arm.R_47',
        forearmR: 'forearm.R_46',
        thighL: 'thigh.L_58',
        shinL: 'shin.L_57',
        footL: 'foot.L_56',
        thighR: 'thigh.R_63',
        shinR: 'shin.R_62',
        footR: 'foot.R_61'
      };
      const rig = {
        isMasterChief: true,
        bones: {},
        state: {
          blendWalk: 0,
          blendSprint: 0,
          blendAir: 0,
          landSquash: 0,
          phase: 0,
          fwdFactor: 1,
          strafeRoll: 0
        }
      };
      root.updateMatrixWorld(true);
      const rootInvQ = new THREE.Quaternion();
      root.getWorldQuaternion(rootInvQ).invert();
      for (const [key, bName] of Object.entries(boneNames)) {
        const b = find(bName);
        if (!b) continue;
        const parentWorldQ = new THREE.Quaternion();
        if (b.parent) b.parent.getWorldQuaternion(parentWorldQ);
        const charToLocalQ = parentWorldQ.clone().premultiply(rootInvQ).invert();
        rig.bones[key] = {
          node: b,
          restQ: b.quaternion.clone(),
          restPos: b.position.clone(),
          charToLocalQ
        };
      }
      return rig;
    }

    _rotateBoneInCharSpace(entry, eulerX, eulerY, eulerZ) {
      if (!entry) return;
      const dqChar = new THREE.Quaternion().setFromEuler(new THREE.Euler(eulerX, eulerY, eulerZ, 'YXZ'));
      const c = entry.charToLocalQ;
      const dqLocal = c.clone().multiply(dqChar).multiply(c.clone().invert());
      entry.node.quaternion.copy(dqLocal).multiply(entry.restQ);
    }

    _samplePeriodicCurve(keys, t) {
      // Smooth periodic cubic Hermite (Catmull-Rom) interpolation across [0, 1)
      const n = keys.length;
      const u = (((t % 1) + 1) % 1) * n;
      const i1 = Math.floor(u) % n;
      const f = u - Math.floor(u);
      const i0 = (i1 - 1 + n) % n;
      const i2 = (i1 + 1) % n;
      const i3 = (i1 + 2) % n;
      const p0 = keys[i0], p1 = keys[i1], p2 = keys[i2], p3 = keys[i3];
      const f2 = f * f, f3 = f2 * f;
      return 0.5 * (
        (2 * p1) +
        (-p0 + p2) * f +
        (2 * p0 - 5 * p1 + 4 * p2 - p3) * f2 +
        (-p0 + 3 * p1 - 3 * p2 + p3) * f3
      );
    }

    _animateMasterChiefRig(avatar, walkPhase, walkAmp, { onGround = true, aimPitch = 0, recoil = 0, strafeLean = 0, sprinting = false, velY = 0, fwdDot = 1, dt = 0.016 } = {}) {
      const b = avatar.rig && avatar.rig.bones;
      const st = avatar.rig && avatar.rig.state;
      if (!b || !st) return;

      const sm = (k) => 1 - Math.exp(-k * Math.max(0.001, dt));
      const wasAir = st.blendAir > 0.45;
      const targetWalk = onGround ? Math.min(1, walkAmp) : 0;
      const targetSprint = onGround && sprinting ? Math.min(1, walkAmp) : 0;
      const targetAir = onGround ? 0 : 1;

      st.blendWalk = THREE.MathUtils.lerp(st.blendWalk, targetWalk, sm(11));
      st.blendSprint = THREE.MathUtils.lerp(st.blendSprint, targetSprint, sm(9));
      st.blendAir = THREE.MathUtils.lerp(st.blendAir, targetAir, sm(onGround ? 14 : 10));
      st.fwdFactor = THREE.MathUtils.lerp(st.fwdFactor, fwdDot >= -0.15 ? 1 : -1, sm(10));
      st.strafeRoll = THREE.MathUtils.lerp(st.strafeRoll, strafeLean, sm(10));

      // Trigger real knee-bend landing squash when touching down from a jump
      if (wasAir && onGround) st.landSquash = 1.0;
      st.landSquash = THREE.MathUtils.lerp(st.landSquash, 0, sm(9.5));

      // Normalize gait cycle phase 0..1 (reverses smoothly when backpedaling)
      const cycleFreq = st.blendSprint > 0.3 ? 1.55 : 1.02;
      const phaseRate = onGround ? (0.45 + 0.55 * st.blendWalk) * cycleFreq * st.fwdFactor : 0;
      st.phase = (((st.phase + phaseRate * dt) % 1) + 1) % 1;
      const tL = st.phase;
      const tR = (st.phase + 0.5) % 1;

      // Real biomechanical 8-phase human gait curves:
      // 0: Heel Contact | 1: Down/Load | 2: Mid-Stance | 3: Heel-Off | 4: Toe-Off | 5: Early Swing | 6: Passing/High Knee | 7: Late Swing Reach
      const WALK_THIGH = [-0.46, -0.34, -0.02, 0.24, 0.38, 0.14, -0.26, -0.52];
      const WALK_KNEE  = [ 0.14,  0.34,  0.10, 0.08, 0.42, 0.94,  0.86,  0.22];
      const WALK_FOOT  = [-0.20,  0.04,  0.02, 0.18, 0.42, 0.16, -0.18, -0.22];

      const RUN_THIGH  = [-0.74, -0.52, -0.05, 0.34, 0.62, 0.22, -0.52, -0.84];
      const RUN_KNEE   = [ 0.24,  0.54,  0.22, 0.20, 0.68, 1.48,  1.26,  0.34];
      const RUN_FOOT   = [-0.22,  0.06,  0.02, 0.26, 0.56, 0.24, -0.24, -0.20];

      const mix = (a, c, k) => a + (c - a) * k;
      const sp = st.blendSprint;
      const w = st.blendWalk;
      const air = st.blendAir;
      const breath = Math.sin(this.animTime * 2.0);
      const clampedPitch = Math.max(-0.55, Math.min(0.55, aimPitch));

      // Grounded gait angles for Left & Right legs
      let thighL = mix(this._samplePeriodicCurve(WALK_THIGH, tL), this._samplePeriodicCurve(RUN_THIGH, tL), sp) * w;
      let kneeL  = mix(this._samplePeriodicCurve(WALK_KNEE,  tL), this._samplePeriodicCurve(RUN_KNEE,  tL), sp) * w;
      let footL  = mix(this._samplePeriodicCurve(WALK_FOOT,  tL), this._samplePeriodicCurve(RUN_FOOT,  tL), sp) * w;

      let thighR = mix(this._samplePeriodicCurve(WALK_THIGH, tR), this._samplePeriodicCurve(RUN_THIGH, tR), sp) * w;
      let kneeR  = mix(this._samplePeriodicCurve(WALK_KNEE,  tR), this._samplePeriodicCurve(RUN_KNEE,  tR), sp) * w;
      let footR  = mix(this._samplePeriodicCurve(WALK_FOOT,  tR), this._samplePeriodicCurve(RUN_FOOT,  tR), sp) * w;

      // Subtle idle athletic stance when standing still
      const idle = Math.max(0, 1 - w);
      thighL += idle * -0.05;
      kneeL  += idle *  0.09;
      footL  += idle * -0.04;
      thighR += idle *  0.04;
      kneeR  += idle *  0.07;
      footR  += idle * -0.06;

      // Smooth airborne jump pose (takeoff push -> apex tuck -> fall reach)
      const airT = Math.max(-1, Math.min(1, velY / 8.0));
      const jThighL = mix(-0.42, -0.78, Math.max(0, airT));
      const jKneeL  = mix( 0.56,  1.15, Math.max(0, airT));
      const jThighR = mix( 0.14,  0.48, Math.max(0, airT));
      const jKneeR  = mix( 0.36,  0.72, Math.max(0, airT));

      thighL = mix(thighL, jThighL, air);
      kneeL  = mix(kneeL,  jKneeL,  air);
      footL  = mix(footL,   0.28,   air);
      thighR = mix(thighR, jThighR, air);
      kneeR  = mix(kneeR,  jKneeR,  air);
      footR  = mix(footR,   0.36,   air);

      // Landing knee-bend shock absorption
      const sq = st.landSquash;
      thighL -= sq * 0.44;
      kneeL  += sq * 0.78;
      footL  -= sq * 0.32;
      thighR -= sq * 0.40;
      kneeR  += sq * 0.72;
      footR  -= sq * 0.30;

      // Pelvis bounce (double freq), lateral weight shift, hip roll & yaw counter-twist
      const bounceCurve = this._samplePeriodicCurve([-0.18, -0.34, 0.08, 0.24, -0.18, -0.34, 0.08, 0.24], tL);
      const swayCurve   = this._samplePeriodicCurve([ 0.08,  0.14, 0.08, -0.06, -0.08, -0.14, -0.08, 0.06], tL);
      const hipYaw      = this._samplePeriodicCurve([ 0.12,  0.08, 0.0, -0.09, -0.12, -0.08, 0.0, 0.09], tL);
      const hipRoll     = this._samplePeriodicCurve([-0.06, -0.09, -0.04, 0.04, 0.06, 0.09, 0.04, -0.04], tL);

      const pAmp = mix(0.85, 1.45, sp) * w;
      if (b.pelvis) {
        b.pelvis.node.position.y = b.pelvis.restPos.y + bounceCurve * pAmp + breath * 0.028 * idle - sq * 0.65 + air * 0.12;
        b.pelvis.node.position.x = b.pelvis.restPos.x + swayCurve * (mix(0.45, 0.65, sp) * w);
        // Correct the baked -19.8deg hip yaw twist so Master Chief runs straight along +Z!
        this._rotateBoneInCharSpace(b.pelvis, sq * 0.14, hipYaw * pAmp + 0.0, hipRoll * pAmp);
      }

      // Distributed spine chain counter-twist (fluid S-curve, never a rigid cardboard torso!)
      const spFwd = mix(0.08, 0.26, sp) * w + air * 0.16 + sq * 0.18 + breath * 0.015;
      const counterYaw = -hipYaw * pAmp;
      this._rotateBoneInCharSpace(b.spine1, spFwd * 0.35, counterYaw * 0.40, -hipRoll * pAmp * 0.45 + st.strafeRoll * 0.25);
      this._rotateBoneInCharSpace(b.spine2, spFwd * 0.35, counterYaw * 0.35, -hipRoll * pAmp * 0.35 + st.strafeRoll * 0.25);
      this._rotateBoneInCharSpace(b.torso,  spFwd * 0.30, counterYaw * 0.25, st.strafeRoll * 0.35);

      // Apply legs
      this._rotateBoneInCharSpace(b.thighL, thighL, 0, -0.03);
      this._rotateBoneInCharSpace(b.shinL,  Math.max(0, kneeL), 0, 0);
      this._rotateBoneInCharSpace(b.footL,  footL, 0, 0);
      this._rotateBoneInCharSpace(b.thighR, thighR, 0, 0.03);
      this._rotateBoneInCharSpace(b.shinR,  Math.max(0, kneeR), 0, 0);
      this._rotateBoneInCharSpace(b.footR,  footR, 0, 0);

      // Subtle clavicle + arm pump + Halo rifle-ready grip tracking aim pitch
      const armSwing = Math.sin(tL * Math.PI * 2) * mix(0.05, 0.16, sp) * w;
      this._rotateBoneInCharSpace(b.shoulderR, 0, -hipYaw * 0.35 * pAmp, 0);
      this._rotateBoneInCharSpace(b.shoulderL, 0, -hipYaw * 0.35 * pAmp, 0);
      this._rotateBoneInCharSpace(b.upperArmR, -0.84 - clampedPitch * 0.52 - recoil * 0.52 + armSwing + breath * 0.015, 0.06, -0.16);
      this._rotateBoneInCharSpace(b.forearmR,  -0.38 - clampedPitch * 0.16, -0.14, 0.0);
      this._rotateBoneInCharSpace(b.upperArmL, -0.78 - clampedPitch * 0.45 - recoil * 0.32 - armSwing + breath * 0.015, -0.34, 0.22);
      this._rotateBoneInCharSpace(b.forearmL,  -0.50, 0.24, 0.0);
      this._rotateBoneInCharSpace(b.head,      -clampedPitch * 0.65 - spFwd * 0.45, 0, 0);

      // Keep 3P equipped weapon anchored smoothly with chest bounce & recoil
      if (avatar.weaponAnchor) {
        const wBounce = bounceCurve * 0.055 * pAmp + breath * 0.008 * idle - sq * 0.11;
        avatar.weaponAnchor.position.set(-0.26, 1.28 + wBounce, 0.46 - recoil * 0.16);
        avatar.weaponAnchor.rotation.set(-clampedPitch * 0.85 - recoil * 0.35, 0, st.strafeRoll * 0.2);
      }
    }

    _extractMixamoOverlay(root) {
      const byNorm = new Map();
      const byBase = new Map();
      root.traverse((obj) => {
        if (!obj.name) return;
        const norm = obj.name.replace(/[^a-zA-Z0-9_]/g, '');
        const base = obj.name.replace(/_\d+$/, '');
        const baseNorm = base.replace(/[^a-zA-Z0-9_]/g, '');
        byNorm.set(obj.name, obj);
        byNorm.set(norm, obj);
        if (!byBase.has(base)) byBase.set(base, obj);
        if (!byBase.has(baseNorm)) byBase.set(baseNorm, obj);
      });
      const find = (baseNm, fallbackNm) => {
        const bNorm = String(baseNm || '').replace(/[^a-zA-Z0-9_]/g, '');
        return byBase.get(baseNm) || byBase.get(bNorm) || (fallbackNm ? (byNorm.get(fallbackNm) || byNorm.get(fallbackNm.replace(/[^a-zA-Z0-9_]/g, ''))) : null) || null;
      };
      const boneMap = {
        hips: ['mixamorig:Hips', 'mixamorig:Hips_01'],
        spine: ['mixamorig:Spine', 'mixamorig:Spine_02'],
        spine1: ['mixamorig:Spine1', 'mixamorig:Spine1_03'],
        spine2: ['mixamorig:Spine2', 'mixamorig:Spine2_04'],
        neck: ['mixamorig:Neck', 'mixamorig:Neck_05'],
        head: ['mixamorig:Head', 'mixamorig:Head_06'],
        rightShoulder: ['mixamorig:RightShoulder', 'mixamorig:RightShoulder_032'],
        rightArm: ['mixamorig:RightArm', 'mixamorig:RightArm_033'],
        rightForeArm: ['mixamorig:RightForeArm', 'mixamorig:RightForeArm_034'],
        rightHand: ['mixamorig:RightHand', 'mixamorig:RightHand_035'],
        leftShoulder: ['mixamorig:LeftShoulder', 'mixamorig:LeftShoulder_08'],
        leftArm: ['mixamorig:LeftArm', 'mixamorig:LeftArm_09'],
        leftForeArm: ['mixamorig:LeftForeArm', 'mixamorig:LeftForeArm_010'],
        leftHand: ['mixamorig:LeftHand', 'mixamorig:LeftHand_011']
      };
      root.updateMatrixWorld(true);
      const rootInvQ = new THREE.Quaternion();
      root.getWorldQuaternion(rootInvQ).invert();
      const overlay = {};
      for (const [k, [baseNm, fbNm]] of Object.entries(boneMap)) {
        const node = find(baseNm, fbNm);
        if (!node) continue;
        const parentWorldQ = new THREE.Quaternion();
        if (node.parent) node.parent.getWorldQuaternion(parentWorldQ);
        const charToLocalQ = parentWorldQ.clone().premultiply(rootInvQ).invert();
        overlay[k] = { node, restQ: node.quaternion.clone(), restPos: node.position.clone(), charToLocalQ };
      }
      const collectFingers = (side) => {
        const list = [];
        const groups = ['Index', 'Middle', 'Ring', 'Pinky', 'Thumb'];
        for (const grp of groups) {
          for (const seg of [1, 2, 3]) {
            const node = find(`mixamorig:${side}Hand${grp}${seg}`, null);
            if (!node) continue;
            list.push({ node, group: grp, seg, restQ: node.quaternion.clone() });
          }
        }
        return list;
      };
      overlay.leftHandFingers = collectFingers('Left');
      overlay.rightHandFingers = collectFingers('Right');
      return overlay;
    }

    _solveTwoBoneArmIK(upperNode, foreNode, handNode, targetWorldPos, poleWorldPos) {
      if (!upperNode || !foreNode || !handNode || !upperNode.parent) return;
      const pA = new THREE.Vector3();
      const pB = new THREE.Vector3();
      const pC = new THREE.Vector3();
      const parentWQ = new THREE.Quaternion();
      const curWQ = new THREE.Quaternion();
      const deltaWQ = new THREE.Quaternion();

      upperNode.getWorldPosition(pA);
      foreNode.getWorldPosition(pB);
      handNode.getWorldPosition(pC);

      const L1 = pA.distanceTo(pB);
      const L2 = pB.distanceTo(pC);
      if (L1 < 1e-4 || L2 < 1e-4) return;

      const toTgt = targetWorldPos.clone().sub(pA);
      const rawDist = toTgt.length();
      if (rawDist < 1e-4) return;
      const minR = Math.abs(L1 - L2) + 0.012;
      const maxR = (L1 + L2) * 0.965;
      const d = Math.max(minR, Math.min(maxR, rawDist));
      const dir = toTgt.multiplyScalar(1 / rawDist);

      const cosA = Math.max(-1, Math.min(1, (L1 * L1 + d * d - L2 * L2) / (2 * L1 * d)));
      const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));

      // Project pole direction perpendicular to shoulder->target line
      let bendAxis = poleWorldPos.clone().sub(pA);
      bendAxis.addScaledVector(dir, -bendAxis.dot(dir));
      if (bendAxis.lengthSq() < 1e-6) {
        bendAxis.set(0, -1, 0);
        bendAxis.addScaledVector(dir, -bendAxis.dot(dir));
      }
      bendAxis.normalize();

      const elbowPos = pA.clone()
        .addScaledVector(dir, L1 * cosA)
        .addScaledVector(bendAxis, L1 * sinA);

      // Aim upper arm toward elbow
      const curUpperDir = pB.clone().sub(pA);
      const desUpperDir = elbowPos.clone().sub(pA);
      if (curUpperDir.lengthSq() > 1e-6 && desUpperDir.lengthSq() > 1e-6) {
        curUpperDir.normalize();
        desUpperDir.normalize();
        deltaWQ.setFromUnitVectors(curUpperDir, desUpperDir);
        upperNode.getWorldQuaternion(curWQ);
        upperNode.parent.getWorldQuaternion(parentWQ);
        upperNode.quaternion.copy(parentWQ.invert().multiply(deltaWQ.multiply(curWQ)));
        upperNode.updateMatrixWorld(true);
      }

      // Aim forearm toward target wrist position
      foreNode.getWorldPosition(pB);
      handNode.getWorldPosition(pC);
      const curForeDir = pC.clone().sub(pB);
      const desForeDir = targetWorldPos.clone().sub(pB);
      if (curForeDir.lengthSq() > 1e-6 && desForeDir.lengthSq() > 1e-6) {
        curForeDir.normalize();
        desForeDir.normalize();
        deltaWQ.setFromUnitVectors(curForeDir, desForeDir);
        foreNode.getWorldQuaternion(curWQ);
        foreNode.parent.getWorldQuaternion(parentWQ);
        foreNode.quaternion.copy(parentWQ.invert().multiply(deltaWQ.multiply(curWQ)));
        foreNode.updateMatrixWorld(true);
      }
    }

    _orientHandInWorld(handNode, xAxis, yAxis, zAxis) {
      if (!handNode || !handNode.parent) return;
      const m = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
      const targetWQ = new THREE.Quaternion().setFromRotationMatrix(m);
      const parentWQ = new THREE.Quaternion();
      handNode.parent.getWorldQuaternion(parentWQ);
      handNode.quaternion.copy(parentWQ.invert().multiply(targetWQ));
      handNode.updateMatrixWorld(true);
    }

    _applyFingerGripCurl(fingers, isRight) {
      if (!Array.isArray(fingers) || fingers.length === 0) return;
      const qCurl = new THREE.Quaternion();
      const e = new THREE.Euler(0, 0, 0, 'XYZ');
      for (const f of fingers) {
        let rx = 0, ry = 0, rz = 0;
        if (isRight) {
          if (f.group === 'Index') rx = f.seg === 1 ? 0.42 : f.seg === 2 ? 0.62 : 0.45;
          else if (f.group === 'Middle') rx = f.seg === 1 ? 0.72 : f.seg === 2 ? 0.85 : 0.55;
          else if (f.group === 'Ring') rx = f.seg === 1 ? 0.80 : f.seg === 2 ? 0.88 : 0.55;
          else if (f.group === 'Pinky') rx = f.seg === 1 ? 0.76 : f.seg === 2 ? 0.82 : 0.50;
          else if (f.group === 'Thumb') {
            if (f.seg === 1) { rx = 0.28; rz = -0.22; }
            else { rx = 0.32; }
          }
        } else {
          if (f.group === 'Index') rx = f.seg === 1 ? 0.40 : f.seg === 2 ? 0.58 : 0.44;
          else if (f.group === 'Middle') rx = f.seg === 1 ? 0.46 : f.seg === 2 ? 0.64 : 0.48;
          else if (f.group === 'Ring') rx = f.seg === 1 ? 0.48 : f.seg === 2 ? 0.62 : 0.46;
          else if (f.group === 'Pinky') rx = f.seg === 1 ? 0.44 : f.seg === 2 ? 0.58 : 0.44;
          else if (f.group === 'Thumb') {
            if (f.seg === 1) { rx = 0.22; rz = 0.24; }
            else { rx = 0.22; }
          }
        }
        e.set(rx, ry, rz);
        qCurl.setFromEuler(e);
        f.node.quaternion.copy(f.restQ).multiply(qCurl);
      }
    }

    _buildProRifleActions(clone, mixer) {
      const bundle = this.assets.proRifleAnims;
      if (!bundle || !bundle.clips || !THREE.AnimationClip || !THREE.QuaternionKeyframeTrack || !THREE.VectorKeyframeTrack) {
        return null;
      }
      const byNorm = new Map();
      const byBase = new Map();
      let hipsNode = null;
      let leftLegNode = null;
      let leftFootNode = null;
      clone.traverse((obj) => {
        if (!obj.name) return;
        const norm = obj.name.replace(/[^a-zA-Z0-9_]/g, '');
        const base = obj.name.replace(/_\d+$/, '');
        const baseNorm = base.replace(/[^a-zA-Z0-9_]/g, '');
        byNorm.set(obj.name, obj.name);
        byNorm.set(norm, obj.name);
        if (!byBase.has(base)) byBase.set(base, obj.name);
        if (!byBase.has(baseNorm)) byBase.set(baseNorm, obj.name);
        if (baseNorm === 'mixamorigHips') hipsNode = obj;
        else if (baseNorm === 'mixamorigLeftLeg') leftLegNode = obj;
        else if (baseNorm === 'mixamorigLeftFoot') leftFootNode = obj;
      });
      const resolveName = (baseBone, rawName) => {
        const bNorm = String(baseBone || '').replace(/[^a-zA-Z0-9_]/g, '');
        const rNorm = String(rawName || '').replace(/[^a-zA-Z0-9_]/g, '');
        return byBase.get(baseBone) || byBase.get(bNorm) || byNorm.get(rawName) || byNorm.get(rNorm) || null;
      };
      // Scale hipsPos to match the active skeleton's leg length & rest Hips height (avoids boot sink on Spartan Mk V!)
      const mcRefHipsX = 0.193;
      const mcRefHipsY = 104.492;
      const mcRefHipsZ = 1.283;
      const mcRefLegSum = 81.39;
      const targetHipsPos = hipsNode ? hipsNode.position : null;
      const hipsRatio = (targetHipsPos && targetHipsPos.y > 1.0) ? (targetHipsPos.y / mcRefHipsY) : 1.0;
      const legSum = (leftLegNode && leftFootNode) ? (leftLegNode.position.length() + leftFootNode.position.length()) : 0;
      const legRatio = legSum > 1.0 ? (legSum / mcRefLegSum) : hipsRatio;
      const hipsScale = Math.max(hipsRatio, legRatio);

      const boneNames = bundle.boneNames || {};
      const actions = {};
      const onceSet = new Set(['jump_up', 'jump_down', 'death']);

      for (const [clipKey, clipData] of Object.entries(bundle.clips)) {
        const times = clipData.times;
        if (!Array.isArray(times) || times.length < 2) continue;
        const tracks = [];
        for (const [baseBone, qArr] of Object.entries(clipData.rot || {})) {
          const targetName = resolveName(baseBone, boneNames[baseBone] || baseBone);
          if (!targetName || !Array.isArray(qArr) || qArr.length !== times.length * 4) continue;
          const vals = new Float32Array(qArr.length);
          for (let i = 0; i < times.length; i++) {
            const o = i * 4;
            let qx = qArr[o], qy = qArr[o + 1], qz = qArr[o + 2], qw = qArr[o + 3];
            if (i > 0) {
              const dot = qx * vals[o - 4] + qy * vals[o - 3] + qz * vals[o - 2] + qw * vals[o - 1];
              if (dot < 0) { qx = -qx; qy = -qy; qz = -qz; qw = -qw; }
            }
            vals[o] = qx; vals[o + 1] = qy; vals[o + 2] = qz; vals[o + 3] = qw;
          }
          tracks.push(new THREE.QuaternionKeyframeTrack(`${targetName}.quaternion`, times, vals));
        }
        const hipsName = resolveName('mixamorig:Hips', boneNames['mixamorig:Hips'] || 'mixamorig:Hips');
        if (hipsName && Array.isArray(clipData.hipsPos) && clipData.hipsPos.length === times.length * 3) {
          const scaledHips = new Float32Array(clipData.hipsPos.length);
          const tx0 = targetHipsPos ? targetHipsPos.x : mcRefHipsX;
          const tz0 = targetHipsPos ? targetHipsPos.z : mcRefHipsZ;
          for (let i = 0; i < times.length; i++) {
            const o = i * 3;
            scaledHips[o] = tx0 + (clipData.hipsPos[o] - mcRefHipsX) * hipsScale;
            scaledHips[o + 1] = clipData.hipsPos[o + 1] * hipsScale;
            scaledHips[o + 2] = tz0 + (clipData.hipsPos[o + 2] - mcRefHipsZ) * hipsScale;
          }
          tracks.push(new THREE.VectorKeyframeTrack(`${hipsName}.position`, times, scaledHips));
        }
        if (tracks.length === 0) continue;
        const clip = new THREE.AnimationClip(clipKey, clipData.duration || times[times.length - 1], tracks);
        const action = mixer.clipAction(clip);
        if (onceSet.has(clipKey)) {
          action.setLoop(THREE.LoopOnce, 1);
          action.clampWhenFinished = true;
        } else {
          action.setLoop(THREE.LoopRepeat);
        }
        action.enabled = true;
        if (clipKey !== 'death') {
          action.setEffectiveWeight(clipKey === 'idle' ? 1.0 : 0.0);
          action.play();
        }
        actions[clipKey] = action;
      }
      return Object.keys(actions).length > 0 ? actions : null;
    }

    _animateFighterJet(avatar, walkPhase, walkAmp, { onGround = true, aimPitch = 0, recoil = 0, strafeLean = 0, sprinting = false, aiming = false, shooting = false, recharging = false, velY = 0, fwdDot = 1, rightDot = 0, horizSpeed = 0, dt = 0.016 } = {}) {
      if (!avatar || !avatar.visualRoot) return;
      if (avatar.mixer && (avatar.animActions || avatar.walkAction)) {
        const speed = horizSpeed > 0 ? horizSpeed : walkAmp * 3.2;
        const dirSign = fwdDot >= -0.15 ? 1 : -1;
        const sm = 1 - Math.exp(-12 * Math.max(0.001, dt));
        const clampedPitchRaw = Math.max(-0.85, Math.min(0.85, aimPitch));
        avatar._aimPitchSm = THREE.MathUtils.lerp(
          typeof avatar._aimPitchSm === 'number' ? avatar._aimPitchSm : clampedPitchRaw,
          clampedPitchRaw,
          1 - Math.exp(-16.0 * Math.max(0.001, dt))
        );
        const clampedPitch = avatar._aimPitchSm;
        let targetLean = 0;

        // Restore upper-body bones to their clean pre-overlay animation quaternions before mixer.update(dt).
        // Three.js PropertyMixer skips writing bones whose keyframe tracks are constant (e.g. Neck & Head in `idle`),
        // so without this restore, spine pitch & ADS cheek-weld accumulate every frame and spin the head!
        const ovPre = avatar.mixamoOverlay;
        if (ovPre && avatar._preOverlayQuats) {
          for (const k of ['spine', 'spine1', 'spine2', 'neck', 'head']) {
            if (ovPre[k]?.node && avatar._preOverlayQuats[k]) {
              ovPre[k].node.quaternion.copy(avatar._preOverlayQuats[k]);
            }
          }
        }

        if (avatar.animActions) {
          const acts = avatar.animActions;
          const blendAlpha = 1 - Math.exp(-9.0 * Math.max(0.001, dt));
          const rateAlpha = 1 - Math.exp(-10.0 * Math.max(0.001, dt));

          // Continuous multi-weight blend tree (zero crossFadeFrom snapping, zero flicker, zero T-poses!)
          const tgt = {};
          for (const k of Object.keys(acts)) tgt[k] = 0;

          if (!onGround) {
            avatar._airTimer = (avatar._airTimer || 0) + Math.max(0.001, dt);
          } else {
            avatar._airTimer = 0;
          }
          const showAirPose = !onGround && (velY > 0.8 || velY < -2.0 || (avatar._airTimer || 0) > 0.12);

          if (showAirPose) {
            const jKey = velY > 1.0 ? 'jump_up' : velY < -3.0 ? 'jump_down' : 'jump_loop';
            if (avatar._wasOnGround !== false && (jKey === 'jump_up' || jKey === 'jump_down') && acts[jKey]) {
              acts[jKey].reset().play();
            } else if (avatar._lastJumpKey !== jKey && (jKey === 'jump_up' || jKey === 'jump_down') && acts[jKey]) {
              acts[jKey].reset().play();
            }
            avatar._lastJumpKey = jKey;
            tgt[acts[jKey] ? jKey : (acts.jump_loop ? 'jump_loop' : 'idle')] = 1.0;
            targetLean = 0.04;
          } else {
            avatar._lastJumpKey = null;
            const idleW = 1.0 - THREE.MathUtils.clamp((speed - 0.08) / 1.15, 0, 1);
            const moveW = 1.0 - idleW;
            if (acts.idle) tgt.idle = idleW;

            if (moveW > 0.001) {
              // Smooth 8-directional locomotion blend using real forward/lateral velocity (fwdDot, rightDot)
              const fPart = fwdDot > 0.12 ? fwdDot : 0;
              const bPart = fwdDot < -0.12 ? -fwdDot : 0;
              const rPart = rightDot > 0.12 ? rightDot : 0;
              const lPart = rightDot < -0.12 ? -rightDot : 0;
              const dirSum = fPart + bPart + rPart + lPart;
              const fShare = dirSum > 0.001 ? fPart / dirSum : 1;
              const bShare = dirSum > 0.001 ? bPart / dirSum : 0;
              const rShare = dirSum > 0.001 ? rPart / dirSum : 0;
              const lShare = dirSum > 0.001 ? lPart / dirSum : 0;

              const allowSprintAnim = sprinting && !aiming && !shooting && fShare > 0.55;
              const sprintW = (acts.sprint && allowSprintAnim) ? THREE.MathUtils.clamp((speed - 3.6) / 2.2, 0, 1) : 0;

              if (fShare > 0.001) {
                const fw = moveW * fShare;
                if (acts.run && acts.sprint) {
                  tgt.run = (tgt.run || 0) + fw * (1 - sprintW);
                  tgt.sprint = (tgt.sprint || 0) + fw * sprintW;
                } else if (acts.run) {
                  tgt.run = (tgt.run || 0) + fw;
                } else if (acts.walk) {
                  tgt.walk = (tgt.walk || 0) + fw;
                }
              }
              if (bShare > 0.001) {
                const bw = moveW * bShare;
                if (acts.walk_back) tgt.walk_back = (tgt.walk_back || 0) + bw;
                else if (acts.run) tgt.run = (tgt.run || 0) + bw;
              }
              if (rShare > 0.001) {
                const rw = moveW * rShare;
                if (acts.walk_right) tgt.walk_right = (tgt.walk_right || 0) + rw;
                else if (acts.run) tgt.run = (tgt.run || 0) + rw;
              }
              if (lShare > 0.001) {
                const lw = moveW * lShare;
                if (acts.walk_left) tgt.walk_left = (tgt.walk_left || 0) + lw;
                else if (acts.run) tgt.run = (tgt.run || 0) + lw;
              }
              targetLean = 0.032 * moveW * fShare + 0.038 * (tgt.sprint || 0) - 0.024 * moveW * bShare;
            }
          }
          avatar._wasOnGround = onGround;

          // Keep stride cycle phase-locked between `run` and `sprint` so pressing/releasing Shift is seamless
          if (acts.run && acts.sprint) {
            const runDur = acts.run.getClip().duration || 0.5;
            const sprDur = acts.sprint.getClip().duration || 0.5;
            const runPhase = ((acts.run.time % runDur) + runDur) % runDur / runDur;
            if ((tgt.sprint || 0) > (tgt.run || 0) && acts.run.getEffectiveWeight() < 0.45) {
              acts.run.time = (((acts.sprint.time % sprDur) + sprDur) % sprDur / sprDur) * runDur;
            } else if ((tgt.run || 0) >= (tgt.sprint || 0) && acts.sprint.getEffectiveWeight() < 0.45) {
              acts.sprint.time = runPhase * sprDur;
            }
          }

          // Heavy armored Spartan stride cadence (grounded, weighty footsteps without skating)
          const rateMap = {
            idle: 1.0,
            walk: Math.max(0.50, Math.min(1.15, speed / 3.0)),
            walk_back: Math.max(0.50, Math.min(1.15, speed / 4.2)),
            walk_left: Math.max(0.50, Math.min(1.15, speed / 4.2)),
            walk_right: Math.max(0.50, Math.min(1.15, speed / 4.2)),
            run: Math.max(0.55, Math.min(1.15, speed / 5.2)),
            sprint: Math.max(0.60, Math.min(1.15, speed / 7.0)),
            jump_up: 0.95,
            jump_loop: 0.85,
            jump_down: 0.95
          };

          if (!avatar._animWeights) {
            avatar._animWeights = {};
            for (const k of Object.keys(acts)) avatar._animWeights[k] = k === 'idle' ? 1.0 : 0.0;
          }

          let weightSum = 0;
          for (const [k, act] of Object.entries(acts)) {
            if (k === 'death') continue;
            const curW = avatar._animWeights[k] || 0;
            const nextW = curW + ((tgt[k] || 0) - curW) * blendAlpha;
            avatar._animWeights[k] = nextW < 0.002 && (tgt[k] || 0) === 0 ? 0 : nextW;
            weightSum += avatar._animWeights[k];
            const tgtRate = rateMap[k] !== undefined ? rateMap[k] : 1.0;
            const nextRate = THREE.MathUtils.lerp(act.getEffectiveTimeScale ? act.getEffectiveTimeScale() : (act.timeScale || tgtRate), tgtRate, rateAlpha);
            act.enabled = true;
            act.paused = false;
            if (typeof act.setEffectiveTimeScale === 'function') act.setEffectiveTimeScale(nextRate);
            else act.timeScale = nextRate;
            if (typeof act.isRunning === 'function' && !act.isRunning() && k !== 'jump_up' && k !== 'jump_down') {
              act.play();
            }
          }

          // Normalize weights so active poses always blend cleanly to 1.0 (never droop or shrink!)
          if (weightSum > 0.0001) {
            const invSum = 1.0 / weightSum;
            for (const [k, act] of Object.entries(acts)) {
              if (k === 'death') continue;
              act.setEffectiveWeight((avatar._animWeights[k] || 0) * invSum);
            }
          } else if (acts.idle) {
            acts.idle.setEffectiveWeight(1.0);
          }

          avatar.mixer.update(Math.max(0.001, dt));
        } else {
          let targetRate = 0;
          if (!onGround) {
            targetRate = 0.25 * dirSign;
            targetLean = 0.14;
          } else if (speed > 0.18) {
            targetRate = Math.max(0.75, Math.min(sprinting ? 3.4 : 2.6, speed / 1.48)) * dirSign;
            targetLean = (sprinting ? 0.16 : 0.05) * Math.min(1, speed / 4.2) * dirSign;
          }
          avatar.walkAction.paused = false;
          avatar._animRate = THREE.MathUtils.lerp(avatar._animRate || 0, targetRate, sm);
          avatar.walkAction.timeScale = avatar._animRate;
          avatar.mixer.update(Math.max(0.001, dt));
        }

        avatar.visualRoot.rotation.x = THREE.MathUtils.lerp(avatar.visualRoot.rotation.x, targetLean, sm);
        avatar.visualRoot.rotation.z = THREE.MathUtils.lerp(avatar.visualRoot.rotation.z, strafeLean * 0.14, sm);

        const ov = avatar.mixamoOverlay;
        // Snapshot the clean mixer-driven upper-body quaternions right AFTER mixer.update(dt)
        if (ov) {
          if (!avatar._preOverlayQuats) avatar._preOverlayQuats = {};
          for (const k of ['spine', 'spine1', 'spine2', 'neck', 'head']) {
            if (ov[k]?.node) {
              if (!avatar._preOverlayQuats[k]) avatar._preOverlayQuats[k] = ov[k].node.quaternion.clone();
              else avatar._preOverlayQuats[k].copy(ov[k].node.quaternion);
            }
          }
        }
        const wantSprintCarryEarly = Boolean(sprinting && onGround && !aiming && !shooting && speed > 1.8);
        const carryRateEarly = wantSprintCarryEarly ? 10.0 : 14.0;
        avatar._sprintCarryBlend = THREE.MathUtils.lerp(avatar._sprintCarryBlend || 0, wantSprintCarryEarly ? 1 : 0, 1 - Math.exp(-carryRateEarly * Math.max(0.001, dt)));
        const sprCarry = avatar._sprintCarryBlend;

        const wantAdsEarly = Boolean(aiming && !wantSprintCarryEarly);
        avatar._adsBlend = THREE.MathUtils.lerp(avatar._adsBlend || 0, wantAdsEarly ? 1 : 0, 1 - Math.exp(-13.0 * Math.max(0.001, dt)));
        const adsPose = avatar._adsBlend;

        const sprAnimW = (avatar._animWeights && avatar._animWeights.sprint) ? avatar._animWeights.sprint : 0;
        const chestBlend = Math.max(sprCarry, sprAnimW * (1 - adsPose) * (shooting ? 0 : 1));

        if (ov) {
          if (avatar.animActions) {
            // Pitch the ENTIRE upper body (Spine -> Spine1 -> Spine2 -> Neck -> Head) cleanly around the character's right axis in world space.
            // Applied right after mixer.update(dt) so zero cumulative drift or Euler gimbal head-spin ever occurs!
            const pitchScale = THREE.MathUtils.lerp(1.0, 0.55, chestBlend);
            const bodyPitch = -clampedPitch * pitchScale; // +X right-hand rule: negative angle pitches +Z forward UP toward +Y
            if (Math.abs(bodyPitch) > 0.001) {
              avatar.visualRoot.updateMatrixWorld(true);
              const rootWQ = new THREE.Quaternion();
              avatar.visualRoot.getWorldQuaternion(rootWQ);
              const pitchAxisW = new THREE.Vector3(1, 0, 0).applyQuaternion(rootWQ).normalize();
              const pWQ = new THREE.Quaternion();
              const curWQ = new THREE.Quaternion();
              const dWQ = new THREE.Quaternion();
              const applySpinePitch = (entry, frac) => {
                if (!entry || !entry.node || !entry.node.parent || Math.abs(frac) < 1e-4) return;
                entry.node.parent.getWorldQuaternion(pWQ);
                entry.node.getWorldQuaternion(curWQ);
                dWQ.setFromAxisAngle(pitchAxisW, bodyPitch * frac);
                curWQ.premultiply(dWQ);
                entry.node.quaternion.copy(pWQ.invert().multiply(curWQ));
                entry.node.updateMatrixWorld(true);
              };
              applySpinePitch(ov.spine, 0.22);
              applySpinePitch(ov.spine1, 0.24);
              applySpinePitch(ov.spine2, 0.26);
              applySpinePitch(ov.neck, 0.14);
              applySpinePitch(ov.head, 0.14);
            }
          } else {
            const breath = Math.sin(this.animTime * 2.2) * 0.015;
            const runPump = onGround && speed > 0.25 ? Math.sin(this.animTime * (sprinting ? 14 : 9)) * (sprinting ? 0.06 : 0.025) : 0;
            this._rotateBoneInCharSpace(ov.spine, -clampedPitch * 0.24, 0, 0);
            this._rotateBoneInCharSpace(ov.spine2, -clampedPitch * 0.36, 0, 0);
            this._rotateBoneInCharSpace(ov.rightArm, -0.24 - clampedPitch * 0.30 - recoil * 0.30 + runPump + breath, 0.14, 0.18);
            this._rotateBoneInCharSpace(ov.rightForeArm, -0.18 - clampedPitch * 0.10 - recoil * 0.18, -0.24, 0.0);
            this._rotateBoneInCharSpace(ov.leftArm, -0.32 - clampedPitch * 0.30 - recoil * 0.24 + runPump + breath, -0.52, -0.18);
            this._rotateBoneInCharSpace(ov.leftForeArm, -0.22 - clampedPitch * 0.08, 0.42, 0.0);
            if (ov.head) this._rotateBoneInCharSpace(ov.head, -clampedPitch * 0.28, 0, 0);
          }
        }

        // Anchor rifle cleanly at the pitched right shoulder/chest and solve 2-bone arm IK + natural wrist/palm orientation + finger curl!
        if (avatar.weaponAnchor) {
          avatar.visualRoot.updateMatrixWorld(true);
          const hasDualIK = Boolean(
            avatar.animActions && ov &&
            ov.rightArm && ov.rightForeArm && ov.rightHand &&
            ov.leftArm && ov.leftForeArm && ov.leftHand
          );
          if (hasDualIK) {
            const rShPos = new THREE.Vector3();
            const lShPos = new THREE.Vector3();
            ov.rightArm.node.getWorldPosition(rShPos);
            ov.leftArm.node.getWorldPosition(lShPos);
            avatar.visualRoot.worldToLocal(rShPos);
            avatar.visualRoot.worldToLocal(lShPos);
            const midSh = rShPos.clone().add(lShPos).multiplyScalar(0.5);

            const bobScale = 1.0 - adsPose * 0.72;
            const moveBob = onGround && speed > 0.2 ? Math.sin(this.animTime * (wantSprintCarryEarly ? 9.5 : 6.8)) * 0.018 * bobScale : 0;
            const chestBreath = Math.sin(this.animTime * 2.4) * 0.005 * (1 - chestBlend);

            // Base ready pose -> ADS cheek-weld pose -> Sprint chest-grab carry.
            // Rotate the shoulder-relative gun offset along with the pitched torso so the rifle stays locked to the chest & visor at all angles!
            const aimTiltOff = new THREE.Vector3(
              -0.115 - adsPose * 0.014,
              -0.105 + adsPose * 0.062 + moveBob + chestBreath,
              0.225 - adsPose * 0.010 - recoil * (0.05 - adsPose * 0.015)
            );
            const offsetPitchQ = new THREE.Quaternion().setFromAxisAngle(
              new THREE.Vector3(1, 0, 0),
              -clampedPitch * THREE.MathUtils.lerp(0.88, 0.96, adsPose) * (1 - chestBlend)
            );
            aimTiltOff.applyQuaternion(offsetPitchQ);
            let anchorX = midSh.x + aimTiltOff.x;
            let anchorY = midSh.y + aimTiltOff.y;
            let anchorZ = midSh.z + aimTiltOff.z;
            let gunPitch = -clampedPitch * THREE.MathUtils.lerp(0.92, 0.98, adsPose) - recoil * THREE.MathUtils.lerp(0.22, 0.14, adsPose);
            let gunYaw = 0;
            let gunRoll = adsPose * -0.04;

            if (chestBlend > 0.001) {
              // Verified 100% reachable across all run/sprint frames (max dR=86%, max dL=94%)
              anchorX = THREE.MathUtils.lerp(anchorX, midSh.x + 0.005, chestBlend);
              anchorY = THREE.MathUtils.lerp(anchorY, midSh.y - 0.150 + moveBob * 0.65, chestBlend);
              anchorZ = THREE.MathUtils.lerp(anchorZ, midSh.z + 0.205, chestBlend);
              gunPitch = THREE.MathUtils.lerp(gunPitch, 0.18, chestBlend);
              gunYaw = THREE.MathUtils.lerp(gunYaw, 0.72, chestBlend);
              gunRoll = THREE.MathUtils.lerp(gunRoll, -0.38, chestBlend);
            }

            // Per-weapon local buttstock, receiver & optic collision envelope (derived from attachWeaponsTo wSpecs)
            const wIdx = avatar.activeVariantIdx || 0;
            const stockRearZ = wIdx === 2 ? -0.42 : (wIdx === 1 ? -0.37 : -0.38);
            const stockMidY = wIdx === 2 ? -0.02 : (wIdx === 1 ? -0.015 : -0.02);
            const stockTopY = wIdx === 2 ? 0.16 : (wIdx === 1 ? 0.09 : 0.13);
            const stockBotY = wIdx === 2 ? -0.11 : -0.09;

            // Body collision spheres in visualRoot local space (bulky Spartan Mk V pauldrons, chest plate, helmet)
            const collSpheres = [
              { c: new THREE.Vector3(rShPos.x - 0.04, rShPos.y + 0.015, rShPos.z + 0.01), r: 0.165, biasOut: 0.72 },
              { c: new THREE.Vector3(midSh.x - 0.01, midSh.y - 0.120, midSh.z + 0.03), r: 0.175, biasOut: 0.42 }
            ];
            let headLocalPos = null;
            if (ov.head && ov.head.node) {
              headLocalPos = new THREE.Vector3();
              ov.head.node.getWorldPosition(headLocalPos);
              avatar.visualRoot.worldToLocal(headLocalPos);
              collSpheres.push({ c: new THREE.Vector3(headLocalPos.x, headLocalPos.y + 0.08, headLocalPos.z + 0.02), r: 0.165, biasOut: 0.95 });
              // Keep rifle outside the helmet cheek line when aiming/ADS so scopes never clip into the visor
              if (chestBlend < 0.35 && anchorX > headLocalPos.x - 0.125) {
                anchorX = THREE.MathUtils.lerp(headLocalPos.x - 0.125, anchorX, chestBlend / 0.35);
              }
            }

            // Resolve weapon buttstock/receiver/optic penetration against shoulder, chest & head BEFORE arm IK
            const gunLocalRot = new THREE.Quaternion().setFromEuler(new THREE.Euler(gunPitch, gunYaw, gunRoll, 'YXZ'));
            const samplePts = [
              new THREE.Vector3(0, stockMidY, stockRearZ),
              new THREE.Vector3(0, stockTopY, stockRearZ * 0.65),
              new THREE.Vector3(0, stockBotY, stockRearZ * 0.72),
              new THREE.Vector3(0, stockMidY, stockRearZ * 0.42),
              new THREE.Vector3(0, stockTopY, -0.05),
              new THREE.Vector3(0, stockTopY, 0.12),
              new THREE.Vector3(0, stockMidY, 0.0)
            ];
            const anchorPos = new THREE.Vector3(anchorX, anchorY, anchorZ);
            const tmpPt = new THREE.Vector3();
            let targetPushX = 0;
            let targetPushY = 0;
            let targetPushZ = 0;
            for (let iter = 0; iter < 4; iter++) {
              for (const sp of samplePts) {
                tmpPt.copy(sp).applyQuaternion(gunLocalRot).add(anchorPos);
                for (const col of collSpheres) {
                  const dx = tmpPt.x - col.c.x;
                  const dy = tmpPt.y - col.c.y;
                  const dz = tmpPt.z - col.c.z;
                  const dSq = dx * dx + dy * dy + dz * dz;
                  const minR = col.r;
                  if (dSq < minR * minR) {
                    const d = Math.sqrt(Math.max(1e-6, dSq));
                    const pen = minR - d;
                    // Push forward (+Z) out of shoulder/chest, outward (-X) past helmet/pauldron, and slightly down/up away from visor
                    const pushZ = pen * Math.max(0.50, dz > -0.02 ? 0.90 : 0.68);
                    const pushX = -pen * col.biasOut * (dx < 0.08 ? 0.72 : 0.30);
                    const pushY = pen * (dy > 0.02 ? 0.25 : -0.25) * (1 - chestBlend * 0.55);
                    anchorPos.x += pushX;
                    anchorPos.y += pushY;
                    anchorPos.z += pushZ;
                    targetPushX += pushX;
                    targetPushY += pushY;
                    targetPushZ += pushZ;
                  }
                }
              }
            }
            // Clamp total collision offset so both hands stay comfortably inside 2-bone arm IK reach
            const clampedPushX = THREE.MathUtils.clamp(targetPushX, -0.14, 0.04);
            const clampedPushY = THREE.MathUtils.clamp(targetPushY, -0.07, 0.08);
            const clampedPushZ = THREE.MathUtils.clamp(targetPushZ, 0.0, 0.24);
            const smoothK = 1 - Math.exp(-22.0 * Math.max(0.001, dt));
            avatar._wpnColX = THREE.MathUtils.lerp(avatar._wpnColX || 0, clampedPushX, smoothK);
            avatar._wpnColY = THREE.MathUtils.lerp(avatar._wpnColY || 0, clampedPushY, smoothK);
            avatar._wpnColZ = THREE.MathUtils.lerp(avatar._wpnColZ || 0, clampedPushZ, smoothK);
            anchorX += avatar._wpnColX;
            anchorY += avatar._wpnColY;
            anchorZ += avatar._wpnColZ;

            avatar.weaponAnchor.position.set(anchorX, anchorY, anchorZ);
            avatar.weaponAnchor.rotation.order = 'YXZ';
            avatar.weaponAnchor.rotation.set(gunPitch, gunYaw, gunRoll);
            avatar.visualRoot.updateMatrixWorld(true);

            // Subtle ADS cheek-weld head animation (nods slightly down & tilts toward optic)
            if (adsPose > 0.01 && ov.head && ov.head.node) {
              const qCheek = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.11 * adsPose, -0.08 * adsPose, 0.14 * adsPose, 'YXZ'));
              ov.head.node.quaternion.multiply(qCheek);
              ov.head.node.updateMatrixWorld(true);
            }

            // Per-weapon local wrist targets calibrated from the actual GLB grip & handguard geometry:
            //  blaster: pistol grip z[-0.02..+0.07] y=-0.15, handguard z[+0.16..+0.34] y=-0.08, x[-0.05..+0.05]
            //  shotgun: pistol grip z[-0.15..-0.03] y=-0.11, pump z[+0.18..+0.35] y=-0.05
            //  railgun: pistol grip z[-0.20..-0.09] y=-0.15, foregrip z[+0.13..+0.30] y=-0.13 (avgX +0.02)
            const rGripLocal = wIdx === 2
              ? new THREE.Vector3(-0.022, -0.102, -0.11)
              : wIdx === 1
                ? new THREE.Vector3(-0.028, -0.082, -0.08)
                : new THREE.Vector3(-0.025, -0.095, -0.01);
            const lGripLocal = wIdx === 2
              ? new THREE.Vector3(0.050, -0.105, 0.13)
              : wIdx === 1
                ? new THREE.Vector3(0.036, -0.062, 0.14)
                : new THREE.Vector3(0.036, -0.078, 0.14);

            const rGripWorld = rGripLocal.clone().applyMatrix4(avatar.weaponAnchor.matrixWorld);
            const lGripWorld = lGripLocal.clone().applyMatrix4(avatar.weaponAnchor.matrixWorld);
            const rPoleX = THREE.MathUtils.lerp(-0.30, -0.22, adsPose) + chestBlend * 0.04;
            const lPoleX = THREE.MathUtils.lerp(0.22, 0.14, adsPose) - chestBlend * 0.04;
            const rPoleOff = new THREE.Vector3(rPoleX, -0.54, -0.12).applyQuaternion(offsetPitchQ);
            const lPoleOff = new THREE.Vector3(lPoleX, -0.56, -0.10).applyQuaternion(offsetPitchQ);
            const rPoleWorld = rShPos.clone().add(rPoleOff).applyMatrix4(avatar.visualRoot.matrixWorld);
            const lPoleWorld = lShPos.clone().add(lPoleOff).applyMatrix4(avatar.visualRoot.matrixWorld);

            // Solve analytical 2-bone IK for both arms so neither shoulder, elbow, nor wrist ever twists or snaps
            this._solveTwoBoneArmIK(ov.rightArm.node, ov.rightForeArm.node, ov.rightHand.node, rGripWorld, rPoleWorld);
            this._solveTwoBoneArmIK(ov.leftArm.node, ov.leftForeArm.node, ov.leftHand.node, lGripWorld, lPoleWorld);

            // Align both palms directly to the rifle's world basis:
            //  RightHand (pistol grip, angled slightly down to hug grip): palm (+Z) -> gunLeft
            //  LeftHand (canted forward-inward support cup directly underneath the handguard — zero protrusion past either wall!):
            //    fingers (+Y) -> (-0.34, +0.14, +0.93), palm (+Z) -> upward & inward onto bottom wall of handguard
            const gunWQ = new THREE.Quaternion();
            avatar.weaponAnchor.getWorldQuaternion(gunWQ);
            const gunLeft = new THREE.Vector3(1, 0, 0).applyQuaternion(gunWQ);
            const gunUp = new THREE.Vector3(0, 1, 0).applyQuaternion(gunWQ);
            const gunFwd = new THREE.Vector3(0, 0, 1).applyQuaternion(gunWQ);
            const rHandFwd = gunFwd.clone().multiplyScalar(0.92).addScaledVector(gunUp, -0.39).normalize();
            const rHandUp = gunUp.clone().multiplyScalar(0.92).addScaledVector(gunFwd, 0.39).normalize();
            this._orientHandInWorld(ov.rightHand.node, rHandUp, rHandFwd, gunLeft);

            const lHandY = gunLeft.clone().multiplyScalar(-0.34).addScaledVector(gunUp, 0.14).addScaledVector(gunFwd, 0.93).normalize();
            const lHandZRaw = gunLeft.clone().multiplyScalar(-0.28).addScaledVector(gunUp, 0.94).addScaledVector(gunFwd, 0.18);
            const lHandZ = lHandZRaw.addScaledVector(lHandY, -lHandZRaw.dot(lHandY)).normalize();
            const lHandX = new THREE.Vector3().crossVectors(lHandY, lHandZ).normalize();
            this._orientHandInWorld(ov.leftHand.node, lHandX, lHandY, lHandZ);

            // Curl fingers tightly around pistol grip and foregrip
            this._applyFingerGripCurl(ov.rightHandFingers, true);
            this._applyFingerGripCurl(ov.leftHandFingers, false);
          } else if (ov && ov.rightHand && ov.rightHand.node) {
            const handPos = new THREE.Vector3();
            ov.rightHand.node.getWorldPosition(handPos);
            avatar.visualRoot.worldToLocal(handPos);
            avatar.weaponAnchor.position.set(handPos.x + 0.02, handPos.y + 0.04, handPos.z + 0.18 - recoil * 0.14);
            avatar.weaponAnchor.rotation.set(-clampedPitch * 0.85 - recoil * 0.32, 0, 0);
          } else {
            const bob = onGround && speed > 0.2 ? Math.sin(this.animTime * (sprinting ? 12 : 8.5)) * 0.025 : 0;
            avatar.weaponAnchor.position.set(-0.22, 1.26 + bob, 0.44 - recoil * 0.14);
            avatar.weaponAnchor.rotation.set(-clampedPitch * 0.85 - recoil * 0.32, 0, 0);
          }
        }
      } else if (avatar.rig && avatar.rig.isMasterChief) {
        this._animateMasterChiefRig(avatar, walkPhase, walkAmp, { onGround, aimPitch, recoil, strafeLean, sprinting, velY, fwdDot, dt });
      } else if (avatar.rig) {
        this._animateArticulatedBiped(avatar.rig, walkPhase, walkAmp, {
          onGround,
          aimPitch,
          recoil,
          strafeLean: strafeLean * (sprinting ? 1.2 : 0.85),
          strideAmp: sprinting ? 0.85 : 0.65
        });
        if (avatar.weaponAnchor) {
          avatar.weaponAnchor.rotation.set(-Math.max(-0.55, Math.min(0.55, aimPitch)) * 0.7 - recoil * 0.3, 0, 0);
        }
      } else {
        this._animateCrispBodyMotion(avatar.visualRoot, null, walkPhase, walkAmp, { onGround, aimPitch, recoil, strafeLean });
      }
      // 3D glowing recharge aura around the Spartan while shields regenerate
      if (avatar.rechargeAura) {
        avatar.rechargeAura.visible = Boolean(recharging);
        if (recharging) {
          avatar.rechargeAura.rotation.y += 2.6 * dt;
          if (avatar.rechargeRing) {
            avatar.rechargeRing.rotation.z -= 4.2 * dt;
            avatar.rechargeRing.position.y = 0.9 + Math.sin(this.animTime * 5.0) * 0.4;
          }
          const pulse = 0.97 + Math.sin(this.animTime * 8.0) * 0.04;
          avatar.rechargeAura.scale.setScalar(pulse);
        }
      }
      // Keep remote player hitboxes locked 1:1 to animated Spartan bones (head, shoulders, torso & limbs!)
      const ov = avatar.mixamoOverlay;
      if (avatar.hitRefs && avatar.group && ov) {
        const hr = avatar.hitRefs;
        avatar.group.updateMatrixWorld(true);
        const tmpW = new THREE.Vector3();
        const tmpW2 = new THREE.Vector3();
        if (hr.headHb && ov.head && ov.head.node) {
          ov.head.node.getWorldPosition(tmpW);
          avatar.group.worldToLocal(tmpW);
          hr.headHb.position.set(tmpW.x, tmpW.y + 0.13, tmpW.z);
        }
        if (hr.shoulderHb && ov.leftArm && ov.leftArm.node && ov.rightArm && ov.rightArm.node) {
          ov.leftArm.node.getWorldPosition(tmpW);
          ov.rightArm.node.getWorldPosition(tmpW2);
          tmpW.add(tmpW2).multiplyScalar(0.5);
          avatar.group.worldToLocal(tmpW);
          hr.shoulderHb.position.copy(tmpW);
        }
        if (hr.bodyHb && ov.hips && ov.hips.node) {
          ov.hips.node.getWorldPosition(tmpW);
          avatar.group.worldToLocal(tmpW);
          hr.bodyHb.position.set(tmpW.x, 0.78, tmpW.z);
        }
        if (hr.leftArmHb && ov.leftForeArm && ov.leftForeArm.node && ov.leftHand && ov.leftHand.node) {
          ov.leftForeArm.node.getWorldPosition(tmpW);
          ov.leftHand.node.getWorldPosition(tmpW2);
          tmpW.add(tmpW2).multiplyScalar(0.5);
          avatar.group.worldToLocal(tmpW);
          hr.leftArmHb.position.copy(tmpW);
        }
        if (hr.rightArmHb && ov.rightForeArm && ov.rightForeArm.node && ov.rightHand && ov.rightHand.node) {
          ov.rightForeArm.node.getWorldPosition(tmpW);
          ov.rightHand.node.getWorldPosition(tmpW2);
          tmpW.add(tmpW2).multiplyScalar(0.5);
          avatar.group.worldToLocal(tmpW);
          hr.rightArmHb.position.copy(tmpW);
        }
      }
    }

    _createPlayerAvatar(tintHex = 0x4d6b3c, isLocal = false, isEnemyTeam = false) {
      const group = new THREE.Group();
      const visualRoot = new THREE.Group();
      group.add(visualRoot);

      // Primary Hero: Real Mixamo-animated Master Chief (THREE.AnimationMixer Walk mocap!)
      const armorTint = isEnemyTeam ? 0xb91c1c : null;
      let rig = null;
      let mixer = null;
      let walkAction = null;
      let animActions = null;
      let hasProRifleAnims = false;
      let mixamoOverlay = null;
      let hasAnimatedChief = false;
      let hasMasterChief = false;
      let hasSpartanModel = false;
      const handWeapons = [null, null, null];
      let handWeaponCount = 0;
      const weaponAnchor = new THREE.Group();
      weaponAnchor.position.set(-0.26, 1.28, 0.44);

      const attachWeaponsTo = (parent, posOffset = [0, 0, 0]) => {
        // 3P character faces +Z:
        // - Halo Battle Rifle: muzzle along -X -> rotY = +PI/2 maps -X to +Z
        // - Halo 3 Shotgun: muzzle already along +Z -> rotY = 0
        // - Halo Sniper Rifle: muzzle already along +Z -> rotY = 0
        const wSpecs = [
          { tpl: this.assets.blasterLod, maxDim: 1.08, rotY: Math.PI / 2, pos: [posOffset[0], posOffset[1] - 0.024, posOffset[2] + 0.16] },
          { tpl: this.assets.shotgunLod, maxDim: 1.02, rotY: 0, pos: [posOffset[0], posOffset[1], posOffset[2] + 0.14] },
          { tpl: this.assets.railgunLod, maxDim: 1.32, rotY: 0, pos: [posOffset[0], posOffset[1] + 0.02, posOffset[2] + 0.24] }
        ];
        wSpecs.forEach((ws, i) => {
          if (!ws.tpl) return;
          const wm = this.normalizeClone(ws.tpl, {
            maxDim: ws.maxDim,
            rotY: ws.rotY,
            alignBottom: false,
            castShadow: true,
            receiveShadow: true,
            maxEmissive: 1.3
          });
          this._enhanceWeaponMaterials(wm, { isViewmodel: false });
          wm.position.set(ws.pos[0], ws.pos[1], ws.pos[2]);
          parent.add(wm);
          handWeapons[i] = wm;
          handWeaponCount++;
        });
      };

      if (this.assets.masterChiefAnim && this.assets.masterChiefAnim.scene) {
        const animRoot = new THREE.Group();
        const clone = this._cloneSkinnedObject(this.assets.masterChiefAnim.scene);
        clone.traverse((child) => {
          if (child.isMesh) {
            child.castShadow = this.gfxQuality === 'high';
            child.receiveShadow = true;
            child.frustumCulled = false;
            if (child.material) {
              const mat = child.material.clone();
              if (mat.map && THREE.SRGBColorSpace) mat.map.colorSpace = THREE.SRGBColorSpace;
              if (mat.emissiveMap && THREE.SRGBColorSpace) mat.emissiveMap.colorSpace = THREE.SRGBColorSpace;
              if (typeof mat.emissiveIntensity === 'number') mat.emissiveIntensity = Math.min(mat.emissiveIntensity, 1.3);
              if (armorTint !== null && mat.color) mat.color.lerp(new THREE.Color(armorTint), 0.45);
              child.material = mat;
            }
          }
        });
        clone.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(clone);
        const sz = new THREE.Vector3();
        const ctr = new THREE.Vector3();
        box.getSize(sz);
        box.getCenter(ctr);
        const scale = sz.y > 0.001 ? (1.88 / sz.y) : 0.01;
        clone.scale.setScalar(scale);
        clone.position.set(-ctr.x * scale, -box.min.y * scale, -ctr.z * scale);
        animRoot.add(clone);
        animRoot.updateMatrixWorld(true);
        mixamoOverlay = this._extractMixamoOverlay(animRoot);
        visualRoot.add(animRoot);
        visualRoot.add(weaponAnchor);
        attachWeaponsTo(weaponAnchor, [0, 0, 0]);

        const clips = this.assets.masterChiefAnim.animations || [];
        if (THREE.AnimationMixer) {
          mixer = new THREE.AnimationMixer(clone);
          animActions = this._buildProRifleActions(clone, mixer);
          if (animActions) {
            hasProRifleAnims = true;
            const startAct = animActions.idle || animActions.walk || Object.values(animActions)[0];
            if (startAct) startAct.play();
            mixer.update(0);
          } else if (clips.length > 0) {
            const walkClip = clips.find((c) => /walk|run/i.test(c.name)) || clips[0];
            walkAction = mixer.clipAction(walkClip);
            walkAction.setLoop(THREE.LoopRepeat);
            walkAction.timeScale = 0;
            walkAction.play();
            mixer.update(0);
          }
        }
        hasAnimatedChief = true;
        hasMasterChief = true;
        hasSpartanModel = true;
      } else if (this.assets.masterChief) {
        const mcRoot = new THREE.Group();
        const clone = this._cloneSkinnedObject(this.assets.masterChief);
        clone.traverse((child) => {
          if (child.isMesh) {
            child.castShadow = this.gfxQuality === 'high';
            child.receiveShadow = true;
            child.frustumCulled = false; // prevent skinned mesh popping at screen edges
            if (child.material) {
              const mat = child.material.clone();
              if (mat.map && THREE.SRGBColorSpace) mat.map.colorSpace = THREE.SRGBColorSpace;
              if (mat.emissiveMap && THREE.SRGBColorSpace) mat.emissiveMap.colorSpace = THREE.SRGBColorSpace;
              if (typeof mat.emissiveIntensity === 'number') mat.emissiveIntensity = Math.min(mat.emissiveIntensity, 1.4);
              if (armorTint !== null && mat.color && !String(mat.name || '').toLowerCase().includes('helmet')) {
                mat.color.lerp(new THREE.Color(armorTint), 0.45);
              }
              child.material = mat;
            }
          }
        });
        clone.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(clone);
        const sz = new THREE.Vector3();
        const ctr = new THREE.Vector3();
        box.getSize(sz);
        box.getCenter(ctr);
        const scale = sz.y > 0.001 ? (1.88 / sz.y) : 0.28;
        clone.scale.setScalar(scale);
        clone.position.set(-ctr.x * scale, -box.min.y * scale, -ctr.z * scale);
        mcRoot.add(clone);
        // Correct the baked -19.8deg contrapposto yaw around the centered origin so hips/feet face straight along +Z
        mcRoot.rotation.y = -0.345;
        mcRoot.updateMatrixWorld(true);
        rig = this._extractMasterChiefRig(mcRoot);
        visualRoot.add(mcRoot);
        visualRoot.add(weaponAnchor);
        attachWeaponsTo(weaponAnchor, [0, 0, 0]);
        hasMasterChief = true;
        hasSpartanModel = true;
      } else if (this.assets.spartanRig) {
        const spartan = this.normalizeClone(this.assets.spartanRig, {
          height: 1.82,
          alignBottom: true,
          castShadow: true,
          receiveShadow: true,
          maxEmissive: 1.4,
          tintHex: isEnemyTeam ? 0xb91c1c : 0x4d6b3c
        });
        rig = this._extractBipedRig(spartan);
        const wMount = rig.weaponMount || spartan;
        attachWeaponsTo(wMount, [0, 0.02, 0.06]);
        visualRoot.add(spartan);
        hasSpartanModel = true;
      } else {
        const torso = new THREE.Mesh(
          new THREE.BoxGeometry(0.56, 0.72, 0.34),
          new THREE.MeshStandardMaterial({ color: isEnemyTeam ? 0xb91c1c : 0x4d6b3c, metalness: 0.52, roughness: 0.38 })
        );
        torso.position.y = 1.16;
        const helm = new THREE.Mesh(
          new THREE.BoxGeometry(0.32, 0.32, 0.34),
          new THREE.MeshStandardMaterial({ color: isEnemyTeam ? 0xb91c1c : 0x4d6b3c, metalness: 0.55, roughness: 0.34 })
        );
        helm.position.y = 1.66;
        const visor = new THREE.Mesh(
          new THREE.BoxGeometry(0.26, 0.12, 0.08),
          new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.9, roughness: 0.15, emissive: 0x78350f, emissiveIntensity: 0.45 })
        );
        visor.position.set(0, 1.66, 0.16);
        const legs = new THREE.Mesh(
          new THREE.BoxGeometry(0.46, 0.82, 0.28),
          new THREE.MeshStandardMaterial({ color: 0x2f3b28, metalness: 0.35, roughness: 0.65 })
        );
        legs.position.y = 0.41;
        visualRoot.add(torso, helm, visor, legs, weaponAnchor);
        attachWeaponsTo(weaponAnchor, [0, 0, 0]);
      }

      // 3D Shield/HP Recharge Aura
      const rechargeAura = new THREE.Group();
      const shell = new THREE.Mesh(
        new THREE.IcosahedronGeometry(1.02, 1),
        new THREE.MeshBasicMaterial({ color: 0x38f29c, wireframe: true, transparent: true, opacity: 0.26, depthWrite: false })
      );
      shell.position.y = 0.96;
      const rechargeRing = new THREE.Mesh(
        new THREE.TorusGeometry(0.95, 0.028, 8, 28),
        new THREE.MeshBasicMaterial({ color: 0x38f29c, transparent: true, opacity: 0.78, depthWrite: false })
      );
      rechargeRing.rotation.x = Math.PI / 2;
      rechargeRing.position.y = 0.9;
      rechargeAura.add(shell, rechargeRing);
      rechargeAura.visible = false;
      visualRoot.add(rechargeAura);

      const hitMeshes = [];
      let hitRefs = null;
      if (!isLocal) {
        const hbMat = new THREE.MeshBasicMaterial({ visible: false });
        const bodyHb = new THREE.Mesh(new THREE.BoxGeometry(1.06, 1.56, 0.88), hbMat);
        bodyHb.position.y = 0.78; bodyHb.userData.hitbox = 'body'; group.add(bodyHb); hitMeshes.push(bodyHb);
        const shoulderHb = new THREE.Mesh(new THREE.BoxGeometry(1.32, 0.50, 0.76), hbMat);
        shoulderHb.position.y = 1.38; shoulderHb.userData.hitbox = 'body'; group.add(shoulderHb); hitMeshes.push(shoulderHb);
        const leftArmHb = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.38, 0.52), hbMat);
        leftArmHb.position.set(0.34, 1.24, 0.18); leftArmHb.userData.hitbox = 'body'; group.add(leftArmHb); hitMeshes.push(leftArmHb);
        const rightArmHb = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.38, 0.52), hbMat);
        rightArmHb.position.set(-0.34, 1.24, 0.10); rightArmHb.userData.hitbox = 'body'; group.add(rightArmHb); hitMeshes.push(rightArmHb);
        const headHb = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.58, 0.62), hbMat);
        headHb.position.set(0, 1.66, 0.06); headHb.userData.hitbox = 'head'; group.add(headHb); hitMeshes.push(headHb);
        hitRefs = { bodyHb, shoulderHb, leftArmHb, rightArmHb, headHb };
      }

      const activeIdx = this.player ? (this.player.weaponIdx || 0) : 0;
      const av = {
        group, visualRoot, rig, mixer, walkAction, animActions, hasProRifleAnims, _activeAnimKey: hasProRifleAnims ? 'idle' : null,
        mixamoOverlay, _animRate: 0, weaponAnchor, handWeapons, handWeaponCount,
        activeVariantIdx: activeIdx, rechargeAura, rechargeRing,
        hitMeshes, hitRefs, hasAnimatedChief, hasMasterChief, hasSpartanModel, isEnemyTeam, tintHex: armorTint || 0x4d6b3c
      };
      this._setAvatarVehicleVariant(av, activeIdx);
      return av;
    }

    _upgradePlayerAvatars() {
      if (this.disposed || (!this.assets.masterChiefAnim && !this.assets.masterChief && !this.assets.spartanRig)) return;
      const totalWeapons = (this.assets.blasterLod ? 1 : 0) + (this.assets.shotgunLod ? 1 : 0) + (this.assets.railgunLod ? 1 : 0);
      const wantAnim = Boolean(this.assets.masterChiefAnim);
      const wantProAnims = Boolean(this.assets.proRifleAnims);
      const wantMC = Boolean(this.assets.masterChief);
      const needsUpgrade = (av) => {
        if (!av) return false;
        if (wantAnim && !av.hasAnimatedChief) return true;
        if (wantAnim && wantProAnims && !av.hasProRifleAnims) return true;
        if (!wantAnim && wantMC && !av.hasMasterChief) return true;
        if (!av.hasSpartanModel) return true;
        if ((av.handWeaponCount || 0) < totalWeapons) return true;
        return false;
      };
      if (this.localAvatar && needsUpgrade(this.localAvatar)) {
        const wasVisible = this.localAvatar.group.visible;
        const pos = this.localAvatar.group.position.clone();
        const rot = this.localAvatar.group.rotation.clone();
        this.ensureLocalAvatar();
        this.localAvatar.group.position.copy(pos);
        this.localAvatar.group.rotation.copy(rot);
        this.localAvatar.group.visible = wasVisible;
      }
      for (const rp of this.remotePlayers.values()) {
        if (needsUpgrade(rp)) {
          const oldPos = rp.group.position.clone();
          const oldRotY = rp.group.rotation.y;
          const wasVisible = rp.group.visible;
          this.worldScene.remove(rp.group);
          disposeObject3D(rp.group);
          const av = this._createPlayerAvatar(rp.color, false, rp.isEnemyTeam);
          av.group.position.copy(oldPos);
          av.group.rotation.y = oldRotY;
          av.group.visible = wasVisible;
          this.worldScene.add(av.group);
          this._assignAvatarToRemotePlayer(rp, av);
        }
      }
    }

    ensureLocalAvatar() {
      if (this.localAvatar) {
        this.worldScene.remove(this.localAvatar.group);
        disposeObject3D(this.localAvatar.group);
        this.localAvatar = null;
      }
      this.localAvatar = this._createPlayerAvatar(0x38e0ff, true);
      this.localAvatar.group.visible = this.cameraMode === 'third';
      this.worldScene.add(this.localAvatar.group);
    }

    toggleCameraMode() {
      this.cameraMode = this.cameraMode === 'first' ? 'third' : 'first';
      if (this.btnCamToggle) {
        this.btnCamToggle.textContent = this.cameraMode === 'third' ? '3P' : '1P';
        this.btnCamToggle.classList.toggle('third', this.cameraMode === 'third');
      }
      if (this.localAvatar) {
        this.localAvatar.group.visible = this.cameraMode === 'third' && this.mode === 'playing';
      }
      this.showKillBanner(this.cameraMode === 'third' ? '3RD PERSON VIEW' : '1ST PERSON VIEW');
    }

    _getSafeSpawnPoint(idx = 0) {
      const pool = (this.arenaSpawnPoints && this.arenaSpawnPoints.length > 0)
        ? this.arenaSpawnPoints
        : [
            { x: 0, y: 0, z: 36 }, { x: 0, y: 0, z: -36 }, { x: 38, y: 0, z: 0 }, { x: -38, y: 0, z: 0 },
            { x: 34, y: 0, z: 34 }, { x: -34, y: 0, z: 34 }, { x: 34, y: 0, z: -34 }, { x: -34, y: 0, z: -34 }
          ];
      const threats = [];
      if (this.enemies) {
        for (const e of this.enemies) {
          if (e && e.hp > 0 && e.group) threats.push(e.group.position);
        }
      }
      if (this.remotePlayers && this.playMode !== 'coop') {
        for (const rp of this.remotePlayers.values()) {
          if (rp && rp.alive && rp.group) threats.push(rp.group.position);
        }
      }
      const usable = pool;
      if (threats.length === 0) {
        const pt = usable[((idx % usable.length) + usable.length) % usable.length];
        return new THREE.Vector3(pt.x, pt.y + PLAYER_HEIGHT + 0.15, pt.z);
      }
      const scored = [];
      for (const pt of usable) {
        let minD = Infinity;
        for (const th of threats) {
          const d = Math.hypot(pt.x - th.x, pt.z - th.z);
          if (d < minD) minD = d;
        }
        scored.push({ pt, minD, score: minD });
      }
      scored.sort((a, b) => b.score - a.score);
      // Prefer spawn points at least 18m from every enemy/hostile player, with slight variety across top 3
      const safe = scored.filter((c) => c.minD >= 18.0);
      const pickPool = safe.length > 0 ? safe : scored.slice(0, Math.min(3, scored.length));
      const chosen = pickPool[Math.floor(Math.random() * Math.min(3, pickPool.length))].pt;
      return new THREE.Vector3(chosen.x, chosen.y + PLAYER_HEIGHT + 0.15, chosen.z);
    }

    _getSpawnPoint(idx = 0) {
      if (this.arenaSpawnPoints && this.arenaSpawnPoints.length > 0) {
        const pt = this.arenaSpawnPoints[((idx % this.arenaSpawnPoints.length) + this.arenaSpawnPoints.length) % this.arenaSpawnPoints.length];
        return new THREE.Vector3(pt.x, pt.y + PLAYER_HEIGHT + 0.15, pt.z);
      }
      const spawns = [
        [0, 36], [0, -36], [38, 0], [-38, 0],
        [34, 34], [-34, 34], [34, -34], [-34, -34]
      ];
      const pt = spawns[((idx % spawns.length) + spawns.length) % spawns.length];
      return new THREE.Vector3(pt[0], PLAYER_HEIGHT, pt[1]);
    }

    clearRemotePlayers() {
      for (const rp of this.remotePlayers.values()) {
        this.worldScene.remove(rp.group);
        disposeObject3D(rp.group);
      }
      this.remotePlayers.clear();
    }

    initLanClient() {
      if (this.lanNameInput) {
        const saved = localStorage.getItem('aegis_fps_lan_name') || '';
        if (saved) this.lanNameInput.value = saved;
      }
      fetch('/api/info').then((r) => r.json()).then((info) => {
        if (info && info.primaryUrl) this.lan.lanUrl = String(info.primaryUrl).replace(/\/+$/, '');
        if (Array.isArray(info?.fpsRooms)) this.renderLanRoomsList(info.fpsRooms);
      }).catch(() => {});

      const connect = (overrideWsUrl = null, onOpenCb = null) => {
        if (this.disposed) return;
        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        const targetUrl = overrideWsUrl || this.lan.targetWsUrl || `${proto}//${location.host}`;
        if (this.lan.ws) {
          try { this.lan.ws._manualClose = true; this.lan.ws.close(); } catch (_) {}
        }
        let ws;
        try { ws = new WebSocket(targetUrl); } catch (_) { return; }
        this.lan.ws = ws;
        ws.addEventListener('open', () => {
          if (this.lan.ws !== ws) return;
          this.lan.connected = true;
          if (onOpenCb) {
            onOpenCb();
            return;
          }
          if (this.lan.room && this.lan.token) {
            this.setLanStatus('');
            this.sendLan({ type: 'fps_rejoin', code: this.lan.room.code, playerId: this.lan.playerId, token: this.lan.token });
          } else if (this.lan.autoJoin) {
            this.sendLan({
              type: 'fps_join_or_create',
              code: this.lan.autoJoin.code,
              mode: this.lan.autoJoin.mode,
              map: this.currentMap,
              isHost: Boolean(this.lan.autoJoin.isHost),
              name: this.lan.autoJoin.name,
              spawnIdx: this.lan.autoJoin.spawnIdx
            });
          } else if (this.lan.room) {
            this.setLanStatus('تمت إعادة الاتصال بالسيرفر — جاري مزامنة الغرفة...');
            this.sendLan({ type: 'fps_room_sync' });
          } else {
            this.setLanStatus('');
            this.sendLan({ type: 'fps_list' });
          }
        });
        ws.addEventListener('message', (ev) => {
          let msg;
          try { msg = JSON.parse(ev.data); } catch (_) { return; }
          this.handleLanMessage(msg);
        });
        ws.addEventListener('close', () => {
          if (ws._manualClose || this.lan.ws !== ws) return;
          this.lan.connected = false;
          if (this.lan.room) {
            this.setLanStatus('انقطع الاتصال بالسيرفر — جاري إعادة المحاولة...');
            if (this.mode === 'playing') this.showKillBanner('DISCONNECTED — RECONNECTING...');
          } else {
            this.lan.targetWsUrl = null;
            this.setLanStatus('غير متصل بالسيرفر المحلي');
          }
          if (!this.disposed) setTimeout(() => connect(), 2500);
        });
      };
      this.lan.connectTo = (wsUrl, onOpenCb = null) => {
        this.lan.targetWsUrl = wsUrl || null;
        connect(wsUrl || null, onOpenCb);
      };
      connect();
      this.lan.listTimer = setInterval(() => {
        if (this.lan.connected && this.mode === 'start' && !this.lan.room) {
          if (this.lan.autoJoin) {
            this.sendLan({
              type: 'fps_join_or_create',
              code: this.lan.autoJoin.code,
              mode: this.lan.autoJoin.mode,
              map: this.currentMap,
              isHost: Boolean(this.lan.autoJoin.isHost),
              name: this.lan.autoJoin.name,
              spawnIdx: this.lan.autoJoin.spawnIdx
            });
          } else {
            this.sendLan({ type: 'fps_list' });
          }
        }
      }, 3000);
    }

    sendLan(payload) {
      const ws = this.lan.ws;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      // Drop stale high-frequency position packets if socket buffer backs up on slow Wi-Fi
      if (payload && payload.type === 'fps_state' && ws.bufferedAmount > 8192) return;
      try { ws.send(JSON.stringify(payload)); } catch (_) {}
    }

    pushBattleLog(text, kind = 'kill') {
      const feed = document.getElementById('battle-feed');
      if (!feed || !text) return;
      const el = document.createElement('div');
      el.className = `bf-item bf-${kind}`;
      el.textContent = text;
      feed.appendChild(el);
      while (feed.children.length > 4) {
        feed.firstElementChild?.remove();
      }
      setTimeout(() => {
        el.classList.add('bf-fade');
        setTimeout(() => el.remove(), 480);
      }, 5200);
    }

    clearBattleLog() {
      const feed = document.getElementById('battle-feed');
      if (feed) feed.innerHTML = '';
    }

    setLanStatus(text) {
      if (this.lanStatusMsg) this.lanStatusMsg.textContent = text || '';
    }

    renderLanRoomsList(rooms) {
      if (!this.lanRoomsList) return;
      this.lanRoomsList.innerHTML = '';
      if (!rooms || rooms.length === 0) {
        this.lanRoomsList.innerHTML = '<div style="font-size:11px;color:#64748b;text-align:center;">لا توجد غرف LAN مفتوحة حالياً — أنشئ غرفة جديدة</div>';
        return;
      }
      rooms.forEach((r) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'lan-room-item';
        const modeTxt = r.mode === 'coop' ? 'CO-OP' : 'PvP';
        btn.innerHTML = `<span><strong>${r.code}</strong> · ${r.hostName}</span><span>${modeTxt} · ${r.playerCount}/${r.maxPlayers}</span>`;
        btn.addEventListener('click', () => {
          const name = (this.lanNameInput?.value || '').trim();
          if (name) localStorage.setItem('aegis_fps_lan_name', name);
          if (r.wsUrl && this.lan.connectTo) {
            this.setLanStatus('جاري الاتصال بالغرفة...');
            this.lan.connectTo(r.wsUrl, () => {
              this.sendLan({ type: 'fps_join', code: r.code, name });
            });
          } else {
            this.sendLan({ type: 'fps_join', code: r.code, name });
          }
        });
        this.lanRoomsList.appendChild(btn);
      });
    }

    renderLanLobby() {
      const room = this.lan.room;
      const inRoom = Boolean(room);
      this.lanLobbyCard?.classList.toggle('hidden', !inRoom);
      this.lanControlsEl?.classList.toggle('hidden', inRoom || this.playMode === 'solo');
      if (this.btnStart) this.btnStart.classList.toggle('hidden', inRoom);
      if (!room) return;
      if (this.lanLobbyCode) this.lanLobbyCode.textContent = room.code;
      if (this.lanLobbyMode) this.lanLobbyMode.textContent = room.mode === 'coop' ? 'تعاون' : 'مواجهة';
      if (this.lanLobbyUrl) this.lanLobbyUrl.textContent = this.lan.lanUrl ? `LAN: ${this.lan.lanUrl}` : '';
      if (this.lanLobbyPlayers) {
        this.lanLobbyPlayers.innerHTML = '';
        room.players.forEach((pl) => {
          const chip = document.createElement('span');
          chip.className = 'lan-player-chip' + (pl.id === this.lan.playerId ? ' me' : '');
          chip.textContent = (pl.id === room.hostId ? '★ ' : '') + pl.name;
          this.lanLobbyPlayers.appendChild(chip);
        });
      }
      const isHost = room.hostId === this.lan.playerId;
      document.querySelectorAll('#lobby-mode-seg .al-seg-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.lmode === (room.mode === 'coop' ? 'coop' : 'pvp'));
        b.disabled = !isHost;
      });
      this.mapBtns.forEach((b) => {
        b.classList.toggle('active', b.dataset.map === (room.map || this.currentMap));
        b.disabled = !isHost;
      });
      if (this.btnLanStart) {
        this.btnLanStart.disabled = !isHost;
        this.btnLanStart.textContent = isHost ? 'ابدأ المعركة' : 'بانتظار المضيف لبدء المعركة...';
      }
      if (typeof window._onFpsLanLobbyChange === 'function') {
        window._onFpsLanLobbyChange(room, isHost);
      }
      this._syncPauseMapAccess();
    }

    _assignAvatarToRemotePlayer(rp, av) {
      rp.group = av.group;
      rp.visualRoot = av.visualRoot;
      rp.rig = av.rig;
      rp.mixer = av.mixer;
      rp.walkAction = av.walkAction;
      rp.animActions = av.animActions;
      rp.hasProRifleAnims = av.hasProRifleAnims;
      rp._activeAnimKey = av._activeAnimKey;
      rp.mixamoOverlay = av.mixamoOverlay;
      rp._animRate = av._animRate || 0;
      rp.weaponAnchor = av.weaponAnchor;
      rp.handWeapons = av.handWeapons;
      rp.handWeaponCount = av.handWeaponCount;
      rp.activeVariantIdx = av.activeVariantIdx;
      rp.hasAnimatedChief = av.hasAnimatedChief;
      rp.hasMasterChief = av.hasMasterChief;
      rp.hasSpartanModel = av.hasSpartanModel;
      rp.rechargeAura = av.rechargeAura;
      rp.rechargeRing = av.rechargeRing;
      rp.hitMeshes = av.hitMeshes;
      rp.hitRefs = av.hitRefs;
      rp._animWeights = null;
      rp._adsBlend = 0;
      rp._sprintCarryBlend = 0;
      rp._aimPitchSm = undefined;
      rp._preOverlayQuats = null;
      rp._wpnColX = 0;
      rp._wpnColY = 0;
      rp._wpnColZ = 0;
      rp.hitMeshes.forEach((m) => (m.userData.remotePlayer = rp));
    }

    syncRemotePlayersFromRoom(room) {
      if (!room || !Array.isArray(room.players)) return;
      const palette = [0x38e0ff, 0xff4769, 0xfbbf24, 0x34d399, 0xc084fc, 0xf97316, 0x60a5fa, 0xf43f5e];
      const keep = new Set();
      room.players.forEach((pl) => {
        if (pl.id === this.lan.playerId) return;
        keep.add(pl.id);
        const isAlly = room.mode === 'coop';
        let rp = this.remotePlayers.get(pl.id);
        if (!rp) {
          const col = isAlly ? 0x38e0ff : palette[(pl.colorIdx || 0) % palette.length];
          const av = this._createPlayerAvatar(col, false, !isAlly);
          const sp = this._getSpawnPoint(pl.spawnIdx || 0);
          const spawnFootY = sp.y - PLAYER_HEIGHT;
          av.group.position.set(sp.x, spawnFootY, sp.z);
          this.worldScene.add(av.group);
          rp = {
            id: pl.id,
            name: pl.name,
            color: col,
            isEnemyTeam: !isAlly,
            recharging: false,
            targetPos: new THREE.Vector3(sp.x, spawnFootY, sp.z),
            prevPos: new THREE.Vector3(sp.x, spawnFootY, sp.z),
            hasReceivedState: false,
            targetYaw: 0,
            targetPitch: 0,
            curYaw: 0,
            speed: 0,
            velY: 0,
            onGround: true,
            walkPhase: 0,
            walkAmp: 0,
            hp: pl.hp ?? 100,
            maxHp: pl.maxHp ?? 100,
            alive: pl.alive !== false
          };
          this._assignAvatarToRemotePlayer(rp, av);
          this.remotePlayers.set(pl.id, rp);
        } else {
          if (pl.name && rp.name !== pl.name) rp.name = pl.name;
          rp.hp = pl.hp ?? rp.hp;
          rp.maxHp = pl.maxHp ?? rp.maxHp;
          rp.alive = pl.alive !== false;
          rp.group.visible = rp.alive;
        }
      });
      for (const [id, rp] of this.remotePlayers.entries()) {
        if (!keep.has(id)) {
          this.worldScene.remove(rp.group);
          disposeObject3D(rp.group);
          this.remotePlayers.delete(id);
        }
      }
    }

    _syncPauseMapAccess() {
      const inLan = Boolean(this.lan.room);
      const isHost = !inLan || this.lan.room.hostId === this.lan.playerId;
      // Lock ALL map buttons (both start menu lobby AND pause menu) strictly to the host
      this.mapBtns.forEach((b) => {
        b.disabled = !isHost;
        b.classList.toggle('active', b.dataset.map === this.currentMap);
        b.title = isHost ? '' : 'المضيف فقط يمكنه تغيير الخريطة';
      });
    }

    _switchRoomMap(nextMap, { fromServer = false } = {}) {
      const target = isValidMapId(nextMap) ? nextMap : 'meadow';
      this.mapBtns = Array.from(document.querySelectorAll('.map-btn'));
      this.mapBtns.forEach((b) => b.classList.toggle('active', b.dataset.map === target));
      if (target === this.currentMap && !fromServer) return;
      this.currentMap = target;
      try { localStorage.setItem(STORAGE_KEY_MAP, target); } catch (_) {}
      // While still in the menu, keep map switching instant (2D preview only).
      // The 3D scene will be built cleanly when the match starts.
      if (this.mode === 'start') {
        if (this.lan.room && this.lan.room.hostId === this.lan.playerId) {
          this.lan.room.map = target;
        }
        return;
      }
      this.buildMap(target);
      this.ensureReadyForMap(target, { showOverlay: true }).then(() => {
        if (this.disposed) return;
        this.mapBtns.forEach((b) => b.classList.toggle('active', b.dataset.map === this.currentMap));
        if (this.player && (this.mode === 'playing' || this.mode === 'paused')) {
          const meIdx = this.lan.room
            ? Math.max(0, this.lan.room.players.findIndex((pl) => pl.id === this.lan.playerId))
            : 0;
          const sp = this._getSafeSpawnPoint(meIdx);
          this.player.pos.copy(sp);
          this.player.vel.set(0, 0, 0);
          this.player.shield = this.player.maxShield;
          this.player.health = this.player.maxHealth;
          this.player.alive = true;
          if (this.localAvatar) this.localAvatar.group.visible = this.cameraMode === 'third';
          if (this.lan.room) {
            this.syncRemotePlayersFromRoom(this.lan.room);
            this.lan.sendAccum = 99;
          }
          this.updateHUD();
        }
        this._syncPauseMapAccess();
      });
    }

    handleLanMessage(msg) {
      switch (msg.type) {
        case 'fps_rooms':
          this.renderLanRoomsList(msg.rooms || []);
          break;
        case 'fps_error':
          this.setLanStatus(msg.message || 'خطأ في الاتصال');
          break;
        case 'fps_room_closed':
          this.lan.room = null;
          this.clearRemotePlayers();
          this.hudLanPill?.classList.add('hidden');
          this.setLanStatus(msg.reason || 'تم إغلاق الغرفة');
          this.pushBattleLog(msg.reason || 'غادر المضيف — تم إغلاق الغرفة', 'left');
          if (this.mode === 'playing' || this.mode === 'paused') {
            this.goToWelcome();
          }
          this.renderLanLobby();
          this._syncPauseMapAccess();
          if (this.lan.targetWsUrl && this.lan.connectTo) {
            this.lan.connectTo(null, () => this.sendLan({ type: 'fps_list' }));
          } else {
            this.sendLan({ type: 'fps_list' });
          }
          break;
        case 'fps_joined':
          this.lan.playerId = msg.playerId;
          this.lan.token = msg.token;
          this.lan.room = msg.room;
          this.playMode = msg.room.mode;
          this.setLanStatus('');
          if (msg.room.map && msg.room.map !== this.currentMap) {
            this.buildMap(msg.room.map);
          }
          this.renderLanLobby();
          this._syncPauseMapAccess();
          break;
        case 'fps_room_state':
        case 'fps_player_left': {
          const prevHostId = this.lan.room ? this.lan.room.hostId : null;
          this.lan.room = msg.room;
          // Match ended while we were disconnected
          if (prevHostId && !msg.room.started && (this.mode === 'playing' || this.mode === 'paused')) {
            this.clearRemotePlayers();
            this.hudLanPill?.classList.add('hidden');
            this.goToWelcome();
          }
          if (msg.type === 'fps_player_left') {
            if (msg.hostChanged || (prevHostId && prevHostId !== msg.room.hostId)) {
              const iAmNewHost = msg.room.hostId === this.lan.playerId;
              const notice = iAmNewHost
                ? `غادر المضيف (${msg.leftName || ''}) — انتقلت القيادة إليك!`
                : `غادر المضيف (${msg.leftName || ''}) — المضيف الجديد: ${msg.newHostName || ''}`;
              this.setLanStatus(notice);
              this.pushBattleLog(`غادر ${msg.leftName || 'المضيف'} · المضيف: ${iAmNewHost ? 'أنت' : (msg.newHostName || '')}`, 'left');
              if (this.mode === 'playing' || this.mode === 'paused') {
                this.showKillBanner(iAmNewHost ? 'أصبحت المضيف' : `المضيف الجديد: ${msg.newHostName || ''}`);
              }
            } else if (msg.leftName) {
              this.setLanStatus(`غادر ${msg.leftName} الغرفة`);
              this.pushBattleLog(`غادر ${msg.leftName}`, 'left');
              if (this.mode === 'playing' || this.mode === 'paused') {
                this.showKillBanner(`غادر ${msg.leftName}`);
              }
            }
          } else if (msg.event === 'joined' && msg.eventPlayer) {
            this.setLanStatus(`انضم ${msg.eventPlayer} إلى الغرفة`);
            this.pushBattleLog(`انضم ${msg.eventPlayer}`, 'join');
            if (this.mode === 'playing' || this.mode === 'paused') {
              this.showKillBanner(`انضم ${msg.eventPlayer}`);
            }
          } else if (msg.mapChanged && this.mode === 'start') {
            this.setLanStatus(`غيّر المضيف الخريطة`);
          }
          if (msg.room.map && msg.room.map !== this.currentMap) {
            if (this.mode === 'start') {
              this.currentMap = msg.room.map;
            } else if (msg.mapChanged || this.mode === 'playing' || this.mode === 'paused') {
              this._switchRoomMap(msg.room.map, { fromServer: true });
            }
          }
          this.renderLanLobby();
          this._syncPauseMapAccess();
          if (this.mode === 'playing' || this.mode === 'paused') this.syncRemotePlayersFromRoom(msg.room);
          // Respawned by the server while this phone was disconnected
          const self = msg.room.players.find((pl) => pl.id === this.lan.playerId);
          if (msg.room.mode === 'pvp' && self && self.alive && this._diedAt && this.player && this.player.alive === false
            && performance.now() - this._diedAt > 1000) {
            this.handleLanMessage({ type: 'fps_respawn', playerId: self.id, spawnIdx: self.spawnIdx, hp: self.hp });
          }
          break;
        }
        case 'fps_return_lobby': {
          this.lan.room = msg.room;
          this.playMode = msg.room.mode;
          this.clearRemotePlayers();
          this.hudLanPill?.classList.add('hidden');
          this.goToWelcome();
          this.setLanStatus('عاد الجميع إلى غرفة الانتظار');
          this.renderLanLobby();
          this._syncPauseMapAccess();
          break;
        }
        case 'fps_match_start': {
          this.audio.unlock();
          this.lan.room = msg.room;
          this.playMode = msg.room.mode;
          const targetMap = msg.room.map || this.currentMap || 'meadow';
          this.currentMap = targetMap;
          const me = msg.room.players.find((pl) => pl.id === this.lan.playerId);
          if (this._builtMapId !== targetMap) {
            this.buildMap(targetMap);
          }
          this.ensureReadyForMap(targetMap, { showOverlay: true })
            .catch((err) => console.error('LAN map load error:', err))
            .then(() => {
              if (this.disposed) return;
              this._setLoadingOverlay(false);
              // Host may have returned everyone to the lobby while the map was loading
              if (!this.lan.room || !this.lan.room.started) return;
              this.startGame(me ? me.spawnIdx : 0);
              const activeRoom = this.lan.room || msg.room;
              this.syncRemotePlayersFromRoom(activeRoom);
              this.sendLan({ type: 'fps_room_sync' });
              this.lan.sendAccum = 99;
              if (this.hudLanPill) {
                this.hudLanPill.textContent = `LAN · ${activeRoom.code} · ${activeRoom.mode === 'coop' ? 'تعاون' : 'مواجهة'}`;
                this.hudLanPill.classList.remove('hidden');
              }
              this.showWaveBanner(
                activeRoom.mode === 'coop' ? 'معركة تعاون' : 'معركة مواجهة',
                `غرفة ${activeRoom.code} · ${activeRoom.players.length} لاعبين`
              );
            });
          break;
        }
        case 'fps_state': {
          let rp = this.remotePlayers.get(msg.id);
          if (!rp && msg.id && msg.id !== this.lan.playerId) {
            if (this.lan.room) this.syncRemotePlayersFromRoom(this.lan.room);
            rp = this.remotePlayers.get(msg.id);
            if (!rp) {
              const nowMs = Date.now();
              if (!this._lastRoomSyncReq || nowMs - this._lastRoomSyncReq > 1000) {
                this._lastRoomSyncReq = nowMs;
                this.sendLan({ type: 'fps_room_sync' });
              }
              break;
            }
          }
          if (!rp) break;
          // Ignore stale pre-death packets right after fps_kill so corpses never flicker back visible
          if (!rp.alive && msg.alive === true && (Date.now() - (rp.killedAt || 0) < 2200)) break;
          const nextX = Number.isFinite(msg.x) ? msg.x : rp.targetPos.x;
          const nextY = Number.isFinite(msg.y) ? (msg.y - PLAYER_HEIGHT) : rp.targetPos.y;
          const nextZ = Number.isFinite(msg.z) ? msg.z : rp.targetPos.z;
          const nextYaw = Number.isFinite(msg.yaw) ? (msg.yaw + Math.PI) : rp.targetYaw;
          const nextPitch = Number.isFinite(msg.pitch) ? Math.max(-1.42, Math.min(1.42, msg.pitch)) : rp.targetPitch;
          const nextSpeed = Number.isFinite(msg.speed) ? Math.max(0, Math.min(25, msg.speed)) : 0;
          const nextWalk = Number.isFinite(msg.walkPhase) ? msg.walkPhase : rp.walkPhase;
          const nowPerf = performance.now();
          const pktDt = rp.lastStateAt ? Math.max(0.016, Math.min(0.25, (nowPerf - rp.lastStateAt) / 1000)) : 0.04;
          rp.lastStateAt = nowPerf;
          const jumpDist = Math.hypot(nextX - rp.targetPos.x, nextZ - rp.targetPos.z);
          if (!rp.targetVel) rp.targetVel = new THREE.Vector3();
          if (jumpDist < 8.0) {
            const vx = Math.max(-12, Math.min(12, (nextX - rp.targetPos.x) / pktDt));
            const vy = Math.max(-18, Math.min(18, (nextY - rp.targetPos.y) / pktDt));
            const vz = Math.max(-12, Math.min(12, (nextZ - rp.targetPos.z) / pktDt));
            rp.targetVel.lerp(this._tmpVecA.set(vx, vy, vz), 0.65);
          } else {
            rp.targetVel.set(0, 0, 0);
          }
          rp.prevPos.copy(rp.targetPos);
          rp.targetPos.set(nextX, nextY, nextZ);
          this._pushSnapshot(rp, Number.isFinite(msg.t) ? msg.t : nowPerf, nowPerf);
          if (!rp.hasReceivedState) {
            rp.group.position.copy(rp.targetPos);
            rp.prevPos.copy(rp.targetPos);
            rp.curYaw = nextYaw;
            rp.hasReceivedState = true;
          }
          rp.targetYaw = nextYaw;
          rp.targetPitch = nextPitch;
          rp.speed = nextSpeed;
          rp.onGround = msg.onGround !== false;
          rp.walkPhase = nextWalk;
          rp.recharging = Boolean(msg.recharging);
          rp.aiming = Boolean(msg.aiming);
          rp.shooting = Boolean(msg.shooting);
          if (typeof msg.weaponIdx === 'number') this._setAvatarVehicleVariant(rp, msg.weaponIdx);
          if (typeof msg.hp === 'number' && Number.isFinite(msg.hp)) rp.hp = msg.hp;
          if (typeof msg.maxHp === 'number' && Number.isFinite(msg.maxHp)) rp.maxHp = msg.maxHp;
          if (typeof msg.alive === 'boolean') {
            rp.alive = msg.alive;
            rp.group.visible = rp.alive;
          }
          break;
        }
        case 'fps_shoot': {
          const from = new THREE.Vector3(msg.ox, msg.oy, msg.oz);
          const to = new THREE.Vector3(msg.tx, msg.ty, msg.tz);
          const dir = to.clone().sub(from).normalize();
          this.spawnParticles(from, 0xffc27a, 4, 6, dir);
          this.spawnParticles(to, 0xffc27a, 5, 5, dir.negate());
          this.audio.playEnemyShot();
          break;
        }
        case 'fps_hp_update': {
          const rp = this.remotePlayers.get(msg.playerId);
          if (rp) {
            rp.hp = typeof msg.hp === 'number' ? msg.hp : rp.hp;
            if (typeof msg.maxHp === 'number') rp.maxHp = msg.maxHp;
          }
          break;
        }
        case 'fps_damage': {
          if (this.mode !== 'playing' || !this.player || !this.player.alive) break;
          this.player.lastDamageTime = this.animTime;
          this.damageFlash = 0.65;
          this.screenShake = Math.max(this.screenShake, 0.18);
          this.audio.playPlayerHit();
          this.player.shield = msg.hp;
          this.player.health = msg.hp;
          if (msg.hp <= 0) {
            this._onLocalPlayerEliminated(msg.fromName);
          }
          this.updateHUD();
          break;
        }
        case 'fps_kill': {
          this.lan.room = msg.room;
          if (msg.victimId === this.lan.playerId && this.player && this.player.alive !== false) {
            this._onLocalPlayerEliminated(msg.killerName);
          }
          const killTxt = !msg.killerId ? `سقط ${msg.victimName}` : msg.isHead
            ? `${msg.killerName} ◎ ${msg.victimName}`
            : `${msg.killerName} ✦ ${msg.victimName}`;
          this.pushBattleLog(killTxt, msg.isHead ? 'head' : 'kill');
          if (msg.killerId === this.lan.playerId && this.player) {
            this.player.kills += 1;
            this.player.score += msg.isHead ? 250 : 150;
            this.showKillBanner(msg.isHead ? `إصابة رأس · ${msg.victimName}` : `قضيت على ${msg.victimName}`);
          } else {
            this.showKillBanner(killTxt);
          }
          const victimRp = this.remotePlayers.get(msg.victimId);
          if (victimRp) {
            victimRp.alive = false;
            victimRp.killedAt = Date.now();
            victimRp.speed = 0;
            victimRp.aiming = false;
            victimRp.shooting = false;
            victimRp.group.visible = false;
            this.spawnParticles(victimRp.group.position.clone().add(new THREE.Vector3(0, 1.2, 0)), 0xff4769, 16, 8);
          }
          this.updateHUD();
          break;
        }
        case 'fps_respawn': {
          if (msg.playerId === this.lan.playerId && this.player) {
            const sp = this._getSafeSpawnPoint(msg.spawnIdx);
            this.player.pos.copy(sp);
            this.player.vel.set(0, 0, 0);
            this.player.shield = msg.hp || 100;
            this.player.health = this.player.shield;
            this.player.alive = true;
            this.player.lastDamageTime = this.animTime;
            this.player.jumpBuffer = 0;
            this.player.reloading = false;
            this.player.reloadProgress = 0;
            this.mouseDown = false;
            this.mouseRight = false;
            this.touchFireHeld = false;
            this.touchSprint = false;
            this.btnTouchAds?.classList.remove('pressed');
            this.btnTouchSprint?.classList.remove('pressed');
            this.btnTouchFire?.classList.remove('pressed');
            this.btnTouchFireLeft?.classList.remove('pressed');
            this.railScopeEl?.classList.add('hidden');
            this.crosshairEl?.classList.remove('hidden');
            if (this.localAvatar) this.localAvatar.group.visible = this.cameraMode === 'third';
            if (this.audio && this.audio.playRespawn) this.audio.playRespawn();
            this._diedAt = 0;
            this.bannerTimer = 0;
            this.waveBanner?.classList.add('hidden');
            this.showKillBanner('RESPAWNED');
            this.updateHUD();
          } else {
            const rp = this.remotePlayers.get(msg.playerId);
            if (rp) {
              const sp = this._getSpawnPoint(msg.spawnIdx);
              const footY = sp.y - PLAYER_HEIGHT;
              rp.targetPos.set(sp.x, footY, sp.z);
              rp.prevPos.set(sp.x, footY, sp.z);
              rp.snaps = [];
              rp.group.position.set(sp.x, footY, sp.z);
              rp.hasReceivedState = false;
              rp.killedAt = 0;
              rp.speed = 0;
              rp.aiming = false;
              rp.shooting = false;
              rp.hp = msg.hp || 100;
              rp.alive = true;
              rp.recharging = false;
              rp.group.visible = true;
            }
          }
          break;
        }
        default:
          break;
      }
    }

    _updateRespawnCountdown() {
      if (!this._diedAt) return;
      const s = Math.max(1, Math.ceil(RESPAWN_SECONDS - (performance.now() - this._diedAt) / 1000));
      if (s !== this._respawnShown) {
        this._respawnShown = s;
        this.showWaveBanner('ELIMINATED', `${this._killedBy ? `BY ${this._killedBy} · ` : ''}RESPAWNING IN ${s}s`);
      }
    }

    _onLocalPlayerEliminated(killerName = '') {
      if (!this.player) return;
      this.player.alive = false;
      this.player.shield = 0;
      this.player.health = 0;
      this.player.vel.set(0, 0, 0);
      this.player.jumpBuffer = 0;
      this.player.reloading = false;
      this.player.reloadProgress = 0;
      this.mouseDown = false;
      this.mouseRight = false;
      this.touchFireHeld = false;
      this.touchSprint = false;
      this.btnTouchAds?.classList.remove('pressed');
      this.btnTouchSprint?.classList.remove('pressed');
      this.btnTouchFire?.classList.remove('pressed');
      this.btnTouchFireLeft?.classList.remove('pressed');
      this.btnTouchFireLeft?.classList.add('hidden');
      this.railScopeEl?.classList.add('hidden');
      this.muzzleFlashMesh && (this.muzzleFlashMesh.visible = false);
      if (this.localAvatar) this.localAvatar.group.visible = false;
      if (this.weaponGroup) this.weaponGroup.visible = false;
      if (this.audio) {
        this.audio.stopShieldAudio();
        this.audio.scheduleRespawnCountdown(RESPAWN_SECONDS);
      }
      this._diedAt = performance.now();
      this._killedBy = killerName;
      this._respawnShown = -1;
      this._updateRespawnCountdown();
    }

    // Remote players are drawn INTERP_MS in the past, between two real positions,
    // timed by the sender's clock so uneven packet arrival does not show as jumps.
    _pushSnapshot(rp, t, now) {
      const d = now - t;
      const last = rp.snaps && rp.snaps[rp.snaps.length - 1];
      const p = rp.targetPos;
      // Reset after a reload, long stall or teleport
      if (!last || t <= last.t || t - last.t > 500 || Math.hypot(p.x - last.x, p.y - last.y, p.z - last.z) > 8) {
        rp.snaps = [];
        rp.clockOffset = d;
      } else {
        // Track the fastest delivery seen; creep upward to absorb clock drift
        rp.clockOffset = Math.min(d, rp.clockOffset + 0.5);
      }
      rp.snaps.push({ t, x: p.x, y: p.y, z: p.z });
      if (rp.snaps.length > 30) rp.snaps.shift();
    }

    _sampleSnapshots(rp, now, out) {
      const s = rp.snaps;
      const rt = now - rp.clockOffset - 100; // INTERP_MS
      let i = s.length - 1;
      while (i > 0 && s[i - 1].t > rt) i--;
      const b = s[i];
      const a = s[i - 1] || b;
      if (a === b) return out.set(b.x, b.y, b.z);
      // Allow up to 50 ms of prediction if a packet is late
      const k = Math.max(0, (Math.min(rt, b.t + 50) - a.t) / (b.t - a.t));
      return out.set(a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k, a.z + (b.z - a.z) * k);
    }

    updateRemotePlayers(dt) {
      this.worldCamera.updateMatrixWorld();
      this._tmpMat.multiplyMatrices(this.worldCamera.projectionMatrix, this.worldCamera.matrixWorldInverse);
      if (!this._viewFrustum) { this._viewFrustum = new THREE.Frustum(); this._avatarSphere = new THREE.Sphere(new THREE.Vector3(), 2.6); }
      this._viewFrustum.setFromProjectionMatrix(this._tmpMat);
      for (const rp of this.remotePlayers.values()) {
        if (!rp || !rp.group) continue;
        if (!rp.alive) {
          rp.group.visible = false;
          continue;
        }
        rp.group.visible = true;
        if (!Number.isFinite(rp.targetPos.x) || !Number.isFinite(rp.targetPos.y) || !Number.isFinite(rp.targetPos.z)) {
          continue;
        }
        const prevY = rp.group.position.y;
        const oldX = rp.group.position.x;
        const oldZ = rp.group.position.z;
        if (rp.snaps && rp.snaps.length) {
          this._sampleSnapshots(rp, performance.now(), rp.group.position);
        } else {
          rp.group.position.copy(rp.targetPos);
        }
        const dx = rp.group.position.x - oldX;
        const dz = rp.group.position.z - oldZ;
        const moveDist = Math.hypot(dx, dz);
        rp.velY = (rp.group.position.y - prevY) / Math.max(0.001, dt);
        const curYaw = Number.isFinite(rp.curYaw) ? rp.curYaw : 0;
        const tgtYaw = Number.isFinite(rp.targetYaw) ? rp.targetYaw : curYaw;
        const rawDelta = tgtYaw - curYaw;
        const dYaw = Math.atan2(Math.sin(rawDelta), Math.cos(rawDelta));
        const yawAlpha = 1 - Math.exp(-12.0 * dt);
        rp.curYaw = curYaw + dYaw * yawAlpha;
        rp.group.rotation.set(0, rp.curYaw, 0);
        // Avatar faces +Z in local space when rotated by curYaw = yaw + PI (right = (-cos, 0, sin))
        const fx = Math.sin(rp.curYaw);
        const fz = Math.cos(rp.curYaw);
        const rx = -Math.cos(rp.curYaw);
        const rz = Math.sin(rp.curYaw);
        const fwdDot = moveDist > 0.005 ? (dx * fx + dz * fz) / moveDist : 1;
        const rightDot = moveDist > 0.005 ? (dx * rx + dz * rz) / moveDist : 0;
        const targetAmp = Math.min(1, rp.speed / 5.8);
        rp.walkAmp = THREE.MathUtils.lerp(rp.walkAmp, targetAmp, Math.min(1, dt * 10));
        this._avatarSphere.center.copy(rp.group.position).y += 1;
        const inView = this._viewFrustum.intersectsSphere(this._avatarSphere);
        if (rp.visualRoot) rp.visualRoot.visible = inView;
        if (!inView) continue;
        this._animateFighterJet(rp, rp.walkPhase, rp.walkAmp, {
          onGround: rp.onGround !== false,
          aimPitch: rp.targetPitch || 0,
          strafeLean: Math.max(-0.35, Math.min(0.35, rightDot * 0.35)),
          sprinting: rp.speed > 4.6 && !rp.aiming && !rp.shooting,
          aiming: Boolean(rp.aiming),
          shooting: Boolean(rp.shooting),
          recharging: rp.recharging,
          velY: rp.velY,
          fwdDot,
          rightDot,
          horizSpeed: rp.speed,
          dt
        });
      }
    }

    _createEnemyHudEl(label, isAmber) {
      const el = document.createElement('div');
      el.className = 'enemy-bar';
      const lbl = document.createElement('div');
      lbl.className = 'enemy-bar-label';
      lbl.textContent = label;
      const track = document.createElement('div');
      track.className = 'enemy-bar-track';
      const fill = document.createElement('div');
      fill.className = 'enemy-bar-fill' + (isAmber ? ' amber' : '');
      track.appendChild(fill);
      el.appendChild(lbl);
      el.appendChild(track);
      if (this.enemyHudLayer) this.enemyHudLayer.appendChild(el);
      return { el, fill };
    }

    createEnemy(type, x, z, spawnY = null) {
      const diff = DIFFICULTIES[this.difficulty] || DIFFICULTIES.normal;
      const group = new THREE.Group();
      const hitMeshes = [];
      let hp, speed, radius, fireCd, scoreVal, yBase, shotSpeed, shotDmg, barY, label, isAmber = false;
      let rotors = [];
      let spiderLegs = [];
      let spiderTurret = null;
      let visualRoot = null;
      const floorBaseY = spawnY !== null ? spawnY : 0;

      if (type === 'drone') {
        hp = (52 + this.player.wave * 8) * diff.hpMult;
        speed = 7.4 + Math.min(this.player.wave * 0.3, 3.0);
        radius = 1.1; fireCd = 1.55; scoreVal = 150;
        yBase = floorBaseY + 4.4 + Math.random() * 2.2;
        shotSpeed = 26; shotDmg = 9 * diff.dmgMult; barY = 1.2;
        label = 'HOSTILE • SCOUT DRONE';

        if (this.assets.drone) {
          group.add(this.normalizeClone(this.assets.drone, { maxDim: 1.85, alignBottom: false }));
        } else {
          group.add(new THREE.Mesh(new THREE.OctahedronGeometry(0.6, 1), new THREE.MeshStandardMaterial({ color: 0x64748b })));
        }
        rotors = this._attachQuadRotors(group);

        const hb = new THREE.Mesh(new THREE.SphereGeometry(1.15, 10, 10), new THREE.MeshBasicMaterial({ visible: false }));
        hb.userData.hitbox = 'head';
        group.add(hb);
        hitMeshes.push(hb);
      } else {
        hp = (105 + this.player.wave * 14) * diff.hpMult;
        speed = 4.8; radius = 1.25; fireCd = 1.85; scoreVal = 240; yBase = floorBaseY;
        shotSpeed = 22; shotDmg = 12 * diff.dmgMult; barY = 2.35;
        label = 'HOSTILE • SPIDER WALKER'; isAmber = true;

        if (this.assets.spider) {
          const spiderObj = this.normalizeClone(this.assets.spider, { height: 2.05, alignBottom: true, castShadow: true, receiveShadow: true });
          for (let i = 0; i < 6; i++) {
            const leg = spiderObj.getObjectByName(`Spider_Leg_${i}`);
            if (leg) spiderLegs.push(leg);
          }
          spiderTurret = spiderObj.getObjectByName('Spider_Turret');
          visualRoot = spiderObj;
          group.add(spiderObj);
        } else {
          const sm = this._buildSpiderWalkerMesh();
          spiderLegs = sm.userData.legs || [];
          visualRoot = sm;
          group.add(sm);
        }

        const bodyHb = new THREE.Mesh(new THREE.BoxGeometry(2.1, 1.45, 2.1), new THREE.MeshBasicMaterial({ visible: false }));
        bodyHb.position.y = 1.05; bodyHb.userData.hitbox = 'body'; group.add(bodyHb); hitMeshes.push(bodyHb);
        const headHb = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.65, 1.0), new THREE.MeshBasicMaterial({ visible: false }));
        headHb.position.y = 1.75; headHb.userData.hitbox = 'head'; group.add(headHb); hitMeshes.push(headHb);
      }

      group.position.set(x, yBase, z);
      this.worldScene.add(group);

      const hud = this._createEnemyHudEl(label, isAmber);

      const enemy = {
        type, group, hitMeshes, hp, maxHp: hp, speed, radius,
        fireCd, fireTimer: 0.7 + Math.random() * 1.1,
        scoreVal, shotSpeed, shotDmg, yBase, barY,
        ai: { goal: new THREE.Vector3(), timer: 0, hold: 0, pace: 1, stuck: 0, weave: 0, weaveRate: 1 },
        phase: Math.random() * Math.PI * 2,
        vel: new THREE.Vector3(),
        heading: Math.random() * Math.PI * 2,
        rotors,
        spiderLegs,
        spiderTurret,
        visualRoot,
        walkPhase: Math.random() * Math.PI * 2,
        walkAmp: 0,
        hudEl: hud.el,
        hudFill: hud.fill
      };
      hitMeshes.forEach((m) => (m.userData.enemy = enemy));
      this.enemies.push(enemy);
    }

    spawnEnemyForWave() {
      let x = 0, z = 0, spawnY = null;
      if (this.arenaSpawnPoints && this.arenaSpawnPoints.length > 0 && this.mapSpatialIndex) {
        const isEnemySpotClear = (tx, ty, tz) => {
          if (this.enemies && this.enemies.some((e) => e.hp > 0 && Math.hypot(e.group.position.x - tx, e.group.position.z - tz) < 3.0)) return false;
          for (let i = 0; i < this._wallDirs.length; i++) {
            const d = this._wallDirs[i];
            if (this.mapSpatialIndex.raycastWalls(tx, ty + 1.0, tz, d.x, d.z, 1.7) < 1.7) return false;
          }
          const ch = this.mapSpatialIndex.raycastAll(tx, ty + 0.5, tz, 0, 1, 0, 2.8);
          if (ch && ch.distance < 2.6) return false;
          return true;
        };

        const playerPositions = [this.player.pos];
        if (this.playMode === 'coop' && this.remotePlayers) {
          for (const rp of this.remotePlayers.values()) {
            if (rp && rp.alive && rp.group) playerPositions.push(rp.group.position);
          }
        }
        const minPlayerDist = (pt) => {
          let best = Infinity;
          for (const pp of playerPositions) {
            const d = Math.hypot(pt.x - pp.x, pt.z - pp.z);
            if (d < best) best = d;
          }
          return best;
        };
        const candidates = [...this.arenaSpawnPoints].sort((a, b) => minPlayerDist(b) - minPlayerDist(a));
        const farEnough = candidates.filter((s) => minPlayerDist(s) >= 16.0);
        const usable = farEnough.length > 0 ? farEnough : candidates;
        const clearPool = usable.filter((s) => isEnemySpotClear(s.x, s.y, s.z));
        const finalPool = (clearPool.length > 0 ? clearPool : usable).slice(0, Math.max(1, Math.min(6, (clearPool.length > 0 ? clearPool : usable).length)));
        const pick = finalPool[Math.floor(Math.random() * finalPool.length)];
        x = pick.x;
        z = pick.z;
        spawnY = pick.y;
        // Optional jitter ONLY if validated open (floor + wall clearance + headroom + clear of vehicles/enemies)
        for (let attempt = 0; attempt < 6; attempt++) {
          const jx = pick.x + (Math.random() - 0.5) * 4.5;
          const jz = pick.z + (Math.random() - 0.5) * 4.5;
          if (minPlayerDist({ x: jx, z: jz }) < 14.0 && farEnough.length > 0) continue;
          const fy = this.mapSpatialIndex.getFloorY(jx, jz, pick.y + 1.5, 4.0);
          if (fy !== null && Math.abs(fy - pick.y) <= 1.6 && isEnemySpotClear(jx, fy, jz)) {
            x = jx;
            z = jz;
            spawnY = fy;
            break;
          }
        }
      } else {
        const spots = [
          [-118, -114], [118, -114], [-118, 114], [118, 114],
          [0, -120], [-122, 0], [122, 0], [0, 120],
          [-70, -68], [70, -68], [-70, 68], [70, 68]
        ];
        spots.sort((a, b) =>
          Math.hypot(b[0] - this.player.pos.x, b[1] - this.player.pos.z) -
          Math.hypot(a[0] - this.player.pos.x, a[1] - this.player.pos.z)
        );
        const pick = spots[Math.floor(Math.random() * Math.min(4, spots.length))];
        x = pick[0] + (Math.random() - 0.5) * 6;
        z = pick[1] + (Math.random() - 0.5) * 6;
        spawnY = 0;
      }

      const r = Math.random();
      const type = r < 0.5 ? 'drone' : 'spider';
      this.createEnemy(type, x, z, spawnY);
    }

    startNextWave() {
      this.player.wave += 1;
      this.wavePending = false;
      this.waveToSpawn = 5 + this.player.wave * 2;
      this.spawnCooldown = 0.25;
      this.showWaveBanner(`WAVE ${this.player.wave}`, this.player.wave >= 2 ? 'ASSAULT MECHS INBOUND' : 'HOSTILE SQUAD DETECTED');
      this.audio.playWaveStart();
      if (this.player.wave > 1) this.player.shield = Math.min(this.player.maxShield, this.player.shield + 40);
      this.updateHUD();
    }

    // --- State Management ---
    shouldShowTouch() {
      if (this.touchPref === 'on') return true;
      if (this.touchPref === 'off') return false;
      return window.matchMedia?.('(pointer: coarse)').matches || 'ontouchstart' in window || window.innerWidth <= 900;
    }

    syncTouchVisibility() {
      this.touchControlsEl?.classList.toggle('hidden', !(this.mode === 'playing' && this.shouldShowTouch()));
    }

    clearEntities() {

      this.enemies.forEach((e) => {
        this.worldScene.remove(e.group);
        disposeObject3D(e.group);
        if (e.hudEl && e.hudEl.parentNode) e.hudEl.parentNode.removeChild(e.hudEl);
      });
      this.enemyProjectiles.forEach((p) => this.worldScene.remove(p.mesh));
      this.clearFx();
      this.dropPickups.forEach((p) => { this.worldScene.remove(p.mesh); disposeObject3D(p.mesh); });
      this.enemies = [];
      this.enemyProjectiles = [];
      this.dropPickups = [];
    }

    resetGameState(spawnIdx = 0) {
      this.clearEntities();
      this.pickupPads.forEach((pad) => {
        pad.active = true;
        pad.timer = 0;
        pad.mesh.visible = true;
      });
      const spawnPos = (this.lan.room || (this.arenaSpawnPoints && this.arenaSpawnPoints.length > 0))
        ? this._getSafeSpawnPoint(spawnIdx)
        : new THREE.Vector3(0, PLAYER_HEIGHT, 36);
      this.player = {
        pos: spawnPos.clone(),
        vel: new THREE.Vector3(),
        yaw: 0,
        pitch: 0,
        carYaw: Math.PI,
        carSpeed: 0,
        steerAngle: 0,
        wheelSpin: 0,
        accelPitch: 0,
        onGround: true,
        airBoostFuel: 1.0,
        recharging: false,
        alive: true,
        health: 100,
        maxHealth: 100,
        shield: 100,
        maxShield: 100,
        boostTimer: 0,
        lastDamageTime: -10,
        weaponIdx: 0,
        ammo: WEAPONS.map((w) => w.magSize),
        reloading: false,
        reloadProgress: 0,
        recoilKick: 0,
        bobPhase: 0,
        walkPhase: 0,
        walkAmp: 0,
        strafeTilt: 0,
        landDip: 0,
        score: 0,
        kills: 0,
        wave: 0
      };
      this.ensureLocalAvatar();

      this.combo = 1;
      this.comboTimer = 0;
      this.totalShots = 0;
      this.totalHits = 0;
      this.totalHeadshots = 0;
      this.wavePending = true;
      this.waveIntermission = 0.45;
      this.waveToSpawn = 0;
      this.spawnCooldown = 0;
      this.timedRemaining = TIMED_SECONDS;
      this.damageFlash = 0;
      this.healFlash = 0;
      this.screenShake = 0;
      this.mouseDown = false;
      this.mouseRight = false;
      this.touchFireHeld = false;
      this.touchJumpHeld = false;
      if (this.arenaSpawnPoints && this.arenaSpawnPoints.length > 0) {
        this._randomizeItemsAndVehicles(this.arenaSpawnPoints);
      }
      this.touchSprint = false;
      this.btnTouchSprint?.classList.remove('pressed');
      this.joyVec = { x: 0, y: 0 };
      this.adsBlend = 0;
      this._smoothCamPos = null;
      this._smoothCamDist = undefined;

      // Reset & auto-fade control hints after 6 seconds
      if (this.hintFadeTimer) clearTimeout(this.hintFadeTimer);
      if (this.controlStrip) {
        this.controlStrip.classList.remove('faded');
        this.hintFadeTimer = setTimeout(() => {
          if (!this.disposed && this.controlStrip) this.controlStrip.classList.add('faded');
        }, 6000);
      }

      this.attachBlasterGLB();
      this.selectWeapon(0, true);
      this.updateHUD();
    }

    selectWeapon(idx, silent = false) {
      if (idx < 0 || idx >= WEAPONS.length) return;
      if (!silent && this.player && this.player.alive === false) return;
      if (this.player && this.player.weaponIdx === idx && !silent) return;
      if (this.player) {
        this.player.weaponIdx = idx;
        this.player.reloading = false;
        this.player.reloadProgress = 0;
      }
      this.weaponModels.forEach((m, i) => { if (m) m.visible = i === idx; });
      this._setAvatarVehicleVariant(this.localAvatar, idx);
      if (!silent) this.audio.playSwitch(WEAPONS[idx].id);
      this.updateHUD();
    }

    startReload() {
      if (!this.player || this.player.alive === false || this.player.reloading) return;
      const w = WEAPONS[this.player.weaponIdx];
      if (this.btnTouchFireLeft && !this.hudEditing) {
        const showLeftFire = !!(this.mouseRight && w.id === 'railgun');
        this.btnTouchFireLeft.classList.toggle('hidden', !showLeftFire);
      }
      if (this.player.ammo[this.player.weaponIdx] >= w.magSize) return;
      this.player.reloading = true;
      this.player.reloadProgress = 0;
      this.audio.playReload(w.id);
      this.updateHUD();
    }

    // --- Combat & VFX ---
    applyPickup(kind) {
      if (kind === 'shield' || kind === 'health') {
        this.player.shield = Math.min(this.player.maxShield, this.player.shield + 45);
        this.showKillBanner('SHIELD +45');
      } else if (kind === 'ammo') {
        this.player.ammo = WEAPONS.map((w) => w.magSize);
        this.player.reloading = false;
        this.showKillBanner('AMMO REPLENISHED');
      } else if (kind === 'boost') {
        this.player.boostTimer = 10;
        this.showKillBanner('⚡ OVERCHARGE ACTIVE (10s)');
      }
      this.healFlash = 0.45;
      this.audio.playPickup(kind);
      this.updateHUD();
    }

    spawnDropPickup(pos) {
      const r = Math.random();
      const kind = r < 0.3 ? 'shield' : r < 0.6 ? 'health' : r < 0.85 ? 'ammo' : 'boost';
      const mesh = this._createPickupVisual(kind);
      mesh.position.set(pos.x, pos.y + 1.0, pos.z);
      this.worldScene.add(mesh);
      this.dropPickups.push({ mesh, kind, life: 18 });
    }

    fireWeapon() {
      if (this.mode !== 'playing' || !this.player || this.player.alive === false || this.player.reloading) return;
      const w = WEAPONS[this.player.weaponIdx];
      if (this.btnTouchFireLeft && !this.hudEditing) {
        const showLeftFire = !!(this.mouseRight && w.id === 'railgun');
        this.btnTouchFireLeft.classList.toggle('hidden', !showLeftFire);
      }
      const boostMult = this.player.boostTimer > 0 ? 0.58 : 1.0;
      const now = performance.now() / 1000;
      if (now - this.lastShotTime < w.fireRate * boostMult) return;
      if (this.player.ammo[this.player.weaponIdx] <= 0) {
        if (this.audio && this.audio.playDryFire) this.audio.playDryFire();
        this.startReload();
        return;
      }

      this.lastShotTime = now;
      this.lastFireActionTime = this.animTime;
      if (this.touchSprint) {
        this.touchSprint = false;
        this.btnTouchSprint?.classList.remove('pressed');
      }
      this.player.ammo[this.player.weaponIdx] -= 1;
      this.totalShots += 1;

      if (w.id === 'pulse') this.audio.playPulseShot();
      else if (w.id === 'shotgun') this.audio.playShotgunBlast();
      else this.audio.playRailgunShot();

      this.player.recoilKick = Math.min(0.24, this.player.recoilKick + w.recoilKick);
      this.player.pitch = Math.min(1.42, this.player.pitch + w.recoilPitch);
      this.screenShake = Math.max(this.screenShake, w.id === 'pulse' ? 0.025 : 0.095);

      this.muzzleLight.color.setHex(0xffb060);
      this.muzzleLight.intensity = w.id === 'pulse' ? 1.4 : 2.2;
      this.muzzleFlashMesh.visible = true;
      const muzzle = this._muzzlePos && this._muzzlePos[this.player.weaponIdx];
      if (muzzle) this.muzzleFlashMesh.position.copy(muzzle);
      this.muzzleFlashMesh.rotation.z = Math.random() * Math.PI * 2;
      this.muzzleFlashMesh.scale.setScalar((w.id === 'pulse' ? 1.25 : 1.8) * (0.8 + Math.random() * 0.4));
      if (this.cameraMode === 'first') {
        const mp = this.muzzleFlashMesh.position;
        for (let i = w.id === 'pulse' ? 3 : 7; i > 0; i--) {
          this._spark(mp.x, mp.y, mp.z, (Math.random() - 0.5) * 1.6, (Math.random() - 0.35) * 1.4, -1 - Math.random() * 2.2,
            Math.random() < 0.4 ? 0xfff0c4 : 0xff9a3c, 0.05 + Math.random() * 0.09, 0.0012 + Math.random() * 0.001, this.gunSparks);
        }
      }
      this.muzzleFlashTimer = 0.045;

      this._wingCannonSide *= -1;
      let muzzleWorld;
      if (this.cameraMode === 'third' && this.localAvatar) {
        if (this.localAvatar.weaponAnchor) {
          muzzleWorld = new THREE.Vector3(0, 0.04, 0.62);
          this.localAvatar.weaponAnchor.localToWorld(muzzleWorld);
        } else {
          const wMount = this.localAvatar.rig && this.localAvatar.rig.weaponMount;
          if (wMount) {
            muzzleWorld = new THREE.Vector3(0, 0.02, 0.55);
            wMount.localToWorld(muzzleWorld);
          } else {
            muzzleWorld = new THREE.Vector3(-0.28, 1.32, 0.92);
            this.localAvatar.group.localToWorld(muzzleWorld);
          }
        }
      } else {
        muzzleWorld = new THREE.Vector3(0.18, -0.14, -0.82);
        this.worldCamera.localToWorld(muzzleWorld);
      }

      if (this.cameraMode === 'third') {
        this.spawnParticles(muzzleWorld, 0xffc27a, 4, 6, new THREE.Vector3(0, 0, -1).applyQuaternion(this.worldCamera.quaternion));
      }

      const targets = [];
      this.enemies.forEach((e) => targets.push(...e.hitMeshes));
      const isPvP = this.lan.room && this.lan.room.mode === 'pvp';
      if (isPvP) {
        for (const rp of this.remotePlayers.values()) {
          if (rp.alive) targets.push(...rp.hitMeshes);
        }
      }
      const allTargets = [...targets, ...this.obstacleMeshes];

      let anyHit = false;
      let anyCrit = false;
      let lastEndPt = null;
      const spread = this.mouseRight ? w.adsSpread : w.spread;

      for (let p = 0; p < w.pellets; p++) {
        const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.worldCamera.quaternion);
        dir.x += (Math.random() - 0.5) * spread * 2;
        dir.y += (Math.random() - 0.5) * spread * 2;
        dir.z += (Math.random() - 0.5) * spread * 2;
        dir.normalize();

        const camPos = this.worldCamera.position;
        const mapHit = this.mapSpatialIndex
          ? this.mapSpatialIndex.raycastAll(camPos.x, camPos.y, camPos.z, dir.x, dir.y, dir.z, w.range)
          : null;
        let maxShotDist = mapHit ? mapHit.distance : w.range;
        let wallHit = mapHit;
        let endPt = mapHit ? mapHit.point : camPos.clone().addScaledVector(dir, w.range);

        // Also check wall obstruction directly from the jet's muzzle so 3rd-person corner-peeking cannot shoot through walls
        if (this.mapSpatialIndex) {
          const mVec = endPt.clone().sub(muzzleWorld);
          const mLen = mVec.length();
          if (mLen > 0.15) {
            mVec.divideScalar(mLen);
            const muzzleWallHit = this.mapSpatialIndex.raycastAll(
              muzzleWorld.x, muzzleWorld.y, muzzleWorld.z, mVec.x, mVec.y, mVec.z, mLen
            );
            if (muzzleWallHit && muzzleWallHit.distance < mLen - 0.15) {
              endPt = muzzleWallHit.point;
              wallHit = muzzleWallHit;
              maxShotDist = camPos.distanceTo(endPt);
            }
          }
        }

        this.raycaster.set(camPos, dir);
        this.raycaster.far = maxShotDist;
        const hits = this.raycaster.intersectObjects(allTargets, false);
        const hitSet = new Set();
        let stoppedByTarget = false;

        for (const h of hits) {
          const enemy = h.object.userData.enemy;
          const rp = h.object.userData.remotePlayer;
          if (enemy) {
            if (hitSet.has(enemy)) continue;
            hitSet.add(enemy);
            const isHead = h.object.userData.hitbox === 'head';
            const dmg = w.damage * (isHead ? w.headMult : 1) * (this.player.boostTimer > 0 ? 1.25 : 1);
            this.damageEnemy(enemy, dmg, h.point, isHead);
            anyHit = true;
            if (isHead) anyCrit = true;
            if (!w.pierce) { endPt = h.point.clone(); stoppedByTarget = true; break; }
          } else if (rp && isPvP) {
            if (hitSet.has(rp)) continue;
            hitSet.add(rp);
            const isHead = h.object.userData.hitbox === 'head';
            const dmg = Math.round(w.damage * (isHead ? w.headMult : 1) * (this.player.boostTimer > 0 ? 1.25 : 1));
            this.spawnBodyHit(h.point, dir, isHead);
            this.sendLan({ type: 'fps_hit', targetId: rp.id, dmg, isHead });
            // Killing shot: hide the body now instead of waiting for the server.
            // If the server disagrees, updates are accepted again after 0.5 s and the player reappears.
            rp.hp -= dmg;
            if (rp.hp <= 0) {
              rp.alive = false;
              rp.group.visible = false;
              rp.killedAt = Date.now() - 1700;
            }
            anyHit = true;
            if (isHead) anyCrit = true;
            if (!w.pierce) { endPt = h.point.clone(); stoppedByTarget = true; break; }
          } else {
            const n = h.face ? h.face.normal.clone().transformDirection(h.object.matrixWorld) : dir.clone().negate();
            if (n.dot(dir) > 0) n.negate();
            this.spawnWallHit(h.point, n);
            endPt = h.point.clone();
            stoppedByTarget = true;
            break;
          }
        }
        if (!stoppedByTarget && wallHit) {
          const n = this.mapSpatialIndex.hitNormal(wallHit, dir, this._tmpVecA);
          this.spawnWallHit(wallHit.point, n, w.pellets > 1 ? 3 : 6);
        }
        lastEndPt = endPt;
      }

      if (this.lan.room && lastEndPt) {
        this.sendLan({
          type: 'fps_shoot',
          weaponIdx: this.player.weaponIdx,
          ox: muzzleWorld.x, oy: muzzleWorld.y, oz: muzzleWorld.z,
          tx: lastEndPt.x, ty: lastEndPt.y, tz: lastEndPt.z
        });
      }

      if (anyHit) {
        this.totalHits += 1;
        this.showHitmarker(anyCrit);
        this.audio.playHitmarker(anyCrit);
      }
      if (this.player.ammo[this.player.weaponIdx] <= 0) this.startReload();
      this.updateHUD();
    }

    damageEnemy(enemy, amount, hitPoint, isHead) {
      if (enemy.hp <= 0) return;
      enemy.hp -= amount;
      this.spawnBodyHit(hitPoint, this._tmpVecA.copy(hitPoint).sub(this.worldCamera.position).normalize(), isHead);

      if (enemy.hp <= 0) {
        this.audio.playExplosion();
        this.spawnParticles(enemy.group.position.clone().add(new THREE.Vector3(0, 1.3, 0)), 0xff6b35, 18, 10);
        this.worldScene.remove(enemy.group);
        disposeObject3D(enemy.group);
        if (enemy.hudEl && enemy.hudEl.parentNode) enemy.hudEl.parentNode.removeChild(enemy.hudEl);
        this.enemies = this.enemies.filter((e) => e !== enemy);

        this.player.kills += 1;
        this.combo = Math.min(8, this.combo + 1);
        this.comboTimer = 4.5;
        if (isHead) this.totalHeadshots += 1;
        const gained = Math.round((enemy.scoreVal + (isHead ? 50 : 0)) * this.combo);
        this.player.score += gained;
        this.showKillBanner(isHead ? `CRITICAL +${gained}` : `HOSTILE DOWN +${gained}`);
        if (Math.random() < 0.45) this.spawnDropPickup(enemy.group.position);
        this.updateHUD();
      }
    }

    damagePlayer(amount) {
      if (this.mode !== 'playing' || !this.player || this.player.alive === false) return;
      this.player.lastDamageTime = this.animTime;
      this.shieldFullTimer = 0;
      this.damageFlash = 0.6;
      this.screenShake = Math.max(this.screenShake, 0.16);
      this.audio.playPlayerHit();
      this.player.shield = Math.max(0, this.player.shield - amount);
      this.player.health = this.player.shield;
      if (this.player.shield <= 0) {
        if (this.lan.room && this.lan.room.mode === 'pvp') {
          // Fell out of the map in a match: same death and respawn as being shot
          this.sendLan({ type: 'fps_self_kill' });
          this._onLocalPlayerEliminated();
        } else {
          this.triggerGameOver(false);
        }
      }
      this.updateHUD();
    }

    // --- Physics (Solid Floor, Walkable Hills, Roof-Top Landing, Ceiling Block, & Multi-Pass Horizontal Collision) ---
    getFloorHeightAt(x, z, feetY, prevFeetY = feetY, radius = 0.75) {
      if (this.mapSpatialIndex) {
        // 0.68m step-up handles angled ramps, curved trunk roots & stairs smoothly without snapping onto overhead balconies
        const probeTop = Math.max(feetY, prevFeetY) + 0.68;
        const centerY = this.mapSpatialIndex.getFloorY(x, z, probeTop, 28);
        if (centerY === null) {
          // Seam/crack safety: check the player's capsule ring (±0.42m) so tiny mesh cracks never drop the player into the void!
          const r = Math.min(0.45, radius * 0.78);
          const ring = [
            this.mapSpatialIndex.getFloorY(x + r, z, probeTop, 3.2),
            this.mapSpatialIndex.getFloorY(x - r, z, probeTop, 3.2),
            this.mapSpatialIndex.getFloorY(x, z + r, probeTop, 3.2),
            this.mapSpatialIndex.getFloorY(x, z - r, probeTop, 3.2)
          ].filter((v) => v !== null);
          if (ring.length > 0) return Math.max(...ring);
          return -999; // True open abyss still drops into the void
        }
        // Reject tiny floating trim/bevel spikes: if center is 0.14–0.55m higher than surrounding deck samples, stay on the deck!
        const d = 0.22;
        const samples = [
          this.mapSpatialIndex.getFloorY(x + d, z, probeTop, 28),
          this.mapSpatialIndex.getFloorY(x - d, z, probeTop, 28),
          this.mapSpatialIndex.getFloorY(x, z + d, probeTop, 28),
          this.mapSpatialIndex.getFloorY(x, z - d, probeTop, 28)
        ].filter((v) => v !== null);
        if (samples.length >= 3) {
          const lower = samples.filter((v) => centerY - v > 0.14 && centerY - v < 0.70);
          if (lower.length >= 3) {
            return Math.max(...lower);
          }
        }
        return centerY;
      } else if (this.mapCollisionMeshes && this.mapCollisionMeshes.length > 0) {
        const probeTop = Math.max(feetY, prevFeetY) + 0.50;
        this._downOrigin.set(x, probeTop, z);
        this._downRay.set(this._downOrigin, this._downDir);
        this._downRay.far = 28;
        const hits = this._downRay.intersectObjects(this.mapCollisionMeshes, false);
        for (const h of hits) {
          if (h.face) {
            this._wallNormalMat.getNormalMatrix(h.object.matrixWorld);
            this._wallNormal.copy(h.face.normal).applyMatrix3(this._wallNormalMat).normalize();
            if (Math.abs(this._wallNormal.y) < 0.55) continue; // ignore vertical cliffs/walls
          }
          return h.point.y;
        }
      }
      let bestY = this.getTerrainHeight(x, z);
      const refY = Math.max(feetY, prevFeetY);
      for (const h of this.hills) {
        const nx = (x - h.x) / h.rx;
        const nz = (z - h.z) / h.rz;
        const d2 = nx * nx + nz * nz;
        if (d2 < 1.0) {
          const hy = h.baseY + h.h * Math.sqrt(1.0 - d2);
          if (hy > bestY) bestY = hy;
        }
      }
      for (const r of this.ramps) {
        if (x >= r.minX - 0.35 && x <= r.maxX + 0.35 && z >= r.minZ - 0.35 && z <= r.maxZ + 0.35) {
          const t = r.axis === 'z'
            ? (z - r.minZ) / Math.max(0.01, r.maxZ - r.minZ)
            : (x - r.minX) / Math.max(0.01, r.maxX - r.minX);
          const clamped = Math.max(0, Math.min(1, t));
          const ry = r.dir > 0 ? r.lowY + clamped * (r.highY - r.lowY) : r.highY - clamped * (r.highY - r.lowY);
          if (ry <= refY + 0.85 && ry > bestY) bestY = ry;
        }
      }
      for (const p of this.walkablePlatforms) {
        if (x >= p.minX - radius * 0.45 && x <= p.maxX + radius * 0.45 && z >= p.minZ - radius * 0.45 && z <= p.maxZ + radius * 0.45) {
          // Only land on top of a deck if coming from above (never snap up through the ceiling from below!)
          if (prevFeetY >= p.topY - 0.42 && p.topY > bestY) bestY = p.topY;
        }
      }
      // Also allow landing solidly on top of solid buildings, bunkers, crates, and walls (prevents falling inside roofs!)
      for (const c of this.colliders) {
        if (x >= c.minX - radius * 0.4 && x <= c.maxX + radius * 0.4 && z >= c.minZ - radius * 0.4 && z <= c.maxZ + radius * 0.4) {
          if (prevFeetY >= c.maxY - 0.42 && c.maxY > bestY) bestY = c.maxY;
        }
      }
      return bestY;
    }

    getCeilingHeightAt(x, z, prevHeadY, radius = 0.75) {
      let lowestCeil = Infinity;
      // Real 3D mesh ceiling collision on GLB maps (stops jumping straight up through floors above!)
      if (this.mapSpatialIndex) {
        const startY = prevHeadY - 0.18;
        const maxUp = 3.2;
        const offsets = [[0, 0], [0.26, 0], [-0.26, 0], [0, 0.26], [0, -0.26]];
        for (const [ox, oz] of offsets) {
          const hit = this.mapSpatialIndex.raycastAll(x + ox, startY, z + oz, 0, 1, 0, maxUp);
          if (hit) {
            const ceilY = startY + hit.distance;
            if (ceilY >= prevHeadY - 0.22 && ceilY < lowestCeil) {
              lowestCeil = ceilY;
            }
          }
        }
      }
      for (const p of this.walkablePlatforms) {
        if (x >= p.minX - radius * 0.45 && x <= p.maxX + radius * 0.45 && z >= p.minZ - radius * 0.45 && z <= p.maxZ + radius * 0.45) {
          const bot = p.bottomY !== undefined ? p.bottomY : (p.topY - 0.4);
          if (bot >= prevHeadY - 0.25 && bot < lowestCeil) lowestCeil = bot;
        }
      }
      for (const c of this.colliders) {
        if (c.minY <= 0.2) continue; // ground-level solid box handled by horizontal walls
        if (x >= c.minX - radius * 0.4 && x <= c.maxX + radius * 0.4 && z >= c.minZ - radius * 0.4 && z <= c.maxZ + radius * 0.4) {
          if (c.minY >= prevHeadY - 0.25 && c.minY < lowestCeil) lowestCeil = c.minY;
        }
      }
      return lowestCeil;
    }

    resolveHorizontalColliders(pos, radius, feetY = 0) {
      // Fast 3D mesh horizontal wall collision via 2D spatial grid (dual-height: shins/railings + chest/overhangs!)
      if (this.mapSpatialIndex) {
        const clearance = radius + 0.42;
        const maxDist = clearance + 0.12;
        const heights = [feetY + 0.55, feetY + 1.32];
        for (const oy of heights) {
          for (let i = 0; i < this._wallDirs.length; i++) {
            const dir = this._wallDirs[i];
            const hitDist = this.mapSpatialIndex.raycastWalls(pos.x, oy, pos.z, dir.x, dir.z, maxDist);
            if (hitDist < clearance) {
              const push = clearance - hitDist;
              pos.x -= dir.x * push;
              pos.z -= dir.z * push;
            }
          }
        }
      } else if (this.mapCollisionMeshes && this.mapCollisionMeshes.length > 0) {
        const clearance = radius + 0.55;
        this._wallOrigin.set(pos.x, feetY + 1.15, pos.z);
        this._wallRay.far = clearance + 0.15;
        for (let i = 0; i < this._wallDirs.length; i++) {
          const dir = this._wallDirs[i];
          this._wallRay.set(this._wallOrigin, dir);
          const hits = this._wallRay.intersectObjects(this.mapCollisionMeshes, false);
          if (hits.length > 0 && hits[0].distance < clearance) {
            const h = hits[0];
            let ny = 0;
            if (h.face) {
              this._wallNormalMat.getNormalMatrix(h.object.matrixWorld);
              this._wallNormal.copy(h.face.normal).applyMatrix3(this._wallNormalMat).normalize();
              ny = Math.abs(this._wallNormal.y);
            }
            if (ny < 0.65) {
              const push = clearance - h.distance;
              pos.x -= dir.x * push;
              pos.z -= dir.z * push;
              this._wallOrigin.x = pos.x;
              this._wallOrigin.z = pos.z;
            }
          }
        }
      }

      // Keep player inside actual map geometry bounds when computed (e.g. non-square Blockout), otherwise arena perimeter
      const limit = (this.currentMap === 'city' ? ARENA_HALF : 68) - radius;
      const bMinX = this.mapBounds ? this.mapBounds.minX + radius : -limit;
      const bMaxX = this.mapBounds ? this.mapBounds.maxX - radius : limit;
      const bMinZ = this.mapBounds ? this.mapBounds.minZ + radius : -limit;
      const bMaxZ = this.mapBounds ? this.mapBounds.maxZ - radius : limit;
      const headY = feetY + PLAYER_HEIGHT + 0.2;

      // 2 passes prevent corner-wedging between adjacent walls
      for (let pass = 0; pass < 2; pass++) {
        if (pos.x < bMinX) pos.x = bMinX;
        if (pos.x > bMaxX) pos.x = bMaxX;
        if (pos.z < bMinZ) pos.z = bMinZ;
        if (pos.z > bMaxZ) pos.z = bMaxZ;

        for (const c of this.colliders) {
          if (feetY >= c.maxY - 0.22 || headY <= c.minY + 0.08) continue;
          const cx = Math.max(c.minX, Math.min(pos.x, c.maxX));
          const cz = Math.max(c.minZ, Math.min(pos.z, c.maxZ));
          const dx = pos.x - cx;
          const dz = pos.z - cz;
          const d2 = dx * dx + dz * dz;
          if (d2 < radius * radius) {
            const d = Math.sqrt(d2);
            if (d > 0.0001) {
              pos.x += (dx / d) * (radius - d);
              pos.z += (dz / d) * (radius - d);
            } else {
              const dl = Math.abs(pos.x - c.minX), dr = Math.abs(c.maxX - pos.x);
              const dt = Math.abs(pos.z - c.minZ), db = Math.abs(c.maxZ - pos.z);
              const m = Math.min(dl, dr, dt, db);
              if (m === dl) pos.x = c.minX - radius;
              else if (m === dr) pos.x = c.maxX + radius;
              else if (m === dt) pos.z = c.minZ - radius;
              else pos.z = c.maxZ + radius;
            }
          }
        }
      }
    }

    pointHitsCollider(pt) {
      if (Math.abs(pt.x) > ARENA_HALF || Math.abs(pt.z) > ARENA_HALF || pt.y < 0) return true;
      for (const c of this.colliders) {
        if (pt.x > c.minX && pt.x < c.maxX && pt.z > c.minZ && pt.z < c.maxZ && pt.y > c.minY && pt.y < c.maxY) return true;
      }
      return false;
    }

    // --- HUD & Radar ---
    showHitmarker(isCrit) {
      this.hitmarkerTimer = 0.14;
      this.hitmarkerEl?.classList.add('show');
      this.hitmarkerEl?.classList.toggle('crit', !!isCrit);
    }

    showWaveBanner(title, sub) {
      if (!this.waveBanner) return;
      this.waveBannerTitle.textContent = title;
      this.waveBannerSub.textContent = sub;
      this.waveBanner.classList.remove('hidden');
      this.bannerTimer = 2.4;
    }

    showKillBanner(text) {
      if (!this.killBanner) return;
      this.killBanner.textContent = text;
      this.killBanner.classList.remove('hidden');
      this.killBannerTimer = 1.25;
    }

    toggleFullscreen() {
      try {
        if (document.fullscreenElement) {
          document.exitFullscreen()?.catch?.(() => {});
        } else {
          const el = document.documentElement;
          const req = el.requestFullscreen || el.webkitRequestFullscreen || el.msRequestFullscreen;
          if (req) {
            const p = req.call(el);
            if (p && typeof p.then === 'function') {
              p.then(() => {
                try { screen.orientation?.lock?.('landscape')?.catch?.(() => {}); } catch (_) {}
              }).catch(() => {});
            } else {
              try { screen.orientation?.lock?.('landscape')?.catch?.(() => {}); } catch (_) {}
            }
          }
        }
      } catch (_) {}
    }

    // Writing the same text again still makes the browser redo layout, so skip it
    _setText(el, text) {
      if (el && el._txt !== text) { el._txt = text; el.textContent = text; }
    }

    updateHUD() {
      if (!this.player) return;
      const isPvpHud = (this.lan.room && this.lan.room.mode === 'pvp') || (!this.lan.room && this.playMode === 'pvp');
      const wavePill = document.querySelector('.wave-hostiles-pill');
      if (wavePill) wavePill.classList.toggle('hidden', Boolean(isPvpHud));
      if (!isPvpHud) {
        if (this.gameMode === 'timed') {
          const s = Math.max(0, Math.ceil(this.timedRemaining));
          this._setText(this.hudModeLabel, 'TIME');
          this._setText(this.hudWave, `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
        } else {
          this._setText(this.hudModeLabel, 'WAVE');
          this._setText(this.hudWave, String(this.player.wave || 1));
        }
        this._setText(this.hudEnemies, String(this.enemies.length + this.waveToSpawn));
      }
      const scoreRow = document.getElementById('hud-score-row');
      if (scoreRow) scoreRow.classList.toggle('hidden', Boolean(isPvpHud));
      this._setText(this.hudScore, this.player.score.toLocaleString());
      this._setText(this.hudCombo, `x${this.combo}`);
      let displayKills = this.player.kills;
      if (isPvpHud && this.lan.room && Array.isArray(this.lan.room.players)) {
        const me = this.lan.room.players.find((pl) => pl.id === this.lan.playerId);
        if (me && typeof me.kills === 'number') displayKills = me.kills;
      }
      this._setText(this.hudKills, String(displayKills));

      if (this.player.boostTimer > 0) {
        this.hudBoostPill?.classList.remove('hidden');
        this._setText(this.hudBoostSec, String(Math.ceil(this.player.boostTimer)));
      } else {
        this.hudBoostPill?.classList.add('hidden');
      }

      const totalMax = Math.max(1, this.player.maxShield || this.player.maxHealth || 100);
      const totalCur = Math.max(0, Math.min(totalMax, this.player.shield ?? this.player.health ?? totalMax));
      const vitPct = Math.max(0, Math.min(100, (totalCur / totalMax) * 100));
      if (this.haloShieldFill) {
        this.haloShieldFill.style.width = `${vitPct.toFixed(1)}%`;
        this.haloShieldFill.classList.toggle('low', vitPct <= 35);
      }
      if (this.haloShieldWrap) {
        const showShield = (vitPct < 99.9 || this.shieldFullTimer < 0.65) && this.player.lastDamageTime > -5;
        this.haloShieldWrap.classList.toggle('visible', showShield);
        this.haloShieldWrap.classList.toggle('damaged', vitPct < 99.9);
      }

      const w = WEAPONS[this.player.weaponIdx];
      if (this.btnTouchFireLeft && !this.hudEditing) {
        const showLeftFire = !!(this.mouseRight && w.id === 'railgun');
        this.btnTouchFireLeft.classList.toggle('hidden', !showLeftFire);
      }
      const curAmmo = this.player.ammo[this.player.weaponIdx];
      if (this.player.weaponIdx === 0) this._updateArAmmoDisplay(curAmmo, w.magSize);
      const isLowAmmo = curAmmo <= Math.ceil(w.magSize * 0.25);
      this._setText(this.hudWeaponName, w.name);
      this._setText(this.hudAmmo, String(curAmmo));
      this._setText(this.hudAmmoMax, String(w.magSize));
      this.hudAmmo.classList.toggle('low', isLowAmmo);

      if (this.hudAmmoPips) {
        const pipsKey = `${w.id}:${curAmmo}:${w.magSize}`;
        if (pipsKey !== this._lastPipsKey) {
          this._lastPipsKey = pipsKey;
          const total = w.magSize;
          const maxPips = Math.min(total, 14);
          const lit = Math.round((curAmmo / total) * maxPips);
          let html = '';
          for (let i = 0; i < maxPips; i++) {
            html += `<span class="ammo-pip${i < lit ? ' on' : ''}${isLowAmmo && i < lit ? ' low' : ''}"></span>`;
          }
          this.hudAmmoPips.innerHTML = html;
        }
      }

      if (this.player.reloading) {
        this.hudReloadWrap.classList.remove('hidden');
        this.hudReloadBar.style.width = `${Math.round(this.player.reloadProgress * 100)}%`;
        this._setText(this.hudAmmoHint, 'RELOADING...');
      } else {
        this.hudReloadWrap.classList.add('hidden');
        this._setText(this.hudAmmoHint, curAmmo === 0 ? 'PRESS R' : 'READY');
      }

      this._setText(this.awName, w.name);
      if (this.awDot) {
        const hex = `#${w.color.toString(16).padStart(6, '0')}`;
        this.awDot.style.background = hex;
        this.awDot.style.boxShadow = `0 0 8px ${hex}`;
      }
      const nearPickup = !!(this.nearbyWeaponPickup && this.player && this.nearbyWeaponPickup.weaponIdx !== this.player.weaponIdx);

      if (this.btnWeaponSwitch) {
        this.btnWeaponSwitch.classList.toggle('hidden', !nearPickup);
        if (nearPickup && this.btnWeaponSwitchText) {
          const nw = WEAPONS[this.nearbyWeaponPickup.weaponIdx];
          this._setText(this.btnWeaponSwitchText, nw ? `SWITCH ${nw.short}` : 'SWITCH');
        }
      }
      if (this.equipPrompt) {
        if (this.btnWeaponSwitch) {
          this.equipPrompt.classList.add('hidden');
        } else if (nearPickup) {
          const nw = WEAPONS[this.nearbyWeaponPickup.weaponIdx];
          this._setText(this.equipPromptText, `EQUIP ${nw.short}`);
          this.equipPrompt.classList.remove('hidden');
        } else {
          this.equipPrompt.classList.add('hidden');
        }
      }
    }

    updateEnemyHudBars() {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      for (const e of this.enemies) {
        this._projVec.set(e.group.position.x, e.group.position.y + e.barY, e.group.position.z);
        this._projVec.project(this.worldCamera);

        if (this._projVec.z > 1 || this._projVec.z < -1) {
          e.hudEl.style.display = 'none';
          continue;
        }
        const sx = (this._projVec.x * 0.5 + 0.5) * vw;
        const sy = (-this._projVec.y * 0.5 + 0.5) * vh;

        if (sx < -40 || sx > vw + 40 || sy < -40 || sy > vh + 40) {
          e.hudEl.style.display = 'none';
          continue;
        }
        const clampedX = Math.max(58, Math.min(vw - 58, sx));
        const clampedY = Math.max(64, Math.min(vh - 90, sy));
        e.hudEl.style.display = 'flex';
        e.hudEl.style.transform = `translate3d(${clampedX.toFixed(1)}px, ${clampedY.toFixed(1)}px, 0) translate(-50%, -100%)`;
        e.hudFill.style.width = `${Math.max(0, Math.round((e.hp / e.maxHp) * 100))}%`;
      }
    }

    drawRadar() {
      if (!this.radarCtx || !this.player) return;
      const w = this.radarCanvas.width, h = this.radarCanvas.height;
      const cx = w / 2, cy = h / 2, r = cx - 4, range = 142;
      const ctx = this.radarCtx;
      ctx.clearRect(0, 0, w, h);

      ctx.strokeStyle = 'rgba(56, 224, 255, 0.22)';
      ctx.lineWidth = 1;
      [0.35, 0.7, 1.0].forEach((f) => {
        ctx.beginPath(); ctx.arc(cx, cy, r * f, 0, Math.PI * 2); ctx.stroke();
      });
      ctx.beginPath();
      ctx.moveTo(cx, cy - r); ctx.lineTo(cx, cy + r);
      ctx.moveTo(cx - r, cy); ctx.lineTo(cx + r, cy);
      ctx.stroke();

      const cosY = Math.cos(this.player.yaw), sinY = Math.sin(this.player.yaw);

      this.pickupPads.forEach((p) => {
        if (!p.active) return;
        const dx = p.x - this.player.pos.x, dz = p.z - this.player.pos.z;
        const rx = dx * cosY - dz * sinY, rz = dx * sinY + dz * cosY;
        const px = cx + (rx / range) * r, py = cy + (rz / range) * r;
        if (Math.hypot(px - cx, py - cy) < r - 3) {
          ctx.fillStyle = p.kind === 'shield' ? '#38e0ff' : p.kind === 'health' ? '#38f29c' : p.kind === 'ammo' ? '#ffb84d' : '#c084fc';
          ctx.fillRect(px - 2, py - 2, 4, 4);
        }
      });

      this.weaponPickups.forEach((wp) => {
        if (wp.weaponIdx === this.player.weaponIdx) return;
        const dx = wp.x - this.player.pos.x, dz = wp.z - this.player.pos.z;
        const rx = dx * cosY - dz * sinY, rz = dx * sinY + dz * cosY;
        const px = cx + (rx / range) * r, py = cy + (rz / range) * r;
        if (Math.hypot(px - cx, py - cy) < r - 3) {
          ctx.save();
          ctx.translate(px, py);
          ctx.rotate(Math.PI / 4);
          ctx.fillStyle = '#fbbf24';
          ctx.fillRect(-3, -3, 6, 6);
          ctx.restore();
        }
      });

      this.enemies.forEach((e) => {
        const dx = e.group.position.x - this.player.pos.x, dz = e.group.position.z - this.player.pos.z;
        const rx = dx * cosY - dz * sinY, rz = dx * sinY + dz * cosY;
        let px = cx + (rx / range) * r, py = cy + (rz / range) * r;
        const dist = Math.hypot(px - cx, py - cy);
        if (dist > r - 4) { px = cx + ((px - cx) / dist) * (r - 4); py = cy + ((py - cy) / dist) * (r - 4); }
        ctx.fillStyle = '#ff4769';
        ctx.beginPath(); ctx.arc(px, py, 3.0, 0, Math.PI * 2); ctx.fill();
      });

      for (const rp of this.remotePlayers.values()) {
        if (!rp.alive) continue;
        const dx = rp.group.position.x - this.player.pos.x, dz = rp.group.position.z - this.player.pos.z;
        const rx = dx * cosY - dz * sinY, rz = dx * sinY + dz * cosY;
        let px = cx + (rx / range) * r, py = cy + (rz / range) * r;
        const dist = Math.hypot(px - cx, py - cy);
        if (dist > r - 4) { px = cx + ((px - cx) / dist) * (r - 4); py = cy + ((py - cy) / dist) * (r - 4); }
        ctx.fillStyle = (this.lan.room && this.lan.room.mode === 'coop') ? '#34d399' : '#f97316';
        ctx.beginPath(); ctx.arc(px, py, 4.0, 0, Math.PI * 2); ctx.fill();
      }

      ctx.fillStyle = '#38e0ff';
      ctx.beginPath();
      ctx.moveTo(cx, cy - 5); ctx.lineTo(cx - 4, cy + 4); ctx.lineTo(cx + 4, cy + 4);
      ctx.closePath(); ctx.fill();
    }

    // --- Mode Transitions ---
    requestPointerLock() {
      try {
        if (!this.shouldShowTouch() && document.pointerLockElement !== this.canvas && this.canvas.requestPointerLock) {
          const res = this.canvas.requestPointerLock();
          if (res && typeof res.catch === 'function') res.catch(() => {});
        }
      } catch (_) {}
    }

    startGameWhenReady(spawnIdx = 0) {
      this.audio.unlock();
      if (this._builtMapId !== this.currentMap) {
        this.buildMap(this.currentMap);
      }
      this.ensureReadyForMap(this.currentMap, { showOverlay: true }).then(() => {
        if (this.disposed) return;
        this.startGame(spawnIdx);
      });
    }

    startGame(spawnIdx = 0) {
      navigator.wakeLock?.request('screen').catch(() => {}); // keep the phone screen on in the browser
      this._prewarmAmmoScreen();
      // Build shaders now (hidden sparks and weapons included) so the first shot does not stall
      this.renderer.compile(this.worldScene, this.worldCamera);
      this.renderer.compile(this.weaponScene, this.weaponCamera);
      this.audio.unlock();
      this.mouseDown = false;
      this.mouseRight = false;
      this.touchFireHeld = false;
      this.keys.clear();
      this.resetGameState(spawnIdx);
      this.mode = 'playing';
      if (this.player && this.worldCamera) {
        this.worldCamera.position.copy(this.player.pos);
        this.worldCamera.rotation.set(this.player.pitch || 0, this.player.yaw || 0, 0, 'YXZ');
      }
      if (this.lan.room) {
        this.syncRemotePlayersFromRoom(this.lan.room);
        this.lan.sendAccum = 99;
      }
      this.overlayStart?.classList.add('hidden');
      this.overlayPause?.classList.add('hidden');
      this.overlayGameOver?.classList.add('hidden');
      this.hudEl?.classList.remove('hidden');
      if (!this.lan.room) this.hudLanPill?.classList.add('hidden');
      this.syncTouchVisibility();
      this.requestPointerLock();
    }

    pauseGame() {
      if (this.mode !== 'playing') return;
      this.mode = 'paused';
      this.audio.stopVehicleEngine();
      this.audio.stopShieldAudio();
      this.mouseDown = false; this.mouseRight = false; this.touchFireHeld = false;
      this.joyVec = { x: 0, y: 0 };
      if (this.joyKnob) this.joyKnob.style.transform = 'translate(0px, 0px)';
      this._syncPauseMapAccess();
      this.overlayPause?.classList.remove('hidden');
      this.syncTouchVisibility();
      if (document.pointerLockElement === this.canvas) document.exitPointerLock();
    }

    resumeGame() {
      if (this.mode !== 'paused') return;
      this.audio.unlock();
      this.mode = 'playing';
      this.overlayPause?.classList.add('hidden');
      this.syncTouchVisibility();
      this.requestPointerLock();
    }

    goToWelcome() {
      this.mode = 'start';
      this.audio.stopVehicleEngine();
      this.audio.stopShieldAudio();
      this.audio.clearRespawnTimer();
      this.mouseDown = false; this.mouseRight = false; this.touchFireHeld = false;
      this.hudEl?.classList.add('hidden');
      this.overlayPause?.classList.add('hidden');
      this.overlayGameOver?.classList.add('hidden');
      this.overlayStart?.classList.remove('hidden');
      this.syncTouchVisibility();
      if (document.pointerLockElement === this.canvas) document.exitPointerLock();
    }

    triggerGameOver(victory) {
      // Tell the room before this game stops sending, or others keep seeing a frozen body
      if (this.lan.room && this.player) {
        const q = this.player;
        this.sendLan({ type: 'fps_state', t: Math.round(performance.now()), x: q.pos.x, y: q.pos.y, z: q.pos.z, yaw: q.yaw, pitch: q.pitch, weaponIdx: q.weaponIdx, alive: false });
      }
      this.mode = 'gameover';
      this.audio.stopVehicleEngine();
      this.audio.stopShieldAudio();
      this.audio.clearRespawnTimer();
      this.mouseDown = false; this.mouseRight = false; this.touchFireHeld = false;
      this.hudEl?.classList.add('hidden');
      this.overlayPause?.classList.add('hidden');
      this.overlayGameOver?.classList.remove('hidden');
      this.syncTouchVisibility();
      if (document.pointerLockElement === this.canvas) document.exitPointerLock();
      if (this.player.score > this.bestScore) {
        this.bestScore = this.player.score;
        localStorage.setItem(STORAGE_KEY_BEST, String(this.bestScore));
      }
      const acc = this.totalShots > 0 ? Math.round((this.totalHits / this.totalShots) * 100) : 0;
      document.getElementById('go-eyebrow').textContent = victory ? 'TIME EXPIRED' : 'COMMS LOST';
      document.getElementById('go-title').textContent = victory ? 'MISSION COMPLETE' : 'SIGNAL TERMINATED';
      document.getElementById('go-title').classList.toggle('danger-txt', !victory);
      document.getElementById('go-score').textContent = this.player.score.toLocaleString();
      document.getElementById('go-best').textContent = this.bestScore.toLocaleString();
      document.getElementById('go-wave').textContent = String(this.player.wave);
      document.getElementById('go-kills').textContent = String(this.player.kills);
      document.getElementById('go-headshots').textContent = String(this.totalHeadshots);
      document.getElementById('go-accuracy').textContent = `${acc}%`;
      if (this.highScoreLine) this.highScoreLine.textContent = `BEST: ${this.bestScore.toLocaleString()}`;
    }

    getHudItemMap() {
      return {
        fire: this.btnTouchFire,
        fireLeft: this.btnTouchFireLeft,
        sprint: this.btnTouchSprint,
        ads: this.btnTouchAds,
        jump: this.btnTouchJump,
        reload: this.btnTouchReload,
        joy: this.joyBase,
        ammo: document.querySelector('.halo-ammo-hud')
      };
    }

    loadHudLayout() {
      try {
        const raw = localStorage.getItem(this.hudLayoutKey);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed : {};
      } catch (_) {
        return {};
      }
    }

    saveHudLayout() {
      try {
        localStorage.setItem(this.hudLayoutKey, JSON.stringify(this.hudLayout || {}));
      } catch (_) {}
    }

    applySingleHudItem(key) {
      const el = this.getHudItemMap()[key];
      if (!el) return;
      const cfg = this.hudLayout && this.hudLayout[key];
      if (!cfg) {
        el.style.removeProperty('position');
        el.style.removeProperty('left');
        el.style.removeProperty('top');
        el.style.removeProperty('right');
        el.style.removeProperty('bottom');
        el.style.removeProperty('transform');
        el.style.removeProperty('margin');
        el.style.removeProperty('opacity');
        el.classList.remove('hud-custom-placed');
        return;
      }
      const scale = Math.max(0.7, Math.min(1.4, Number(cfg.scale) || 1));
      const opacity = cfg.opacity != null ? Math.max(0.25, Math.min(1, Number(cfg.opacity))) : null;
      if (cfg.xPct != null && cfg.yPct != null) {
        el.style.setProperty('position', 'fixed', 'important');
        el.style.setProperty('left', `${cfg.xPct}%`, 'important');
        el.style.setProperty('top', `${cfg.yPct}%`, 'important');
        el.style.setProperty('right', 'auto', 'important');
        el.style.setProperty('bottom', 'auto', 'important');
        el.style.setProperty('margin', '0', 'important');
        el.style.setProperty('transform', `translate(-50%, -50%) scale(${scale})`, 'important');
        el.classList.add('hud-custom-placed');
      } else {
        el.style.setProperty('transform', `scale(${scale})`, 'important');
      }
      if (opacity != null) {
        el.style.setProperty('opacity', String(opacity), 'important');
      } else {
        el.style.removeProperty('opacity');
      }
    }

    applyHudLayout() {
      Object.keys(this.getHudItemMap()).forEach((k) => this.applySingleHudItem(k));
    }

    initHudEditor() {
      const editorBar = document.getElementById('hud-editor-bar');
      const scaleSlider = document.getElementById('hud-scale-slider');
      const scaleVal = document.getElementById('hud-scale-val');
      const opacitySlider = document.getElementById('hud-opacity-slider');
      const opacityVal = document.getElementById('hud-opacity-val');
      const btnOpenStart = document.getElementById('btn-edit-hud');
      const btnOpenPause = document.getElementById('btn-edit-hud-pause');
      document.querySelectorAll('#pause-lighting-seg .al-seg-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.lighting === this.lightingPreset);
        this.addListener(btn, 'click', () => {
          this.setLightingPreset(btn.dataset.lighting);
        });
      });
      const btnSave = document.getElementById('btn-hud-save');
      const btnReset = document.getElementById('btn-hud-reset');
      const btnCancel = document.getElementById('btn-hud-cancel');
      if (!editorBar) return;

      const selectItem = (key) => {
        this.hudEditSelectedKey = key;
        const map = this.getHudItemMap();
        Object.entries(map).forEach(([k, el]) => {
          if (el) el.classList.toggle('hud-edit-selected', k === key);
        });
        const curScale = (this.hudLayout[key] && this.hudLayout[key].scale) || 1;
        const curOp = (this.hudLayout[key] && this.hudLayout[key].opacity != null) ? this.hudLayout[key].opacity : 1;
        if (scaleSlider) {
          scaleSlider.value = String(curScale);
          this._syncSliderPct?.(scaleSlider);
        }
        if (scaleVal) scaleVal.textContent = `${Math.round(curScale * 100)}%`;
        if (opacitySlider) {
          opacitySlider.value = String(curOp);
          this._syncSliderPct?.(opacitySlider);
        }
        if (opacityVal) opacityVal.textContent = `${Math.round(curOp * 100)}%`;
      };

      const openEditor = (returnOverlay) => {
        this.hudEditing = true;
        this.hudEditReturnOverlay = returnOverlay;
        this.hudEditBackup = JSON.parse(JSON.stringify(this.hudLayout || {}));
        const mapImg = `/img/fps-map-${this.currentMap || 'meadow'}.webp`;
        document.body.style.setProperty('--hud-edit-bg', `url('${mapImg}')`);
        if (returnOverlay) returnOverlay.classList.add('hidden');
        this.hudEl?.classList.remove('hidden');
        this.touchControlsEl?.classList.remove('hidden');
        this.btnTouchFireLeft?.classList.remove('hidden');
        document.body.classList.add('hud-editing');
        editorBar.classList.remove('hidden');
        this.applyHudLayout();
        selectItem('fire');
      };

      const closeEditor = (restoreBackup) => {
        if (restoreBackup) {
          this.hudLayout = this.hudEditBackup || {};
          this.applyHudLayout();
        }
        this.hudEditing = false;
        document.body.classList.remove('hud-editing');
        editorBar.classList.add('hidden');
        this.btnTouchFireLeft?.classList.add('hidden');
        Object.values(this.getHudItemMap()).forEach((el) => el?.classList.remove('hud-edit-selected'));
        if (this.hudEditReturnOverlay === this.overlayStart) {
          this.hudEl?.classList.add('hidden');
          this.overlayStart?.classList.remove('hidden');
        } else if (this.hudEditReturnOverlay === this.overlayPause) {
          this.overlayPause?.classList.remove('hidden');
        }
        if (!this.isTouchDevice) this.touchControlsEl?.classList.add('hidden');
      };

      if (btnOpenStart) this.addListener(btnOpenStart, 'click', () => openEditor(this.overlayStart));
      if (btnOpenPause) this.addListener(btnOpenPause, 'click', () => openEditor(this.overlayPause));
      if (btnSave) this.addListener(btnSave, 'click', () => { this.saveHudLayout(); closeEditor(false); });
      if (btnCancel) this.addListener(btnCancel, 'click', () => closeEditor(true));
      if (btnReset) this.addListener(btnReset, 'click', () => {
        this.hudLayout = {};
        try { localStorage.removeItem(this.hudLayoutKey); } catch (_) {}
        this.applyHudLayout();
        selectItem(this.hudEditSelectedKey || 'fire');
      });

      const ensureCfg = (key, el) => {
        if (!this.hudLayout[key]) {
          const r = el.getBoundingClientRect();
          this.hudLayout[key] = {
            xPct: +(((r.left + r.width * 0.5) / window.innerWidth) * 100).toFixed(2),
            yPct: +(((r.top + r.height * 0.5) / window.innerHeight) * 100).toFixed(2),
            scale: 1,
            opacity: 1
          };
        }
        return this.hudLayout[key];
      };

      if (scaleSlider) {
        this.addListener(scaleSlider, 'input', () => {
          const key = this.hudEditSelectedKey;
          if (!key) return;
          const el = this.getHudItemMap()[key];
          if (!el) return;
          const sc = parseFloat(scaleSlider.value) || 1;
          if (scaleVal) scaleVal.textContent = `${Math.round(sc * 100)}%`;
          ensureCfg(key, el).scale = sc;
          this.applySingleHudItem(key);
        });
      }

      if (opacitySlider) {
        this.addListener(opacitySlider, 'input', () => {
          const key = this.hudEditSelectedKey;
          if (!key) return;
          const el = this.getHudItemMap()[key];
          if (!el) return;
          const op = Math.max(0.25, Math.min(1, parseFloat(opacitySlider.value) || 1));
          if (opacityVal) opacityVal.textContent = `${Math.round(op * 100)}%`;
          ensureCfg(key, el).opacity = op;
          this.applySingleHudItem(key);
        });
      }

      const items = this.getHudItemMap();
      let dragging = null;

      Object.entries(items).forEach(([key, el]) => {
        if (!el) return;
        el.dataset.hudKey = key;
        this.addListener(el, 'pointerdown', (e) => {
          if (!this.hudEditing) return;
          e.preventDefault();
          e.stopPropagation();
          selectItem(key);
          const r = el.getBoundingClientRect();
          const cx = r.left + r.width * 0.5;
          const cy = r.top + r.height * 0.5;
          dragging = {
            key,
            pointerId: e.pointerId,
            offsetX: e.clientX - cx,
            offsetY: e.clientY - cy
          };
          if (el.setPointerCapture) {
            try { el.setPointerCapture(e.pointerId); } catch (_) {}
          }
        }, true);
      });

      this.addListener(window, 'pointermove', (e) => {
        if (!this.hudEditing || !dragging || e.pointerId !== dragging.pointerId) return;
        e.preventDefault();
        const cx = e.clientX - dragging.offsetX;
        const cy = e.clientY - dragging.offsetY;
        const xPct = Math.max(5, Math.min(95, (cx / window.innerWidth) * 100));
        const yPct = Math.max(6, Math.min(94, (cy / window.innerHeight) * 100));
        const prev = this.hudLayout[dragging.key] || {};
        this.hudLayout[dragging.key] = {
          xPct: +xPct.toFixed(2),
          yPct: +yPct.toFixed(2),
          scale: prev.scale || 1,
          opacity: prev.opacity != null ? prev.opacity : 1
        };
        this.applySingleHudItem(dragging.key);
      }, { passive: false });

      const endDrag = (e) => {
        if (dragging && e.pointerId === dragging.pointerId) dragging = null;
      };
      this.addListener(window, 'pointerup', endDrag);
      this.addListener(window, 'pointercancel', endDrag);
    }

    _syncSliderPct(el) {
      if (!el) return;
      const min = Number(el.min || 0);
      const max = Number(el.max || 100);
      const val = Number(el.value || 0);
      const pct = max > min ? Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100)) : 0;
      el.style.setProperty('--slider-pct', `${pct.toFixed(1)}%`);
    }

    // --- Event Bindings ---
    bindEvents() {
      const allSliders = Array.from(document.querySelectorAll('input[type="range"]'));
      allSliders.forEach((sl) => {
        this._syncSliderPct(sl);
        this.addListener(sl, 'input', () => this._syncSliderPct(sl));
      });
      const syncSensUI = (val) => {
        this.sensitivity = val;
        localStorage.setItem(STORAGE_KEY_SENS, String(val));
        if (this.sensSlider) { this.sensSlider.value = String(val); this._syncSliderPct(this.sensSlider); }
        if (this.sensSliderPause) { this.sensSliderPause.value = String(val); this._syncSliderPct(this.sensSliderPause); }
        if (this.sensVal) this.sensVal.textContent = val.toFixed(1);
        if (this.sensValPause) this.sensValPause.textContent = val.toFixed(1);
      };
      const syncWeaponVolUI = (pct) => {
        const clamped = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
        this.weaponVolume = clamped / 100;
        this.audio.setWeaponVolume(this.weaponVolume);
        localStorage.setItem(STORAGE_KEY_VOL_WEAPON, String(this.weaponVolume));
        if (this.weaponVolSlider) { this.weaponVolSlider.value = String(clamped); this._syncSliderPct(this.weaponVolSlider); }
        if (this.weaponVolSliderPause) { this.weaponVolSliderPause.value = String(clamped); this._syncSliderPct(this.weaponVolSliderPause); }
        if (this.weaponVolVal) this.weaponVolVal.textContent = `${clamped}%`;
        if (this.weaponVolValPause) this.weaponVolValPause.textContent = `${clamped}%`;
      };
      const syncMuteUI = () => {
        const label = this.audio.muted ? 'الصوت: مكتوم' : 'الصوت: تشغيل';
        if (this.btnMute) this.btnMute.textContent = label;
        if (this.btnMutePause) this.btnMutePause.textContent = label;
      };
      syncSensUI(this.sensitivity);
      syncWeaponVolUI(this.weaponVolume * 100);
      syncMuteUI();

      this.addListener(this.sensSlider, 'input', () => syncSensUI(Number(this.sensSlider.value)));
      this.addListener(this.sensSliderPause, 'input', () => syncSensUI(Number(this.sensSliderPause.value)));
      this.addListener(this.weaponVolSlider, 'input', () => { this.audio.unlock(); syncWeaponVolUI(Number(this.weaponVolSlider.value)); });
      this.addListener(this.weaponVolSliderPause, 'input', () => { this.audio.unlock(); syncWeaponVolUI(Number(this.weaponVolSliderPause.value)); });
      this.addListener(this.btnMute, 'click', () => { this.audio.unlock(); this.audio.toggleMute(); syncMuteUI(); });
      this.addListener(this.btnMutePause, 'click', () => { this.audio.unlock(); this.audio.toggleMute(); syncMuteUI(); });
      this.addListener(this.btnFullscreen, 'click', () => this.toggleFullscreen());
      this.addListener(this.btnFullscreenPause, 'click', () => this.toggleFullscreen());

      this.addListener(document.getElementById('btn-start'), 'click', () => this.startGameWhenReady());
      this.addListener(document.getElementById('btn-resume'), 'click', () => this.resumeGame());
      this.addListener(this.overlayPause, 'click', (e) => {
        if (e.target === this.overlayPause) this.resumeGame();
      });
      this.addListener(document.getElementById('btn-exit-pause'), 'click', () => {
        if (window.parent && window.parent !== window) {
          try { window.parent.postMessage({ type: 'fps-exit' }, '*'); } catch (_) {}
          this.dispose();
        } else if (this.lan.room) {
          if (this.lan.room.hostId === this.lan.playerId) {
            // Keep the room open and bring all connected players back to the lobby
            this.sendLan({ type: 'fps_return_lobby' });
            this.clearRemotePlayers();
            this.hudLanPill?.classList.add('hidden');
            this.goToWelcome();
            this.renderLanLobby();
            this._syncPauseMapAccess();
          } else {
            // Non-host player returns to lobby while staying connected to the room
            this.hudLanPill?.classList.add('hidden');
            this.goToWelcome();
            this.renderLanLobby();
            this._syncPauseMapAccess();
          }
        } else {
          this.goToWelcome();
        }
      });
      this.addListener(document.getElementById('btn-retry'), 'click', () => this.startGameWhenReady());
      this.addListener(document.getElementById('btn-home-over'), 'click', () => {
        if (this.lan.room && this.lan.room.hostId === this.lan.playerId) this.sendLan({ type: 'fps_return_lobby' });
        this.goToWelcome();
        this.renderLanLobby();
      });
      this.addListener(document.getElementById('btn-pause-hud'), 'click', () => this.pauseGame());

      this.addListener(this.equipPrompt, 'click', (e) => {
        e.preventDefault();
        if (this.mode !== 'playing') return;
        this.audio.unlock();
        this.handleInteract();
      });
      this.addListener(this.equipPrompt, 'touchstart', (e) => {
        e.preventDefault();
        if (this.mode !== 'playing') return;
        this.audio.unlock();
        this.handleInteract();
      }, { passive: false });

      const doSwitchWeapon = (e) => {
        e.preventDefault();
        if (this.mode !== 'playing' || !this.player) return;
        this.audio.unlock();
        if (this.nearbyWeaponPickup && this.nearbyWeaponPickup.weaponIdx !== this.player.weaponIdx) {
          this.equipNearbyWeapon();
        }
      };
      this.addListener(this.btnWeaponSwitch, 'click', doSwitchWeapon);
      this.addListener(this.btnWeaponSwitch, 'touchstart', doSwitchWeapon, { passive: false });

      this.addListener(document, 'click', (ev) => {
        const btn = ev.target && ev.target.closest ? ev.target.closest('.map-btn') : null;
        if (!btn) return;
        const m = btn.dataset.map;
        if (!m) return;
        if (this.lan.room && this.lan.room.hostId !== this.lan.playerId) return;
        if (m === this.currentMap) return;
        this._switchRoomMap(m);
        if (this.lan.room && this.lan.room.hostId === this.lan.playerId) {
          this.sendLan({ type: 'fps_settings', map: m });
        }
      });

      this.addListener(this.btnCamToggle, 'click', (e) => {
        e.stopPropagation();
        this.toggleCameraMode();
      });
      this.addListener(this.btnCamToggle, 'touchstart', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.toggleCameraMode();
      }, { passive: false });

      this.lanTabs.forEach((tab) => {
        this.addListener(tab, 'click', () => {
          const pm = tab.dataset.playmode || 'solo';
          this.playMode = pm;
          this.lanTabs.forEach((t) => t.classList.toggle('active', t.dataset.playmode === pm));
          if (pm === 'solo') {
            if (this.lan.room) {
              this.sendLan({ type: 'fps_leave' });
              this.lan.room = null;
              this.clearRemotePlayers();
            }
          } else if (this.lan.room && this.lan.room.hostId === this.lan.playerId) {
            this.sendLan({ type: 'fps_settings', mode: pm });
          } else {
            this.sendLan({ type: 'fps_list' });
          }
          this.renderLanLobby();
        });
      });

      this.addListener(this.btnLanCreate, 'click', () => {
        const name = (this.lanNameInput?.value || '').trim();
        if (name) localStorage.setItem('aegis_fps_lan_name', name);
        this.setLanStatus('');
        this.sendLan({
          type: 'fps_create',
          name,
          mode: this.playMode === 'coop' ? 'coop' : 'pvp',
          map: this.currentMap
        });
      });

      this.addListener(this.btnLanJoin, 'click', () => {
        const code = (this.lanCodeInput?.value || '').trim().toUpperCase();
        if (!code) { this.setLanStatus('أدخل رمز الغرفة'); return; }
        const name = (this.lanNameInput?.value || '').trim();
        if (name) localStorage.setItem('aegis_fps_lan_name', name);
        this.setLanStatus('');
        this.sendLan({ type: 'fps_join', code, name });
      });

      this.addListener(this.btnLanStart, 'click', () => {
        this.sendLan({ type: 'fps_start' });
      });

      this.addListener(this.btnLanLeave, 'click', () => {
        if (this.lan.room) {
          this.sendLan({ type: 'fps_leave' });
        }
        this.lan.room = null;
        this.clearRemotePlayers();
        this.setLanStatus('');
        this.renderLanLobby();
        this._syncPauseMapAccess();
        if (this.lan.targetWsUrl && this.lan.connectTo) {
          this.lan.connectTo(null, () => this.sendLan({ type: 'fps_list' }));
        } else {
          this.sendLan({ type: 'fps_list' });
        }
      });

      // Full left-side dynamic floating joystick
      const updateJoystick = (clientX, clientY) => {
        const maxR = 44;
        let dx = clientX - this.joyOrigin.x;
        let dy = clientY - this.joyOrigin.y;
        const dist = Math.hypot(dx, dy);
        if (dist > maxR) { dx = (dx / dist) * maxR; dy = (dy / dist) * maxR; }
        if (this.joyKnob) this.joyKnob.style.transform = `translate(${dx}px, ${dy}px)`;
        this.joyVec.x = dx / maxR;
        this.joyVec.y = dy / maxR;
      };
      this.addListener(this.joyZone, 'touchstart', (e) => {
        e.preventDefault(); this.audio.unlock();
        const t = e.changedTouches[0];
        this.joyTouchId = t.identifier;
        this.joyOrigin = { x: t.clientX, y: t.clientY };
        const rect = this.joyZone.getBoundingClientRect();
        if (this.joyBase) {
          this.joyBase.style.left = `${t.clientX - rect.left - 48}px`;
          this.joyBase.style.top = `${t.clientY - rect.top - 48}px`;
          this.joyBase.style.bottom = 'auto';
          this.joyBase.classList.add('active');
        }
        updateJoystick(t.clientX, t.clientY);
      }, { passive: false });
      this.addListener(this.joyZone, 'touchmove', (e) => {
        e.preventDefault();
        for (const t of e.changedTouches) if (t.identifier === this.joyTouchId) updateJoystick(t.clientX, t.clientY);
      }, { passive: false });
      const endJoy = (e) => {
        for (const t of e.changedTouches) {
          if (t.identifier === this.joyTouchId) {
            this.joyTouchId = null; this.joyVec = { x: 0, y: 0 };
            if (this.joyKnob) this.joyKnob.style.transform = 'translate(0px, 0px)';
            if (this.joyBase) {
              this.joyBase.classList.remove('active');
              if (this.hudLayout && this.hudLayout.joy) this.applySingleHudItem('joy');
            }
          }
        }
      };
      this.addListener(this.joyZone, 'touchend', endJoy);
      this.addListener(this.joyZone, 'touchcancel', endJoy);

      this.addListener(this.aimZone, 'touchstart', (e) => {
        if (this.hudEditing) return;
        e.preventDefault(); this.audio.unlock();
        if (this.aimTouchId !== null) return;
        const t = e.changedTouches[0]; this.aimTouchId = t.identifier;
        this.aimLast = { x: t.clientX, y: t.clientY };
      }, { passive: false });
      this.addListener(this.aimZone, 'touchmove', (e) => {
        e.preventDefault();
        if (!this.player) return;
        for (const t of e.changedTouches) {
          if (t.identifier === this.aimTouchId) {
            const dx = t.clientX - this.aimLast.x;
            const dy = t.clientY - this.aimLast.y;
            this.aimLast = { x: t.clientX, y: t.clientY };
            const scale = 0.0032 * this.sensitivity * (this.mouseRight ? 0.48 : 1.0);
            this.player.yaw -= dx * scale;
            this.player.pitch = Math.max(-1.42, Math.min(1.42, this.player.pitch - dy * scale));
          }
        }
      }, { passive: false });
      const endAim = (e) => {
        for (const t of e.changedTouches) if (t.identifier === this.aimTouchId) this.aimTouchId = null;
      };
      this.addListener(this.aimZone, 'touchend', endAim);
      this.addListener(this.aimZone, 'touchcancel', endAim);

      // Fire button supports drag-to-aim while holding to shoot
      this.addListener(this.btnTouchFire, 'touchstart', (e) => {
        if (this.hudEditing) return;
        e.preventDefault();
        this.audio.unlock();
        const t = e.changedTouches[0];
        this.fireTouchId = t.identifier;
        this.fireTouchLast = { x: t.clientX, y: t.clientY };
        this.touchFireHeld = true;
        this.btnTouchFire.classList.add('pressed');
        this.fireWeapon();
      }, { passive: false });
      this.addListener(this.btnTouchFire, 'touchmove', (e) => {
        e.preventDefault();
        if (!this.player) return;
        for (const t of e.changedTouches) {
          if (t.identifier === this.fireTouchId) {
            const dx = t.clientX - this.fireTouchLast.x;
            const dy = t.clientY - this.fireTouchLast.y;
            this.fireTouchLast = { x: t.clientX, y: t.clientY };
            const scale = 0.0032 * this.sensitivity * (this.mouseRight ? 0.48 : 1.0);
            this.player.yaw -= dx * scale;
            this.player.pitch = Math.max(-1.42, Math.min(1.42, this.player.pitch - dy * scale));
          }
        }
      }, { passive: false });
      const endFire = (e) => {
        let ended = false;
        if (e && e.changedTouches) {
          for (const t of e.changedTouches) {
            if (t.identifier === this.fireTouchId) { ended = true; break; }
          }
        } else {
          ended = true;
        }
        if (ended) {
          this.fireTouchId = null;
          this.touchFireHeld = false;
          this.btnTouchFire.classList.remove('pressed');
        }
      };
      this.addListener(this.btnTouchFire, 'touchend', endFire);
      this.addListener(this.btnTouchFire, 'touchcancel', endFire);
      if (this.btnTouchFireLeft) {
        this.addListener(this.btnTouchFireLeft, 'touchstart', (e) => {
          if (this.hudEditing) return;
          e.preventDefault();
          this.audio.unlock();
          this.btnTouchFireLeft.classList.add('pressed');
          this.fireWeapon();
        }, { passive: false });
        const endFireLeft = () => this.btnTouchFireLeft.classList.remove('pressed');
        this.addListener(this.btnTouchFireLeft, 'touchend', endFireLeft);
        this.addListener(this.btnTouchFireLeft, 'touchcancel', endFireLeft);
      }
      if (this.btnTouchSprint) {
        let lastSprintTouchTs = 0;
        const toggleSprintAction = () => {
          if (this.hudEditing || (this.player && this.player.alive === false)) return;
          this.audio.unlock();
          this.touchSprint = !this.touchSprint;
          this.btnTouchSprint.classList.toggle('pressed', this.touchSprint);
        };
        this.addListener(this.btnTouchSprint, 'touchstart', (e) => {
          if (this.hudEditing) return;
          e.preventDefault();
          e.stopPropagation();
          lastSprintTouchTs = performance.now();
          toggleSprintAction();
        }, { passive: false });
        this.addListener(this.btnTouchSprint, 'click', () => {
          if (performance.now() - lastSprintTouchTs < 450) return;
          toggleSprintAction();
        });
      }

      let lastAdsTouchTs = 0;
      const toggleAdsAction = () => {
        if (this.hudEditing || (this.player && this.player.alive === false)) return;
        this.audio.unlock();
        this.mouseRight = !this.mouseRight;
        if (this.mouseRight && this.touchSprint) {
          this.touchSprint = false;
          this.btnTouchSprint?.classList.remove('pressed');
        }
        this.btnTouchAds.classList.toggle('pressed', this.mouseRight);
      };
      this.addListener(this.btnTouchAds, 'touchstart', (e) => {
        if (this.hudEditing) return;
        e.preventDefault();
        e.stopPropagation();
        lastAdsTouchTs = performance.now();
        toggleAdsAction();
      }, { passive: false });
      this.addListener(this.btnTouchAds, 'click', () => {
        if (performance.now() - lastAdsTouchTs < 450) return;
        toggleAdsAction();
      });

      this.addListener(this.btnTouchJump, 'touchstart', (e) => {
        if (this.hudEditing || (this.player && this.player.alive === false)) return;
        e.preventDefault();
        e.stopPropagation();
        this.touchJumpHeld = true;
        if (this.player) this.player.jumpBuffer = 0.14;
      }, { passive: false });
      const endTouchJump = () => { this.touchJumpHeld = false; };
      this.addListener(this.btnTouchJump, 'touchend', endTouchJump);
      this.addListener(this.btnTouchJump, 'touchcancel', endTouchJump);

      let lastReloadTouchTs = 0;
      this.addListener(this.btnTouchReload, 'touchstart', (e) => {
        if (this.hudEditing) return;
        e.preventDefault();
        e.stopPropagation();
        lastReloadTouchTs = performance.now();
        this.startReload();
      }, { passive: false });
      this.addListener(this.btnTouchReload, 'click', () => {
        if (performance.now() - lastReloadTouchTs < 450) return;
        if (!this.hudEditing) this.startReload();
      });

      // Keyboard & Mouse
      this.addListener(window, 'keydown', (e) => {
        this.keys.add(e.code);
        if (e.code === 'KeyM') { this.audio.unlock(); this.audio.toggleMute(); syncMuteUI(); }
        else if (e.code === 'KeyF') this.toggleFullscreen();
        else if (this.mode === 'paused' && (e.code === 'KeyP' || e.code === 'Escape')) {
          this.resumeGame();
          return;
        }
        if (this.mode !== 'playing') return;
        if (e.code === 'KeyR') this.startReload();
        else if (e.code === 'KeyV') this.toggleCameraMode();
        else if (e.code === 'KeyP') this.pauseGame();
        else if (e.code === 'KeyE') this.handleInteract();
        else if (e.code === 'KeyQ' && this.player) this.selectWeapon((this.player.weaponIdx + 1) % WEAPONS.length);
        else if (e.code === 'Space') {
          if (this.player && !e.repeat) this.player.jumpBuffer = 0.14;
          e.preventDefault();
        }
      });
      this.addListener(window, 'keyup', (e) => this.keys.delete(e.code));

      this.addListener(window, 'mousemove', (e) => {
        if (this.mode !== 'playing' || !this.player) return;
        if (document.pointerLockElement === this.canvas) {
          const scale = 0.0016 * this.sensitivity * (this.mouseRight ? 0.5 : 1.0);
          // Clamp movement spikes that browsers sometimes emit when acquiring pointer lock
          const mx = Math.max(-100, Math.min(100, e.movementX || 0));
          const my = Math.max(-100, Math.min(100, e.movementY || 0));
          this.player.yaw -= mx * scale;
          this.player.pitch = Math.max(-1.42, Math.min(1.42, this.player.pitch - my * scale));
          this.lastPointerX = null; this.lastPointerY = null;
          return;
        }
        // Only rotate when actively dragging if pointer lock is unavailable (prevents cursor/crosshair separation)
        if (e.buttons !== 0 && this.lastPointerX !== null && this.lastPointerY !== null) {
          const scale = 0.0024 * this.sensitivity * (this.mouseRight ? 0.5 : 1.0);
          this.player.yaw -= (e.clientX - this.lastPointerX) * scale;
          this.player.pitch = Math.max(-1.42, Math.min(1.42, this.player.pitch - (e.clientY - this.lastPointerY) * scale));
        }
        this.lastPointerX = e.buttons !== 0 ? e.clientX : null;
        this.lastPointerY = e.buttons !== 0 ? e.clientY : null;
      });

      this.addListener(this.canvas, 'mousedown', (e) => {
        if (this.mode !== 'playing') return;
        this.audio.unlock();
        if (!this.shouldShowTouch() && document.pointerLockElement !== this.canvas) {
          this.requestPointerLock();
          this.lastPointerX = e.clientX;
          this.lastPointerY = e.clientY;
          return;
        }
        if (e.button === 0) {
          if (this.player && this.player.alive === false) return;
          this.mouseDown = true;
          this.fireWeapon();
        } else if (e.button === 2) {
          if (this.player && this.player.alive === false) return;
          this.mouseRight = true;
        }
      });
      this.addListener(window, 'mouseup', (e) => {
        if (e.button === 0) this.mouseDown = false;
        else if (e.button === 2) this.mouseRight = false;
        this.lastPointerX = null;
        this.lastPointerY = null;
      });
      this.addListener(this.canvas, 'contextmenu', (e) => e.preventDefault());
      this.addListener(document, 'pointerlockchange', () => {
        this.lastPointerX = null;
        this.lastPointerY = null;
        if (document.pointerLockElement === this.canvas) this.pointerLockedOnce = true;
        else if (this.pointerLockedOnce && this.mode === 'playing') { this.pointerLockedOnce = false; this.pauseGame(); }
      });
      this.addListener(window, 'resize', () => {
        const aspect = window.innerWidth / Math.max(1, window.innerHeight);
        this.worldCamera.aspect = aspect;
        this.worldCamera.updateProjectionMatrix();
        this.weaponCamera.aspect = aspect;
        this.weaponCamera.updateProjectionMatrix();
        this.renderer.setSize(window.innerWidth, window.innerHeight);
        this.syncTouchVisibility();
      });

      // Lifecycle disposal hooks
      this.addListener(window, 'message', (e) => {
        if (e && e.data && e.data.type === 'fps-dispose') this.dispose();
      });
      this.addListener(window, 'pagehide', () => this.dispose());
      this.addListener(window, 'beforeunload', () => this.dispose());
    }

    // --- Update Loop ---
    updateAmbient(dt) {
      this.animTime += dt;
      if (this.centerTurret) this.centerTurret.rotation.y += dt * 0.42;
    }

    updatePlaying(dt) {
      const p = this.player;
      if (!p) return;
      if (p.alive === false) {
        // Dead player: lock all movement, firing, aiming, pickups & state broadcast while keeping remote match & FX alive
        p.vel.set(0, 0, 0);
        p.jumpBuffer = 0;
        this.mouseDown = false;
        this.mouseRight = false;
        this.touchFireHeld = false;
        this.touchSprint = false;
        this.nearbyWeaponPickup = null;
        if (this.localAvatar) this.localAvatar.group.visible = false;
        if (this.weaponGroup) this.weaponGroup.visible = false;
        this._updateRespawnCountdown();
        this.railScopeEl?.classList.add('hidden');
        this.damageFlash = Math.max(0, this.damageFlash - dt * 2.2);
        this.healFlash = Math.max(0, this.healFlash - dt * 2.2);
        if (this.fxDamage) this.fxDamage.style.opacity = String(this.damageFlash);
        if (this.fxHeal) this.fxHeal.style.opacity = String(this.healFlash);
        if (this.bannerTimer > 0) { this.bannerTimer -= dt; if (this.bannerTimer <= 0) this.waveBanner?.classList.add('hidden'); }
        if (this.killBannerTimer > 0) { this.killBannerTimer -= dt; if (this.killBannerTimer <= 0) this.killBanner?.classList.add('hidden'); }
        if (this.lan.room) this.updateRemotePlayers(dt);
        this._updateFx(dt);
        return;
      }
      if (this.gameMode === 'timed') {
        this.timedRemaining -= dt;
        if (this.timedRemaining <= 0) { this.timedRemaining = 0; this.triggerGameOver(true); return; }
      }

      const forward = new THREE.Vector3(-Math.sin(p.yaw), 0, -Math.cos(p.yaw));
      const smooth = (k) => 1 - Math.exp(-k * dt);
      const right = new THREE.Vector3(Math.cos(p.yaw), 0, -Math.sin(p.yaw));
      const boosted = p.boostTimer > 0;
      let moving = false;
      let sprinting = false;

      if (typeof p.coyoteTimer !== 'number') p.coyoteTimer = 0;
      if (typeof p.jumpBuffer !== 'number') p.jumpBuffer = 0;

      {
        // On-Foot Spartan FPS Movement
        const moveDir = new THREE.Vector3();
        if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) moveDir.add(forward);
        if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) moveDir.sub(forward);
        if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) moveDir.add(right);
        if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) moveDir.sub(right);
        if (Math.abs(this.joyVec.x) > 0.08 || Math.abs(this.joyVec.y) > 0.08) {
          moveDir.addScaledVector(right, this.joyVec.x);
          moveDir.addScaledVector(forward, -this.joyVec.y);
        }
        moving = moveDir.lengthSq() > 0.001;
        // Aiming or shooting automatically exits sprint state (with 0.55s hold so single shots stay raised!)
        const fireSprintLock = this.mouseDown || this.touchFireHeld || (this.animTime - (this.lastFireActionTime || -99) < 0.55);
        if ((this.mouseRight || fireSprintLock) && this.touchSprint) {
          this.touchSprint = false;
          this.btnTouchSprint?.classList.remove('pressed');
        }
        // Mobile only sprints when the Sprint toggle button is ON (never auto-sprint from joystick edge!)
        sprinting = moving && ((this.keys.has('ShiftLeft') || this.keys.has('ShiftRight')) || this.touchSprint) && !this.mouseRight && !fireSprintLock;
        const baseSpeed = boosted ? 7.6 : sprinting ? 5.9 : this.mouseRight ? 2.5 : 4.0;
        if (moving) moveDir.normalize().multiplyScalar(baseSpeed);
        const liftFlight = (this._gravLiftFlight || 0) > 0;
        if (liftFlight) this._gravLiftFlight -= dt;
        const accelRate = liftFlight ? 0.65 : (p.onGround ? (moving ? 8.2 : 7.5) : 4.8);
        p.vel.x = THREE.MathUtils.lerp(p.vel.x, moveDir.x, smooth(accelRate));
        p.vel.z = THREE.MathUtils.lerp(p.vel.z, moveDir.z, smooth(accelRate));
      }

      // Crisp coyote time + jump buffer (works on foot AND hydraulic vehicle jump!)
      if (p.onGround) p.coyoteTimer = 0.14;
      else p.coyoteTimer = Math.max(0, p.coyoteTimer - dt);
      if (p.jumpBuffer > 0) p.jumpBuffer = Math.max(0, p.jumpBuffer - dt);

      if (p.jumpBuffer > 0 && p.coyoteTimer > 0) {
        p.vel.y = JUMP_VEL;
        p.onGround = false;
        p.coyoteTimer = 0;
        p.jumpBuffer = 0;
        this.audio.playJumpBoost();
      }

      // Weightless low-gravity apex hangtime (extra floaty near top of jump arc)
      const gravScale = (!p.onGround && Math.abs(p.vel.y) < 2.2) ? 0.72 : 1.0;
      p.vel.y -= GRAVITY * gravScale * dt;

      const wasOnGround = p.onGround;
      const prevFallVy = p.vel.y;
      const prevX = p.pos.x;
      const prevZ = p.pos.z;
      const prevFeetY = p.pos.y - PLAYER_HEIGHT;
      const prevHeadY = p.pos.y + 0.35;
      const colRadius = 0.56;

      // Move horizontally first & resolve walls before vertical floor/ceiling checks
      p.pos.x += p.vel.x * dt;
      p.pos.z += p.vel.z * dt;
      this.resolveHorizontalColliders(p.pos, colRadius, prevFeetY);

      // Geometry-exact void-edge guard for irregular GLB arenas (prevents stepping off empty cutouts into the void)
      if (this.mapSpatialIndex && wasOnGround && (this.currentMap === 'arena' || this.currentMap === 'blockout' || CUSTOM_MAP_REGISTRY.has(this.currentMap))) {
        const hasFloorAt = (tx, tz) => this.getFloorHeightAt(tx, tz, prevFeetY, prevFeetY, colRadius) > this.voidKillY;
        if (!hasFloorAt(p.pos.x, p.pos.z)) {
          if (hasFloorAt(p.pos.x, prevZ)) {
            p.pos.z = prevZ;
            p.vel.z = 0;
          } else if (hasFloorAt(prevX, p.pos.z)) {
            p.pos.x = prevX;
            p.vel.x = 0;
          } else {
            p.pos.x = prevX;
            p.pos.z = prevZ;
            p.vel.x = 0;
            p.vel.z = 0;
          }
        }
      }

      // Apply vertical velocity + block against ceilings/undersides of decks & roofs
      p.pos.y += p.vel.y * dt;
      if (p.vel.y > 0) {
        const ceilY = this.getCeilingHeightAt(p.pos.x, p.pos.z, prevHeadY, colRadius);
        if (p.pos.y + 0.35 > ceilY) {
          p.pos.y = ceilY - 0.36;
          p.vel.y = 0;
        }
      }

      const feetY = p.pos.y - PLAYER_HEIGHT;
      if (this.mapSpatialIndex && feetY < this.voidKillY) {
        this.showKillBanner('FELL INTO THE VOID');
        this.damagePlayer(999);
        return;
      }

      const floorCenterY = this.getFloorHeightAt(p.pos.x, p.pos.z, feetY, prevFeetY, colRadius);
      const floorY = floorCenterY;

      const targetGroundY = floorY + PLAYER_HEIGHT;
      const footSurface = this.currentMap === 'meadow' ? 'dirt' : 'concrete';
      if (p.pos.y <= targetGroundY) {
        const deltaY = targetGroundY - p.pos.y;
        p.pos.y = deltaY > 0.25 ? targetGroundY : THREE.MathUtils.lerp(p.pos.y, targetGroundY, smooth(28));
        if (p.pos.y < targetGroundY - 0.01) p.pos.y = targetGroundY;
        if (!wasOnGround && prevFallVy < -4.5) {
          p.landDip = Math.min(0.22, Math.abs(prevFallVy) * 0.015);
          if (this.audio && this.audio.playLand) {
            this.audio.playLand(footSurface, Math.min(1.2, Math.abs(prevFallVy) / 10));
          }
          p.stepDist = 0;
        }
        p.vel.y = 0;
        p.onGround = true;
      } else if (wasOnGround && p.vel.y <= 0.1 && (p.pos.y - targetGroundY) < 0.45) {
        p.pos.y = THREE.MathUtils.lerp(p.pos.y, targetGroundY, smooth(26));
        p.vel.y = 0;
        p.onGround = true;
      } else {
        p.onGround = false;
      }
      if (Math.abs((p.pos.y - PLAYER_HEIGHT) - prevFeetY) > 0.15) {
        this.resolveHorizontalColliders(p.pos, colRadius, p.pos.y - PLAYER_HEIGHT);
      }

      // Active Guardian Grav-Lift launch pads (launches player UP AND ACROSS to the other side!)
      if (this._gravLifts && this._gravLifts.length > 0) {
        const liftFeetY = p.pos.y - PLAYER_HEIGHT;
        const liftCooldown = (this._gravLiftCd || 0);
        if (liftCooldown > 0) this._gravLiftCd = liftCooldown - dt;
        for (const lf of this._gravLifts) {
          if (lf.uniforms && lf.uniforms.uTime) lf.uniforms.uTime.value = this.animTime;
          if (this._gravLiftCd > 0) continue;
          const dx = p.pos.x - lf.x;
          const dz = p.pos.z - lf.z;
          const dy = liftFeetY - lf.y;
          if (dx * dx + dz * dz <= lf.radius * lf.radius && dy >= -1.8 && dy <= 4.2) {
            // Launch smoothly UP and straight along the player's facing direction (Halo 3 arc)
            const launchSpeed = 17.5;
            p.vel.y = Math.max(p.vel.y, lf.boostVy || 16.2);
            p.vel.x = forward.x * launchSpeed;
            p.vel.z = forward.z * launchSpeed;
            this._gravLiftFlight = 0.90;
            p.onGround = false;
            this._gravLiftCd = 0.5;
            if (this.audio && this.audio.playJumpBoost) this.audio.playJumpBoost();
            else if (this.audio && this.audio.playJump) this.audio.playJump();
            break;
          }
        }
      }

      // Player-to-player collision separation so LAN players never merge/clip into each other
      const minPlayerSep = 1.3;
      for (const rp of this.remotePlayers.values()) {
        if (!rp || !rp.alive || !rp.group) continue;
        const sepX = p.pos.x - rp.group.position.x;
        const sepZ = p.pos.z - rp.group.position.z;
        const sepDist = Math.hypot(sepX, sepZ);
        if (sepDist > 0.001 && sepDist < minPlayerSep) {
          const push = (minPlayerSep - sepDist) * 0.7;
          p.pos.x += (sepX / sepDist) * push;
          p.pos.z += (sepZ / sepDist) * push;
        } else if (sepDist <= 0.001) {
          p.pos.x += minPlayerSep * 0.5;
        }
      }

      const horizSpeed = Math.hypot(p.vel.x, p.vel.z);

      const strafeDot = p.vel.x * right.x + p.vel.z * right.z;
      p.strafeTilt = THREE.MathUtils.lerp(p.strafeTilt, -strafeDot * 0.0042, smooth(10));
      p.landDip = THREE.MathUtils.lerp(p.landDip, 0, smooth(11));
      const targetWalkAmp = p.onGround ? Math.min(1, horizSpeed / 5.8) : 0.2;
      p.walkAmp = THREE.MathUtils.lerp(p.walkAmp, targetWalkAmp, smooth(12));
      if (p.onGround) {
        p.walkPhase += horizSpeed * 1.9 * dt;
        if (typeof p.stepDist !== 'number') p.stepDist = 0;
        if (horizSpeed > 0.7 && !this.vehicle) {
          p.stepDist += horizSpeed * dt;
          const stride = sprinting ? 2.05 : 1.75;
          if (p.stepDist >= stride) {
            p.stepDist %= stride;
            if (this.audio && this.audio.playFootstep) {
              this.audio.playFootstep(footSurface, sprinting, horizSpeed / (sprinting ? 5.9 : 4.0));
            }
          }
        } else {
          // Reset slightly below threshold so the next step starts promptly after stopping
          p.stepDist = Math.min(p.stepDist, 1.15);
        }
      } else {
        p.walkPhase += dt * 1.8;
      }

      // In 1st person the player's own body is invisible, so keep it out of the scene and skip its animation
      const showBody = this.cameraMode === 'third';
      if (this.localAvatar && showBody !== Boolean(this.localAvatar.group.parent)) {
        if (showBody) this.worldScene.add(this.localAvatar.group);
        else this.worldScene.remove(this.localAvatar.group);
      }
      if (this.localAvatar && showBody) {
        this.localAvatar.group.position.set(p.pos.x, p.pos.y - PLAYER_HEIGHT, p.pos.z);
        this.localAvatar.group.rotation.set(0, p.yaw + Math.PI, 0);
        const fwdDot = horizSpeed > 0.25 ? (p.vel.x * forward.x + p.vel.z * forward.z) / horizSpeed : 1;
        const rightDot = horizSpeed > 0.25 ? (p.vel.x * right.x + p.vel.z * right.z) / horizSpeed : 0;
        const isShootingPose = this.mouseDown || this.touchFireHeld || (this.animTime - (this.lastFireActionTime || -99) < 0.55);
        this._animateFighterJet(this.localAvatar, p.walkPhase, p.walkAmp, {
          onGround: p.onGround,
          aimPitch: p.pitch,
          recoil: p.recoilKick,
          strafeLean: p.strafeTilt * 3.8,
          sprinting: (sprinting || boosted) && !this.mouseRight && !isShootingPose,
          aiming: Boolean(this.mouseRight),
          shooting: isShootingPose,
          recharging: p.recharging,
          velY: p.vel.y,
          fwdDot,
          rightDot,
          horizSpeed,
          dt
        });
        this.localAvatar.group.visible = this.cameraMode === 'third' && p.alive !== false;
      }

      if (this.lan.room) {
        this.lan.sendAccum += dt;
        if (this.lan.sendAccum >= 1 / 30) {
          this.lan.sendAccum %= 1 / 30; // keep the remainder so the rate stays 30 Hz
          const isShootingPose = this.mouseDown || this.touchFireHeld || (this.animTime - (this.lastFireActionTime || -99) < 0.55);
          this.sendLan({
            type: 'fps_state',
            t: Math.round(performance.now()), // sender's clock, for smooth playback
            x: Number(p.pos.x.toFixed(2)),
            y: Number(p.pos.y.toFixed(2)),
            z: Number(p.pos.z.toFixed(2)),
            yaw: Number(p.yaw.toFixed(3)),
            pitch: Number(p.pitch.toFixed(3)),
            speed: Number(horizSpeed.toFixed(2)),
            walkPhase: Number(p.walkPhase.toFixed(2)),
            onGround: p.onGround,
            weaponIdx: p.weaponIdx,
            hp: Math.round(p.shield),
            alive: p.alive !== false,
            recharging: Boolean(p.recharging),
            aiming: Boolean(this.mouseRight),
            shooting: isShootingPose
          });
        }
        this.updateRemotePlayers(dt);
      }

      if (p.boostTimer > 0) p.boostTimer = Math.max(0, p.boostTimer - dt);
      p.recharging = false;
      const curMaxHp = p.maxHealth || 100;
      const needsRegen = (p.shield < p.maxShield) || (p.health < curMaxHp);
      if (p.alive !== false && needsRegen) {
        this.shieldFullTimer = 0;
        if (this.animTime - p.lastDamageTime >= 10.0) {
          p.recharging = true;
          p.shield = Math.min(p.maxShield, p.shield + 28 * dt);
          p.health = Math.min(curMaxHp, p.health + 28 * dt);
        }
      } else {
        this.shieldFullTimer += dt;
      }
      if (this.audio && this.audio.updateShieldAudio) {
        this.audio.updateShieldAudio(
          p.shield / Math.max(1, p.maxShield || 100),
          Boolean(p.recharging),
          this.mode === 'playing' && p.alive !== false
        );
      }
      if (this.comboTimer > 0) { this.comboTimer -= dt; if (this.comboTimer <= 0) this.combo = 1; }

      const w = WEAPONS[p.weaponIdx];
      const isZoomedNow = Boolean(this.mouseRight && this.mode === 'playing' && p.alive !== false);
      if (isZoomedNow !== Boolean(this._prevZoomed)) {
        this._prevZoomed = isZoomedNow;
        if (this.audio && this.audio.playZoom) this.audio.playZoom(w.id, isZoomedNow);
      }
      if (p.reloading) {
        p.reloadProgress += dt / w.reloadTime;
        if (p.reloadProgress >= 1) {
          p.reloading = false;
          p.reloadProgress = 0;
          p.ammo[p.weaponIdx] = w.magSize;
        }
        this.updateHUD();
      } else if ((this.mouseDown || this.touchFireHeld) && (w.auto || this.touchFireHeld)) {
        this.fireWeapon();
      }

      // Smooth dual-pass camera FOV & ADS lerp (wider dynamic FOV rush when sprinting/boosted)
      this.adsBlend = THREE.MathUtils.lerp(this.adsBlend, this.mouseRight ? 1 : 0, Math.min(1, dt * 14));
      this._speedBlend = THREE.MathUtils.lerp(this._speedBlend, boosted ? 1 : 0, Math.min(1, dt * 7));
      const targetWorldFov = this.mouseRight ? w.adsFov : boosted ? 82 : WORLD_HIP_FOV;
      this.worldCamera.fov = THREE.MathUtils.lerp(this.worldCamera.fov, targetWorldFov, Math.min(1, dt * 10));
      this.worldCamera.updateProjectionMatrix();

      const targetWeaponFov = THREE.MathUtils.lerp(VM_HIP_FOV, VM_ADS_FOV, this.adsBlend);
      this.weaponCamera.fov = THREE.MathUtils.lerp(this.weaponCamera.fov, targetWeaponFov, Math.min(1, dt * 14));
      this.weaponCamera.updateProjectionMatrix();

      this.screenShake = Math.max(0, this.screenShake - dt * 1.4);
      const shakeX = (Math.random() - 0.5) * this.screenShake * 0.14;
      const shakeY = (Math.random() - 0.5) * this.screenShake * 0.14;
      if (this.cameraMode === 'third') {
        const desiredBackDist = (this.mouseRight ? 2.1 : 3.4) + this._speedBlend * 0.45;
        const upOff = 0.18;
        const rightOff = 0.48;
        const camForward = new THREE.Vector3(
          -Math.sin(p.yaw) * Math.cos(p.pitch),
          Math.sin(p.pitch),
          -Math.cos(p.yaw) * Math.cos(p.pitch)
        );
        const headCenter = new THREE.Vector3(p.pos.x, p.pos.y + upOff - p.landDip * 0.25, p.pos.z);
        const castCamObstacles = (ox, oy, oz, dx, dy, dz, maxD) => {
          let best = Infinity;
          if (this.mapSpatialIndex) {
            const mh = this.mapSpatialIndex.raycastAll(ox, oy, oz, dx, dy, dz, maxD);
            if (mh && mh.distance < best) best = mh.distance;
          }
          if (this.obstacleMeshes.length > 0) {
            this.raycaster.set(this._tmpVecA.set(ox, oy, oz), this._tmpVecB.set(dx, dy, dz));
            this.raycaster.far = Math.min(maxD, best);
            const camHits = this.raycaster.intersectObjects(this.obstacleMeshes, false);
            if (camHits.length > 0 && camHits[0].distance < best) best = camHits[0].distance;
          }
          return best;
        };

        // Step 1: Clamp right-shoulder pivot against walls so shoulder offset never starts inside/behind a wall!
        let actualRightOff = rightOff;
        if (Math.abs(rightOff) > 0.01) {
          const rDirSign = rightOff >= 0 ? 1 : -1;
          const rHit = castCamObstacles(
            headCenter.x, headCenter.y, headCenter.z,
            right.x * rDirSign, right.y * rDirSign, right.z * rDirSign,
            Math.abs(rightOff) + 0.28
          );
          if (rHit < Math.abs(rightOff) + 0.28) {
            actualRightOff = rDirSign * Math.max(0.0, rHit - 0.28);
          }
        }
        const pivot = headCenter.clone().addScaledVector(right, actualRightOff);

        // Step 2: 5-ray camera near-plane sweep backward from pivot -> probeCam
        const backDir = camForward.clone().negate().normalize();
        const camUp = new THREE.Vector3().crossVectors(right, camForward).normalize();
        const pad = 0.22;
        let closestCamDist = Infinity;
        const probeOffsets = [
          [0, 0],
          [pad, 0], [-pad, 0],
          [0, pad], [0, -pad]
        ];
        for (const [ox, oy] of probeOffsets) {
          const sx = pivot.x + right.x * ox + camUp.x * oy;
          const sy = pivot.y + right.y * ox + camUp.y * oy;
          const sz = pivot.z + right.z * ox + camUp.z * oy;
          const d = castCamObstacles(sx, sy, sz, backDir.x, backDir.y, backDir.z, desiredBackDist + 0.28);
          if (d < closestCamDist) closestCamDist = d;
        }
        const targetDist = closestCamDist < Infinity
          ? Math.max(0.22, Math.min(desiredBackDist, closestCamDist - 0.36))
          : desiredBackDist;

        // Step 3: SNAP inward immediately when hitting a wall (never lag inside geometry!), ease smoothly outward
        if (typeof this._smoothCamDist !== 'number' || targetDist < this._smoothCamDist) {
          this._smoothCamDist = targetDist;
        } else {
          this._smoothCamDist = THREE.MathUtils.lerp(this._smoothCamDist, targetDist, smooth(7));
        }

        // Step 4: Keep camera strictly under roofs/overhangs & above walkable ground (never pop up over a roof slab!)
        const playerFeetY = p.pos.y - PLAYER_HEIGHT;
        const safeMinYBase = playerFeetY + 0.48;
        const pivotCeilY = this.getCeilingHeightAt(pivot.x, pivot.z, headCenter.y, 0.25);
        const safeCeilY = pivotCeilY - 0.36;
        let finalCamDist = this._smoothCamDist;
        const desiredCam = pivot.clone().addScaledVector(backDir, finalCamDist);
        if (desiredCam.y < safeMinYBase && backDir.y < -0.05) {
          // Pull camera forward toward shoulder instead of dipping underneath the floor
          const maxBackBeforeFloor = (safeMinYBase - pivot.y) / backDir.y;
          finalCamDist = Math.max(0.22, Math.min(finalCamDist, maxBackBeforeFloor));
          desiredCam.copy(pivot).addScaledVector(backDir, finalCamDist);
        } else if (desiredCam.y > safeCeilY && backDir.y > 0.05) {
          // Pull camera forward toward shoulder instead of poking up through or over a roof/ceiling slab!
          const maxBackBeforeCeil = (safeCeilY - pivot.y) / backDir.y;
          finalCamDist = Math.max(0.22, Math.min(finalCamDist, maxBackBeforeCeil));
          desiredCam.copy(pivot).addScaledVector(backDir, finalCamDist);
        }
        // Only sample walkable ground BELOW headCenter (never jump UP onto an overhead roof/bridge slab!)
        const camFloorY = this.getFloorHeightAt(desiredCam.x, desiredCam.z, headCenter.y - 0.15, headCenter.y - 0.15, 0.25);
        const minCamY = (camFloorY > -500 && camFloorY < headCenter.y - 0.12)
          ? Math.max(safeMinYBase, camFloorY + 0.38)
          : safeMinYBase;
        let camY = this.mapSpatialIndex ? desiredCam.y : Math.max(0.55, desiredCam.y);
        if (camY < minCamY) camY = minCamY;
        const camCeilY = Math.min(pivotCeilY, this.getCeilingHeightAt(desiredCam.x, desiredCam.z, Math.min(headCenter.y, camY), 0.25));
        if (camY > camCeilY - 0.36) {
          camY = Math.max(playerFeetY + 0.35, camCeilY - 0.36);
        }

        // Step 5: Direct line-of-sight guard from headCenter -> final camera position (blocks thin double-sided roofs/balconies)
        const losVec = this._tmpVecA.set(desiredCam.x - headCenter.x, camY - headCenter.y, desiredCam.z - headCenter.z);
        const losLen = losVec.length();
        if (losLen > 0.25) {
          const losHit = castCamObstacles(
            headCenter.x, headCenter.y, headCenter.z,
            losVec.x / losLen, losVec.y / losLen, losVec.z / losLen,
            losLen + 0.22
          );
          if (losHit < losLen + 0.18) {
            const safeRatio = Math.max(0.18, (losHit - 0.32) / losLen);
            desiredCam.x = headCenter.x + losVec.x * safeRatio;
            camY = headCenter.y + losVec.y * safeRatio;
            desiredCam.z = headCenter.z + losVec.z * safeRatio;
          }
        }

        const shakeScale = Math.min(1, finalCamDist / Math.max(1, desiredBackDist));
        const targetCamPos = new THREE.Vector3(desiredCam.x + shakeX * shakeScale, camY + shakeY * shakeScale * 0.5, desiredCam.z);
        if (targetCamPos.y > camCeilY - 0.32) targetCamPos.y = Math.max(playerFeetY + 0.35, camCeilY - 0.32);
        this._smoothCamPos = targetCamPos.clone();
        this.worldCamera.position.copy(targetCamPos);
        this.worldCamera.rotation.set(p.pitch, p.yaw, 0);
      } else {
        this._smoothCamPos = null;
        this._smoothCamDist = undefined;
        const stepBobY = moving && p.onGround ? Math.abs(Math.sin(p.walkPhase)) * (sprinting ? 0.042 : 0.025) : 0;
        this.worldCamera.position.set(
          p.pos.x + shakeX,
          p.pos.y + stepBobY - p.landDip + shakeY,
          p.pos.z
        );
        this.worldCamera.rotation.set(p.pitch, p.yaw, p.strafeTilt);
      }

      // Viewmodel rest -> ADS -> Sprint chest-carry pose with subtle bob, recoil & reload dip
      const isShootingNow = this.mouseDown || this.touchFireHeld || (this.animTime - (this.lastFireActionTime || -99) < 0.55);
      const wantVmSprint = Boolean(sprinting && p.onGround && !this.mouseRight && !isShootingNow && !p.reloading);
      this._vmSprintBlend = THREE.MathUtils.lerp(
        this._vmSprintBlend || 0,
        wantVmSprint ? 1 : 0,
        1 - Math.exp(-(wantVmSprint ? 10.5 : 16.0) * Math.max(0.001, dt))
      );
      const vmSpr = this._vmSprintBlend;

      p.recoilKick = THREE.MathUtils.lerp(p.recoilKick, 0, Math.min(1, dt * 16));
      if (moving && p.onGround) p.bobPhase += dt * (sprinting ? 14 : 9.5);
      const bobScale = 1 - this.adsBlend * 0.72;
      const sprBobAmp = 1 + vmSpr * 0.45;
      const bobX = moving && p.onGround ? Math.cos(p.bobPhase * 0.5) * 0.015 * bobScale * sprBobAmp : 0;
      const bobY = moving && p.onGround ? Math.abs(Math.sin(p.bobPhase)) * 0.018 * bobScale * sprBobAmp : 0;
      const reloadDip = p.reloading ? Math.sin(p.reloadProgress * Math.PI) * 0.2 : 0;

      const baseVx = THREE.MathUtils.lerp(VM_REST_POS.x, VM_ADS_POS.x, this.adsBlend);
      const baseVy = THREE.MathUtils.lerp(VM_REST_POS.y, VM_ADS_POS.y, this.adsBlend);
      const baseVz = THREE.MathUtils.lerp(VM_REST_POS.z, VM_ADS_POS.z, this.adsBlend);
      const baseRx = THREE.MathUtils.lerp(VM_REST_ROT.x, VM_ADS_ROT.x, this.adsBlend);
      const baseRy = THREE.MathUtils.lerp(VM_REST_ROT.y, VM_ADS_ROT.y, this.adsBlend);
      const baseRz = THREE.MathUtils.lerp(VM_REST_ROT.z, VM_ADS_ROT.z, this.adsBlend);

      const vx = THREE.MathUtils.lerp(baseVx, -0.05, vmSpr) + bobX;
      const vy = THREE.MathUtils.lerp(baseVy, -0.255, vmSpr) - bobY - reloadDip;
      const vz = THREE.MathUtils.lerp(baseVz, -0.40, vmSpr) + p.recoilKick;
      const rx = THREE.MathUtils.lerp(baseRx, -0.20, vmSpr) + p.recoilKick * 0.42 - reloadDip * 1.05;
      const ry = THREE.MathUtils.lerp(baseRy, 0.62, vmSpr);
      const rz = THREE.MathUtils.lerp(baseRz, -0.34, vmSpr);

      this.weaponGroup.position.set(vx, vy, vz);
      this.weaponGroup.rotation.order = 'YXZ';
      this.weaponGroup.rotation.set(rx, ry, rz);
      // Show crisp 1P weapon viewmodel when on foot in 1st-person mode (hide only when zoomed inside sniper scope)
      const scopedRailNow = this.mouseRight && w.id === 'railgun';
      this.weaponGroup.visible = (this.cameraMode === 'first' && p.alive !== false && !scopedRailNow);

      // Muzzle flash & lights
      if (this.muzzleFlashTimer > 0) {
        this.muzzleFlashTimer -= dt;
        if (this.muzzleFlashTimer <= 0) this.muzzleFlashMesh.visible = false;
        else this.muzzleFlashMesh.scale.multiplyScalar(0.92);
      }
      this.muzzleLight.intensity = Math.max(0, this.muzzleLight.intensity - dt * 26);

      // Crosshair & scope
      const scopedRail = this.mouseRight && w.id === 'railgun';
      this.railScopeEl?.classList.toggle('hidden', !scopedRail);
      this.crosshairEl?.classList.toggle('hidden', scopedRail);
      this.crosshairEl?.classList.toggle('shotgun', w.id === 'shotgun' && !this.mouseRight);
      this.crosshairEl?.classList.toggle('spread', sprinting || p.recoilKick > 0.085);
      this.crosshairEl?.classList.toggle('tight', this.mouseRight && w.id !== 'railgun');

      this.damageFlash = Math.max(0, this.damageFlash - dt * 2.2);
      this.healFlash = Math.max(0, this.healFlash - dt * 2.2);
      if (this.fxDamage) this.fxDamage.style.opacity = String(this.damageFlash);
      if (this.fxHeal) this.fxHeal.style.opacity = String(this.healFlash);
      if (this.fxSpeed) this.fxSpeed.style.opacity = boosted ? String((this._speedBlend * 0.65).toFixed(2)) : '0';
      if (this.fxSpeedLines) {
        this.fxSpeedLines.style.opacity = boosted ? String((this._speedBlend * 0.92).toFixed(2)) : '0';
        this.fxSpeedLines.classList.toggle('boosted', boosted);
      }
      if (this.fxBoost) this.fxBoost.style.opacity = boosted ? '0.7' : '0';

      if (this.hitmarkerTimer > 0) { this.hitmarkerTimer -= dt; if (this.hitmarkerTimer <= 0) this.hitmarkerEl?.classList.remove('show'); }
      if (this.bannerTimer > 0) { this.bannerTimer -= dt; if (this.bannerTimer <= 0) this.waveBanner?.classList.add('hidden'); }
      if (this.killBannerTimer > 0) { this.killBannerTimer -= dt; if (this.killBannerTimer <= 0) this.killBanner?.classList.add('hidden'); }

      // Wave progression (paused in LAN PvP Deathmatch mode)
      const isLanPvP = Boolean(this.lan.room && this.lan.room.mode === 'pvp');
      const diff = DIFFICULTIES[this.difficulty] || DIFFICULTIES.normal;
      if (isLanPvP) {
        // Pure PvP arena — no AI wave spawning
      } else if (this.wavePending) {
        this.waveIntermission -= dt;
        if (this.waveIntermission <= 0) this.startNextWave();
      } else if (this.waveToSpawn > 0) {
        this.spawnCooldown -= dt;
        if (this.spawnCooldown <= 0 && this.enemies.length < 14) {
          this.spawnEnemyForWave();
          this.waveToSpawn -= 1;
          this.spawnCooldown = Math.max(0.45, (1.28 - p.wave * 0.06) * diff.spawnMult);
        }
      } else if (this.enemies.length === 0) {
        this.wavePending = true;
        this.waveIntermission = 2.4;
        this.showWaveBanner('WAVE CLEARED', 'SHIELDS RECHARGING');
      }

      // Enemy AI & Fixed Drone Flight Controller
      for (const e of this.enemies) {
        const dx = p.pos.x - e.group.position.x;
        const dz = p.pos.z - e.group.position.z;
        const horizDist = Math.hypot(dx, dz);
        const steer = this._steerEnemy(e, dt, this._steerVec || (this._steerVec = new THREE.Vector3()));
        const fromX = e.group.position.x, fromZ = e.group.position.z;

        if (e.type === 'drone') {
          // Spinning rotors
          for (let i = 0; i < e.rotors.length; i++) {
            const blade = e.rotors[i].userData.blade;
            if (blade) blade.rotation.y += dt * (i % 2 === 0 ? 34 : -34);
          }
          const pace = e.speed * e.ai.pace;
          const floor = this.mapSpatialIndex ? this.mapSpatialIndex.getFloorY(e.group.position.x, e.group.position.z, e.group.position.y + 0.5, 40) : 0;
          const lowest = (floor === null ? e.ai.goal.y : floor) + 2.2;
          const targetY = Math.max(lowest, e.ai.goal.y) + Math.sin(this.animTime * 1.6 + e.phase) * 0.7;
          e.vel.x = THREE.MathUtils.lerp(e.vel.x, steer.x * pace, Math.min(1, dt * 2.6));
          e.vel.z = THREE.MathUtils.lerp(e.vel.z, steer.z * pace, Math.min(1, dt * 2.6));
          e.vel.y = THREE.MathUtils.lerp(e.vel.y, Math.max(-5, Math.min(5, (targetY - e.group.position.y) * 1.8)), Math.min(1, dt * 3.2));

          e.group.position.addScaledVector(e.vel, dt);
          this.resolveHorizontalColliders(e.group.position, e.radius, e.group.position.y - 0.8);

          // Align forward vector smoothly with velocity (slerp) and bank into turns
          const speedHoriz = Math.hypot(e.vel.x, e.vel.z);
          if (speedHoriz > 0.3) {
            const desiredHeading = Math.atan2(e.vel.x, e.vel.z);
            let deltaAngle = desiredHeading - e.heading;
            while (deltaAngle > Math.PI) deltaAngle -= Math.PI * 2;
            while (deltaAngle < -Math.PI) deltaAngle += Math.PI * 2;
            e.heading = desiredHeading;
            const bank = Math.max(-0.36, Math.min(0.36, -deltaAngle * 2.4));

            this._tmpQuat.setFromEuler(new THREE.Euler(0.12, desiredHeading, bank, 'YXZ'));
            e.group.quaternion.slerp(this._tmpQuat, Math.min(1, dt * 6.0));
          }
        } else {
          // Spider: smoothed run towards its current goal
          const prevX = e.group.position.x;
          const prevZ = e.group.position.z;
          const pace = e.speed * e.ai.pace;
          e.vel.x = THREE.MathUtils.lerp(e.vel.x, steer.x * pace, Math.min(1, dt * 5));
          e.vel.z = THREE.MathUtils.lerp(e.vel.z, steer.z * pace, Math.min(1, dt * 5));
          e.group.position.x += e.vel.x * dt;
          e.group.position.z += e.vel.z * dt;
          this.resolveHorizontalColliders(e.group.position, e.radius, e.group.position.y);
          const enemyFloorY = this.getFloorHeightAt(e.group.position.x, e.group.position.z, e.group.position.y, e.group.position.y);
          if (enemyFloorY > -500 && (!this.mapSpatialIndex || enemyFloorY >= this.voidKillY)) {
            e.group.position.y = enemyFloorY;
          } else if (this.arenaSpawnPoints && this.arenaSpawnPoints.length > 0 && e.group.position.y < this.voidKillY) {
            const sp = this.arenaSpawnPoints[Math.floor(Math.random() * this.arenaSpawnPoints.length)];
            e.group.position.set(sp.x, sp.y, sp.z);
          } else {
            // Keep ground enemies from stepping off ledges into the void
            e.group.position.x = prevX;
            e.group.position.z = prevZ;
          }

          const movedX = e.group.position.x - prevX;
          const movedZ = e.group.position.z - prevZ;
          const actualSpeed = Math.hypot(movedX, movedZ) / Math.max(0.001, dt);

          // Face movement direction when running/repositioning, smoothly turn to face player when planted
          const playerHeading = Math.atan2(dx, dz);
          let targetHeading = playerHeading;
          if (actualSpeed > 0.6) targetHeading = Math.atan2(movedX, movedZ); // the turret keeps tracking the player
          let hDelta = targetHeading - e.heading;
          while (hDelta > Math.PI) hDelta -= Math.PI * 2;
          while (hDelta < -Math.PI) hDelta += Math.PI * 2;
          e.heading += hDelta * Math.min(1, dt * 7.5);
          e.group.rotation.set(0, e.heading, 0);

          // Advance walk cycle proportional to actual ground speed
          const targetAmp = Math.min(1, actualSpeed / Math.max(1.5, e.speed * 0.65));
          e.walkAmp = THREE.MathUtils.lerp(e.walkAmp, targetAmp, Math.min(1, dt * 10));
          e.walkPhase += actualSpeed * 2.6 * dt;

          // Spider Walker: 6-leg alternating tripod gait + independent dorsal turret tracking
          if (e.spiderLegs.length > 0) {
            for (let i = 0; i < e.spiderLegs.length; i++) {
              const tripodPhase = e.walkPhase + (i % 2 === 0 ? 0 : Math.PI) + Math.floor(i / 2) * 0.55;
              const lift = Math.max(0, Math.sin(tripodPhase)) * 0.24 * e.walkAmp;
              const sweep = Math.cos(tripodPhase) * 0.26 * e.walkAmp;
              const side = i % 2 === 0 ? -1 : 1;
              e.spiderLegs[i].rotation.y = sweep * side;
              e.spiderLegs[i].rotation.z = lift * side;
            }
            if (e.visualRoot) {
              e.visualRoot.position.y = Math.abs(Math.sin(e.walkPhase)) * 0.06 * e.walkAmp;
            }
            if (e.spiderTurret) {
              let tDelta = playerHeading - e.heading;
              while (tDelta > Math.PI) tDelta -= Math.PI * 2;
              while (tDelta < -Math.PI) tDelta += Math.PI * 2;
              e.spiderTurret.rotation.y = THREE.MathUtils.lerp(e.spiderTurret.rotation.y, tDelta, Math.min(1, dt * 8));
            }
          }
        }

        // Pushing against a wall or a ledge counts as stuck and makes it choose another way
        const wanted = Math.hypot(steer.x, steer.z) * e.speed * e.ai.pace * dt;
        const moved = Math.hypot(e.group.position.x - fromX, e.group.position.z - fromZ);
        if (wanted > 0 && moved < wanted * 0.25) e.ai.stuck += dt;
        else e.ai.stuck = Math.max(0, e.ai.stuck - dt);

        // Weapons fire
        e.fireTimer -= dt;
        if (e.fireTimer <= 0 && horizDist < 62) {
          e.fireTimer = e.fireCd * (0.7 + Math.random() * 0.7);
          this._fireEnemyProjectile(e);
        }
      }

      // Projectiles (with gravity arc for spider walker shots + real wall collision on GLB maps)
      for (let i = this.enemyProjectiles.length - 1; i >= 0; i--) {
        const pr = this.enemyProjectiles[i];
        pr.life -= dt;
        if (pr.gravity) pr.vel.y -= pr.gravity * dt;
        const prevPos = pr.mesh.position.clone();
        const step = pr.vel.clone().multiplyScalar(dt);
        const stepLen = step.length();
        if (this.mapSpatialIndex && stepLen > 0.0001) {
          const invLen = 1.0 / stepLen;
          const wallHit = this.mapSpatialIndex.raycastAll(
            prevPos.x, prevPos.y, prevPos.z,
            step.x * invLen, step.y * invLen, step.z * invLen,
            stepLen + 0.12
          );
          if (wallHit) {
            this.spawnParticles(wallHit.point, 0xff6b35, 3, 4);
            this.worldScene.remove(pr.mesh);
            this.enemyProjectiles.splice(i, 1);
            continue;
          }
        }
        pr.mesh.position.add(step);
        if (pr.gravity) pr.mesh.lookAt(pr.mesh.position.x + pr.vel.x, pr.mesh.position.y + pr.vel.y, pr.mesh.position.z + pr.vel.z);
        if (pr.mesh.position.distanceTo(p.pos) < 0.92) {
          this.damagePlayer(pr.dmg);
          this.worldScene.remove(pr.mesh);
          this.enemyProjectiles.splice(i, 1);
          continue;
        }
        if (pr.life <= 0 || this.pointHitsCollider(pr.mesh.position)) {
          this.worldScene.remove(pr.mesh);
          this.enemyProjectiles.splice(i, 1);
        }
      }

      this._updateFx(dt);

      // Respawning Energy Pads
      for (const pad of this.pickupPads) {
        if (pad.active) {
          pad.mesh.rotation.y += dt * 2.2;
          pad.mesh.position.y = pad.y + 1.05 + Math.sin(this.animTime * 3 + pad.x) * 0.2;
          if (Math.hypot(p.pos.x - pad.x, p.pos.z - pad.z) < 2.2 && Math.abs((p.pos.y - PLAYER_HEIGHT) - pad.y) < 2.2) {
            pad.active = false; pad.timer = 14; pad.mesh.visible = false;
            this.applyPickup(pad.kind);
          }
        } else {
          pad.timer -= dt;
          if (pad.timer <= 0) { pad.active = true; pad.mesh.visible = true; }
        }
      }

      // Weapon pickup stations (animate & check proximity for EQUIP prompt)
      let closestWp = null;
      let closestDist = 3.8;
      for (const wp of this.weaponPickups) {
        wp.mesh.rotation.y += dt * 1.4;
        wp.mesh.position.y = wp.y + 1.05 + Math.sin(this.animTime * 2.4 + wp.x) * 0.14;
        if (wp.weaponIdx === p.weaponIdx) continue;
        const dHoriz = Math.hypot(p.pos.x - wp.x, p.pos.z - wp.z);
        const dVert = Math.abs((p.pos.y - PLAYER_HEIGHT) - wp.y);
        if (dHoriz < closestDist && dVert < 2.4) {
          closestDist = dHoriz;
          closestWp = wp;
        }
      }
      this.nearbyWeaponPickup = closestWp;

      // Dropped pickups
      for (let i = this.dropPickups.length - 1; i >= 0; i--) {
        const pk = this.dropPickups[i]; pk.life -= dt; pk.mesh.rotation.y += dt * 2.6;
        if (pk.mesh.position.distanceTo(p.pos) < 2.2) {
          this.applyPickup(pk.kind);
          this.worldScene.remove(pk.mesh); disposeObject3D(pk.mesh);
          this.dropPickups.splice(i, 1); continue;
        }
        if (pk.life <= 0) {
          this.worldScene.remove(pk.mesh); disposeObject3D(pk.mesh);
          this.dropPickups.splice(i, 1);
        }
      }

      this.updateEnemyHudBars();
      // Shots, hits and reloads refresh the HUD at once; 10 times a second covers the rest
      this._hudAccum = (this._hudAccum || 0) + dt;
      if (this._hudAccum >= 0.1) { this._hudAccum = 0; this.updateHUD(); }
    }

    // Give an enemy somewhere new to go: any direction around the player, any distance, any pace.
    _pickEnemyGoal(e) {
      const a = e.ai, pos = e.group.position, p = this.player.pos;
      const drone = e.type === 'drone';
      const near = drone ? 6 : 5, far = drone ? 30 : 26;
      const bearing = Math.atan2(pos.x - p.x, pos.z - p.z);
      a.timer = 1.6 + Math.random() * 3.6;
      a.pace = 0.65 + Math.random() * 0.8;
      a.weave = Math.random() * 0.9;
      a.weaveRate = 0.8 + Math.random() * 2.4;
      a.hold = Math.random() < (drone ? 0.15 : 0.22) ? 0.3 + Math.random() * 0.9 : 0;
      a.stuck = 0;
      for (let i = 0; i < 8; i++) {
        let gx, gz;
        if (Math.random() < 0.3 || i > 5) { // wander from where it stands, also the way out of dead ends
          const t = Math.random() * 6.283, r = 5 + Math.random() * 10;
          gx = pos.x + Math.sin(t) * r; gz = pos.z + Math.cos(t) * r;
        } else { // move around the player, usually to another side
          const t = bearing + (Math.random() - 0.5) * 3.6, r = near + Math.random() * (far - near);
          gx = p.x + Math.sin(t) * r; gz = p.z + Math.cos(t) * r;
        }
        let gy = pos.y;
        if (this.mapSpatialIndex) {
          const floor = this.mapSpatialIndex.getFloorY(gx, gz, Math.max(pos.y, p.y) + 2, 30);
          if (floor === null || floor < this.voidKillY) continue;
          gy = floor;
          const dx = gx - pos.x, dz = gz - pos.z, d = Math.hypot(dx, dz) || 1;
          // The first few metres must be free of walls
          if (this.mapSpatialIndex.raycastWalls(pos.x, pos.y + (drone ? 0 : 1), pos.z, dx / d, dz / d, Math.min(d, 5)) < 5 && i < 7) continue;
        }
        if (drone) {
          const roof = this.mapSpatialIndex && this.mapSpatialIndex.raycastAll(gx, gy + 0.5, gz, 0, 1, 0, 10);
          const room = roof ? roof.distance - 1.2 : 9;
          if (room < 2.4) continue;
          gy += Math.min(room, 2.6 + Math.random() * 5.5);
        }
        a.goal.set(gx, gy, gz);
        return;
      }
      a.goal.copy(pos);
    }

    // Shared steering: returns the wanted horizontal direction in out, or zero while holding
    _steerEnemy(e, dt, out) {
      const a = e.ai, pos = e.group.position;
      a.timer -= dt;
      const gx = a.goal.x - pos.x, gz = a.goal.z - pos.z;
      const dist = Math.hypot(gx, gz);
      if (a.timer <= 0 || dist < 1.3 || a.stuck > 0.45) {
        this._pickEnemyGoal(e);
        return out.set(0, 0, 0);
      }
      if (a.hold > 0) { a.hold -= dt; return out.set(0, 0, 0); }
      const s = Math.sin(this.animTime * a.weaveRate + e.phase) * a.weave; // curved, uneven path
      return out.set(gx / dist - (gz / dist) * s, 0, gz / dist + (gx / dist) * s).normalize();
    }

    // Comet-shaped bolt pointing along +Z: white-hot centre fading to a soft coloured edge, one draw call
    _createEnemyBolt(type) {
      if (!this._boltParts) {
        const profile = [[0, -1.15], [0.03, -0.75], [0.07, -0.35], [0.12, -0.05], [0.14, 0.08], [0.115, 0.17], [0.06, 0.225], [0, 0.24]]
          .map(([x, y]) => new THREE.Vector2(x, y));
        const geo = new THREE.LatheGeometry(profile, 10);
        geo.rotateX(Math.PI / 2);
        const mat = (hex) => new THREE.ShaderMaterial({
          uniforms: { c: { value: new THREE.Color(hex) } },
          vertexShader: `varying vec3 vN; varying vec3 vV; varying float vT;
            void main() {
              vec4 p = modelViewMatrix * vec4(position, 1.0);
              vN = normalMatrix * normal; vV = -p.xyz; vT = smoothstep(-1.15, 0.0, position.z);
              gl_Position = projectionMatrix * p;
            }`,
          fragmentShader: `uniform vec3 c; varying vec3 vN; varying vec3 vV; varying float vT;
            void main() {
              float f = abs(dot(normalize(vN), normalize(vV)));
              gl_FragColor = vec4(mix(c, vec3(1.0), smoothstep(0.62, 0.95, f) * vT), pow(f, 1.4) * (0.15 + 0.85 * vT));
            }`,
          transparent: true, depthWrite: false
        });
        this._boltParts = { geo, drone: mat(0xff2020), spider: mat(0x5cf01a) };
      }
      const bolt = new THREE.Mesh(this._boltParts.geo, this._boltParts[type]);
      if (type === 'spider') bolt.scale.set(1.7, 1.7, 0.95);
      return bolt;
    }

    _fireEnemyProjectile(e) {
      const start = e.group.position.clone();
      start.y += e.type === 'drone' ? 0 : 1.4;
      const aim = this.player.pos.clone();
      aim.y -= 0.22;
      const toPlayer = new THREE.Vector3().subVectors(aim, start);
      const distToPlayer = toPlayer.length();
      if (this.mapSpatialIndex && distToPlayer > 0.5) {
        const losDir = toPlayer.clone().divideScalar(distToPlayer);
        const blocked = this.mapSpatialIndex.raycastAll(start.x, start.y, start.z, losDir.x, losDir.y, losDir.z, distToPlayer - 0.5);
        if (blocked) return; // Don't shoot through walls when line-of-sight is blocked
      }
      const sDir = toPlayer.normalize();
      if (e.type === 'spider') sDir.y += 0.16; // gentle arc
      sDir.x += (Math.random() - 0.5) * 0.05;
      sDir.z += (Math.random() - 0.5) * 0.05;
      sDir.normalize();

      const pMesh = this._createEnemyBolt(e.type);
      pMesh.position.copy(start);
      pMesh.lookAt(start.x + sDir.x, start.y + sDir.y, start.z + sDir.z);
      this.worldScene.add(pMesh);
      this.enemyProjectiles.push({
        mesh: pMesh,
        vel: sDir.multiplyScalar(e.shotSpeed),
        dmg: e.shotDmg,
        life: 4.2,
        gravity: e.type === 'spider' ? 7.5 : 0
      });
      this.audio.playEnemyShot();
    }

    animate(now) {
      if (this.disposed) return;
      this.rafId = requestAnimationFrame((t) => this.animate(t));
      const dt = Math.min(0.05, (now - this.prevTime) / 1000);
      this.prevTime = now;
      const workStart = this.showFps ? performance.now() : 0;

      this.updateAmbient(dt);
      if (this.mode === 'playing') {
        try {
          this.updatePlaying(dt);
        } catch (err) {
          if (!this._lastPlayErrLogged) {
            this._lastPlayErrLogged = true;
            console.error('[FPS updatePlaying error]', err);
            this.showKillBanner(`ERR: ${err?.message || err}`);
          }
        }
      } else if (this.mode === 'start') {
        const a = this.animTime * 0.12;
        this.worldCamera.position.set(Math.sin(a) * 44, 13.5, Math.cos(a) * 44);
        this.worldCamera.lookAt(0, 3.0, -8);
      }

      // Keep sun shadow frustum centered on player (texel-snapped in X, Y, Z) for crisp shadows on multi-level decks
      if (this.sunLight && this._sunOffset && this.renderer.shadowMap.enabled && this.renderer.shadowMap.needsUpdate) {
        const fx = this.player ? this.player.pos.x : 0;
        const fy = this.player ? this.player.pos.y : 0;
        const fz = this.player ? this.player.pos.z : 0;
        // Snap in the sun's own space, one shadow texel at a time, so edges don't shimmer
        const rot = new THREE.Matrix4().lookAt(this._sunOffset, new THREE.Vector3(), this._upAxis);
        const texel = 112 / 2048;
        const p = new THREE.Vector3(fx, fy, fz).applyMatrix4(rot.clone().invert());
        p.x = Math.round(p.x / texel) * texel;
        p.y = Math.round(p.y / texel) * texel;
        p.applyMatrix4(rot);
        this.sunLight.target.position.copy(p);
        this.sunLight.position.copy(p).add(this._sunOffset);
        this.sunLight.target.updateMatrixWorld();
      }

      // Dual-pass render: world first, then depth clear + weapon viewmodel
      this.renderer.info.reset();
      if (this.showFps) this._gpuTimer(true);
      this.renderer.clear();
      this.renderer.render(this.worldScene, this.worldCamera);
      if (this.mode === 'playing' || this.mode === 'paused') {
        this.renderer.clearDepth();
        this.renderer.render(this.weaponScene, this.weaponCamera);
      }
      if (this.showFps) this._gpuTimer(false);
      this.updateFpsCounter(now, this.showFps ? performance.now() - workStart : 0);
      this.updateAutoResolution(now);
    }

    boot() {
      const urlParams = new URLSearchParams(window.location.search);
      const qpMap = urlParams.get('map');
      const qpMode = urlParams.get('mode');
      const qpDiff = urlParams.get('diff');
      const qpAutoStart = urlParams.get('autostart') === '1';
      const qpLanRoom = (urlParams.get('lanRoom') || '').trim().toUpperCase();
      const qpLanMode = urlParams.get('lanMode') === 'coop' ? 'coop' : 'pvp';
      const qpName = (urlParams.get('name') || '').trim();
      const qpSpawnIdx = Number(urlParams.get('spawnIdx') || 0);
      const qpIsHost = urlParams.get('isHost') === '1';

      if (['meadow', 'guardian', 'guardian_full', 'guardian_h3', 'haven', 'arena', 'blockout'].includes(qpMap)) this.currentMap = qpMap;
      const qpLighting = (urlParams.get('lighting') || '').trim();
      if (qpLighting === 'classic' || qpLighting === 'guardian_h3') {
        this.lightingPreset = window.GuardianLighting ? window.GuardianLighting.savePreset(qpLighting) : qpLighting;
      }
      if (qpMode === 'survival' || qpMode === 'timed') this.gameMode = qpMode;
      if (qpDiff === 'easy' || qpDiff === 'normal' || qpDiff === 'hard') this.difficulty = qpDiff;
      if (qpLanRoom) {
        this.playMode = qpLanMode;
        this.lan.autoJoin = {
          code: qpLanRoom,
          mode: qpLanMode,
          isHost: qpIsHost,
          name: qpName,
          spawnIdx: Number.isFinite(qpSpawnIdx) ? qpSpawnIdx : 0
        };
      }

      document.documentElement.style.setProperty('--ch-color', this.chColor);
      if (this.highScoreLine) this.highScoreLine.textContent = `BEST: ${this.bestScore.toLocaleString()}`;

      this.buildWeaponModels();
      this.buildMap(this.currentMap);
      this.mapBtns.forEach((b) => b.classList.toggle('active', b.dataset.map === this.currentMap));
      this.bindEvents();
      this.initHudEditor();
      this.applyHudLayout();
      const assetsReady = this.preloadAllAssets();
      this.initLanClient();

      if (qpLanRoom) {
        this.overlayStart?.classList.add('hidden');
      } else if (qpAutoStart) {
        this.overlayStart?.classList.add('hidden');
        assetsReady.then(() => {
          if (!this.disposed && this.mode === 'start') {
            this.startGame();
          }
        });
      }
      this.rafId = requestAnimationFrame((t) => this.animate(t));
    }

    dispose() {
      if (this.disposed) return;
      this.disposed = true;
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      if (this.hintFadeTimer) {
        clearTimeout(this.hintFadeTimer);
        this.hintFadeTimer = null;
      }
      if (this.lan.listTimer) {
        clearInterval(this.lan.listTimer);
        this.lan.listTimer = null;
      }
      if (this.lan.ws) {
        try { this.lan.ws.close(); } catch (_) {}
        this.lan.ws = null;
      }
      this.clearRemotePlayers();
      this.audio.stopVehicleEngine();
      // Remove all registered event listeners
      for (const l of this.listeners) {
        l.target.removeEventListener(l.type, l.fn, l.opts);
      }
      this.listeners = [];

      if (document.pointerLockElement === this.canvas && document.exitPointerLock) {
        try { document.exitPointerLock(); } catch (_) {}
      }

      this.clearEntities();
      this.clearMap();
      if (this.enemyHudLayer) this.enemyHudLayer.innerHTML = '';

      disposeObject3D(this.worldScene);
      disposeObject3D(this.weaponScene);
      this.localTextures.forEach((tex) => tex.dispose());
      this.localTextures.clear();
      if (this._envRT) { this._envRT.dispose(); this._envRT = null; }
      if (this._weaponEnvRT) { this._weaponEnvRT.dispose(); this._weaponEnvRT = null; }
      this.texCache.clear();
      this.modelCache.clear();
      this.renderer.dispose();
    }
  }

  window.AegisCustomMaps = {
    register(list) {
      CUSTOM_MAP_REGISTRY.clear();
      for (const m of (Array.isArray(list) ? list : [])) {
        if (m && m.id && m.glbUrl) {
          CUSTOM_MAP_REGISTRY.set(m.id, {
            id: m.id,
            name: m.name || 'خريطة مخصصة',
            glbUrl: m.glbUrl,
            thumb: m.thumb || '/img/fps-map-blockout.webp?v=2',
            maxDim: Number(m.maxDim) || 180,
            desc: m.desc || 'خريطة GLB مستوردة مع تصادم تلقائي.'
          });
        }
      }
      if (window.FpsMiniGame) {
        window.FpsMiniGame.mapBtns = Array.from(document.querySelectorAll('.map-btn'));
      }
    },
    captureThumbnail(arrayBuffer) {
      return new Promise((resolve) => {
        try {
          if (typeof THREE === 'undefined' || typeof THREE.GLTFLoader !== 'function') { resolve(null); return; }
          const loader = new THREE.GLTFLoader();
          loader.parse(arrayBuffer, '', (gltf) => {
            try {
              const root = gltf.scene;
              const box = new THREE.Box3().setFromObject(root);
              const size = new THREE.Vector3();
              const center = new THREE.Vector3();
              box.getSize(size);
              box.getCenter(center);
              const maxD = Math.max(size.x, size.y, size.z, 1);
              const sScale = 40 / maxD;
              root.scale.setScalar(sScale);
              root.position.set(-center.x * sScale, -box.min.y * sScale, -center.z * sScale);
              const w = 360, h = 210;
              const r = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha: false });
              r.setSize(w, h);
              r.setClearColor(0x0f172a, 1);
              const s = new THREE.Scene();
              s.add(new THREE.AmbientLight(0xffffff, 0.95));
              const dir = new THREE.DirectionalLight(0xfff1d6, 0.9);
              dir.position.set(35, 55, 30);
              s.add(dir);
              s.add(root);
              const cam = new THREE.PerspectiveCamera(44, w / h, 0.5, 400);
              cam.position.set(34, 24, 38);
              cam.lookAt(0, (size.y * sScale) * 0.28, 0);
              r.render(s, cam);
              const url = r.domElement.toDataURL('image/jpeg', 0.82);
              r.dispose();
              resolve(url);
            } catch (_) { resolve(null); }
          }, () => resolve(null));
        } catch (_) { resolve(null); }
      });
    }
  };

  try {
    window.FpsMiniGame = new SciFiFpsController();
  } catch (err) {
    console.error('FpsMiniGame init failed:', err);
    const el = document.getElementById('asset-status');
    if (el) {
      el.textContent = `⚠ Init error: ${err?.message || err}`;
      el.style.color = '#ff6b81';
    }
  }
})();
