const http = require('node:http');
const { readFileSync } = require('node:fs');
const { networkInterfaces } = require('node:os');
const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const { join } = require('node:path');

const port = Number(process.env.PORT || 3000);
const online = process.env.PUBLIC_MODE === '1';
const teacherPassword = process.env.TEACHER_PASSWORD;
const passwordDigest = password => createHash('sha256').update(password).digest();
if (online && (!teacherPassword || teacherPassword.length < 16)) {
    throw new Error('PUBLIC_MODE requires TEACHER_PASSWORD with at least 16 characters.');
}
const teacherDigest = online ? passwordDigest(teacherPassword) : null;
const html = readFileSync(join(__dirname, 'pediatric_nursing_triage_game.html'));
const script = readFileSync(join(__dirname, 'game.js'));
const addresses = [...new Set(Object.values(networkInterfaces()).flat()
    .filter(address => address.family === 'IPv4' && !address.internal)
    .map(address => address.address))];
const token = (bytes = 24) => randomBytes(bytes).toString('hex');
const rooms = new Map();

function fail(status, message) {
    throw Object.assign(new Error(message), { status });
}

async function readBody(request) {
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
        size += chunk.length;
        if (size > 2048) fail(413, 'ข้อมูลยาวเกินกำหนด');
        chunks.push(chunk);
    }
    try {
        const body = JSON.parse(Buffer.concat(chunks).toString());
        if (body && typeof body === 'object' && !Array.isArray(body)) return body;
    } catch {}
    fail(400, 'ข้อมูลไม่ถูกต้อง');
}

function playerText(value, max) {
    const cleaned = typeof value === 'string' ? value.trim().replace(/\s+/gu, ' ').normalize() : '';
    if (!cleaned || cleaned.length > max) fail(400, 'กรุณากรอกข้อความตามความยาวที่กำหนด');
    return cleaned;
}

function state(room, host, player) {
    const view = { phase: room.phase, scene: room.scene, remainingMs: Math.max(0, room.deadline - Date.now()) };
    if (host) {
        const players = [...room.players.values()];
        view.students = players.map(({ name, choice }) => ({ name, choice }));
        view.reflections = players.filter(player => player.reflection).map(player => ({ text: player.reflection }));
    }
    if (player) view.player = player;
    return view;
}

function openRoom() {
    const code = token(12);
    const room = {
        hostKey: token(), players: new Map(),
        phase: 'lobby', scene: 0, deadline: 0, lastHostSeen: Date.now()
    };
    rooms.set(code, room);
    return { code, hostKey: room.hostKey, online, addresses: online ? [] : addresses, state: state(room, true) };
}

function changeRoom(room, action) {
    if (action === 'start' && room.phase === 'lobby') {
        room.phase = 'scenes';
        room.scene = 1;
    } else if (action === 'next' && room.phase === 'scenes' && room.scene < 4) {
        room.scene++;
    } else if (action === 'previous' && room.phase === 'scenes' && room.scene > 1) {
        room.scene--;
    } else if (action === 'next' && room.phase === 'scenes' && room.scene === 4) {
        room.phase = 'voting';
        room.deadline = Date.now() + 60_000;
    } else if (action === 'reflection' && room.phase === 'voting' && Date.now() >= room.deadline) {
        room.phase = 'reflection';
    } else {
        fail(409, 'ยังทำรายการนี้ไม่ได้ในช่วงปัจจุบัน');
    }
}

