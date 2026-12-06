const API_URL = 'https://spctr.satcom-uhf.keenetic.pro/spectrum.bin';
const SESSION_ID = Math.random().toString(36).substring(2, 10);

const BAND_START = 242.0;
const BAND_END = 270.0;
const BAND_SPAN = BAND_END - BAND_START;
const MIN_VIEW_SPAN = 0.25;
const WF_HISTORY = 320;
const TILE_WIDTH = 4096;

const ruler = document.getElementById('ruler'), rCtx = ruler.getContext('2d');
const spec = document.getElementById('spectrum'), sCtx = spec.getContext('2d');
const wf = document.getElementById('waterfall'), wCtx = wf.getContext('2d', { alpha: false });
const markersBar = document.getElementById('markersBar');

const minSlider = document.getElementById('minDb');
const maxSlider = document.getElementById('maxDb');
const showMaxHold = document.getElementById('showMaxHold');
const toggleMarkersBtn = document.getElementById('toggleMarkersBtn');

let viewStart = BAND_START;
let viewEnd = BAND_END;
let lastTs = 0;
let currentData = null;
let maxHoldData = null;
let autoCalibrated = false;
let renderQueued = false;
let markers = [];
let showMarkers = true;

let totalBins = 0;
let tiles = [];
let colorLUT = new Uint32Array(256);

function buildColorLUT() {
    const tmp = new Uint8ClampedArray(4);
    const view32 = new Uint32Array(tmp.buffer);
    for (let i = 0; i < 256; i++) {
        let norm = Math.pow(i / 255, 0.82);
        let r = 0, g = 0, b = 0;
        if (norm < 0.22) {
            b = Math.floor((norm / 0.22) * 170);
        } else if (norm < 0.48) {
            const t = (norm - 0.22) / 0.26;
            g = Math.floor(t * 225);
            b = Math.floor(170 + t * 85);
        } else if (norm < 0.76) {
            const t = (norm - 0.48) / 0.28;
            r = Math.floor(t * 255);
            g = Math.floor(225 + t * 30);
            b = Math.floor(255 * (1 - t));
        } else {
            const t = (norm - 0.76) / 0.24;
            r = 255;
            g = Math.floor(255 * (1 - t));
        }
        tmp[0] = r; tmp[1] = g; tmp[2] = b; tmp[3] = 255;
        colorLUT[i] = view32[0];
    }
}
buildColorLUT();

function ensureTileBuffer(bins) {
    if (totalBins === bins && tiles.length > 0) return;
    totalBins = bins;
    tiles = [];
    const numTiles = Math.ceil(bins / TILE_WIDTH);
    for (let t = 0; t < numTiles; t++) {
        const startBin = t * TILE_WIDTH;
        const w = Math.min(TILE_WIDTH, bins - startBin);
        const c = document.createElement('canvas');
        c.width = w;
        c.height = WF_HISTORY;
        const ctx = c.getContext('2d', { alpha: false });
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, w, WF_HISTORY);
        tiles.push({ canvas: c, ctx, startBin, width: w, rowImg: ctx.createImageData(w, 1) });
    }
}

function resizeCanvases() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    [ruler, spec, wf].forEach(c => {
        const rect = c.getBoundingClientRect();
        const targetW = Math.max(300, Math.floor(rect.width * dpr));
        const targetH = Math.max(20, Math.floor(rect.height * dpr));
        if (c.width !== targetW || c.height !== targetH) {
            c.width = targetW;
            c.height = targetH;
        }
    });
    scheduleRender();
}
window.addEventListener('resize', resizeCanvases);

async function loadMarkers() {
    try {
        const res = await fetch('markers.json?t=' + Date.now());
        if (!res.ok) return;
        const list = await res.json();
        if (!Array.isArray(list)) return;
        markers = list.filter(m => typeof m.freq === 'number' && m.freq >= BAND_START && m.freq <= BAND_END);
        renderMarkersBar();
        scheduleRender();
    } catch (e) {}
}

function renderMarkersBar() {
    if (markers.length === 0) {
        markersBar.classList.add('hidden');
        resizeCanvases();
        return;
    }
    markersBar.classList.remove('hidden');
    markersBar.innerHTML = '';
    markers.forEach(m => {
        const chip = document.createElement('div');
        chip.className = 'marker-chip';
        const uplinkInfo = m.uplink ? ` | TX ${m.uplink.toFixed(3)} MHz` : '';
        chip.title = `${m.label} · RX ${m.freq.toFixed(3)} MHz${uplinkInfo}`;
        const color = m.color || '#f0883e';
        chip.innerHTML = `<span class="marker-dot" style="background:${color}"></span><span>${m.label}</span>`;
        chip.onclick = () => jumpToMarker(m);
        markersBar.appendChild(chip);
    });
    resizeCanvases();
}

