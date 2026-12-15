// Run against a fresh local hub. Stand in for the Worker API, without a browser.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';

const config = JSON.parse(await readFile(new URL('../../twin/config.json', import.meta.url)));
const grip = config.joints[6];
const team = {
  type: 'state', t: 10.4, joints: [0.1, 0.2, -1.1, -0.5, 0.3, 0.2],
  gripper: 0.5, enabled: false, fault: null
};
const motor = { t: 10.5, joints: { 1: 0.1, 2: 0.2, 3: -1.1, 4: -0.5, 5: 0.3, 6: 0.2, 7: 1.886 } };
globalThis.self = { location: new URL('http://127.0.0.1:8765/live.js') };
const { decodeHubMessage } = await import('../../twin/live.js');
assert.equal(decodeHubMessage({ type: 'pending', targets: [team] }, grip), null);
assert.equal(decodeHubMessage({ type: 'camera' }, grip), null);
assert.deepEqual(decodeHubMessage({ type: 'state', team }, grip).values, [...team.joints, 0.895]);
assert.equal(decodeHubMessage({ type: 'state', motor }, grip).values[6], 1.886);
assert.equal(decodeHubMessage({ type: 'state', team: {} }, grip).error, '상태 형식 오류');
assert.equal(decodeHubMessage({ type: 'state', motor: { ...motor, joints: { ...motor.joints, 7: 2 } } }, grip).error,
  'ID 7 표시 범위 밖');

const timeout = setTimeout(() => { throw Error('worker timed out'); }, 5000);
const file = Promise.withResolvers();
globalThis.postMessage = file.resolve;
globalThis.fetch = async path => {
  assert.equal(path, './state.json');
  return Response.json(team);
};
globalThis.setInterval = (_, ms) => assert.equal(ms, 200);
self.onmessage({ data: grip });
assert.deepEqual((await file.promise).values, [...team.joints, 0.895]);
console.log('PASS conversions, preview isolation, synthetic file input');

self.location = new URL('http://127.0.0.1:8800/live.js');
const publisher = new WebSocket('ws://127.0.0.1:8800/ws');
await once(publisher, 'open');
async function send(data) {
  publisher.send(JSON.stringify(data));
  const [event] = await once(publisher, 'message');
  return JSON.parse(event.data).type;
}
assert.equal(await send({ channel: 'state' }), 'ready');
assert.equal(await send(team), 'ok');
let subscriber;
globalThis.WebSocket = class extends WebSocket {
  constructor(url) {
    assert.equal(url, 'ws://127.0.0.1:8800/ws');
    super(url);
    subscriber = this;
  }
};
const first = Promise.withResolvers();
globalThis.postMessage = first.resolve;
self.onmessage({ data: grip });
assert.deepEqual((await first.promise).values, [...team.joints, 0.895]);
const next = Promise.withResolvers();
globalThis.postMessage = next.resolve;
assert.equal(await send(motor), 'ok');
assert.deepEqual((await next.promise).values, [...team.joints, 1.886]);
subscriber.onclose = null;
subscriber.close();
publisher.close();
clearTimeout(timeout);
console.log('PASS local WebSocket snapshot and next state, ID 7 = 0.895 and 1.886 rad');
