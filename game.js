
const $ = id => document.getElementById(id);
const roomFromQr = new URLSearchParams(location.search).get('room');
const teacher = roomFromQr === null;
const voteButtons = [...document.querySelectorAll('.vote-btn')];
let room = roomFromQr;
let onlineRoom = false;
let key = null;
let snapshot;
let busy = false;
let deadline = 0;
let viewResults = false;
let lastAnnouncedScene = -1;
let lastDashboard = '';
let soundEnabled = true;
let audio;
const audioNodes = new Set();
let narrationTimer;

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
    stopAllAudio();
    room = null;
    key = null;
    snapshot = null;
    lastDashboard = '';
    lastAnnouncedScene = -1;
    viewResults = false;
    $('room-badge').classList.add('hidden');
    $('btn-close-session').classList.add('hidden');
    $('custom-modal').classList.add('hidden');
    $('qrcode-container').replaceChildren();
    $('join-link').removeAttribute('href');
    updateTeacherLobbyStudents([]);
    updateTeacherVoteDashboard([]);
    renderWordCloud([]);
    showView(teacher ? 'view-landing' : 'view-closed');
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
        if (button) button.disabled = button.id === 'btn-prev-scene' && snapshot?.scene === 1;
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
        if (data.phase === 'scenes') {
            showView('view-scenes');
            renderTeacherScene(data.scene);
        }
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
        if (data.phase === 'scenes') showView('view-student-locked');
        if (data.phase === 'voting') showView('view-student-vote');
        if (data.phase === 'reflection') showView('view-student-reflection');
        $('chosen-letter').textContent = data.player.choice || '';
        $('student-voted-feedback').classList.toggle('hidden', !data.player.choice);
        for (const button of voteButtons) {
            button.classList.toggle('border-emerald-500', button.dataset.choice === data.player.choice);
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
    $('teacher-timer').textContent = seconds;
    $('student-timer').textContent = seconds;
    $('btn-goto-reflection').disabled = busy || voting;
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
        if (data.phase !== 'scenes') stopAllAudio();
        applyState(data);
    });
}

function unlockAudioEngine() {
    try {
        const Audio = window.AudioContext || window.webkitAudioContext;
        if (!Audio || !soundEnabled) return;
        audio ||= new Audio();
        audio.resume().catch(() => {});
    } catch {}
}

function stopAllAudio() {
    clearTimeout(narrationTimer);
    window.speechSynthesis?.cancel();
    for (const node of audioNodes) node.stop();
    audioNodes.clear();
}

function tone(start, duration, frequency, endFrequency, volume, type = 'sine') {
    if (!audio || !soundEnabled) return;
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(frequency, start);
    oscillator.frequency.exponentialRampToValueAtTime(endFrequency, start + duration);
    gain.gain.setValueAtTime(0.001, start);
    gain.gain.exponentialRampToValueAtTime(volume, start + duration * 0.2);
    gain.gain.exponentialRampToValueAtTime(0.001, start + duration);
    oscillator.connect(gain).connect(audio.destination);
    audioNodes.add(oscillator);
    oscillator.onended = () => {
        audioNodes.delete(oscillator);
        oscillator.disconnect();
        gain.disconnect();
    };
    oscillator.start(start);
    oscillator.stop(start + duration);
}

function playScene1Audio() {
    stopAllAudio();
    if (!soundEnabled) return;
    if (audio) {
        const start = audio.currentTime + 0.03;
        for (let i = 0; i < 8; i++) {
            tone(start + i * 0.9, 0.10, 880, 880, 0.055);
            tone(start + i * 0.9 + 0.15, 0.10, 880, 880, 0.055);
        }
        for (let i = 0; i < 3; i++) {
            const onset = start + 0.3 + i * 1.2;
            tone(onset, 0.58, 610, 365, 0.025, 'triangle');
            tone(onset + 0.045, 0.45, 1220, 730, 0.007);
        }
    }
    narrationTimer = setTimeout(() => speakThai('สมมติว่าตอนนี้เวลา 8 นาฬิกา 5 นาที คุณเป็นหัวหน้าทีมคนเดียวที่ยืนอยู่หน้าเคาน์เตอร์หอผู้ป่วยเด็ก และเกิด 3 เหตุการณ์พร้อมกันในวินาทีเดียว'), 750);
}

function playBeepAlert(note) {
    if (!audio) return;
    const frequency = { E5: 659, G5: 784, C5: 523 }[note];
    tone(audio.currentTime + 0.03, 0.15, frequency, frequency, 0.06);
}

function speakThai(text) {
    if (!soundEnabled || !window.speechSynthesis) return;
    const message = new SpeechSynthesisUtterance(text);
    message.lang = 'th-TH';
    message.voice = speechSynthesis.getVoices().find(voice => voice.lang.toLowerCase().startsWith('th')) || null;
    if (!message.voice && speechSynthesis.getVoices().length) showToast('เครื่องนี้ไม่มีเสียงอ่านภาษาไทย กรุณาอ่านโจทย์จากจอ');
    speechSynthesis.speak(message);
}

