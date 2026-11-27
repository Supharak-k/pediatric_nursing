
const $ = id => document.getElementById(id);
const roomFromQr = new URLSearchParams(location.search).get('room');
const teacher = document.body.dataset.role === 'teacher';
const voteButtons = [...document.querySelectorAll('.vote-btn')];
let room = teacher ? null : roomFromQr;
let onlineRoom = false;
let key = null;
let snapshot;
let busy = false;
let deadline = 0;
let viewResults = false;
let lastDashboard = '';
let soundEnabled = true;

async function request(path, body) {
    const headers = {};
    if (key) headers.Authorization = 'Bearer ' + key;
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetch(path, {
        method: body ? 'POST' : 'GET', headers,
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(5000)
    });
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status });
    return data;
}

function roomPath(action = '') {
    return '/api/rooms/' + encodeURIComponent(room) + action;
}

function reportError(error) {
    if (error.status === 410 || error.status === 404) {
        resetView();
        return;
    }
    showToast(error.status ? error.message : 'เชื่อมต่อเครื่องอาจารย์ไม่ได้ กรุณาตรวจสอบเครือข่ายแล้วลองอีกครั้ง', 'error');
}

function resetView() {
    if (!teacher && room) sessionStorage.removeItem('ped-player:' + room);
    room = null;
    key = null;
    snapshot = null;
    $('connection-status').hidden = true;
    if (teacher) {
        resetPresentation();
        lastDashboard = '';
        viewResults = false;
        $('room-badge').classList.add('hidden');
        $('btn-close-session').classList.add('hidden');
        $('custom-modal').classList.add('hidden');
        $('qrcode-container').replaceChildren();
        $('join-link').removeAttribute('href');
        updateTeacherLobbyStudents([]);
        updateTeacherVoteDashboard([]);
        renderWordCloud([]);
        showView('view-landing');
    } else {
        showView('view-closed');
    }
}

async function withAction(button, action) {
    if (busy) return;
    busy = true;
    if (button) button.disabled = true;
    try {
        await action();
    } catch (error) {
        reportError(error);
    } finally {
        busy = false;
        if (button) button.disabled = false;
        tick();
    }
}

async function poll() {
    const activeRoom = room;
    try {
        if (room && !busy) {
            const activeKey = key;
            const revision = actionVersion;
            const data = await request(roomPath());
            if (room === activeRoom && key === activeKey && !busy && revision === actionVersion) applyState(data);
        }
    } catch (error) {
        if (activeRoom === room && (error.status === 410 || error.status === 404)) resetView();
        else if (!busy) $('connection-status').hidden = false;
    } finally {
        setTimeout(poll, 650);
    }
}

function applyState(data) {
    snapshot = data;
    $('connection-status').hidden = true;
    deadline = performance.now() + data.remainingMs;
    if (teacher) {
        const dashboard = JSON.stringify([data.students, data.reflections]);
        if (dashboard !== lastDashboard) {
            updateTeacherLobbyStudents(data.students);
            updateTeacherVoteDashboard(data.students);
            $('pending-votes').textContent = 'ส่งคำตอบแล้ว ' + data.students.filter(student => student.choice).length + ' / ' + data.students.length + ' คน';
            renderWordCloud(data.reflections);
            lastDashboard = dashboard;
        }
        if (data.phase === 'lobby') showView('view-teacher-lobby');
        if (data.phase === 'presentation') showView('view-presentation');
        if (data.phase === 'voting' || viewResults) showView('view-teacher-results');
        if (data.phase === 'reflection' && !viewResults) showView('view-teacher-wordcloud');
        $('btn-goto-reflection').querySelector('span').textContent = data.phase === 'reflection' ? 'กลับหน้า Reflection' : 'เปิด Reflection';
    } else if (!data.player) {
        showView('view-student-join');
        $('btn-submit-join').disabled = data.phase !== 'lobby';
        $('join-status').textContent = data.phase === 'lobby' ? '' : 'เกมเริ่มแล้ว กรุณารอ QR Code ของรอบถัดไป';
    } else {
        $('waiting-student-name').textContent = data.player.name;
        if (data.phase === 'lobby') showView('view-student-waiting');
        if (data.phase === 'presentation') showView('view-student-locked');
        if (data.phase === 'voting') showView('view-student-vote');
        if (data.phase === 'reflection') showView('view-student-reflection');
        $('chosen-letter').textContent = data.player.choice || '';
        $('student-voted-feedback').classList.toggle('hidden', !data.player.choice);
        for (const button of voteButtons) {
            button.classList.toggle('is-selected', button.dataset.choice === data.player.choice);
        }
        $('form-reflection').classList.toggle('hidden', Boolean(data.player.reflection));
        $('reflection-sent-msg').classList.toggle('hidden', !data.player.reflection);
    }
    tick();
}

