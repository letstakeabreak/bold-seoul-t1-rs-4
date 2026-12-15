import { decodeState } from './data.js';

// Keep file reads separate from the render loop. Terminating the worker ends polling.
self.onmessage = ({ data: grip }) => {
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
