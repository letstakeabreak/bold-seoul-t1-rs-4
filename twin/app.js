import { createArm } from './arm.js';
import { createHistory } from './history.js';
import { mockValues } from './data.js';

const element = id => document.getElementById(id);
const seconds = () => performance.now() / 1000;
const mock = element('mock'), live = element('live'), replay = element('replay');
const status = element('status'), message = element('message'), scene = element('scene');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');

function start(joints) {
  const grip = joints[6];
  const arm = createArm(element('arm'), element('tip'), joints);
  const cad = element('cad'), sketch = element('sketch');
  let useCad = false, cadStatus = 'CAD 불러오는 중';
  const history = createHistory(element('plot'), element('legend'), joints);
  const cards = joints.map(({ id, name, model }) => {
    const card = element('row').content.firstElementChild.cloneNode(true);
    card.querySelector('strong').textContent = 'ID ' + id;
    card.querySelector('.name span').textContent = name;
    card.querySelector('.meta span').textContent = model + ' 모델';
    card.querySelector('small').hidden = id === 7;
    element('cards').append(card);
    return { bar: card.querySelector('.track div'), value: card.querySelector('.value') };
  });

  let mode, worker, current, lastStamp, lastUpdate, origin, lastFrame, lastSample;
  function paint(values) {
    current = values;
    scene.hidden = !values || !arm;
    message.hidden = !scene.hidden;
    message.textContent = values ? '3D 보기 불가, WebGL 2 지원 필요' : '수신한 위치 없음';
    if (values && arm) arm.render(values, useCad);
    cards.forEach(({ bar, value }, i) => {
      const { min, max } = joints[i];
      const position = values ? (values[i] - min) / (max - min) : 0;
      bar.style.width = Math.max(0, Math.min(100, position * 100)) + '%';
      value.textContent = values ? values[i].toFixed(3) + ' rad' : '값 없음';
    });
  }

  function describe() {
    element('description').textContent = cadStatus || (mode === 'replay' ?
      'ID 7 시험값 보간 재생, ID 1부터 6은 모의 값' :
      useCad ? '공식 설계 기준, 실물 영점 대조 전' : '관절 위치에 따른 움직임, 축과 길이는 추정');
  }

  function showCad(enabled) {
    useCad = enabled;
    cad.setAttribute('aria-pressed', enabled);
    sketch.setAttribute('aria-pressed', !enabled);
    element('arm').setAttribute('aria-label', enabled ? 'B601-DM 설계 모델과 그리퍼 위치' : '일곱 관절과 그리퍼 위치를 나타낸 3D 도식');
    describe();
    if (current) arm.render(current, enabled);
  }

  function disconnect(reason) {
    document.body.classList.add('offline');
    if (status.textContent !== reason) status.textContent = reason;
    history.pause();
  }

  function watch() {
    worker = new Worker('./live.js', { type: 'module' });
    worker.onmessage = ({ data }) => {
      if (data.error) {
        disconnect(data.error);
        return;
      }
      const now = seconds();
      const { t, values, modified } = data;
      if (t !== lastStamp) {
        // Unix timestamps can be aged directly. Relative clocks use file age on entry.
        const age = t >= 1e9 ? Date.now() / 1000 - t :
          lastStamp === undefined && Number.isFinite(modified) ? (Date.now() - modified) / 1000 : 0;
        lastStamp = t;
        lastUpdate = now - Math.max(0, age);
        if (age > 2) {
          if (!current) paint(values);
          disconnect('연결 없음');
          return;
        }
        paint(values);
        history.add(now, values);
        history.draw(now);
      }
      if (now - lastUpdate > 2) disconnect('연결 없음');
      else {
        document.body.classList.remove('offline');
        if (status.textContent !== '수신 중') status.textContent = '수신 중';
      }
    };
    worker.onerror = () => disconnect('연결 없음');
    worker.postMessage(grip);
  }

  function select(next) {
    if (mode === next) return;
    worker?.terminate();
    mode = next;
    const reading = mode === 'live', playing = mode === 'replay';
    mock.setAttribute('aria-pressed', !reading);
    live.setAttribute('aria-pressed', reading);
    replay.hidden = reading;
    replay.setAttribute('aria-pressed', playing);
    replay.querySelector('span').textContent = playing ? '시험 기록 재생 종료' : 'ID 7 시험 기록 재생';
    describe();
    document.body.classList.remove('offline');
    status.hidden = !reading;
    status.textContent = reading ? '읽는 중' : '';
    history.clear();
    lastStamp = undefined;
    origin = lastUpdate = seconds();
    lastSample = lastFrame = origin;
    if (reading) {
      paint(null);
      watch();
    } else {
      // Synthetic prehistory fills the window only in the continuous simulation.
      if (!playing) {
        for (let k = 300; k > 0; k--) history.add(origin - k / 10, mockValues(-k / 10, false));
      }
      paint(mockValues(0, playing));
      history.add(origin, current);
    }
    history.draw(origin);
  }

  function frame() {
    const now = seconds();
    if (mode === 'live') {
      if (now - lastUpdate > 2 && !document.body.classList.contains('offline')) disconnect('연결 없음');
      if (now - lastFrame >= .2) {
        history.draw(now);
        lastFrame = now;
      }
    } else if (now - lastFrame >= (reduced.matches ? .2 : 1 / 40)) {
      paint(mockValues(now - origin, mode === 'replay'));
      if (now - lastSample >= .09) {
        history.add(now, current);
        history.draw(now);
        lastSample = now;
      }
      lastFrame = now;
    }
    requestAnimationFrame(frame);
  }

  mock.onclick = () => select('mock');
  live.onclick = () => select('live');
  replay.onclick = () => select(mode === 'mock' ? 'replay' : 'mock');
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      worker?.terminate();
      history.pause();
    } else if (mode === 'live') {
      watch();
    }
  });
  new ResizeObserver(() => {
    if (current && arm) arm.render(current, useCad);
    history.draw(seconds());
  }).observe(element('plot'));
  if (arm) {
    element('display').hidden = false;
    let preferCad = true;
    sketch.onclick = () => { preferCad = false; showCad(false); };
    cad.onclick = () => showCad(true);
    arm.prepareCad().then(() => {
      cadStatus = '';
      cad.disabled = false;
      showCad(preferCad);
    }).catch(() => {
      cadStatus = 'CAD 로드 실패, 도식 표시 중';
      cad.disabled = true;
      showCad(false);
    });
  } else cadStatus = '';
  select('mock');
  requestAnimationFrame(frame);
}

try {
  const { joints } = await (await fetch('./config.json', { cache: 'no-store' })).json();
  const grip = joints[6];
  if (joints.length !== 7 || !joints.every((j, i) =>
    j.id === i + 1 && j.model && j.name && j.axis.length === 3 &&
    j.axis.every(Number.isFinite) && Math.hypot(...j.axis) > 0 &&
    Number.isFinite(j.length) && j.length > 0 && Number.isFinite(j.min) &&
    Number.isFinite(j.max) && j.max > j.min) ||
    !(grip.min <= grip.openRad && grip.openRad < grip.closedRad &&
      grip.closedRad <= grip.max && grip.max < 1.97)) throw Error();
  start(joints);
} catch {
  message.textContent = '화면 준비 실패, config.json 설정 점검 필요';
  for (const button of [mock, live, replay]) button.disabled = true;
}