function tick() {
    if (!snapshot) return;
    const seconds = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
    const voting = snapshot.phase === 'voting' && seconds > 0;
    if (teacher) {
        const minutes = String(Math.floor(seconds / 60)).padStart(2, '0');
        const remainingSeconds = String(seconds % 60).padStart(2, '0');
        $('teacher-timer').textContent = minutes + ':' + remainingSeconds;
        $('btn-start-vote').disabled = busy || snapshot.phase !== 'presentation' || !$('scene-video').ended;
        $('btn-goto-reflection').disabled = busy || voting;
        return;
    }
    $('student-timer').textContent = seconds;
    $('btn-submit-join').disabled = busy || snapshot.phase !== 'lobby';
    $('vote-closed').classList.toggle('hidden', voting || Boolean(snapshot.player?.choice));
    for (const button of voteButtons) button.disabled = busy || !voting || Boolean(snapshot.player?.choice);
}

function renderQr() {
    const address = $('join-network').value;
    const container = $('qrcode-container');
    const link = $('join-link');
    container.replaceChildren();
    link.removeAttribute('href');
    link.textContent = '';
    if (!onlineRoom && !address) {
        container.textContent = 'ไม่พบ IP เครือข่าย กรุณาเชื่อมต่อ Wi-Fi แล้วเปิดเกมใหม่';
        return;
    }
    const url = new URL('/', location.href);
    if (!onlineRoom) url.hostname = address;
    url.searchParams.set('room', room);
    link.href = url.href;
    link.textContent = url.href;
    if (new TextEncoder().encode(url.href).length <= 78) {
        drawRoomQr(container, url.href);
    } else {
        container.textContent = 'ลิงก์ยาวเกินขนาด QR Code กรุณาแชร์ลิงก์ด้านล่าง';
    }
}

let actionVersion = 0;
async function hostAction(action, button) {
    if (!room) return;
    await withAction(button, async () => {
        actionVersion++;
        const data = await request(roomPath('/host'), { action });
        if (action === 'start-vote') resetPresentation();
        applyState(data);
    });
}

function leavePresentationFullscreen() {
    const view = $('view-presentation');
    if (!view) return;
    view.classList.remove('is-viewport');
    if (view.contains(document.fullscreenElement)) {
        document.exitFullscreen().catch(() => {});
    }
}

async function enterPresentationFullscreen() {
    const view = $('view-presentation');
    const video = $('scene-video');
    try {
        if (view.requestFullscreen) {
            await view.requestFullscreen();
            if (video.hidden || video.error) leavePresentationFullscreen();
            return;
        }
    } catch {
        // The viewport layout is available when native fullscreen is denied.
    }
    if (!video.hidden && !video.error) view.classList.add('is-viewport');
}

function playPresentation() {
    const video = $('scene-video');
    video.muted = !soundEnabled;
    video.hidden = false;
    $('presentation-ready').hidden = true;
    showView('view-presentation');
    // Use the Start Game click for both playback with sound and fullscreen.
    video.play().catch(error => {
        if (error.name === 'NotAllowedError' && !video.hidden) {
            showToast('กรุณากดเล่นบนวิดีโอ', 'error');
        }
    });
    enterPresentationFullscreen();
}