function jumpToMarker(m) {
    const targetSpan = Math.max(MIN_VIEW_SPAN, Math.min(BAND_SPAN, m.zoom_span || 0.8));
    let newStart = m.freq - targetSpan / 2;
    let newEnd = m.freq + targetSpan / 2;
    if (newStart < BAND_START) { newStart = BAND_START; newEnd = BAND_START + targetSpan; }
    if (newEnd > BAND_END) { newEnd = BAND_END; newStart = BAND_END - targetSpan; }
    viewStart = newStart;
    viewEnd = newEnd;
    const uplinkStr = m.uplink ? ` · TX ${m.uplink.toFixed(3)} MHz` : '';
    document.getElementById('cursor-info').textContent = `${m.freq.toFixed(3)} MHz | ${m.label}${uplinkStr}`;
    scheduleRender();
}

toggleMarkersBtn.onclick = () => {
    showMarkers = !showMarkers;
    toggleMarkersBtn.classList.toggle('active', showMarkers);
    markersBar.classList.toggle('hidden', !showMarkers || markers.length === 0);
    resizeCanvases();
};

function scheduleRender() {
    if (!renderQueued) {
        renderQueued = true;
        requestAnimationFrame(() => {
            renderQueued = false;
            renderAll();
        });
    }
}

minSlider.oninput = () => { document.getElementById('minVal').textContent = minSlider.value; scheduleRender(); };
maxSlider.oninput = () => { document.getElementById('maxVal').textContent = maxSlider.value; scheduleRender(); };
showMaxHold.onchange = scheduleRender;
document.getElementById('resetMaxBtn').onclick = () => { maxHoldData = null; scheduleRender(); };
document.getElementById('resetZoomBtn').onclick = () => { viewStart = BAND_START; viewEnd = BAND_END; scheduleRender(); };

function autoCalibrate(data) {
    if (!data || data.length === 0) return;
    const step = Math.max(1, Math.floor(data.length / 1000));
    const sample = [];
    for (let i = 0; i < data.length; i += step) sample.push(data[i]);
    sample.sort((a, b) => a - b);
    const noise = Math.round(sample[Math.floor(sample.length * 0.25)]);
    const newMin = Math.max(-135, Math.min(-20, noise + 1));
    const newMax = Math.max(-100, Math.min(0, newMin + 42));
    minSlider.value = newMin;
    maxSlider.value = newMax;
    document.getElementById('minVal').textContent = newMin;
    document.getElementById('maxVal').textContent = newMax;
    scheduleRender();
}
document.getElementById('autoLevelBtn').onclick = () => { if (currentData) autoCalibrate(currentData); };

function pushWaterfallRow(data) {
    ensureTileBuffer(data.length);
    const min = parseFloat(minSlider.value);
    const range = Math.max(1, parseFloat(maxSlider.value) - min);

    for (let t = 0; t < tiles.length; t++) {
        const tile = tiles[t];
        tile.ctx.drawImage(tile.canvas, 0, 0, tile.width, WF_HISTORY - 1, 0, 1, tile.width, WF_HISTORY - 1);
        const buf32 = new Uint32Array(tile.rowImg.data.buffer);
        const offset = tile.startBin;
        for (let x = 0; x < tile.width; x++) {
            let norm = (data[offset + x] - min) / range;
            if (norm < 0) norm = 0;
            else if (norm > 1) norm = 1;
            buf32[x] = colorLUT[(norm * 255) | 0];
        }
        tile.ctx.putImageData(tile.rowImg, 0, 0);
    }
}

