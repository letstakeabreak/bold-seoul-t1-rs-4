import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { observation, Review } from './review.js';
import { actionAt } from './xr.js';

const { joints } = JSON.parse(await readFile(new URL('../twin/config.json', import.meta.url)));
const stamp = 1797305000;
const motor = { t: stamp, joints: { 1: 0.1, 2: -0.7, 3: -1.1, 4: -0.5, 5: 0.3, 6: 0.2, 7: 0.895 } };
const state = { type: 'state', motor };
const item = id => ({ type: 'pending', channel: 'policy', id, targets: [{}, {}] });
function fixture() {
  const sent = [];
  const review = new Review(data => { sent.push(data); return true; });
  for (const channel of ['subscribe','review']) review.receive({ type: 'ready', channel });
  review.receive(item('a'));
  review.receive(item('b'));
  return { review, sent };
}

test('관측값 7개와 수신 지연, 캐시와 상대 시각 구분', () => {
  const now = stamp * 1000 + 175;
  assert.deepEqual(observation(state, joints, now), { values: Object.values(motor.joints), age: 0, delay: 175 });
  assert.equal(observation({ ...state, received_at: stamp + .1 }, joints, now).delay, 75);
  assert.equal(observation({ ...state, age: 1.4 }, joints, now).delay, null);
  assert.equal(observation({ ...state, motor: { ...motor, t: 10 } }, joints, now).delay, null);
  assert.equal(observation(state, joints, now - 500).delay, null);
});
test('관절 누락, 범위 밖, 정책 미리보기 거르기', () => {
  for (const value of [null, 2, NaN]) {
    const sample = { ...motor, joints: { ...motor.joints, 7: value } };
    assert.equal(observation({ type: 'state', motor: sample }, joints, 0), null);
  }
  assert.equal(observation(item('a'), joints, 0), null);
});
test('중복 대기 무시 및 999ms 보류, 1000ms에 같은 ID 한 번만 승인', () => {
  const { review, sent } = fixture();
  review.receive(item('a'));
  assert.equal(review.pending.size, 2);
  assert.deepEqual(review.first, { id: 'a', channel: 'policy', steps: 2 });
  review.begin(1, 450);
  assert.equal(review.tick(1449), .999);
  assert.equal(sent.length, 0);
  review.tick(1450);
  review.tick(4500);
  review.reject();
  assert.deepEqual(sent, [{ type: 'approve', id: 'a' }]);
  review.receive({ type: 'approved', id: 'a' });
  assert.equal(review.first.id, 'b');
  assert.equal(review.hold, null);
});
test('누름 취소와 다른 손의 입력 분리', () => {
  const { review, sent } = fixture();
  review.begin('left', 0);
  review.begin('right', 100);
  review.cancel('right');
  assert.equal(review.tick(550), .55);
  review.cancel('left');
  review.tick(1000);
  assert.deepEqual(sent, []);
});
test('다른 검토자가 처리한 뒤 다음 ID로 승인 이월 금지', () => {
  const { review, sent } = fixture();
  review.begin(1, 0);
  review.receive({ type: 'rejected', id: 'a' });
  review.tick(1000);
  assert.equal(review.first.id, 'b');
  assert.deepEqual(sent, []);
});
test('거부 한 번으로 누름 취소 및 중복 전송 방지', () => {
  const { review, sent } = fixture();
  review.begin(1, 0);
  review.reject();
  review.reject();
  review.tick(1000);
  assert.deepEqual(sent, [{ type: 'reject', id: 'a' }]);
});
test('정지 즉시 전송, 대기 폐기, 오류와 재연결 뒤에도 승인 잠금', () => {
  const { review, sent } = fixture();
  review.begin(1, 0);
  review.stop();
  review.receive({ type: 'error' });
  assert.match(review.stopText, /거절/);
  review.disconnect();
  for (const channel of ['subscribe','review']) review.receive({ type: 'ready', channel });
  review.receive(item('a'));
  review.begin(1, 10);
  review.tick(2000);
  assert.equal(review.pending.size, 0);
  assert.deepEqual(sent, [{ type: 'stop' }]);
  review.receive({ type: 'resumed' });
  review.receive(item('c'));
  assert.equal(review.available, true);
});
test('응답 대기 중에도 정지 가능', () => {
  const { review, sent } = fixture();
  review.reject();
  review.stop();
  assert.deepEqual(sent, [{ type: 'reject', id: 'a' }, { type: 'stop' }]);
});
test('감시 경보와 연결 끊김으로 승인 취소', () => {
  for (const action of ['alert','disconnect']) {
    const { review, sent } = fixture();
    review.begin(1, 0);
    if (action === 'alert') review.receive({ type: 'alert' });
    else review.disconnect();
    review.tick(1500);
    assert.equal(review.available, false);
    assert.deepEqual(sent, []);
  }
});
test('XR 버튼 영역과 16픽셀 간격 구분', () => {
  assert.equal(actionAt(1210, 375), 'approve');
  for (let y = 409; y < 425; y++) assert.equal(actionAt(1210, y), null);
  assert.equal(actionAt(1210, 440), 'reject');
  assert.equal(actionAt(48, 690), 'stop');
  assert.equal(actionAt(650, 400), null);
});