function resetPresentation() {
    const video = $('scene-video');
    video.pause();
    if (video.currentTime > 0) video.currentTime = 0;
    video.hidden = true;
    $('presentation-ready').hidden = true;
    leavePresentationFullscreen();
}

function setSoundEnabled(enabled) {
    soundEnabled = enabled;
    $('btn-sound-toggle').setAttribute('aria-pressed', String(enabled));
    $('scene-video').muted = !enabled;
}

async function openTeacherRoom() {
    const field = $('teacher-password-field');
    const input = $('teacher-password');
    let opened;
    try {
        opened = await request('/api/rooms', field.hidden ? {} : { password: input.value });
    } catch (error) {
        if (error.status !== 401 || !field.hidden) throw error;
        field.hidden = false;
        input.required = true;
        input.focus();
        return;
    }
    input.value = '';
    onlineRoom = opened.online;
    room = opened.code;
    key = opened.hostKey;
    $('join-network').replaceChildren(...opened.addresses.map(address => new Option(address, address)));
    $('network-label').hidden = $('join-network').hidden = opened.addresses.length < 2;
    const instructions = $('join-instructions');
    if (instructions) {
        instructions.textContent = onlineRoom
            ? 'นักศึกษาเข้าร่วมผ่าน Wi-Fi หรืออินเทอร์เน็ตมือถือได้'
            : 'มือถือและเครื่องอาจารย์ต้องอยู่ในเครือข่ายเดียวกัน';
    }
    $('display-room-code').textContent = room.slice(0, 6).toUpperCase();
    $('room-badge').classList.remove('hidden');
    $('btn-close-session').classList.remove('hidden');
    renderQr();
    applyState(opened.state);
}

function bindTeacherControls() {
    $('form-teacher-room').addEventListener('submit', event => {
        event.preventDefault();
        withAction($('btn-role-teacher'), openTeacherRoom);
    });
    $('join-network').addEventListener('change', renderQr);
    $('btn-start-game').addEventListener('click', async event => {
        if (busy || snapshot?.phase !== 'lobby') return;
        playPresentation();
        await hostAction('start', event.currentTarget);
        if (snapshot?.phase !== 'presentation') {
            resetPresentation();
            if (snapshot?.phase === 'lobby') showView('view-teacher-lobby');
        }
    });
    $('btn-start-vote').addEventListener('click', event => {
        if (snapshot?.phase === 'presentation' && $('scene-video').ended) {
            hostAction('start-vote', event.currentTarget);
        }
    });
    $('btn-goto-reflection').addEventListener('click', event => {
        if (snapshot?.phase === 'reflection') {
            viewResults = false;
            applyState(snapshot);
        } else {
            hostAction('reflection', event.currentTarget);
        }
    });
    $('btn-back-to-results').addEventListener('click', () => {
        viewResults = true;
        applyState(snapshot);
    });
    $('btn-sound-toggle').addEventListener('click', () => setSoundEnabled(!soundEnabled));
    $('scene-video').addEventListener('volumechange', event => {
        if (soundEnabled === event.currentTarget.muted) setSoundEnabled(!event.currentTarget.muted);
    });
    $('scene-video').addEventListener('ended', event => {
        event.currentTarget.hidden = true;
        $('presentation-ready').hidden = false;
        tick();
        if (!$('btn-start-vote').disabled) $('btn-start-vote').focus();
    });
    $('scene-video').addEventListener('error', event => {
        if (event.currentTarget.hidden) return;
        leavePresentationFullscreen();
        showToast('โหลดวิดีโอไม่ได้ กรุณาตรวจสอบไฟล์ s0.mp4 แล้วเปิดห้องใหม่', 'error');
    });

    $('btn-close-session').addEventListener('click', () => $('custom-modal').classList.remove('hidden'));
    $('btn-modal-cancel').addEventListener('click', () => $('custom-modal').classList.add('hidden'));
    $('btn-modal-confirm').addEventListener('click', event => withAction(event.currentTarget, async () => {
        actionVersion++;
        await request(roomPath('/close'), {});
        resetView();
    }));
    window.addEventListener('pagehide', () => {
        if (room) navigator.sendBeacon(roomPath('/close'), JSON.stringify({ key }));
    });
    window.addEventListener('pageshow', event => {
        if (event.persisted && room) resetView();
    });
}

