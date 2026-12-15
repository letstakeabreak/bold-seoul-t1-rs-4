import { createArm } from '../twin/arm.js';
import { observation, Review, STALE_MS } from './review.js';
import { setupXR } from './xr.js';

const el = id => document.getElementById(id);
const approve = el('approve'), reject = el('reject'), stop = el('stop');
const canvas = el('arm');
const cards = Array.from({ length: 7 }, (_, i) => {
  const row = el('row').content.firstElementChild.cloneNode(true);
  row.querySelector('strong').textContent = 'ID ' + (i + 1);
  el('cards').append(row);
  return { value: row.querySelector('span'), bar: row.querySelector('i') };
});

let joints, drawArm, sample, sampleTime, invalid = false, immersive = false;
let connecting = true, reviewSocket, dirtyArm = true;
const write = (node, value) => { if (node.textContent !== value) node.textContent = value; };
const lockKey = 'quest.review.locked';
function storeLock(value) {
  try { sessionStorage.setItem(lockKey, String(value)); } catch { /* In-memory lock remains active. */ }
}
let locked = false;
try { locked = sessionStorage.getItem(lockKey) === 'true'; } catch { /* Storage unavailable. */ }
const review = new Review(message => {
  if (reviewSocket?.readyState !== WebSocket.OPEN) return false;
  reviewSocket.send(JSON.stringify(message));
  return true;
}, locked);

function connect() {
  const url = new URL('/ws', location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const sockets = ['subscribe', 'review'].map(channel => {
    const socket = new WebSocket(url);
    socket.onopen = () => socket.send(JSON.stringify({ channel }));
    socket.onmessage = ({ data }) => {
      let event;
      try { event = JSON.parse(data); } catch { return; }
      if (!event || typeof event !== 'object') return;
      connecting = false;
      if (event.type === 'state' && channel === 'subscribe' && joints) {
        const next = observation(event, joints, performance.timeOrigin + performance.now());
        invalid = !next;
        if (next) {
          sample = next;
          sampleTime = performance.now() - next.age;
          dirtyArm = true;
        }
      } else {
        const before = review.locked;
        review.receive(event);
        if (before !== review.locked) storeLock(review.locked);
      }
      paint();
    };
    socket.onclose = () => {
      for (const peer of sockets) {
        peer.onmessage = peer.onclose = peer.onopen = null;
        peer.close();
      }
      connecting = false;
      review.disconnect();
      sampleTime = -Infinity;
      paint();
      setTimeout(connect, 1500);
    };
    return socket;
  });
  reviewSocket = sockets[1];
}

function press(action, source) {
  if (action === 'stop') {
    review.stop();
    storeLock(true);
  } else if (action === 'reject') review.reject();
  else if (action === 'approve' && !review.hold) {
    review.begin(source, performance.now());
    if (review.hold && !immersive) requestAnimationFrame(frame);
  }
  paint();
}
approve.addEventListener('pointerdown', e => {
  if (e.button !== 0 || !e.isPrimary || approve.disabled) return;
  approve.setPointerCapture(e.pointerId);
  press('approve', e.pointerId);
});
approve.addEventListener('pointermove', e => {
  if (review.hold?.source !== e.pointerId) return;
  const r = approve.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) cancel(e.pointerId);
});
for (const name of ['pointerup', 'pointercancel', 'lostpointercapture', 'pointerleave']) {
  approve.addEventListener(name, e => cancel(e.pointerId));
}
approve.oncontextmenu = e => e.preventDefault();
approve.onkeydown = e => {
  if (e.key !== ' ' && e.key !== 'Enter') return;
  e.preventDefault();
  if (!e.repeat) press('approve', e.key);
};
approve.onkeyup = e => cancel(e.key);
approve.onblur = () => cancel();
window.addEventListener('blur', () => cancel());
document.addEventListener('visibilitychange', () => cancel());
window.addEventListener('pagehide', () => cancel());
reject.onclick = () => press('reject');
stop.onclick = () => press('stop');

function paint() {
  if (!review.hold) el('progress').setAttribute('stroke-dashoffset', 1);
  const live = !!(review.subscribed && sample && !invalid && performance.now() - sampleTime <= STALE_MS);
  document.body.classList.toggle('live', live);
  const status = connecting ? '연결 중' : !review.subscribed ? '연결 없음' :
    invalid ? '수신 오류' : live ? '연결됨' : sample ? '연결 없음' : '상태 대기';
  write(el('status'), status);
  write(el('delay'), '수신 지연 ' + (live && sample.delay !== null ? sample.delay + ' ms' : '측정 전'));
  if (dirtyArm) {
    cards.forEach(({value, bar}, i) => {
      const angle = sample?.values[i];
      write(value, sample ? angle.toFixed(3) + ' rad' : '값 없음');
      bar.style.width = sample ? (angle - joints[i].min) / (joints[i].max - joints[i].min) * 100 + '%' : '0';
    });
    if (sample && drawArm && !immersive) drawArm(sample.values);
    dirtyArm = false;
  }
  const empty = el('empty');
  empty.hidden = !!(sample && drawArm);
  write(empty, !joints ? '관절 설정 읽기 실패' : !drawArm ? '3D 보기 불가, WebGL 2 필요' :
    invalid ? '관절 정보 형식 오류' : review.subscribed ? '관절 정보 수신 대기' : status);
  const first = review.first;
  write(el('count'), review.locked ? '승인 잠금' : review.subscribed ? '대기 ' + review.pending.size + '건' : status);
  el('preview').parentElement.classList.toggle('active', !!first);
  write(el('preview'), first ? (first.channel === 'teleop' ? '원격 제안' : '정책 제안') + ' ' + first.steps + '단계' : '동작 미리보기');
  write(el('detail'), first ? '요청 ' + first.id.slice(0, 8) : '');
  write(el('feedback'), review.locked ? '허브 재개 대기' : review.feedback ||
    (review.subscribed && !review.ready ? '검토 채널 연결 중' : '승인 전 실행 보류'));
  write(el('stopText'), review.stopText || (review.ready ? '한 번 눌러 정지 요청 및 승인 잠금' : '허브 연결 대기'));
  approve.disabled = reject.disabled = !review.available;
  stop.disabled = !review.ready;
}

function progress() {
  const held = !!review.hold;
  const fraction = review.tick(performance.now());
  if (held && !review.hold) paint();
  el('progress').setAttribute('stroke-dashoffset', 1 - fraction);
  return fraction;
}
function frame() {
  if (immersive || !review.hold) return;
  progress();
  if (review.hold) requestAnimationFrame(frame);
}
function cancel(source) {
  review.cancel(source);
  if (!review.hold) el('progress').setAttribute('stroke-dashoffset', 1);
}
setInterval(() => {
  if (document.body.classList.contains('live') && performance.now() - sampleTime > STALE_MS) paint();
}, 100);

async function start() {
  try {
    const result = await fetch('../config.json');
    if (!result.ok) throw new Error();
    joints = (await result.json()).joints;
    const arm = createArm(canvas, el('tip'), joints);
    drawArm = typeof arm === 'function' ? arm : arm?.render;
  } catch { drawArm = null; }
  paint();
  connect();
  new ResizeObserver(() => { dirtyArm = true; paint(); }).observe(canvas);
  setupXR({
    el, press, cancel, progress, cards,
    setActive(active) { immersive = active; cancel(); dirtyArm = true; paint(); },
    arm() {
      if (!drawArm || !sample) return null;
      drawArm(sample.values);
      return canvas;
    }
  });
}
start();