function drawRuler() {
    const w = ruler.width, h = ruler.height;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    rCtx.fillStyle = '#161b22';
    rCtx.fillRect(0, 0, w, h);

    const span = viewEnd - viewStart;
    document.getElementById('zoomLabel').textContent = (BAND_SPAN / span).toFixed(1) + 'x';

    let step = 1, labelStep = 4;
    if (span <= 0.6) { step = 0.025; labelStep = 0.1; }
    else if (span <= 1.5) { step = 0.05; labelStep = 0.2; }
    else if (span <= 4) { step = 0.1; labelStep = 0.5; }
    else if (span <= 10) { step = 0.25; labelStep = 1; }
    else if (span <= 20) { step = 0.5; labelStep = 2; }

    rCtx.fillStyle = '#8b949e';
    rCtx.font = `${Math.round(11 * dpr)}px monospace`;
    const firstTick = Math.ceil(viewStart / step) * step;

    for (let f = firstTick; f <= viewEnd + 1e-6; f += step) {
        const freq = Math.round(f * 1000) / 1000;
        const x = ((freq - viewStart) / span) * w;
        const rem = Math.abs(freq % labelStep);
        const isMajor = rem < 0.001 || Math.abs(rem - labelStep) < 0.001;
        rCtx.fillRect(x, isMajor ? h * 0.58 : h * 0.76, 1, isMajor ? h * 0.42 : h * 0.24);
        if (isMajor && x < w - 45 * dpr) {
            const decimals = labelStep < 1 ? (labelStep < 0.1 ? 2 : 1) : 0;
            rCtx.fillText(freq.toFixed(decimals), x + 4 * dpr, h * 0.5);
        }
    }

    if (showMarkers && markers.length > 0) {
        rCtx.font = `bold ${Math.round(10 * dpr)}px monospace`;
        let lastLabelRight = -999;
        markers.forEach(m => {
            if (m.freq < viewStart || m.freq > viewEnd) return;
            const x = ((m.freq - viewStart) / span) * w;
            const color = m.color || '#f0883e';
            rCtx.fillStyle = color;
            rCtx.fillRect(x - 1, 0, 2, h);

            if (span <= 12 || x > lastLabelRight + 6 * dpr) {
                const textW = rCtx.measureText(m.label).width;
                const pad = 4 * dpr;
                rCtx.fillStyle = color;
                rCtx.fillRect(x, 0, textW + pad * 2, Math.round(14 * dpr));
                rCtx.fillStyle = '#0d1117';
                rCtx.fillText(m.label, x + pad, Math.round(11 * dpr));
                lastLabelRight = x + textW + pad * 2;
            }
        });
    }
}

function drawSpectrum() {
    const w = spec.width, h = spec.height;
    sCtx.fillStyle = '#0d1117';
    sCtx.fillRect(0, 0, w, h);

    sCtx.strokeStyle = '#21262d';
    sCtx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
        const y = (h / 4) * i;
        sCtx.beginPath(); sCtx.moveTo(0, y); sCtx.lineTo(w, y); sCtx.stroke();
    }

    const span = viewEnd - viewStart;

    if (showMarkers && markers.length > 0) {
        markers.forEach(m => {
            if (m.freq < viewStart || m.freq > viewEnd) return;
            const x = ((m.freq - viewStart) / span) * w;
            const color = m.color || '#f0883e';
            if (m.width_khz) {
                const bwPx = Math.max(2, ((m.width_khz / 1000) / span) * w);
                sCtx.fillStyle = color + '22';
                sCtx.fillRect(x - bwPx / 2, 0, bwPx, h);
            }
            sCtx.strokeStyle = color + '66';
            sCtx.beginPath(); sCtx.moveTo(x, 0); sCtx.lineTo(x, h); sCtx.stroke();
        });
    }

    if (!currentData || currentData.length === 0) return;

    const min = parseFloat(minSlider.value);
    const range = Math.max(1, parseFloat(maxSlider.value) - min);
    const startBin = ((viewStart - BAND_START) / BAND_SPAN) * currentData.length;
    const endBin = ((viewEnd - BAND_START) / BAND_SPAN) * currentData.length;
    const binsPerPx = (endBin - startBin) / w;

    if (showMaxHold.checked && maxHoldData) {
        sCtx.strokeStyle = 'rgba(248, 81, 73, 0.55)';
        sCtx.lineWidth = 1.2;
        sCtx.beginPath();
        for (let x = 0; x < w; x++) {
            const i0 = Math.max(0, Math.floor(startBin + x * binsPerPx));
            const i1 = Math.min(maxHoldData.length, Math.max(i0 + 1, Math.floor(startBin + (x + 1) * binsPerPx)));
            let peak = -999;
            for (let i = i0; i < i1; i++) if (maxHoldData[i] > peak) peak = maxHoldData[i];
            const normY = Math.max(0, Math.min(1, (peak - min) / range));
            const y = h - (normY * h);
            if (x === 0) sCtx.moveTo(x, y); else sCtx.lineTo(x, y);
        }
        sCtx.stroke();
    }

    sCtx.strokeStyle = '#58a6ff';
    sCtx.lineWidth = 1.5;
    sCtx.beginPath();
    for (let x = 0; x < w; x++) {
        const i0 = Math.max(0, Math.floor(startBin + x * binsPerPx));
        const i1 = Math.min(currentData.length, Math.max(i0 + 1, Math.floor(startBin + (x + 1) * binsPerPx)));
        let peak = -999;
        for (let i = i0; i < i1; i++) if (currentData[i] > peak) peak = currentData[i];
        const normY = Math.max(0, Math.min(1, (peak - min) / range));
        const y = h - (normY * h);
        if (x === 0) sCtx.moveTo(x, y); else sCtx.lineTo(x, y);
    }
    sCtx.stroke();
}