function bindStudentControls() {
    $('form-student-join').addEventListener('submit', event => {
        event.preventDefault();
        withAction($('btn-submit-join'), async () => {
            actionVersion++;
            if (!key) {
                const bytes = crypto.getRandomValues(new Uint8Array(24));
                key = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
            }
            sessionStorage.setItem('ped-player:' + room, key);
            applyState(await request(roomPath('/join'), { name: $('input-student-name').value, key }));
        });
    });
    for (const button of voteButtons) {
        button.addEventListener('click', () => withAction(button, async () => {
            actionVersion++;
            applyState(await request(roomPath('/vote'), { choice: button.dataset.choice }));
        }));
    }
    $('form-reflection').addEventListener('submit', event => {
        event.preventDefault();
        withAction($('btn-submit-reflection'), async () => {
            actionVersion++;
            applyState(await request(roomPath('/reflection'), { text: $('input-reflection-word').value }));
        });
    });
}

if (teacher) {
    bindTeacherControls();
    showView('view-landing');
} else if (room) {
    bindStudentControls();
    showView('view-student-join');
    $('btn-submit-join').disabled = true;
    key = sessionStorage.getItem('ped-player:' + room);
} else {
    showView('view-closed');
}
setInterval(tick, 125);
poll();

function showView(id) {
    if (id !== 'view-presentation') leavePresentationFullscreen();
    for (const view of document.querySelectorAll('main > [id^="view-"]')) {
        view.classList.toggle('hidden', view.id !== id);
    }
}

function showToast(message, type = 'info') {
    const toast = document.createElement('div');
    toast.setAttribute('role', 'status');
    toast.className = type === 'error' ? 'game-toast game-error' : 'game-toast';
    toast.textContent = message;
    $('toast-container').append(toast);
    setTimeout(() => toast.remove(), 4500);
}

function chip(text, className = 'game-chip') {
    const element = document.createElement('span');
    element.className = className;
    element.textContent = text;
    return element;
}

function updateTeacherLobbyStudents(students) {
    $('student-count-badge').textContent = students.length + ' คน';
    $('lobby-students-list').replaceChildren(...(students.length
        ? students.map(student => chip(student.name))
        : [chip('กำลังรอนักศึกษาสแกน QR Code')]));
}

function updateTeacherVoteDashboard(students) {
    const total = students.filter(student => student.choice).length;
    for (const letter of ['A', 'B', 'C']) {
        const voters = students.filter(student => student.choice === letter);
        $('count-' + letter).textContent = voters.length;
        $('bar-' + letter).style.width = (total ? voters.length / total * 100 : 0) + '%';
        $('voters-' + letter).replaceChildren(...voters.map(student => chip(student.name)));
    }
}

function renderWordCloud(reflections) {
    $('reflection-count').textContent = reflections.length + ' ข้อความ';
    const counts = new Map();
    for (const { text } of reflections) counts.set(text, (counts.get(text) || 0) + 1);
    const words = [...counts].sort((a, b) => b[1] - a[1]).map(([word, count]) => {
        const label = chip(word + (count > 1 ? ' ×' + count : ''), 'game-chip word-cloud-item');
        label.style.fontSize = Math.min(72, 26 + (count - 1) * 8) + 'px';
        return label;
    });
    $('wordcloud-box').replaceChildren(...(words.length ? words : [chip('กำลังรอข้อความ')]));
}