async function api(request, url) {
    if (request.method === 'POST') {
        // Restrict browser writes to requests originating on the same server.
        const origin = request.headers.origin;
        if (origin && new URL(origin).host !== request.headers.host) fail(403, 'คำขอไม่ได้มาจากหน้าเกม');
    }
    if (url.pathname === '/api/rooms' && request.method === 'POST') {
        if (online) {
            const { password } = await readBody(request);
            if (typeof password !== 'string' || !timingSafeEqual(passwordDigest(password), teacherDigest)) {
                fail(401, 'กรุณากรอกรหัสสำหรับอาจารย์ให้ถูกต้อง');
            }
        } else if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress)) {
            fail(403, 'กรุณาเปิดหน้าจออาจารย์จากเครื่องที่รันเกมผ่าน localhost');
        }
        return openRoom();
    }

    const match = /^\/api\/rooms\/([a-f0-9]{24})(?:\/(join|host|vote|reflection|close))?$/.exec(url.pathname);
    if (!match) fail(404, 'ไม่พบหน้านี้');

    const [, code, action] = match;
    // Read before obtaining the room so a concurrent close invalidates any pending write.
    const body = request.method === 'POST' ? await readBody(request) : {};
    const room = rooms.get(code);
    if (!room) fail(410, 'ห้องนี้ปิดแล้ว กรุณาสแกน QR Code ของรอบใหม่');
    const key = request.headers.authorization?.replace(/^Bearer /, '');
    const host = key === room.hostKey;
    if (host) room.lastHostSeen = Date.now();
    const player = room.players.get(key);

    if (request.method === 'GET' && !action) return state(room, host, player);
    if (request.method !== 'POST' || !action) fail(405, 'คำขอนี้ใช้ไม่ได้');

    if (action === 'host' || action === 'close') {
        if (!(host || (action === 'close' && body.key === room.hostKey))) fail(403, 'เฉพาะอาจารย์');
        if (action === 'close') {
            rooms.delete(code);
            return {};
        }
        changeRoom(room, body.action);
        return state(room, true);
    }

    if (action === 'join') {
        if (room.phase !== 'lobby') fail(409, 'เกมเริ่มแล้ว กรุณารอรอบถัดไป');
        if (room.players.size >= 300) fail(409, 'ห้องนี้เต็มแล้ว');
        if (typeof body.key !== 'string' || !/^[a-f0-9]{48}$/.test(body.key)) fail(400, 'กรุณาเปิดลิงก์เกมใหม่');
        if (!room.players.has(body.key)) {
            room.players.set(body.key, { name: playerText(body.name, 15), choice: null, reflection: null });
        }
        return state(room, false, room.players.get(body.key));
    }

    if (!player) fail(403, 'กรุณาเข้าร่วมจาก QR Code ก่อนส่งคำตอบ');
    if (action === 'vote') {
        if (room.phase !== 'voting' || Date.now() >= room.deadline) fail(409, 'หมดเวลาโหวตแล้ว');
        if (!['A', 'B', 'C'].includes(body.choice)) fail(400, 'กรุณาเลือก A, B หรือ C');
        if (player.choice && player.choice !== body.choice) fail(409, 'คุณส่งคำตอบแล้ว');
        player.choice = body.choice;
    } else if (action === 'reflection') {
        if (room.phase !== 'reflection') fail(409, 'อาจารย์ยังไม่เปิดรับ Reflection');
        if (!player.reflection) player.reflection = playerText(body.text, 120);
    }
    return state(room, false, player);
}

setInterval(() => {
    for (const [code, room] of rooms) {
        if (Date.now() - room.lastHostSeen >= 180_000) rooms.delete(code);
    }
}, 15_000).unref();

http.createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    try {
        const url = new URL(request.url, 'http://localhost');
        if (request.method === 'GET' && ['/', '/pediatric_nursing_triage_game.html', '/game.js'].includes(url.pathname)) {
            const isScript = url.pathname === '/game.js';
            response.writeHead(200, { 'Content-Type': isScript ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8' });
            response.end(isScript ? script : html);
            return;
        }
        const result = await api(request, url);
        response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify(result));
    } catch (error) {
        if (!error.status) console.error(error);
        response.writeHead(error.status || 500, { 'Content-Type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ error: error.status ? error.message : 'เกิดข้อผิดพลาดที่เครื่องอาจารย์' }));
    }
}).listen(port, '0.0.0.0', () => {
    console.log(`Teacher: http://localhost:${port}`);
    addresses.forEach(address => console.log(`LAN: http://${address}:${port}`));
});


