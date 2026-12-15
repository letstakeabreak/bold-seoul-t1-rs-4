import { decodeState } from '../twin/data.js';

export const HOLD_MS = 1000;
export const STALE_MS = 2000;

export function observation(event, joints, now) {
  if (event?.type !== 'state') return null;
  const sample = decodeState(event.motor ?? event.team, joints[6]);
  if (!sample?.values || sample.values.some((v, i) => v < joints[i].min || v > joints[i].max)) return null;
  const age = Number.isFinite(event.age) && event.age >= 0 ? event.age * 1000 : 0;
  // A cached sample's time in the hub is not a new latency measurement.
  const stamp = event.received_at ?? sample.t;
  const elapsed = now - stamp * 1000;
  const delay = !age && Number.isFinite(stamp) && stamp >= 1e9 && elapsed >= 0
    ? Math.round(elapsed) : null;
  return { values: sample.values, age, delay };
}

export class Review {
  constructor(send, locked = false) {
    this.send = send;
    this.locked = locked;
    this.pending = new Map();
    this.hold = null;
    this.busy = null;
    this.subscribed = false;
    this.ready = false;
    this.feedback = '';
    this.stopText = locked ? '승인 잠금 유지, 허브 재개 대기' : '';
  }
  get first() { return this.pending.values().next().value; }
  get available() {
    return this.subscribed && this.ready && !this.locked && !this.busy && !!this.first;
  }
  disconnect() {
    this.ready = this.subscribed = false;
    this.cancel();
    this.pending.clear();
    this.busy = null;
    this.feedback = '';
    if (this.locked) this.stopText = '허브 연결 끊김, 승인 잠금 유지';
  }
  receive(event) {
    const { type, id, channel } = event;
    if (type === 'ready') {
      if (channel === 'subscribe') this.subscribed = true;
      if (channel === 'review') this.ready = true;
    } else if (type === 'pending' && !this.locked && typeof id === 'string' && id &&
               Array.isArray(event.targets) && event.targets.length && !this.pending.has(id)) {
      // Keep only display metadata. Proposed poses never reach the arm renderer.
      this.pending.set(id, { id, steps: event.targets.length, channel });
      if (this.pending.size === 1) this.feedback = '';
    } else if (type === 'approved' || type === 'rejected') {
      if (this.hold?.id === id) this.cancel();
      if (this.busy === id) this.busy = null;
      if (this.pending.delete(id)) this.feedback = type === 'approved' ? '승인 완료' : '거부 완료';
    } else if (['alert', 'stop', 'stopped'].includes(type) || event.stopped === true) {
      this.lock(type === 'alert' ? '감시 경보 수신, 승인 잠금' : '허브 정지 응답 수신, 승인 잠금');
    } else if (type === 'resumed' || type === 'resume') {
      this.locked = false;
      this.stopText = '';
      this.feedback = '허브 재개 응답 수신';
    } else if (type === 'error') {
      this.cancel();
      this.busy = null;
      if (this.locked) this.stopText = '허브 정지 요청 거절, 화면 승인 잠금 유지';
      else this.feedback = '검토 요청 거절';
    }
  }
  begin(source, now) {
    if (this.available && !this.hold) this.hold = { source, now, id: this.first.id };
  }
  cancel(source) {
    if (source === undefined || this.hold?.source === source) this.hold = null;
  }
  tick(now) {
    if (!this.hold) return 0;
    if (!this.available || this.first.id !== this.hold.id) {
      this.cancel();
      return 0;
    }
    const progress = Math.max(0, now - this.hold.now) / HOLD_MS;
    if (progress < 1) return progress;
    this.#decide('approve');
    return 0;
  }
  reject() { this.#decide('reject'); }
  #decide(type) {
    this.cancel();
    if (!this.available) return;
    this.busy = this.first.id;
    this.feedback = '허브 응답 대기';
    if (!this.send({ type, id: this.busy })) this.disconnect();
  }
  lock(message) {
    this.locked = true;
    this.cancel();
    this.busy = null;
    this.pending.clear();
    this.feedback = '';
    this.stopText = message;
  }
  stop() {
    this.lock('정지 요청 전송, 허브 응답 대기');
    if (!this.ready || !this.send({ type: 'stop' })) this.stopText = '정지 전송 실패, 화면 승인 잠금 유지';
  }
}
