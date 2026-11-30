import * as THREE from './vendor/three.module.js';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const buffer = readFileSync(new URL('../产线场景_含机器人_动画.glb', import.meta.url));
const size = buffer.readUInt32LE(12);
const data = JSON.parse(buffer.subarray(20, 20 + size).toString());
const binaryStart = 28 + size;
function values(index) {
  const a = data.accessors[index], view = data.bufferViews[a.bufferView];
  assert.equal(a.componentType, 5126);
  const width = { SCALAR: 1, VEC3: 3, VEC4: 4 }[a.type];
  return Array.from({ length: a.count * width }, (_, n) => buffer.readFloatLE(binaryStart + (view.byteOffset || 0) + (a.byteOffset || 0) + Math.floor(n / width) * (view.byteStride || width * 4) + n % width * 4));
}
const objects = data.nodes.map(n => {
  const o = new THREE.Object3D(); o.name = n.name || '';
  if (n.translation) o.position.fromArray(n.translation);
  if (n.rotation && n.rotation.every(Number.isFinite)) o.quaternion.fromArray(n.rotation);
  if (n.scale) o.scale.fromArray(n.scale);
  return o;
});
data.nodes.forEach((n, i) => (n.children || []).forEach(c => objects[i].add(objects[c])));
const root = new THREE.Group(); data.scenes[0].nodes.forEach(i => root.add(objects[i]));
const animation = data.animations.find(a => a.name === '搬运托盘');
const tracks = animation.channels.map(c => {
  const s = animation.samplers[c.sampler];
  const Track = c.target.path === 'rotation' ? THREE.QuaternionKeyframeTrack : THREE.VectorKeyframeTrack;
  return new Track(objects[c.target.node].uuid + '.' + (c.target.path === 'rotation' ? 'quaternion' : 'position'), values(s.input), values(s.output));
});
const clip = new THREE.AnimationClip(animation.name, -1, tracks);
const initial = [...new Set(animation.channels.map(c => objects[c.target.node]))].map(object => ({ object, position: object.position.clone(), quaternion: object.quaternion.clone(), scale: object.scale.clone() }));
const mixer = new THREE.AnimationMixer(root);
const source = readFileSync(new URL('./app.js', import.meta.url), 'utf8');
const functions = source.slice(source.indexOf('function resetTransport()'), source.indexOf("let latheDoorState"));
let now = 0;
const api = new Function('THREE', 'transportMixer', 'transportClip', 'transportInitial', 'performance', 'requestAnimationFrame', `let transportRunId=0, flowAbort=false; const statusEl={}; ${functions}; return { resetTransport, playTransport };`)(THREE, mixer, clip, initial, { now: () => now }, fn => setImmediate(() => fn(now += 50)));
const tray = root.getObjectByName('托盘');
const trayTrack = tracks.find(t => t.name === tray.uuid + '.position');
for (let run = 0; run < 2; run++) {
  api.resetTransport();
  await api.playTransport();
  assert.ok(tray.position.distanceTo(new THREE.Vector3().fromArray(trayTrack.values.slice(-3))) < 1e-5, 'handoff must preserve final tray position');
  tray.position.x += 0.1;
  const afterHandoff = tray.position.clone(); mixer.update(1);
  assert.ok(tray.position.equals(afterHandoff), 'animation must release tray before conveyor starts');
}
api.resetTransport();
assert.ok(tray.position.equals(initial.find(s => s.object === tray).position));
console.log(`PASS: ${clip.duration}s, ${tracks.length} tracks, handoff, replay and reset`);