function drawWaterfall() {
    const w = wf.width, h = wf.height;
    wCtx.fillStyle = '#000';
    wCtx.fillRect(0, 0, w, h);
    if (tiles.length === 0 || totalBins === 0) return;

    const span = viewEnd - viewStart;
    const globalStartBin = ((viewStart - BAND_START) / BAND_SPAN) * totalBins;
    const globalEndBin = ((viewEnd - BAND_START) / BAND_SPAN) * totalBins;
    const viewBins = globalEndBin - globalStartBin;

    wCtx.imageSmoothingEnabled = (span < 2.0);

    for (let t = 0; t < tiles.length; t++) {
        const tile = tiles[t];
        const tileEndBin = tile.startBin + tile.width;
        const interStart = Math.max(globalStartBin, tile.startBin);
        const interEnd = Math.min(globalEndBin, tileEndBin);

        if (interEnd > interStart) {
            const sx = interStart - tile.startBin;
            const sw = interEnd - interStart;
            const dx = ((interStart - globalStartBin) / viewBins) * w;
            const dw = (sw / viewBins) * w;
            wCtx.drawImage(tile.canvas, sx, 0, sw, WF_HISTORY, dx, 0, dw, h);
        }
    }

    if (showMarkers && markers.length > 0) {
        markers.forEach(m => {
            if (m.freq < viewStart || m.freq > viewEnd) return;
            const x = ((m.freq - viewStart) / span) * w;
            wCtx.fillStyle = (m.color || '#f0883e') + '55';
            wCtx.fillRect(x, 0, 1, h);
        });
    }
}

function renderAll() {
    drawRuler();
    drawSpectrum();
    drawWaterfall();
}

async function fetchSpectrum() {
    try {
        const res = await fetch(`${API_URL}?sid=${SESSION_ID}&t=${Date.now()}`, { cache: 'no-store' });

        if (!res.ok) throw new Error();
        const buffer = await res.arrayBuffer();
        if (buffer.byteLength <= 8) throw new Error();

        const view = new DataView(buffer);
        const ts = view.getFloat64(0, true);
        const rawBytes = new Int8Array(buffer, 8);

        if (ts && ts !== lastTs && rawBytes.length > 0) {
            lastTs = ts;
            const decoded = new Float32Array(rawBytes.length);
            for (let i = 0; i < rawBytes.length; i++) {
                decoded[i] = (rawBytes[i] / 2.0) - 75.0;
            }

            currentData = decoded;
            if (!autoCalibrated) {
                autoCalibrate(decoded);
                autoCalibrated = true;
            }
            if (!maxHoldData || maxHoldData.length !== decoded.length) {
                maxHoldData = new Float32Array(decoded);
            } else {
                for (let i = 0; i < decoded.length; i++) {
                    if (decoded[i] > maxHoldData[i]) maxHoldData[i] = decoded[i];
                }
            }

            pushWaterfallRow(decoded);
            scheduleRender();

            const online = res.headers.get('X-Online-Users') || '1';
            const timeStr = new Date(ts * 1000).toLocaleTimeString();
            document.getElementById('status').textContent = `Онлайн · ${timeStr} · 👥 ${online}`;
            document.getElementById('status').style.color = '#3fb950';
        }
    } catch (e) {
        document.getElementById('status').textContent = 'Нет связи с сервером';
        document.getElementById('status').style.color = '#f85149';
    }
    setTimeout(fetchSpectrum, 550);
}

