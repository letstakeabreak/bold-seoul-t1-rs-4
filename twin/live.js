import { decodeState } from './data.js';

// Pending targets are previews only. Never paint them as observed positions.
export function decodeHubMessage(data, grip) {
  if (data?.type !== 'state') return null;
  const state = decodeState(data.motor ?? data.team, grip);
  if (!state) return { error: '상태 형식 오류' };
  if (state.outside) return { error: 'ID 7 표시 범위 밖' };
  return { ...state, modified: Date.now() - (data.age ?? 0) * 1000 };
}

function subscribe(grip) {
  const socket = new WebSocket('ws://' + self.location.host + '/ws');
  socket.onopen = () => socket.send(JSON.stringify({ channel: 'subscribe' }));
  socket.onmessage = ({ data }) => {
    try {
      const state = decodeHubMessage(JSON.parse(data), grip);
      if (state) postMessage(state);
    } catch {
      postMessage({ error: '상태 형식 오류' });
    }
  };
  socket.onclose = () => {
    postMessage({ error: '연결 없음' });
    setTimeout(() => subscribe(grip), 1000);
  };
}

// Keep file reads separate from the render loop. Terminating the worker ends polling.
if (typeof self !== 'undefined') self.onmessage = ({ data: grip }) => {
  if (self.location.port === '8800') {
    subscribe(grip);
    return;
  }
  let pending = false;
  async function read() {
    if (pending) return;
    pending = true;
    try {
      const response = await fetch('./state.json', { cache: 'no-store', signal: AbortSignal.timeout(1800) });
      if (!response.ok) {
        postMessage({ error: response.status === 403 ? '읽기 권한 없음' : '연결 없음' });
        return;
      }
      const state = decodeState(await response.json(), grip);
      if (!state) postMessage({ error: '상태 형식 오류' });
      else if (state.outside) postMessage({ error: 'ID 7 표시 범위 밖' });
      else postMessage({ ...state, modified: Date.parse(response.headers.get('Last-Modified')) });
    } catch (error) {
      postMessage({ error: error instanceof SyntaxError ? '상태 형식 오류' : '연결 없음' });
    } finally {
      pending = false;
    }
  }
  read();
  setInterval(read, 200);
};
