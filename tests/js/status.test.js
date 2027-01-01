import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SensorMeter, sensorState } from '../../web/js/sensors/status.js';

const motion = (rotationRate, accelerationIncludingGravity) => Object.assign(new Event('devicemotion'), { rotationRate, accelerationIncludingGravity });
const R = { alpha: 0, beta: 0, gamma: 0 }, A = { x: 0, y: 9.8, z: 0 }, EMPTY = { alpha: null, beta: null, gamma: null };

test('estado de um sensor: a medir, a funcionar, sem leituras, bloqueado', () => {
  assert.equal(sensorState({ rate: 0, waited: 500 }).state, 'wait');
  assert.deepEqual(sensorState({ rate: 59.7, waited: 500 }), { state: 'ok', rate: 60 });
  assert.equal(sensorState({ rate: 0, waited: 4000 }).state, 'none');
  assert.equal(sensorState({ rate: 0, waited: 500, permission: 'denied' }).state, 'blocked');
  assert.equal(sensorState({ rate: 0, waited: 4000, permission: 'granted' }).state, 'none');
});

test('conta as leituras por segundo de cada sensor, e as vazias não contam', () => {
  const phone = new EventTarget(), m = new SensorMeter(phone, null);
  m.start(0);
  for (let i = 0; i < 60; i++) phone.dispatchEvent(motion(R, A)); // parado (tudo a zero) também é uma leitura
  assert.deepEqual(m.read(1000), { gyro: { state: 'ok', rate: 60 }, accel: { state: 'ok', rate: 60 } });
  for (let i = 0; i < 30; i++) phone.dispatchEvent(motion(EMPTY, A)); // telemóvel sem giroscópio
  assert.deepEqual(m.read(4000), { gyro: { state: 'none', rate: 0 }, accel: { state: 'ok', rate: 10 } });
  m.stop(); phone.dispatchEvent(motion(R, A));
  assert.equal(m.read(5000).gyro.state, 'none');
});

test('sensores bloqueados no Chrome', async () => {
  const m = new SensorMeter(new EventTarget(), { query: async () => ({ state: 'denied' }) });
  m.start(0); await new Promise((r) => setTimeout(r));
  const { gyro, accel } = m.read(1000);
  assert.deepEqual([gyro.state, accel.state], ['blocked', 'blocked']);
});