function applyZoom(factor, centerRatio) {
    const oldSpan = viewEnd - viewStart;
    const newSpan = Math.max(MIN_VIEW_SPAN, Math.min(BAND_SPAN, oldSpan * factor));
    const centerFreq = viewStart + centerRatio * oldSpan;
    let newStart = centerFreq - centerRatio * newSpan;
    let newEnd = newStart + newSpan;
    if (newStart < BAND_START) { newStart = BAND_START; newEnd = BAND_START + newSpan; }
    if (newEnd > BAND_END) { newEnd = BAND_END; newStart = BAND_END - newSpan; }
    viewStart = newStart;
    viewEnd = newEnd;
    scheduleRender();
}

[ruler, spec, wf].forEach(el => {
    el.addEventListener('wheel', (e) => {
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        applyZoom(e.deltaY > 0 ? 1.25 : 0.8, ratio);
    }, { passive: false });
});

const activePointers = new Map();
let lastPinchDist = 0;
let lastPanX = 0;

function updateCursorReadout(clientX, targetEl) {
    const rect = targetEl.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const freq = viewStart + ratio * (viewEnd - viewStart);
    let info = `${freq.toFixed(3)} MHz`;

    if (showMarkers && markers.length > 0) {
        const hit = markers.find(m => Math.abs(m.freq - freq) <= Math.max(0.015, (m.width_khz || 20) / 2000));
        if (hit) {
            const uplinkStr = hit.uplink ? ` · TX ${hit.uplink.toFixed(3)} MHz` : '';
            info += ` | ${hit.label}${uplinkStr}`;
        }
    }

    if (currentData && currentData.length > 0) {
        const idx = Math.min(currentData.length - 1, Math.max(0, Math.floor(((freq - BAND_START) / BAND_SPAN) * currentData.length)));
        info += ` | ${currentData[idx].toFixed(1)} dB`;
    }
    document.getElementById('cursor-info').textContent = info;
}

[wf, spec].forEach(el => {
    el.addEventListener('pointerdown', (e) => {
        el.setPointerCapture(e.pointerId);
        activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        updateCursorReadout(e.clientX, el);
        if (activePointers.size === 1) {
            lastPanX = e.clientX;
        } else if (activePointers.size === 2) {
            const pts = Array.from(activePointers.values());
            lastPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        }
    });

    el.addEventListener('pointermove', (e) => {
        if (activePointers.has(e.pointerId)) {
            activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        }
        updateCursorReadout(e.clientX, el);

        if (activePointers.size === 1 && activePointers.has(e.pointerId)) {
            const rect = el.getBoundingClientRect();
            const dx = e.clientX - lastPanX;
            lastPanX = e.clientX;
            const span = viewEnd - viewStart;
            const dFreq = -(dx / rect.width) * span;
            let newStart = viewStart + dFreq;
            let newEnd = viewEnd + dFreq;
            if (newStart < BAND_START) { newStart = BAND_START; newEnd = BAND_START + span; }
            if (newEnd > BAND_END) { newEnd = BAND_END; newStart = BAND_END - span; }
            viewStart = newStart;
            viewEnd = newEnd;
            scheduleRender();
        } else if (activePointers.size === 2) {
            const pts = Array.from(activePointers.values());
            const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
            if (lastPinchDist > 10 && dist > 10) {
                const rect = el.getBoundingClientRect();
                const midX = (pts[0].x + pts[1].x) / 2;
                const ratio = Math.max(0, Math.min(1, (midX - rect.left) / rect.width));
                applyZoom(lastPinchDist / dist, ratio);
            }
            lastPinchDist = dist;
        }
    });

    const releasePointer = (e) => {
        activePointers.delete(e.pointerId);
        if (activePointers.size === 1) {
            lastPanX = Array.from(activePointers.values())[0].x;
        }
    };
    el.addEventListener('pointerup', releasePointer);
    el.addEventListener('pointercancel', releasePointer);
});

ruler.addEventListener('pointerdown', (e) => {
    updateCursorReadout(e.clientX, ruler);
    if (!showMarkers || markers.length === 0) return;
    const rect = ruler.getBoundingClientRect();
    const ratio = (e.clientX - rect.left) / rect.width;
    const clickFreq = viewStart + ratio * (viewEnd - viewStart);
    const tol = (viewEnd - viewStart) * 0.025;
    const hit = markers.find(m => Math.abs(m.freq - clickFreq) <= tol);
    if (hit) jumpToMarker(hit);
});

resizeCanvases();
loadMarkers();
fetchSpectrum();