$('form-teacher-room').addEventListener('submit', event => {
    event.preventDefault();
    withAction($('btn-role-teacher'), openTeacherRoom);
});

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
    $('join-instructions').textContent = onlineRoom
        ? 'นักศึกษาเข้าร่วมผ่าน Wi-Fi หรืออินเทอร์เน็ตมือถือได้'
        : 'มือถือและเครื่องอาจารย์ต้องอยู่ในเครือข่ายเดียวกัน';
    $('display-room-code').textContent = room.slice(0, 6).toUpperCase();
    $('room-badge').classList.remove('hidden');
    $('btn-close-session').classList.remove('hidden');
    renderQr();
    applyState(opened.state);
}
$('join-network').addEventListener('change', renderQr);
$('btn-start-game').addEventListener('click', event => {
    unlockAudioEngine();
    hostAction('start', event.currentTarget);
});
$('btn-prev-scene').addEventListener('click', event => hostAction('previous', event.currentTarget));
$('btn-next-scene').addEventListener('click', event => hostAction('next', event.currentTarget));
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
$('btn-sound-toggle').addEventListener('click', () => {
    soundEnabled = !soundEnabled;
    $('btn-sound-toggle').setAttribute('aria-pressed', String(soundEnabled));
    $('sound-icon').className = soundEnabled ? 'fa-solid fa-volume-high' : 'fa-solid fa-volume-xmark';
    if (soundEnabled) unlockAudioEngine();
    else stopAllAudio();
});
$('btn-replay-voice').addEventListener('click', () => {
    soundEnabled = true;
    $('btn-sound-toggle').setAttribute('aria-pressed', 'true');
    $('sound-icon').className = 'fa-solid fa-volume-high';
    unlockAudioEngine();
    playScene1Audio();
});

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

for (const id of ['btn-close-session', 'btn-end-and-reset']) {
    $(id).addEventListener('click', () => $('custom-modal').classList.remove('hidden'));
}
$('btn-modal-cancel').addEventListener('click', () => $('custom-modal').classList.add('hidden'));
$('btn-modal-confirm').addEventListener('click', event => withAction(event.currentTarget, async () => {
    actionVersion++;
    await request(roomPath('/close'), {});
    resetView();
}));
window.addEventListener('pagehide', () => {
    if (teacher && room) navigator.sendBeacon(roomPath('/close'), JSON.stringify({ key }));
});
window.addEventListener('pageshow', event => {
    if (teacher && event.persisted && room) resetView();
});

$('btn-sound-toggle').hidden = !teacher;
if (teacher) showView('view-landing');
if (!teacher) {
    showView('view-student-join');
    $('btn-submit-join').disabled = true;
    key = sessionStorage.getItem('ped-player:' + room);
}
setInterval(tick, 125);
poll();


function showView(id) {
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

function renderTeacherScene(scene) {
    if (lastAnnouncedScene === scene) return;
    lastAnnouncedScene = scene;
    stopAllAudio();
    $('scene-indicator-text').textContent = 'ซีนที่ ' + scene + ' / 4';
    $('teacher-scene-controls').classList.remove('hidden');
    [...$('scene-dots').children].forEach((dot, index) => {
        dot.classList.toggle('bg-indigo-600', index < scene);
        dot.classList.toggle('bg-slate-200', index >= scene);
    });
    document.querySelectorAll('.scene-content').forEach(element => {
        element.classList.toggle('hidden', element.id !== 'content-scene-' + scene);
    });
    $('btn-prev-scene').disabled = scene === 1;
    $('btn-next-scene').textContent = ['ถัดไป · เหตุการณ์ A', 'ถัดไป · เหตุการณ์ B', 'ถัดไป · เหตุการณ์ C', 'เปิดโหวต 60 วินาที'][scene - 1];
    if (scene === 1) {
        playScene1Audio();
    } else {
        playBeepAlert(['E5', 'G5', 'C5'][scene - 2]);
        speakThai([
            'เหตุการณ์ A เด็ก 2 ขวบ ปอดอักเสบ แม่เด็กตะโกนเรียก พยาบาลคะ น้องซึมลง หายใจอกบุ๋มลึกมากเลยค่ะ',
            'เหตุการณ์ B เด็ก 5 ขวบ ดีเคเอ เครื่องอินฟิวชันปั๊มร้องเตือน อ็อกคลูชัน',
            'เหตุการณ์ C กุมารแพทย์เดินมาถามหาแฟ้มประวัติเด็ก 8 เดือนเพื่อเตรียมวอร์ดราวด์'
        ][scene - 2]);
    }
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
    const palette = ['#4338ca', '#047857', '#be123c', '#92400e', '#0369a1'];
    const words = [...counts].sort((a, b) => b[1] - a[1]).map(([word, count], index) => {
        const label = chip(word + (count > 1 ? ' ×' + count : ''), 'game-chip word-cloud-item');
        label.style.color = palette[index % palette.length];
        label.style.fontSize = Math.min(32, 16 + (count - 1) * 4) + 'px';
        return label;
    });
    $('wordcloud-box').replaceChildren(...(words.length ? words : [chip('กำลังรอข้อความสะท้อนคิดจากนักศึกษา')]));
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




