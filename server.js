'use strict';

const http = require('http');
const dgram = require('dgram');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { URL } = require('url');

const { WSServer } = require('./lib/wsServer');
const { FpsLanManager } = require('./lib/fpsLanManager');
const { generateQRSVG } = require('./lib/qr');

const PORT = Number(process.env.PORT) || 3005;
const HOST = process.env.HOST || '0.0.0.0';
const DISCOVERY_PORT = 3006;
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.webp': 'image/webp',
  '.glb': 'model/gltf-binary'
};

function getLanIPs() {
  const interfaces = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        ips.push({ iface: name, address: iface.address });
      }
    }
  }
  ips.sort((a, b) => {
    const score = (ip) => {
      if (ip.startsWith('192.168.')) return 0;
      if (ip.startsWith('10.')) return 1;
      if (ip.startsWith('172.')) return 2;
      return 3;
    };
    return score(a.address) - score(b.address);
  });
  return ips;
}

function createServer(port = PORT, host = HOST) {
  const fpsLan = new FpsLanManager();
  const reloadClients = new Set();
  const remotePeers = new Map(); // "ip:port" -> { rooms, updatedAt }
  let reloadTimer = null;

  function getRemoteRooms() {
    const now = Date.now();
    const out = [];
    for (const [key, peer] of remotePeers.entries()) {
      if (now - peer.updatedAt > 6500) {
        remotePeers.delete(key);
        continue;
      }
      for (const r of peer.rooms) out.push(r);
    }
    return out;
  }

  function getAllVisibleRooms() {
    const own = fpsLan.getPublicRooms();
    const remote = getRemoteRooms();
    const seen = new Set(own.map((r) => r.code));
    const merged = [...own];
    for (const r of remote) {
      if (r && r.code && !seen.has(r.code)) {
        seen.add(r.code);
        merged.push(r);
      }
    }
    return merged;
  }

  // Live reload watcher for instant push to connected phones/browsers during dev
  try {
    fs.watch(PUBLIC_DIR, { recursive: true }, (_event, filename) => {
      if (!filename || !/\.(html|css|js|json|webmanifest)$/i.test(filename)) return;
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => {
        for (const client of reloadClients) {
          try { client.write(`event: reload\ndata: ${Date.now()}\n\n`); } catch (_) { reloadClients.delete(client); }
        }
      }, 160);
    });
  } catch (_) {}

  function buildInfoPayload(actualPort) {
    const ips = getLanIPs();
    const primaryIp = ips[0]?.address || 'localhost';
    const lanUrls = ips.map((item) => `http://${item.address}:${actualPort}`);
    return {
      app: 'aegis-fps',
      port: actualPort,
      primaryUrl: `http://${primaryIp}:${actualPort}`,
      lanUrls,
      fpsRooms: getAllVisibleRooms(),
      remoteRooms: getRemoteRooms()
    };
  }

  const httpServer = http.createServer((req, res) => {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;

    if (pathname === '/api/live-reload') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-store',
        'Connection': 'keep-alive',
        'Access-Control-Allow-Origin': '*'
      });
      res.write(': connected\n\n');
      reloadClients.add(res);
      req.on('close', () => reloadClients.delete(res));
      return;
    }

    if (pathname === '/api/info') {
      const actualPort = httpServer.address()?.port || port;
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store'
      });
      res.end(JSON.stringify(buildInfoPayload(actualPort)));
      return;
    }

    // API: Custom imported GLB maps (list / save / delete)
    const CUSTOM_MAPS_DIR = path.join(PUBLIC_DIR, 'assets', 'maps', 'custom');
    const CUSTOM_MAPS_REGISTRY = path.join(CUSTOM_MAPS_DIR, 'maps.json');
    const corsJsonHeaders = {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Cache-Control': 'no-store'
    };
    const readCustomMaps = () => {
      try {
        if (!fs.existsSync(CUSTOM_MAPS_REGISTRY)) return [];
        const parsed = JSON.parse(fs.readFileSync(CUSTOM_MAPS_REGISTRY, 'utf8'));
        return Array.isArray(parsed) ? parsed : [];
      } catch (_) {
        return [];
      }
    };
    const writeCustomMaps = (list) => {
      fs.mkdirSync(CUSTOM_MAPS_DIR, { recursive: true });
      fs.writeFileSync(CUSTOM_MAPS_REGISTRY, JSON.stringify(list, null, 2), 'utf8');
    };

    if (pathname.startsWith('/api/custom-maps') && req.method === 'OPTIONS') {
      res.writeHead(204, corsJsonHeaders);
      res.end();
      return;
    }

    if (pathname === '/api/custom-maps' && req.method === 'GET') {
      res.writeHead(200, corsJsonHeaders);
      res.end(JSON.stringify({ maps: readCustomMaps() }));
      return;
    }

    if (pathname === '/api/custom-maps' && req.method === 'POST') {
      const MAX_BODY = 90 * 1024 * 1024;
      let total = 0;
      const chunks = [];
      let aborted = false;
      req.on('data', (chunk) => {
        total += chunk.length;
        if (total > MAX_BODY) {
          aborted = true;
          res.writeHead(413, corsJsonHeaders);
          res.end(JSON.stringify({ ok: false, error: 'File too large (max ~65MB GLB).' }));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (aborted) return;
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const name = String(body.name || '').trim().slice(0, 40);
          const glbBase64 = String(body.glbBase64 || '').replace(/^data:[^;]+;base64,/, '');
          if (!name) {
            res.writeHead(400, corsJsonHeaders);
            res.end(JSON.stringify({ ok: false, error: 'Map name is required.' }));
            return;
          }
          if (!glbBase64) {
            res.writeHead(400, corsJsonHeaders);
            res.end(JSON.stringify({ ok: false, error: 'GLB file data is required.' }));
            return;
          }

          fs.mkdirSync(CUSTOM_MAPS_DIR, { recursive: true });
          const id = `custom_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
          const glbFile = `${id}.glb`;
          fs.writeFileSync(path.join(CUSTOM_MAPS_DIR, glbFile), Buffer.from(glbBase64, 'base64'));

          let thumbUrl = '/img/fps-map-blockout.webp?v=2';
          let thumbFile = null;
          if (typeof body.thumbDataUrl === 'string') {
            const m = body.thumbDataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i);
            if (m) {
              const ext = m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
              thumbFile = `${id}.${ext}`;
              fs.writeFileSync(path.join(CUSTOM_MAPS_DIR, thumbFile), Buffer.from(m[2], 'base64'));
              thumbUrl = `/assets/maps/custom/${thumbFile}`;
            }
          }

          const rawMaxDim = Number(body.maxDim);
          const maxDim = Number.isFinite(rawMaxDim) && rawMaxDim >= 40 && rawMaxDim <= 500 ? Math.round(rawMaxDim) : 180;
          const desc = String(body.desc || 'خريطة GLB مستوردة مع تصادم تلقائي.').trim().slice(0, 120);

          const entry = {
            id,
            name,
            desc,
            glbUrl: `/assets/maps/custom/${glbFile}`,
            thumb: thumbUrl,
            glbFile,
            thumbFile,
            maxDim,
            createdAt: Date.now()
          };
          const list = readCustomMaps();
          list.push(entry);
          writeCustomMaps(list);

          res.writeHead(201, corsJsonHeaders);
          res.end(JSON.stringify({ ok: true, map: entry }));
        } catch (err) {
          res.writeHead(400, corsJsonHeaders);
          res.end(JSON.stringify({ ok: false, error: err.message || 'Invalid map payload.' }));
        }
      });
      return;
    }

    if (pathname.startsWith('/api/custom-maps/') && req.method === 'DELETE') {
      const id = decodeURIComponent(pathname.slice('/api/custom-maps/'.length)).replace(/[^a-zA-Z0-9_-]/g, '');
      const list = readCustomMaps();
      const idx = list.findIndex((m) => m && m.id === id);
      if (idx === -1) {
        res.writeHead(404, corsJsonHeaders);
        res.end(JSON.stringify({ ok: false, error: 'Map not found.' }));
        return;
      }
      const [removed] = list.splice(idx, 1);
      writeCustomMaps(list);
      for (const f of [removed.glbFile, removed.thumbFile]) {
        if (f && !f.includes('..') && !f.includes('/') && !f.includes('\\')) {
          try { fs.unlinkSync(path.join(CUSTOM_MAPS_DIR, f)); } catch (_) {}
        }
      }
      res.writeHead(200, corsJsonHeaders);
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (pathname === '/api/qr') {
      const roomCode = (urlObj.searchParams.get('room') || '')
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '')
        .slice(0, 6);
      const ips = getLanIPs();
      const actualPort = httpServer.address()?.port || port;
      const targetHost = ips[0]?.address
        ? `${ips[0].address}:${actualPort}`
        : req.headers.host || `localhost:${actualPort}`;
      const joinUrl = roomCode
        ? `http://${targetHost}/?lanRoom=${roomCode}`
        : `http://${targetHost}/`;
      try {
        const svg = generateQRSVG(joinUrl, 190);
        res.writeHead(200, {
          'Content-Type': 'image/svg+xml; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-store'
        });
        res.end(svg);
      } catch (_) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('QR generation error');
      }
      return;
    }

    let filePath = pathname === '/' ? '/index.html' : pathname;
    const safePath = path.normalize(filePath).replace(/^(\.\.[/\\])+/, '');
    const fullPath = path.join(PUBLIC_DIR, safePath);

    if (!fullPath.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    fs.readFile(fullPath, (err, data) => {
      if (err) {
        if (err.code === 'ENOENT') {
          fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (err2, html) => {
            if (err2) {
              res.writeHead(404);
              res.end('Not found');
              return;
            }
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(html);
          });
          return;
        }
        res.writeHead(500);
        res.end('Internal Server Error');
        return;
      }

      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': ext === '.glb' || ext === '.woff2' || ext === '.mp3' ? 'public, max-age=86400' : 'no-store, must-revalidate'
      });
      res.end(data);
    });
  });

  const wss = new WSServer(httpServer);

  wss.on('connection', (ws) => {
    const sendLanInfo = () => {
      const actualPort = httpServer.address()?.port || port;
      ws.sendJSON({
        type: 'lan_info',
        ...buildInfoPayload(actualPort)
      });
    };

    sendLanInfo();

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch (_) {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;

      if (msg.type === 'list_rooms' || msg.type === 'fps_list') {
        sendLanInfo();
        ws.sendJSON({ type: 'fps_rooms', rooms: getAllVisibleRooms() });
        return;
      }

      if (msg.type === 'get_qr') {
        const roomCode = String(msg.roomCode || '')
          .toUpperCase()
          .replace(/[^A-Z0-9]/g, '')
          .slice(0, 6);
        const ips = getLanIPs();
        const actualPort = httpServer.address()?.port || port;
        const targetHost = ips[0]?.address
          ? `${ips[0].address}:${actualPort}`
          : `localhost:${actualPort}`;
        const joinUrl = roomCode
          ? `http://${targetHost}/?lanRoom=${roomCode}`
          : `http://${targetHost}/`;
        try {
          ws.sendJSON({
            type: 'qr_svg',
            roomCode,
            joinUrl,
            svg: generateQRSVG(joinUrl, 156)
          });
        } catch (_) {}
        return;
      }

      if (msg.type.startsWith('fps_')) {
        fpsLan.handleMessage(ws, msg);
      }
    });

    ws.on('close', () => {
      fpsLan.disconnect(ws);
    });
  });

  // UDP LAN beacon so phones running the standalone APK & PCs discover each other's rooms automatically
  let udpSocket = null;
  let udpTimer = null;
  function startDiscoveryBeacon() {
    try {
      udpSocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      udpSocket.on('error', () => {
        try { udpSocket.close(); } catch (_) {}
        udpSocket = null;
      });
      udpSocket.on('message', (buf, rinfo) => {
        try {
          const data = JSON.parse(buf.toString('utf8'));
          if (!data || data.app !== 'aegis-fps' || !Array.isArray(data.rooms)) return;
          const actualPort = httpServer.address()?.port || port;
          const peerIp = data.ip || rinfo.address;
          const peerPort = Number(data.port) || 3005;
          const ownIps = new Set(getLanIPs().map((x) => x.address));
          if (ownIps.has(peerIp) && peerPort === actualPort) return;
          const key = `${peerIp}:${peerPort}`;
          if (data.rooms.length === 0) {
            remotePeers.delete(key);
            return;
          }
          remotePeers.set(key, {
            updatedAt: Date.now(),
            rooms: data.rooms.map((r) => ({
              ...r,
              hostIp: peerIp,
              hostPort: peerPort,
              wsUrl: `ws://${peerIp}:${peerPort}`
            }))
          });
        } catch (_) {}
      });
      udpSocket.bind(DISCOVERY_PORT, () => {
        try { udpSocket.setBroadcast(true); } catch (_) {}
      });
      udpTimer = setInterval(() => {
        if (!udpSocket) return;
        const rooms = fpsLan.getPublicRooms();
        const ips = getLanIPs();
        if (ips.length === 0) return;
        const actualPort = httpServer.address()?.port || port;
        const payload = Buffer.from(JSON.stringify({
          app: 'aegis-fps',
          ip: ips[0].address,
          port: actualPort,
          rooms
        }));
        const targets = new Set(['255.255.255.255']);
        for (const item of ips) {
          const parts = item.address.split('.');
          if (parts.length === 4) targets.add(`${parts[0]}.${parts[1]}.${parts[2]}.255`);
        }
        for (const t of targets) {
          try { udpSocket.send(payload, 0, payload.length, DISCOVERY_PORT, t); } catch (_) {}
        }
      }, 1500);
      if (udpTimer.unref) udpTimer.unref();
    } catch (_) {}
  }

  httpServer.on('listening', () => {
    startDiscoveryBeacon();
  });
  httpServer.on('close', () => {
    if (udpTimer) { clearInterval(udpTimer); udpTimer = null; }
    if (udpSocket) { try { udpSocket.close(); } catch (_) {} udpSocket = null; }
  });

  return { httpServer, wss, fpsLan };
}

if (require.main === module) {
  const { httpServer } = createServer(PORT, HOST);
  httpServer.listen(PORT, HOST, () => {
    const ips = getLanIPs();
    console.log('\n================================================');
    console.log('  AEGIS // Sector 9 — Independent 3D FPS Server');
    console.log('================================================');
    console.log(`  Local:  http://localhost:${PORT}`);
    if (ips.length > 0) {
      for (const item of ips) {
        console.log(`  LAN:    http://${item.address}:${PORT}  (${item.iface})`);
      }
    } else {
      console.log('  LAN:    (No external IPv4 interface detected)');
    }
    console.log('================================================\n');
  });
}

module.exports = { createServer, getLanIPs };