/* Version 4-L, byte mode, for URLs of up to 78 bytes. */
function drawRoomQr(container, url) {
    const bytes = new TextEncoder().encode(url);
    if (bytes.length > 78) throw new Error('QR URL exceeds 78 bytes');

    const bits = [];
    const append = (value, width) => {
        for (let i = width - 1; i >= 0; i--) bits.push((value >>> i) & 1);
    };
    append(4, 4);
    append(bytes.length, 8);
    for (const byte of bytes) append(byte, 8);
    append(0, 4);
    while (bits.length % 8) bits.push(0);
    const words = [];
    for (let i = 0; i < bits.length; i += 8) {
        words.push(bits.slice(i, i + 8).reduce((value, bit) => (value << 1) | bit, 0));
    }
    for (let pad = 0; words.length < 80; pad++) words.push(pad % 2 ? 0x11 : 0xec);

    function multiply(left, right) {
        let value = 0;
        for (let i = 7; i >= 0; i--) {
            value = (value << 1) ^ ((value >>> 7) * 0x11d);
            value ^= ((right >>> i) & 1) * left;
        }
        return value;
    }
    const generator = Array(20).fill(0);
    generator[19] = 1;
    let root = 1;
    for (let i = 0; i < generator.length; i++) {
        for (let j = 0; j < generator.length; j++) {
            generator[j] = multiply(generator[j], root) ^ (generator[j + 1] || 0);
        }
        root = multiply(root, 2);
    }
    const parity = Array(20).fill(0);
    for (const word of words) {
        const factor = word ^ parity.shift();
        parity.push(0);
        generator.forEach((coefficient, index) => { parity[index] ^= multiply(coefficient, factor); });
    }
    words.push(...parity);

    const size = 33;
    const modules = Array.from({ length: size }, () => Array(size).fill(null));
    const set = (x, y, dark) => {
        if (x >= 0 && y >= 0 && x < size && y < size) modules[y][x] = Boolean(dark);
    };
    for (let i = 0; i < size; i++) {
        set(6, i, i % 2 === 0);
        set(i, 6, i % 2 === 0);
    }
    for (const [x, y] of [[3, 3], [size - 4, 3], [3, size - 4], [26, 26]]) {
        const finder = x === 3 || y === 3;
        const radius = finder ? 4 : 2;
        for (let row = -radius; row <= radius; row++) {
            for (let col = -radius; col <= radius; col++) {
                const distance = Math.max(Math.abs(row), Math.abs(col));
                set(x + col, y + row, finder ? distance !== 2 && distance !== 4 : distance !== 1);
            }
        }
    }
    const format = 0x77c4; // Error-correction level L and mask 0.
    const formatBit = i => (format >>> i) & 1;
    for (let i = 0; i <= 5; i++) set(8, i, formatBit(i));
    set(8, 7, formatBit(6));
    set(8, 8, formatBit(7));
    set(7, 8, formatBit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, formatBit(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, formatBit(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, formatBit(i));
    set(8, size - 8, true);

    let bitIndex = 0;
    let upward = true;
    for (let right = size - 1; right >= 1; right -= 2) {
        if (right === 6) right--;
        for (let row = 0; row < size; row++) {
            const y = upward ? size - 1 - row : row;
            for (let x = right; x >= right - 1; x--) {
                if (modules[y][x] !== null) continue;
                const dataBit = (words[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1;
                set(x, y, dataBit ^ Number((x + y) % 2 === 0));
                bitIndex++;
            }
        }
        upward = !upward;
    }

    const canvas = document.createElement('canvas');
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'QR Code เข้าห้องนักศึกษา');
    const scale = 6;
    canvas.width = canvas.height = (size + 8) * scale;
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = '#111';
    modules.forEach((row, y) => row.forEach((dark, x) => {
        if (dark) context.fillRect((x + 4) * scale, (y + 4) * scale, scale, scale);
    }));
    container.append(canvas);
}




