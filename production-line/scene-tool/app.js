import * as THREE from './vendor/three.module.js';
import { GLTFLoader } from './vendor/GLTFLoader.js';
import { OrbitControls } from './vendor/OrbitControls.js';
import { TransformControls } from './vendor/TransformControls.js';
import { GLTFExporter } from './vendor/GLTFExporter.js';

window.__sceneToolStarted = true;

// 优先使用已完成设备摆放的工作场景；原始模型仍保留作回退参考。
const MODEL_URL = '../产线场景_含机器人_动画.glb';
const POSE_STORAGE_KEY = 'production-line-arm-poses-v11';
const OBJECT_POSE_STORAGE_KEY = 'production-line-object-poses-v1';
const SAFE_SCENE_MIN = new THREE.Vector3(2.7722, -0.0397, -9.1739);
const SAFE_SCENE_MAX = new THREE.Vector3(9.9585, 2.7090, 4.0660);
const USE_COMPATIBILITY_MIRROR = false;
const FRAME_INTERVAL_MS = 1000 / 90;
const DEFAULT_VIEW_DIRECTION = new THREE.Vector3(-1, 0.72, 1).normalize();
const JOINT_NAMES = ['J1_Y', 'J2_Y', 'J3_X', 'J4_X', 'J5_X', 'J6_Y'];
const JOINT_CONTROLS = [
  { name: 'J1_Y', kind: 'position', axis: 'x', min: -8, max: 8, step: 0.01, label: 'J1_Y 横移' },
  { name: 'J2_Y', kind: 'rotation', axis: 'y', min: -180, max: 180, step: 1, label: 'J2_Y' },
  { name: 'J3_X', kind: 'rotation', axis: 'x', min: -180, max: 180, step: 1, label: 'J3_X' },
  { name: 'J4_X', kind: 'rotation', axis: 'x', min: -180, max: 180, step: 1, label: 'J4_X' },
  { name: 'J5_X', kind: 'rotation', axis: 'x', min: -180, max: 180, step: 1, label: 'J5_X' },
  { name: 'J6_Y', kind: 'rotation', axis: 'y', min: -180, max: 180, step: 1, label: 'J6_Y' }
];
const MOVABLE_ROOT_NAMES = ['接驳台', '托盘', '立库', '夹爪台', '数控车床', '视觉检测单元', '加工中心', '桁架机械臂'];
const GRIPPER_HOME_QUATERNION = new THREE.Quaternion();
const GRIPPER_PROCESS_QUATERNION = new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI, 0, 0));
const FLOW_POSES = [
  ['夹爪台', '取得夹爪4'],
  ['托盘取料', '夹取原材料'],
  ['数控车床上料', '把原材料送入数控车床'],
  ['数控车床取料', '从数控车床取出印章'],
  ['视觉检测', '第一次视觉检测'],
  ['加工中心', '放入加工中心'],
  ['加工中心取料', '从加工中心取出印章'],
  ['视觉检测', '第二次视觉检测'],
  ['装配位', '把印章放到印章底座'],
  ['包装位', '夹取包装盒完成包装']
];
const FLOW_STEP_NUMBERS = [5, 6, 7, '9A', 9, 10, '11A', 11, 12, 13];
const COMPACT_FLOW_PHASES = [{ key: '定位' }, { key: '退回' }];
const MACHINE_LOAD_PHASES = [{ key: '定位' }, { key: '伸出' }, { key: '退回' }];
const PACKAGE_FLOW_PHASES = [{ key: '定位' }, { key: '退回' }, { key: '放置' }, { key: '安全退回' }];
let selectedFlowPhase = null;

function flowPhasesFor(index) {
  const task = FLOW_POSES[index]?.[0];
  if (task === '数控车床上料' || task === '加工中心') return MACHINE_LOAD_PHASES;
  if (task === '包装位') return PACKAGE_FLOW_PHASES;
  return COMPACT_FLOW_PHASES;
}

const viewport = document.querySelector('#viewport');
const statusEl = document.querySelector('#load-status');
const progressEl = document.querySelector('#progress span');
const toastEl = document.querySelector('#toast');
const mirrorEl = document.querySelector('#canvas-mirror');

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b0f14);
scene.fog = new THREE.Fog(0x0b0f14, 30, 80);

const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 500);
camera.position.set(-12, 10, 14);

const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.25));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
viewport.prepend(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.screenSpacePanning = true;
controls.addEventListener('end', () => refreshCompatibilityView(40));

const transformControls = new TransformControls(camera, renderer.domElement);
transformControls.setMode('translate');
transformControls.setSpace('world');
transformControls.setTranslationSnap(0.05);
transformControls.setRotationSnap(THREE.MathUtils.degToRad(5));
transformControls.setSize(0.85);
const transformHelper = transformControls.getHelper();
transformHelper.name = '__layout_transform_helper__';
transformHelper.userData.isToolHelper = true;
scene.add(transformHelper);
transformControls.addEventListener('dragging-changed', (event) => {
  controls.enabled = !event.value;
});
transformControls.addEventListener('objectChange', () => {
  updateTransformInputs();
  updateWorldReadout();
  syncInspectionLightRange();
});

scene.add(new THREE.HemisphereLight(0xcfe3ff, 0x34402f, 2.1));
const keyLight = new THREE.DirectionalLight(0xffffff, 2.2);
keyLight.position.set(8, 14, 6);
scene.add(keyLight);
const fillLight = new THREE.DirectionalLight(0x9ac7ff, 1.0);
fillLight.position.set(-9, 7, -8);
scene.add(fillLight);

const grid = new THREE.GridHelper(30, 60, 0x385263, 0x23313d);
grid.material.transparent = true;
grid.material.opacity = 0.62;
scene.add(grid);

const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
const initialTransforms = new Map();
const objectRows = new Map();
let modelRoot = null;
let selected = null;
let axesHelper = null;
let poses = loadStoredPoses();
let objectPoses = loadStoredObjectPoses();
let activeObjectPose = null;
let flowAbort = false;
let toastTimer = null;
let mirrorTimer = null;
let previewInitialState = null;
let layoutModeEnabled = true;
let transportClip = null;
let transportMixer = null;
let transportInitial = [];
let processRunning = false;
let transportRunId = 0;
let inspectionLight = null;
let inspectionBeacon = null;
let inspectionRig = null;
let inspectionEmitterMaterial = null;
let inspectionBeam = null;
let inspectionRangeNode = null;

function resetTransport() {
  transportRunId += 1;
  transportMixer?.stopAllAction();
  for (const state of transportInitial) {
    state.object.position.copy(state.position);
    state.object.quaternion.copy(state.quaternion);
    state.object.scale.copy(state.scale);
  }
}

async function playTransport() {
  if (!transportClip || !transportMixer) throw new Error('缺少搬运托盘动画，无法执行步骤 1–3');
  const runId = ++transportRunId;
  const action = transportMixer.clipAction(transportClip);
  action.reset().setLoop(THREE.LoopOnce, 1);
  action.clampWhenFinished = true;
  action.play();
  transportMixer.update(0);
  await new Promise((resolve, reject) => {
    let previous = performance.now();
    let elapsed = 0;
    function frame(now) {
      if (flowAbort || runId !== transportRunId) {
        reject(new Error('搬运流程已停止'));
        return;
      }
      const delta = Math.min((now - previous) / 1000, 0.1);
      previous = now;
      elapsed += delta;
      transportMixer.update(delta);
      statusEl.textContent = `步骤 1–3　机器人搬运托盘　${Math.min(elapsed, transportClip.duration).toFixed(1)} / ${transportClip.duration.toFixed(1)} 秒`;
      if (elapsed < transportClip.duration) requestAnimationFrame(frame);
      else {
        // stop restores bind poses: preserve the exact last animation frame for handoff.
        const finalState = transportInitial.map(({ object }) => ({
          object, position: object.position.clone(), quaternion: object.quaternion.clone(), scale: object.scale.clone()
        }));
        action.stop();
        for (const state of finalState) {
          state.object.position.copy(state.position);
          state.object.quaternion.copy(state.quaternion);
          state.object.scale.copy(state.scale);
        }
        statusEl.textContent = '步骤 3 完成：托盘交接完成';
        resolve();
      }
    }
    requestAnimationFrame(frame);
  });
}
let latheDoorState = 'closed';
let centerDoorState = 'closed';

function refreshCompatibilityView(delay = 100) {
  if (!USE_COMPATIBILITY_MIRROR) return;
  clearTimeout(mirrorTimer);
  mirrorTimer = setTimeout(() => {
    try {
      renderer.render(scene, camera);
      mirrorEl.src = renderer.domElement.toDataURL('image/jpeg', 0.88);
      mirrorEl.hidden = false;
    } catch (error) {
      console.warn('兼容预览更新失败', error);
    }
  }, delay);
}

function showToast(message, isError = false) {
  clearTimeout(toastTimer);
  toastEl.textContent = message;
  toastEl.classList.toggle('error', isError);
  toastEl.classList.add('show');
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2600);
}

function resize() {
  const width = viewport.clientWidth;
  const height = viewport.clientHeight;
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}

window.addEventListener('resize', resize);
resize();

let lastRenderAt = 0;
function animate(now = 0) {
  requestAnimationFrame(animate);
  if (now - lastRenderAt < FRAME_INTERVAL_MS) return;
  lastRenderAt = now;
  controls.update();
  renderer.render(scene, camera);
  updateWorldReadout();
}
animate();

function fitObject(object = modelRoot) {
  if (!object) return;
  let box = new THREE.Box3().setFromObject(object);
  let sphere = box.getBoundingSphere(new THREE.Sphere());
  const finiteSphere = sphere.center.toArray().every(Number.isFinite) && Number.isFinite(sphere.radius) && sphere.radius > 0;
  if (!finiteSphere) {
    if (object === modelRoot) {
      box = new THREE.Box3(SAFE_SCENE_MIN.clone(), SAFE_SCENE_MAX.clone());
      sphere = box.getBoundingSphere(new THREE.Sphere());
    } else {
      const center = object.getWorldPosition(new THREE.Vector3());
      sphere = new THREE.Sphere(center, 1.25);
      box = new THREE.Box3().setFromCenterAndSize(center, new THREE.Vector3(2.5, 2.5, 2.5));
    }
  }
  const distance = sphere.radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2));
  const direction = DEFAULT_VIEW_DIRECTION.clone();
  camera.position.copy(sphere.center).add(direction.multiplyScalar(distance * 0.78));
  camera.near = Math.max(0.01, distance / 1000);
  camera.far = Math.max(100, distance * 12);
  camera.updateProjectionMatrix();
  controls.target.copy(sphere.center);
  controls.update();
  viewport.dataset.sceneBounds = JSON.stringify({
    min: box.min.toArray(),
    max: box.max.toArray(),
    center: sphere.center.toArray(),
    radius: sphere.radius,
    camera: camera.position.toArray()
  });
  refreshCompatibilityView(180);
}

function saveInitialTransforms(root) {
  root.traverse((object) => {
    initialTransforms.set(object.uuid, {
      position: object.position.clone(),
      quaternion: object.quaternion.clone(),
      scale: object.scale.clone()
    });
  });
}

function findByName(name) {
  let found = null;
  modelRoot?.traverse((object) => {
    if (!found && object.name === name) found = object;
  });
  return found;
}

function objectPath(object) {
  const parts = [];
  let current = object;
  while (current && current !== scene) {
    parts.unshift(current.name || current.type);
    current = current.parent;
  }
  return parts.join(' / ');
}

function movableRootFor(object) {
  let current = object;
  while (current && current !== modelRoot) {
    if (MOVABLE_ROOT_NAMES.includes(current.name)) return current;
    current = current.parent;
  }
  return null;
}

function updateTransformHandle() {
  if (activeObjectPose?.object && selected === activeObjectPose.object) {
    transformControls.attach(selected);
    return;
  }
  const root = selected && movableRootFor(selected);
  if (layoutModeEnabled && root && selected === root) transformControls.attach(root);
  else transformControls.detach();
}

function selectObject(object, switchTab = true, forceExact = false) {
  if (!object || object === axesHelper) return;
  if (layoutModeEnabled && !forceExact) object = movableRootFor(object) || object;
  selected = object;
  for (const row of objectRows.values()) row.classList.remove('selected');
  objectRows.get(object.uuid)?.classList.add('selected');
  document.querySelector('#selected-name').textContent = object.name || object.type;
  document.querySelector('#selected-path').textContent = objectPath(object);
  updateTransformInputs();
  updateAxes();
  updateTransformHandle();
  const targetSelect = document.querySelector('#layout-target');
  if (MOVABLE_ROOT_NAMES.includes(object.name)) targetSelect.value = object.name;
  refreshCompatibilityView();
  if (switchTab) activateTab('transform');
}

function clearSelection() {
  selected = null;
  activeObjectPose = null;
  for (const row of objectRows.values()) row.classList.remove('selected');
  transformControls.detach();
  updateAxes();
  updateTransformInputs();
  updateWorldReadout();
  document.querySelector('#selected-name').textContent = '尚未选择';
  document.querySelector('#selected-path').textContent = '请点击场景中的模型进行选择';
  document.querySelector('#object-pose-editor').hidden = true;
  refreshCompatibilityView();
}

function updateAxes() {
  if (axesHelper?.parent) axesHelper.parent.remove(axesHelper);
  axesHelper = null;
  if (!selected || !document.querySelector('#show-axes').checked) return;
  axesHelper = new THREE.AxesHelper(0.65);
  axesHelper.name = '__local_axes_helper__';
  axesHelper.userData.isToolHelper = true;
  axesHelper.renderOrder = 999;
  axesHelper.material.depthTest = false;
  if (MOVABLE_ROOT_NAMES.includes(selected.name)) {
    const box = new THREE.Box3().setFromObject(selected);
    const center = box.getCenter(new THREE.Vector3());
    axesHelper.position.set(center.x, box.min.y + 0.03, center.z);
    selected.getWorldQuaternion(axesHelper.quaternion);
    scene.add(axesHelper);
  } else {
    selected.add(axesHelper);
  }
}

function updateTransformInputs() {
  const groups = [
    ['#position-inputs', selected?.position, 4],
    ['#rotation-inputs', selected?.rotation, 2]
  ];
  for (const [selector, source, digits] of groups) {
    document.querySelectorAll(`${selector} input`).forEach((input) => {
      input.disabled = !selected;
      if (!selected) input.value = '';
      else {
        const value = selector.includes('rotation')
          ? THREE.MathUtils.radToDeg(source[input.dataset.axis])
          : source[input.dataset.axis];
        input.value = value.toFixed(digits);
      }
    });
  }
}

function updateWorldReadout() {
  const output = document.querySelector('#world-position');
  if (!selected) {
    output.value = 'X 0.000　Y 0.000　Z 0.000';
    return;
  }
  const world = selected.getWorldPosition(new THREE.Vector3());
  output.value = `X ${world.x.toFixed(3)}　Y ${world.y.toFixed(3)}　Z ${world.z.toFixed(3)}`;
}

function buildTree(root) {
  objectRows.clear();
  const container = document.querySelector('#scene-tree');
  container.replaceChildren();
  const rootList = document.createElement('ul');

  function makeNode(object, depth) {
    const item = document.createElement('li');
    item.className = `tree-node ${depth > 1 ? 'collapsed' : ''}`;
    item.dataset.name = (object.name || object.type).toLocaleLowerCase('zh-CN');

    const row = document.createElement('div');
    row.className = 'tree-row';
    objectRows.set(object.uuid, row);

    const toggle = document.createElement('button');
    toggle.className = 'tree-toggle';
    toggle.type = 'button';
    toggle.textContent = object.children.length ? '▾' : '·';
    toggle.disabled = !object.children.length;
    toggle.addEventListener('click', () => {
      item.classList.toggle('collapsed');
      toggle.textContent = item.classList.contains('collapsed') ? '▸' : '▾';
    });

    const label = document.createElement('button');
    label.className = 'tree-label';
    label.type = 'button';
    label.textContent = object.name || object.type;
    label.title = objectPath(object);
    label.addEventListener('click', () => selectObject(object));

    row.append(toggle, label);
    item.append(row);
    if (object.children.length) {
      const list = document.createElement('ul');
      object.children.filter((child) => !child.userData.isToolHelper).forEach((child) => list.append(makeNode(child, depth + 1)));
      item.append(list);
    }
    return item;
  }

  rootList.append(makeNode(root, 0));
  container.append(rootList);
}

function filterTree(query) {
  const normalized = query.trim().toLocaleLowerCase('zh-CN');
  document.querySelectorAll('.tree-node').forEach((node) => node.classList.remove('filtered-out'));
  if (!normalized) return;
  document.querySelectorAll('.tree-node').forEach((node) => {
    const selfMatch = node.dataset.name.includes(normalized);
    const descendantMatch = [...node.querySelectorAll(':scope .tree-node')].some((child) => child.dataset.name.includes(normalized));
    node.classList.toggle('filtered-out', !selfMatch && !descendantMatch);
    if (selfMatch || descendantMatch) node.classList.remove('collapsed');
  });
}

function activateTab(name) {
  document.querySelectorAll('.tab').forEach((tab) => tab.classList.toggle('active', tab.dataset.tab === name));
  document.querySelectorAll('.panel').forEach((panel) => panel.classList.toggle('active', panel.dataset.panel === name));
}

function populateLayoutTargets() {
  const select = document.querySelector('#layout-target');
  select.replaceChildren();
  for (const name of MOVABLE_ROOT_NAMES) {
    if (!findByName(name)) continue;
    const option = document.createElement('option');
    option.value = name;
    option.textContent = name;
    select.append(option);
  }
  select.value = '桁架机械臂';
}

function setRootWorldXZ(name, x, z) {
  const object = findByName(name);
  if (!object) return;
  const current = object.getWorldPosition(new THREE.Vector3());
  setWorldPosition(object, new THREE.Vector3(x, current.y, z));
}

function placePalletAtConveyor() {
  const pallet = findByName('托盘');
  if (!pallet) return;
  setWorldPosition(pallet, worldPoint('对象001', [0, 0.08, 0]));
  selectObject(pallet, false);
  showToast('托盘已移动到接驳台交接位置');
}

function applyRecommendedLayout() {
  setRootWorldXZ('接驳台', 4.20, -5.10);
  setRootWorldXZ('视觉检测单元', 4.25, -6.55);
  setRootWorldXZ('夹爪台', 4.25, -7.85);
  setRootWorldXZ('数控车床', 7.55, -4.95);
  setRootWorldXZ('加工中心', 7.70, -7.55);
  placePalletAtConveyor();
  if (modelRoot) previewInitialState = captureQuickPreviewState();
  fitObject(modelRoot);
  showToast('已应用推荐靠拢布局，可继续用鼠标微调');
}

function restoreInitialLayout() {
  for (const name of MOVABLE_ROOT_NAMES) {
    const object = findByName(name);
    const initial = object && initialTransforms.get(object.uuid);
    if (!object || !initial) continue;
    object.position.copy(initial.position);
    object.quaternion.copy(initial.quaternion);
    object.scale.copy(initial.scale);
  }
  updateTransformInputs();
  if (modelRoot) previewInitialState = captureQuickPreviewState();
  fitObject(modelRoot);
  showToast('已恢复全部设备的初始布局');
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function serializeTransform(object) {
  return {
    name: object.name,
    path: objectPath(object),
    position: object.position.toArray(),
    quaternion: object.quaternion.toArray(),
    scale: object.scale.toArray()
  };
}

function changedTransforms() {
  const result = [];
  modelRoot?.traverse((object) => {
    const initial = initialTransforms.get(object.uuid);
    if (!initial || object.userData.isToolHelper) return;
    if (!object.position.equals(initial.position) || !object.quaternion.equals(initial.quaternion) || !object.scale.equals(initial.scale)) {
      result.push(serializeTransform(object));
    }
  });
  return result;
}

function loadStoredPoses() {
  try {
    const stored = JSON.parse(localStorage.getItem(POSE_STORAGE_KEY) || '{}');
    for (const pose of Object.values(stored)) {
      if (pose.joints?.J1_X && !pose.joints.J1_Y) {
        pose.joints.J1_Y = pose.joints.J1_X;
        delete pose.joints.J1_X;
      }
    }
    return stored;
  }
  catch { return {}; }
}

function storePoses() {
  localStorage.setItem(POSE_STORAGE_KEY, JSON.stringify(poses));
  renderPoseList();
}

function captureArmPose() {
  const joints = {};
  for (const name of JOINT_NAMES) {
    const joint = findByName(name);
    if (!joint) throw new Error(`找不到关节 ${name}`);
    joints[name] = {
      position: joint.position.toArray(),
      quaternion: joint.quaternion.toArray()
    };
  }
  return { savedAt: new Date().toISOString(), joints };
}

function loadStoredObjectPoses() {
  try { return JSON.parse(localStorage.getItem(OBJECT_POSE_STORAGE_KEY) || '{}'); }
  catch { return {}; }
}

function storeObjectPoses() {
  localStorage.setItem(OBJECT_POSE_STORAGE_KEY, JSON.stringify(objectPoses));
  renderFlowSteps();
}

function flowPhaseName(index, phaseKey) {
  const step = FLOW_STEP_NUMBERS[index] ?? index + 5;
  const task = FLOW_POSES[index]?.[0] || `工序${index + 1}`;
  const contactLabel = ['夹爪台', '托盘取料', '数控车床取料', '加工中心取料', '包装位'].includes(task)
    ? '夹取'
    : task === '视觉检测' ? '夹取或放置' : '放置';
  const phase = phaseKey === '接触' ? contactLabel : phaseKey;
  return `步骤${step} ${task}｜${phase}`;
}

function objectPoseSpecsFor(index) {
  const task = FLOW_POSES[index]?.[0];
  const step = FLOW_STEP_NUMBERS[index];
  const prefix = `步骤${step} ${task}`;
  if (task === '夹爪台') return [{ key: `${prefix}｜夹爪安装位姿`, label: '夹爪安装位姿', objectName: '夹爪4', parentName: 'J6_Y', offset: [0, -0.10, 0] }];
  if (task === '托盘取料') return [{ key: `${prefix}｜原材料夹持位姿`, label: '原材料夹持位姿', objectName: '原材料', parentName: '夹爪4', offset: [0, -0.12, 0] }];
  if (task === '数控车床取料' || task === '加工中心取料') return [{ key: `${prefix}｜印章夹持位姿`, label: '印章夹持位姿', objectName: '印章成品', parentName: '夹爪4', offset: [0, -0.12, 0] }];
  if (task === '视觉检测') return [
    { key: `${prefix}｜印章检测位姿`, label: '印章检测位姿', objectName: '印章成品', parentName: '夹爪4', offset: [0, -0.12, 0] },
    { key: `${prefix}｜检测灯发光节点位姿`, label: '检测灯发光节点位姿', objectName: '视觉检测发光节点', parentName: '产线', offset: [0, 0, 0] },
    { key: `${prefix}｜检测灯发光范围`, label: '检测灯发光范围', objectName: '视觉检测发光范围', parentName: '视觉检测发光节点', offset: [0, 0, 0] }
  ];
  if (task === '加工中心' || task === '装配位') return [{ key: `${prefix}｜印章放置位姿`, label: '印章放置位姿', objectName: '印章成品', parentName: '夹爪4', offset: [0, -0.12, 0] }];
  if (task === '包装位') return [
    { key: `${prefix}｜包装盒夹持位姿`, label: '包装盒夹持位姿', objectName: '包装盒', parentName: '夹爪4', offset: [0, -0.10, 0] },
    { key: `${prefix}｜包装盒放置位姿`, label: '包装盒放置位姿', objectName: '包装盒', parentName: '夹爪4', offset: [0, -0.10, 0] }
  ];
  return [];
}

function applyStoredObjectPose(object, key, fallbackOffset = [0, 0, 0]) {
  const pose = objectPoses[key];
  if (pose) {
    object.position.fromArray(pose.position);
    object.quaternion.fromArray(pose.quaternion);
    if (pose.scale) object.scale.fromArray(pose.scale);
  } else {
    object.position.fromArray(fallbackOffset);
  }
}

async function attachUsingObjectPose(parent, object, spec, fallbackOffset, fallbackQuaternion = null, duration = 420) {
  const pose = spec && objectPoses[spec.key];
  const position = pose ? new THREE.Vector3().fromArray(pose.position) : new THREE.Vector3(...fallbackOffset);
  const quaternion = pose ? new THREE.Quaternion().fromArray(pose.quaternion) : fallbackQuaternion;
  await attachSmooth(parent, object, position, quaternion, duration);
  if (pose?.scale) object.scale.fromArray(pose.scale);
}

function createReferenceCylinder(parent, key) {
  const existing = findByName(`基准圆柱_${key}`);
  if (existing) return existing;
  const cylinder = new THREE.Mesh(
    new THREE.CylinderGeometry(0.07, 0.07, 0.24, 24),
    new THREE.MeshStandardMaterial({ color: 0xffb347, roughness: 0.45, metalness: 0.1, transparent: true, opacity: 0.82 })
  );
  cylinder.name = `基准圆柱_${key}`;
  cylinder.userData.isCalibrationReference = true;
  parent.add(cylinder);
  return cylinder;
}

async function beginObjectPoseEditing(spec, useCylinder = false) {
  if (processRunning) return showToast('请先停止当前流程');
  if (spec.objectName === '视觉检测发光节点' || spec.objectName === '视觉检测发光范围') ensureInspectionEffect();
  const parent = findByName(spec.parentName);
  if (!parent) return showToast(`找不到父节点：${spec.parentName}`, true);
  if (spec.parentName === '夹爪4') await ensureDebugGripperAttached();
  let object = useCylinder ? null : findByName(spec.objectName);
  if (!object) object = createReferenceCylinder(parent, spec.key);
  if (object.parent !== parent) parent.attach(object);
  if (spec.objectName === '视觉检测发光节点' && !objectPoses[spec.key]) {
    setWorldPosition(object, worldPoint('Box012', [0, 0.42, 0]));
  } else if (spec.objectName === '视觉检测发光范围') {
    // 范围节点的原点就是光源焦点；只读取保存的缩放，避免旧位置把光束移离焦点。
    const pose = objectPoses[spec.key];
    object.position.set(0, 0, 0);
    object.quaternion.identity();
    if (pose?.scale) object.scale.fromArray(pose.scale);
    else object.scale.set(1, 1, 1);
    if (inspectionBeam) {
      inspectionBeam.visible = true;
      inspectionBeam.material.opacity = 0.24;
    }
  } else {
    applyStoredObjectPose(object, spec.key, spec.offset);
  }
  activeObjectPose = { spec, object };
  selectObject(object, true, true);
  transformControls.setMode('translate');
  document.querySelectorAll('[data-transform-mode]').forEach((item) => item.classList.toggle('active', item.dataset.transformMode === 'translate'));
  document.querySelector('#object-pose-editor').hidden = false;
  document.querySelector('#object-pose-key').textContent = `${spec.label}${object.userData.isCalibrationReference ? '（基准圆柱）' : ''}`;
  showToast(`正在调节：${spec.label}。可用鼠标手柄移动或旋转后保存`);
}

function syncInspectionLightRange() {
  if (!inspectionLight || !inspectionBeam || !inspectionRangeNode) return;
  const lengthScale = Math.max(0.05, Math.abs(inspectionRangeNode.scale.y));
  // 光束宽度按锥面比例随长度自动变化，不提供独立的宽度调节。
  inspectionRangeNode.scale.x = lengthScale;
  inspectionRangeNode.scale.z = lengthScale;
  const widthScale = lengthScale;
  inspectionLight.distance = 6.5 * lengthScale;
  inspectionLight.angle = Math.atan2(0.34 * widthScale, 2.4 * lengthScale);
}

function applyStoredInspectionRangePose(lampPoseKey) {
  if (!inspectionRangeNode || !lampPoseKey) return;
  const rangeKey = lampPoseKey.replace('检测灯发光节点位姿', '检测灯发光范围');
  const pose = objectPoses[rangeKey];
  // 范围节点原点固定在光源焦点，播放时只恢复用户保存的长度缩放。
  inspectionRangeNode.position.set(0, 0, 0);
  inspectionRangeNode.quaternion.identity();
  if (pose?.scale) inspectionRangeNode.scale.fromArray(pose.scale);
  else inspectionRangeNode.scale.set(1, 1, 1);
  syncInspectionLightRange();
}

function saveActiveObjectPose() {
  if (!activeObjectPose?.object) return showToast('请先选择一个物体位姿节点', true);
  const { spec, object } = activeObjectPose;
  objectPoses[spec.key] = {
    savedAt: new Date().toISOString(),
    position: object.position.toArray(),
    quaternion: object.quaternion.toArray(),
    scale: object.scale.toArray()
  };
  if (spec.objectName === '视觉检测发光范围') syncInspectionLightRange();
  storeObjectPoses();
  showToast(`已保存物体位姿：${spec.label}`);
}

async function selectFlowPhase(index, phaseKey) {
  const name = flowPhaseName(index, phaseKey);
  selectedFlowPhase = name;
  document.querySelector('#pose-name').value = name;
  renderFlowSteps(index);
  if (index > 0) await ensureDebugGripperAttached();
  if (poses[name]) {
    await animateToPose(poses[name]);
    showToast(`已应用：${name}。调整后可再次保存覆盖`);
  } else {
    showToast(`已选择：${name}。请调整关节后保存当前姿态`);
  }
}

function renderPoseList() {
  const list = document.querySelector('#pose-list');
  const entries = Object.entries(poses);
  list.replaceChildren();
  if (!entries.length) {
    const empty = document.createElement('div');
    empty.className = 'pose-empty';
    empty.textContent = '尚未保存姿态。先调整机械臂关节，再保存第一个关键姿态。';
    list.append(empty);
  } else {
    entries.forEach(([name, pose]) => {
      const item = document.createElement('div');
      item.className = 'pose-item';
      const title = document.createElement('strong');
      title.textContent = `${name}${pose.source === 'auto' ? '（初始估计）' : ''}`;
      const apply = document.createElement('button');
      apply.type = 'button';
      apply.textContent = '应用';
      apply.addEventListener('click', () => animateToPose(pose));
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'delete';
      remove.textContent = '删除';
      remove.addEventListener('click', () => {
        delete poses[name];
        storePoses();
      });
      item.append(title, apply, remove);
      list.append(item);
    });
  }
  renderFlowSteps();
}

function jointControlValue(joint, config) {
  return config.kind === 'position'
    ? joint.position[config.axis]
    : THREE.MathUtils.radToDeg(joint.rotation[config.axis]);
}

function syncJointControlValues() {
  document.querySelectorAll('.joint-row').forEach((row) => {
    const joint = findByName(row.dataset.joint);
    const config = JOINT_CONTROLS.find((entry) => entry.name === row.dataset.joint);
    if (!joint || !config) return;
    const value = jointControlValue(joint, config);
    row.querySelector('input[type="range"]').value = String(THREE.MathUtils.clamp(value, config.min, config.max));
    row.querySelector('input[type="number"]').value = value.toFixed(config.kind === 'position' ? 3 : 1);
  });
}

function renderJointControls() {
  const container = document.querySelector('#joint-controls');
  container.replaceChildren();
  for (const config of JOINT_CONTROLS) {
    const { name } = config;
    const joint = findByName(name);
    if (!joint) continue;
    const value = jointControlValue(joint, config);
    const row = document.createElement('div');
    row.className = 'joint-row';
    row.dataset.joint = name;

    const select = document.createElement('button');
    select.type = 'button';
    select.textContent = config.label;
    select.title = `选择 ${name}`;
    select.addEventListener('click', () => selectObject(joint, false, true));

    const range = document.createElement('input');
    range.type = 'range';
    range.min = String(config.min);
    range.max = String(config.max);
    range.step = String(config.step);
    range.value = String(THREE.MathUtils.clamp(value, config.min, config.max));
    range.setAttribute('aria-label', config.kind === 'position' ? `${name} 横移滑杆` : `${name} 角度滑杆`);

    const number = document.createElement('input');
    number.type = 'number';
    number.min = String(config.kind === 'position' ? -10 : -360);
    number.max = String(config.kind === 'position' ? 10 : 360);
    number.step = String(config.kind === 'position' ? 0.001 : 0.1);
    number.value = value.toFixed(config.kind === 'position' ? 3 : 1);
    number.setAttribute('aria-label', config.kind === 'position' ? `${name} 横移` : `${name} 角度`);

    const applyDegrees = (value) => {
      const normalized = Number(value);
      if (!Number.isFinite(normalized)) return;
      if (config.kind === 'position') joint.position[config.axis] = normalized;
      else joint.rotation[config.axis] = THREE.MathUtils.degToRad(normalized);
      range.value = String(THREE.MathUtils.clamp(normalized, config.min, config.max));
      number.value = normalized.toFixed(config.kind === 'position' ? 3 : 1);
      if (selected === joint) updateTransformInputs();
    };
    range.addEventListener('input', () => applyDegrees(range.value));
    number.addEventListener('change', () => applyDegrees(number.value));
    row.append(select, range, number);
    container.append(row);
  }
}

function renderFlowSteps(activeIndex = -1) {
  const list = document.querySelector('#flow-steps');
  list.replaceChildren();
  FLOW_POSES.forEach(([poseName, description], index) => {
    const item = document.createElement('li');
    const flowPhases = flowPhasesFor(index);
    const phaseNames = flowPhases.map((phase) => flowPhaseName(index, phase.key));
    const savedCount = phaseNames.filter((name) => Boolean(poses[name])).length;
    item.className = index === activeIndex ? 'active' : savedCount === flowPhases.length ? 'ready' : 'missing';
    const text = document.createElement('span');
    text.className = 'flow-step-title';
    text.textContent = `步骤 ${FLOW_STEP_NUMBERS[index]}　${description}（关键姿态 ${savedCount}/${flowPhases.length}）`;
    const phases = document.createElement('div');
    phases.className = 'flow-phase-buttons';
    flowPhases.forEach((phase, phaseIndex) => {
      const name = flowPhaseName(index, phase.key);
      const button = document.createElement('button');
      button.type = 'button';
      const label = phase.key === '接触' ? name.split('｜').pop() : phase.key;
      button.textContent = `${['①', '②', '③', '④'][phaseIndex]} ${label}${poses[name] ? ' ✓' : ''}`;
      button.classList.toggle('selected', selectedFlowPhase === name);
      button.addEventListener('click', () => selectFlowPhase(index, phase.key));
      phases.append(button);
    });
    const action = document.createElement('button');
    action.type = 'button';
    action.className = 'flow-material-action';
    action.textContent = poseName === '视觉检测' ? '测试检测灯（保持夹取）' : '执行物料动作';
    action.addEventListener('click', () => {
      if (poseName === '视觉检测') {
        const lampSpec = objectPoseSpecsFor(index).find((spec) => spec.label === '检测灯发光节点位姿');
        return playInspectionEffect(1500, lampSpec?.key);
      }
      return runSingleAction(index);
    });
    item.append(text, phases, action);
    const machine = poseName === '数控车床上料' || poseName === '数控车床取料'
      ? 'lathe'
      : poseName === '加工中心' || poseName === '加工中心取料' ? 'center' : null;
    if (machine) {
      const doors = document.createElement('div');
      doors.className = 'flow-door-buttons';
      const machineLabel = machine === 'lathe' ? '车床门' : '加工中心门';
      for (const [open, label] of [[true, `打开${machineLabel}`], [false, `关闭${machineLabel}`]]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.addEventListener('click', () => runDoorControl(machine, open));
        doors.append(button);
      }
      item.append(doors);
    }
    const objectSpecs = objectPoseSpecsFor(index);
    if (objectSpecs.length) {
      const objectButtons = document.createElement('div');
      objectButtons.className = 'flow-object-buttons';
      objectSpecs.forEach((spec) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = `${spec.label}${objectPoses[spec.key] ? ' ✓' : ''}`;
        button.addEventListener('click', () => beginObjectPoseEditing(spec));
        objectButtons.append(button);
      });
      item.append(objectButtons);
    }
    list.append(item);
  });
}

async function runSingleStep(index) {
  if (processRunning) return showToast('请先停止当前完整流程');
  const entry = FLOW_POSES[index];
  if (!entry || !poses[entry[0]]) return showToast(`请先配置姿态：${entry?.[0] || ''}`, true);
  flowAbort = false;
  renderFlowSteps(index);
  const targets = {
    '夹爪台': ['夹爪4顶', [0, 0.03, 0], 0.35],
    '托盘取料': ['原材料', [0, 0.06, 0], 0.25],
    '数控车床上料': ['紧固装置', [0.20, -0.10, 0.40], 0.35],
    '数控车床取料': ['紧固装置', [0.20, -0.10, 0.40], 0.35],
    '视觉检测': ['Box012', [0, -0.22, 0], 0.08],
    '加工中心': ['印章目标位置', [0, -0.08, 0], 0.20],
    '加工中心取料': ['印章目标位置', [0, -0.08, 0], 0.20],
    '装配位': ['印章底座', [0, 0.06, 0], 0.35],
    '包装位': ['包装盒', [0, 0.06, 0], 0.30]
  };
  try {
    if (index > 0) await ensureDebugGripperAttached();
    await usePoseIfAvailable(entry[0]);
    const target = targets[entry[0]];
    const manualGripperPose = entry[0] === '夹爪台' && poses[entry[0]]?.source !== 'auto';
    if (target && !manualGripperPose) await moveArmWithApproach(worldPoint(target[0], target[1]), target[2]);
    showToast(`已单步完成：${entry[1]}`);
  } catch (error) { showToast(error.message, true); }
  finally { renderFlowSteps(); }
}

function animateToPose(pose, duration = 1100) {
  const tracks = [];
  for (const name of JOINT_NAMES) {
    const joint = findByName(name);
    const target = pose.joints?.[name];
    if (!joint || !target) continue;
    tracks.push({
      joint,
      startPosition: joint.position.clone(),
      startQuaternion: joint.quaternion.clone(),
      endPosition: new THREE.Vector3().fromArray(target.position),
      endQuaternion: new THREE.Quaternion().fromArray(target.quaternion)
    });
  }
  if (!tracks.length) return Promise.reject(new Error('姿态中没有可用关节数据'));
  return new Promise((resolve) => {
    const start = performance.now();
    function frame(now) {
      const raw = Math.min(1, (now - start) / duration);
      const eased = raw < .5 ? 2 * raw * raw : 1 - Math.pow(-2 * raw + 2, 2) / 2;
      tracks.forEach((track) => {
        track.joint.position.lerpVectors(track.startPosition, track.endPosition, eased);
        track.joint.quaternion.slerpQuaternions(track.startQuaternion, track.endQuaternion, eased);
      });
      if (raw < 1 && !flowAbort) requestAnimationFrame(frame);
      else {
        syncJointControlValues();
        refreshCompatibilityView(0);
        resolve();
      }
    }
    requestAnimationFrame(frame);
  });
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function ensureInspectionEffect() {
  if (!inspectionRig) {
    inspectionRig = new THREE.Group();
    inspectionRig.name = '视觉检测发光节点';
    inspectionRig.userData.isInspectionLightNode = true;

    inspectionEmitterMaterial = new THREE.MeshStandardMaterial({
      color: 0x55ccff,
      emissive: 0x55ccff,
      emissiveIntensity: 0.35,
      roughness: 0.28,
      metalness: 0.15,
      transparent: true,
      opacity: 0.92
    });
    inspectionBeacon = new THREE.Mesh(new THREE.ConeGeometry(0.085, 0.22, 24), inspectionEmitterMaterial);
    inspectionBeacon.name = '视觉检测聚光灯发光体';
    // ConeGeometry 的尖端在局部 +Y；不旋转时尖端与光源原点重合，锥口朝局部 -Y。
    inspectionBeacon.position.set(0, -0.11, 0);
    inspectionRig.add(inspectionBeacon);

    const beamMaterial = new THREE.MeshBasicMaterial({
      color: 0x55ccff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide
    });
    // 光束从发光节点沿局部 -Y 方向射出，长度约 2.4 个场景单位。
    inspectionRangeNode = new THREE.Group();
    inspectionRangeNode.name = '视觉检测发光范围';
    inspectionRangeNode.userData.isInspectionLightRange = true;
    inspectionRig.add(inspectionRangeNode);

    inspectionBeam = new THREE.Mesh(new THREE.ConeGeometry(0.34, 2.4, 32, 1, true), beamMaterial);
    inspectionBeam.name = '视觉检测聚光灯锥形光束';
    // 光束尖端在发光节点原点，锥口朝局部 -Y，和 SpotLight 完全重合。
    inspectionBeam.position.set(0, -1.2, 0);
    inspectionBeam.visible = false;
    inspectionRangeNode.add(inspectionBeam);

    const target = new THREE.Object3D();
    target.name = '视觉检测聚光灯目标';
    target.position.set(0, -1, 0);
    inspectionRig.add(target);

    const beamAngle = Math.atan2(0.34, 2.4);
    inspectionLight = new THREE.SpotLight(0x55ccff, 0, 6.5, beamAngle, 0.42, 1.4);
    inspectionLight.name = '视觉检测聚光灯';
    inspectionLight.position.set(0, 0, 0);
    inspectionLight.target = target;
    inspectionRig.add(inspectionLight);

    (modelRoot || scene).add(inspectionRig);
    inspectionRig.position.copy(worldPoint('Box012', [0, 0.42, 0]));
    syncInspectionLightRange();
  }
}

function setInspectionEffectLevel(level) {
  if (!inspectionLight || !inspectionBeacon) return;
  inspectionLight.intensity = level * 7.5;
  // 发光节点本体始终可见，便于在场景中选中并调节位姿。
  inspectionBeacon.visible = true;
  inspectionBeacon.material.opacity = 0.92;
  if (inspectionEmitterMaterial) inspectionEmitterMaterial.emissiveIntensity = 0.35 + level * 1.2;
  inspectionBeacon.scale.setScalar(1);
  if (inspectionBeam) {
    inspectionBeam.visible = level > 0.01;
    inspectionBeam.material.opacity = level * 0.24;
  }
}

function playInspectionEffect(duration = 1500, lampPoseKey = null) {
  ensureInspectionEffect();
  if (lampPoseKey && inspectionRig) {
    if (objectPoses[lampPoseKey]) applyStoredObjectPose(inspectionRig, lampPoseKey, [0, 0, 0]);
    else inspectionRig.position.copy(worldPoint('Box012', [0, 0.42, 0]));
    applyStoredInspectionRangePose(lampPoseKey);
  }
  statusEl.textContent = '视觉检测中：夹爪保持物料，检测灯已开启';
  return new Promise((resolve) => {
    const started = performance.now();
    function frame(now) {
      const raw = Math.min(1, (now - started) / duration);
      // 检测期间保持固定亮度，结束后一次性关闭光束和聚光灯。
      setInspectionEffectLevel(1);
      if (raw < 1 && !flowAbort) requestAnimationFrame(frame);
      else {
        setInspectionEffectLevel(0);
        resolve();
      }
    }
    requestAnimationFrame(frame);
  });
}

function captureQuickPreviewState() {
  const names = ['托盘', '原材料', '印章成品', '包装盒', '夹爪4', '门', '左门', '右门'];
  const state = {};
  for (const name of names) {
    const object = findByName(name);
    if (!object) continue;
    state[name] = {
      object,
      parent: object.parent,
      position: object.position.clone(),
      quaternion: object.quaternion.clone(),
      scale: object.scale.clone(),
      visible: object.visible
    };
  }
  return state;
}

function resetQuickPreview() {
  if (!previewInitialState) return;
  flowAbort = true;
  resetTransport();
  for (const state of Object.values(previewInitialState)) {
    state.parent.add(state.object);
    state.object.position.copy(state.position);
    state.object.quaternion.copy(state.quaternion);
    state.object.scale.copy(state.scale);
    state.object.visible = state.visible;
  }
  latheDoorState = 'closed';
  centerDoorState = 'closed';
  setInspectionEffectLevel(0);
  statusEl.textContent = `已加载 ${[...objectRows.keys()].length} 个场景节点，内置动画 0 个`;
  refreshCompatibilityView(0);
  showToast('流程对象已恢复初始状态');
}

function restorePalletToSavedPoseStart() {
  const state = previewInitialState?.['托盘'];
  if (!state) return;
  state.parent.add(state.object);
  state.object.position.copy(state.position);
  state.object.quaternion.copy(state.quaternion);
  state.object.scale.copy(state.scale);
  state.object.updateMatrixWorld(true);
}

async function setLatheDoor(open, force = false) {
  const door = findByName('门');
  const initial = previewInitialState?.['门']?.position;
  if (!door || !initial) return;
  const target = open ? initial.clone() : initial.clone().add(new THREE.Vector3(-0.62, 0, 0));
  if (!force && ((open && latheDoorState === 'open') || (!open && latheDoorState === 'closed'))) return;
  latheDoorState = open ? 'opening' : 'closing';
  await moveObjectLocal(door, target, 650);
  latheDoorState = open ? 'open' : 'closed';
}

async function setCenterDoor(open, force = false) {
  const left = findByName('左门');
  const right = findByName('右门');
  const leftInitial = previewInitialState?.['左门']?.position;
  const rightInitial = previewInitialState?.['右门']?.position;
  if (!left || !right || !leftInitial || !rightInitial) return;
  if (!force && ((open && centerDoorState === 'open') || (!open && centerDoorState === 'closed'))) return;
  centerDoorState = open ? 'opening' : 'closing';
  const leftTarget = leftInitial.clone().add(open ? new THREE.Vector3(0.45, 0, 0) : new THREE.Vector3());
  const rightTarget = rightInitial.clone().add(open ? new THREE.Vector3(-0.45, 0, 0) : new THREE.Vector3());
  await Promise.all([
    moveObjectLocal(left, leftTarget, 600),
    moveObjectLocal(right, rightTarget, 600)
  ]);
  centerDoorState = open ? 'open' : 'closed';
}

async function runDoorControl(machine, open) {
  if (processRunning) return showToast('请先停止当前完整流程');
  if (machine === 'lathe') await setLatheDoor(open, true);
  else await setCenterDoor(open, true);
  showToast(`${machine === 'lathe' ? '数控车床' : '加工中心'}门已${open ? '打开' : '关闭'}`);
}

function worldPoint(name, offset = [0, 0, 0]) {
  const object = findByName(name);
  if (!object) throw new Error(`找不到流程目标：${name}`);
  return object.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(...offset));
}

function autoPoseTarget(name) {
  const targets = {
    '夹爪台': ['夹爪4', [0, 0.05, 0]],
    '托盘取料': ['原材料', [0, 0.12, 0]],
    '数控车床上料': ['紧固装置', [0.20, -0.12, 0.40]],
    '数控车床取料': ['紧固装置', [0.20, -0.12, 0.40]],
    '视觉检测': ['Box012', [0, -0.22, 0]],
    '加工中心': ['印章目标位置', [0, -0.08, 0]],
    '加工中心取料': ['印章目标位置', [0, -0.08, 0]],
    '装配位': ['印章底座', [0, 0.08, 0]],
    '包装位': ['包装盒', [0, 0.10, 0]]
  };
  const entry = targets[name];
  return entry ? worldPoint(entry[0], entry[1]) : null;
}

function buildAutoPose(targetWorld) {
  const joints = {};
  const j1 = findByName('J1_Y');
  if (!j1 || !j1.parent) throw new Error('找不到 J1_Y 导轨');
  const railParent = j1.parent;
  const railOrigin = railParent.getWorldPosition(new THREE.Vector3());
  const railDirection = new THREE.Vector3(1, 0, 0).applyQuaternion(railParent.getWorldQuaternion(new THREE.Quaternion())).normalize();
  const j1Position = j1.position.clone();
  j1Position.x = THREE.MathUtils.clamp(targetWorld.clone().sub(railOrigin).dot(railDirection), -3, 3);
  joints.J1_Y = { position: j1Position.toArray(), quaternion: j1.quaternion.toArray() };

  const base = railOrigin;
  const dx = targetWorld.x - base.x;
  const dy = targetWorld.y - base.y;
  const dz = targetWorld.z - base.z;
  const values = {
    // 采用连续、保守的姿态，避免 J2–J5 反向折叠或过度弯曲。
    J2_Y: THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(Math.atan2(dx, Math.max(0.8, dz))), -55, 55),
    J3_X: THREE.MathUtils.clamp(-22 + dy * 10, -65, 25),
    J4_X: THREE.MathUtils.clamp(-38 - dy * 15, -85, 15),
    J5_X: THREE.MathUtils.clamp(-12 + dx * 4, -60, 60),
    J6_Y: 0
  };
  for (const name of JOINT_NAMES.slice(1)) {
    const joint = findByName(name);
    const initial = joint && initialTransforms.get(joint.uuid);
    if (!joint || !initial) continue;
    const euler = new THREE.Euler().setFromQuaternion(initial.quaternion, 'XYZ');
    const config = JOINT_CONTROLS.find((item) => item.name === name);
    euler[config.axis] = THREE.MathUtils.degToRad(values[name]);
    joints[name] = { position: initial.position.toArray(), quaternion: new THREE.Quaternion().setFromEuler(euler).toArray() };
  }
  return { savedAt: new Date().toISOString(), source: 'auto', joints };
}

function generateMissingAutoPoses(showMessage = true) {
  let created = 0;
  for (const [name] of FLOW_POSES) {
    if (poses[name]) continue;
    const target = autoPoseTarget(name);
    if (!target) continue;
    poses[name] = buildAutoPose(target);
    created += 1;
  }
  if (created) storePoses();
  if (showMessage) showToast(created ? `已生成 ${created} 组初始姿态，可继续精调` : '已有完整姿态，未覆盖现有设置');
  return created;
}

function setWorldPosition(object, worldPosition) {
  const local = worldPosition.clone();
  object.parent.worldToLocal(local);
  object.position.copy(local);
}

async function ensureDebugGripperAttached() {
  const endEffector = findByName('J6_Y');
  const gripper = findByName('夹爪4');
  if (!endEffector || !gripper || gripper.parent === endEffector) return;
  await attachSmooth(endEffector, gripper, new THREE.Vector3(0, -0.10, 0), GRIPPER_HOME_QUATERNION, 420);
}

async function runSingleAction(index, playback = false) {
  if (processRunning && !playback) return showToast('请先停止当前完整流程');
  const endEffector = findByName('J6_Y');
  const gripper = findByName('夹爪4');
  const raw = findByName('原材料');
  const product = findByName('印章成品');
  const packageBox = findByName('包装盒');
  const task = FLOW_POSES[index]?.[0];
  const specs = objectPoseSpecsFor(index);
  try {
    if (task === '夹爪台') {
      await attachUsingObjectPose(endEffector, gripper, specs[0], [0, -0.10, 0], GRIPPER_HOME_QUATERNION, 420);
    } else if (task === '托盘取料') {
      await ensureDebugGripperAttached();
      await attachUsingObjectPose(gripper, raw, specs[0], [0, -0.12, 0], null, 460);
    } else if (task === '数控车床上料') {
      modelRoot.attach(raw);
      setWorldPosition(raw, worldPoint('紧固装置', [0.20, -0.10, 0.40]));
    } else if (task === '视觉检测') {
      // 视觉检测采用夹持检测，物料始终保持在夹爪上，不执行释放或重新吸附。
      if (product?.parent === gripper && specs[0]) applyStoredObjectPose(product, specs[0].key, specs[0].offset);
      return;
    } else if (task === '数控车床取料' || task === '加工中心取料') {
      if (product.parent === gripper) {
        const position = product.getWorldPosition(new THREE.Vector3());
        modelRoot.attach(product); setWorldPosition(product, position);
      } else {
        await ensureDebugGripperAttached();
        await attachUsingObjectPose(gripper, product, specs[0], [0, -0.12, 0], null, 460);
      }
    } else if (task === '加工中心') {
      if (product?.parent === gripper && specs[0]) applyStoredObjectPose(product, specs[0].key, specs[0].offset);
      const position = product.getWorldPosition(new THREE.Vector3());
      modelRoot.attach(product); setWorldPosition(product, position);
    } else if (task === '装配位') {
      if (product?.parent === gripper && specs[0]) applyStoredObjectPose(product, specs[0].key, specs[0].offset);
      const position = product.getWorldPosition(new THREE.Vector3());
      modelRoot.attach(product);
      setWorldPosition(product, position);
    } else if (task === '包装位') {
      await ensureDebugGripperAttached();
      await attachUsingObjectPose(gripper, packageBox, specs[0], [0, -0.10, 0], null, 460);
    }
    if (!playback) showToast(`已执行细分动作：${FLOW_POSES[index][1]}`);
  } catch (error) { showToast(error.message, true); }
}

function preparePosePlaybackTask(index) {
  if (FLOW_POSES[index]?.[0] !== '数控车床取料') return;
  const raw = findByName('原材料');
  const product = findByName('印章成品');
  if (!raw || !product) return;
  const latheTarget = worldPoint('紧固装置', [0.20, -0.10, 0.40]);
  raw.visible = false;
  modelRoot.attach(product);
  setWorldPosition(product, latheTarget);
  product.visible = true;
}

async function applyPosePlaybackEvent(entry) {
  const { index, phaseKey } = entry;
  const task = FLOW_POSES[index]?.[0];
  const machineLoading = task === '数控车床上料' || task === '加工中心';
  if ((phaseKey === '定位' && !machineLoading) || (phaseKey === '伸出' && machineLoading)) {
    await runSingleAction(index, true);
    if (task === '视觉检测') {
      const lampSpec = objectPoseSpecsFor(index).find((spec) => spec.label === '检测灯发光节点位姿');
      await playInspectionEffect(1500, lampSpec?.key);
    }
  }
  if (phaseKey === '退回') {
    if (task === '数控车床上料' || task === '数控车床取料') await setLatheDoor(false, true);
    if (task === '加工中心' || task === '加工中心取料') await setCenterDoor(false, true);
  }
  if (phaseKey === '放置' && task === '包装位') {
    const packageBox = findByName('包装盒');
    if (packageBox) {
      const placeSpec = objectPoseSpecsFor(index).find((spec) => spec.label === '包装盒放置位姿');
      if (packageBox.parent === findByName('夹爪4') && placeSpec) applyStoredObjectPose(packageBox, placeSpec.key, placeSpec.offset);
      const releasePosition = packageBox.getWorldPosition(new THREE.Vector3());
      modelRoot.attach(packageBox);
      setWorldPosition(packageBox, releasePosition);
    }
  }
}

async function preparePosePlaybackPhase(entry) {
  if (entry.phaseKey !== '定位') return;
  const task = FLOW_POSES[entry.index]?.[0];
  if (task === '数控车床上料' || task === '数控车床取料') await setLatheDoor(true, true);
  if (task === '加工中心' || task === '加工中心取料') await setCenterDoor(true, true);
}

function attachSmooth(parent, object, targetPosition, targetQuaternion = null, duration = 320) {
  if (!parent || !object) return Promise.resolve();
  parent.attach(object);
  const startPosition = object.position.clone();
  const startQuaternion = object.quaternion.clone();
  const endPosition = targetPosition.clone();
  const endQuaternion = targetQuaternion ? targetQuaternion.clone() : startQuaternion.clone();
  return new Promise((resolve) => {
    const started = performance.now();
    function frame(now) {
      const raw = Math.min(1, (now - started) / duration);
      const eased = raw < 0.5 ? 2 * raw * raw : 1 - Math.pow(-2 * raw + 2, 2) / 2;
      object.position.lerpVectors(startPosition, endPosition, eased);
      object.quaternion.slerpQuaternions(startQuaternion, endQuaternion, eased);
      if (raw < 1 && !flowAbort) requestAnimationFrame(frame);
      else { object.position.copy(endPosition); object.quaternion.copy(endQuaternion); resolve(); }
    }
    requestAnimationFrame(frame);
  });
}

function setGripperProcessMode(processing) {
  const endEffector = findByName('J6_Y');
  const gripper = findByName('夹爪4');
  if (!endEffector || !gripper || gripper.parent !== endEffector) return Promise.resolve();
  return attachSmooth(
    endEffector,
    gripper,
    new THREE.Vector3(0, processing ? 0.10 : -0.10, 0),
    processing ? GRIPPER_PROCESS_QUATERNION : GRIPPER_HOME_QUATERNION,
    260
  );
}

function moveObjectWorld(object, targetWorld, duration = 1200) {
  const startWorld = object.getWorldPosition(new THREE.Vector3());
  return new Promise((resolve) => {
    const start = performance.now();
    let lastMirror = 0;
    function frame(now) {
      const raw = Math.min(1, (now - start) / duration);
      const eased = raw < .5 ? 2 * raw * raw : 1 - Math.pow(-2 * raw + 2, 2) / 2;
      setWorldPosition(object, new THREE.Vector3().lerpVectors(startWorld, targetWorld, eased));
      if (now - lastMirror > 140) {
        refreshCompatibilityView(0);
        lastMirror = now;
      }
      if (raw < 1 && !flowAbort) requestAnimationFrame(frame);
      else {
        refreshCompatibilityView(0);
        resolve();
      }
    }
    requestAnimationFrame(frame);
  });
}

function moveObjectLocal(object, targetLocal, duration = 700) {
  const startLocal = object.position.clone();
  return new Promise((resolve) => {
    const start = performance.now();
    function frame(now) {
      const raw = Math.min(1, (now - start) / duration);
      const eased = raw < .5 ? 2 * raw * raw : 1 - Math.pow(-2 * raw + 2, 2) / 2;
      object.position.lerpVectors(startLocal, targetLocal, eased);
      if (raw < 1 && !flowAbort) requestAnimationFrame(frame);
      else {
        refreshCompatibilityView(0);
        resolve();
      }
    }
    requestAnimationFrame(frame);
  });
}

async function alignArmEndEffector(targetWorld, duration = 650) {
  const endEffector = findByName('J6_Y');
  const j1 = findByName('J1_Y');
  if (!endEffector || !j1?.parent) return;
  const railParent = j1.parent;
  const direction = new THREE.Vector3(1, 0, 0)
    .applyQuaternion(railParent.getWorldQuaternion(new THREE.Quaternion()))
    .normalize();
  const delta = targetWorld.clone().sub(endEffector.getWorldPosition(new THREE.Vector3()));
  const amount = delta.dot(direction);
  const start = j1.position.x;
  const end = THREE.MathUtils.clamp(start + amount, -8, 8);
  if (Math.abs(end - start) < 0.0001) return;
  await new Promise((resolve) => {
    const started = performance.now();
    function frame(now) {
      const raw = Math.min(1, (now - started) / duration);
      const eased = raw < 0.5 ? 2 * raw * raw : 1 - Math.pow(-2 * raw + 2, 2) / 2;
      j1.position.x = THREE.MathUtils.lerp(start, end, eased);
      syncJointControlValues();
      if (raw < 1 && !flowAbort) requestAnimationFrame(frame);
      else { j1.position.x = end; syncJointControlValues(); resolve(); }
    }
    requestAnimationFrame(frame);
  });
}

function solveArmIK(targetWorld, iterations = 3) {
  const endEffector = findByName('J6_Y');
  const j1 = findByName('J1_Y');
  if (!endEffector || !j1?.parent) return;
  const railParent = j1.parent;
  const railDirection = new THREE.Vector3(1, 0, 0)
    .applyQuaternion(railParent.getWorldQuaternion(new THREE.Quaternion())).normalize();
  const railOrigin = railParent.getWorldPosition(new THREE.Vector3());
  j1.position.x = THREE.MathUtils.clamp(j1.position.x + targetWorld.clone().sub(railOrigin).dot(railDirection)
    - endEffector.getWorldPosition(new THREE.Vector3()).sub(railOrigin).dot(railDirection), -3, 3);
  const order = ['J5_X', 'J4_X', 'J3_X', 'J2_Y'];
  for (let pass = 0; pass < iterations; pass += 1) {
    for (const name of order) {
      const joint = findByName(name);
      const config = JOINT_CONTROLS.find((item) => item.name === name);
      if (!joint || !config || !joint.parent) continue;
      const jointWorld = joint.getWorldPosition(new THREE.Vector3());
      const tipWorld = endEffector.getWorldPosition(new THREE.Vector3());
      const toTip = tipWorld.sub(jointWorld);
      const toTarget = targetWorld.clone().sub(jointWorld);
      const axisLocal = new THREE.Vector3(); axisLocal[config.axis] = 1;
      const axisWorld = axisLocal.clone().applyQuaternion(joint.parent.getWorldQuaternion(new THREE.Quaternion())).normalize();
      const tipProjected = toTip.clone().projectOnPlane(axisWorld);
      const targetProjected = toTarget.clone().projectOnPlane(axisWorld);
      if (tipProjected.lengthSq() < 1e-8 || targetProjected.lengthSq() < 1e-8) continue;
      const angle = Math.atan2(axisWorld.dot(tipProjected.clone().cross(targetProjected)), tipProjected.dot(targetProjected));
      const current = joint.rotation[config.axis];
      const next = THREE.MathUtils.clamp(current + angle, THREE.MathUtils.degToRad(config.min), THREE.MathUtils.degToRad(config.max));
      joint.rotation[config.axis] = next;
    }
  }
  syncJointControlValues();
}

async function moveArmToTarget(targetWorld, duration = 1100) {
  const started = performance.now();
  const startTarget = findByName('J6_Y')?.getWorldPosition(new THREE.Vector3()) || targetWorld.clone();
  return new Promise((resolve) => {
    function frame(now) {
      const raw = Math.min(1, (now - started) / duration);
      const eased = raw < 0.5 ? 2 * raw * raw : 1 - Math.pow(-2 * raw + 2, 2) / 2;
      const intermediate = startTarget.clone().lerp(targetWorld, eased);
      solveArmIK(intermediate, 3);
      if (raw < 1 && !flowAbort) requestAnimationFrame(frame);
      else { solveArmIK(targetWorld, 8); resolve(); }
    }
    requestAnimationFrame(frame);
  });
}

function setStationToolRotation(angle = 0) {
  const j6 = findByName('J6_Y');
  const initial = j6 && initialTransforms.get(j6.uuid);
  if (!j6 || !initial) return;
  const base = new THREE.Euler().setFromQuaternion(initial.quaternion, 'XYZ');
  j6.rotation.y = base.y + angle;
}

function fineTuneJ5(deltaDegrees) {
  const j5 = findByName('J5_X');
  if (!j5) return;
  j5.rotation.x = THREE.MathUtils.clamp(j5.rotation.x + THREE.MathUtils.degToRad(deltaDegrees), -Math.PI, Math.PI);
}

async function moveArmWithApproach(targetWorld, clearance = 0.75, rearOffset = 0) {
  const approach = targetWorld.clone().add(new THREE.Vector3(0, clearance, rearOffset));
  await moveArmToTarget(approach, 1150);
  await moveArmToTarget(targetWorld, 800);
}

async function retractArmFromTarget(targetWorld, clearance = 0.85, rearOffset = -0.8) {
  const current = findByName('J6_Y')?.getWorldPosition(new THREE.Vector3()) || targetWorld;
  // J1 导轨沿世界 Z 轴；后退使用世界 X 偏移，避免被误解释为导轨横移。
  const safe = targetWorld.clone().set(current.x + rearOffset, targetWorld.y + clearance, current.z);
  await moveArmToTarget(safe, 1350);
}

async function usePoseIfAvailable(name) {
  if (poses[name] && !flowAbort) await animateToPose(poses[name], 850);
}

function allSavedPoseEntries() {
  return FLOW_POSES.flatMap((_, index) => flowPhasesFor(index).map((phase) => ({
    index,
    phaseKey: phase.key,
    name: flowPhaseName(index, phase.key)
  })));
}

async function playSavedPoseEntries(sequence) {
  let preparedIndex = -1;
  for (const entry of sequence) {
    if (flowAbort) break;
    if (entry.index !== preparedIndex) {
      preparePosePlaybackTask(entry.index);
      preparedIndex = entry.index;
    }
    selectedFlowPhase = entry.name;
    renderFlowSteps(entry.index);
    statusEl.textContent = `${FLOW_POSES[entry.index][1]}：${entry.phaseKey}`;
    await preparePosePlaybackPhase(entry);
    await animateToPose(poses[entry.name], 1050);
    if (flowAbort) break;
    await applyPosePlaybackEvent(entry);
    await wait(220);
  }
}

async function runQuickPreview(includeTransport = false) {
  if (!previewInitialState || processRunning) return;
  processRunning = true;
  resetQuickPreview();
  flowAbort = false;
  const runButton = document.querySelector('#run-quick-preview');
  const stopButton = document.querySelector('#stop-pose-flow');
  runButton.disabled = true;
  document.querySelector('#run-full-process').disabled = true;
  stopButton.disabled = false;
  const pallet = findByName('托盘');
  const raw = findByName('原材料');
  const product = findByName('印章成品');
  const packageBox = findByName('包装盒');
  const latheDoor = findByName('门');
  const centerLeftDoor = findByName('左门');
  const centerRightDoor = findByName('右门');
  const endEffector = findByName('J6_Y');
  const gripper = findByName('夹爪4');

  try {
    if (includeTransport) await playTransport();
    if (includeTransport) {
      statusEl.textContent = '步骤 4　托盘对齐已保存姿态的初始位置';
      restorePalletToSavedPoseStart();
    } else {
      statusEl.textContent = '步骤 4　接驳台输送托盘';
      await moveObjectWorld(pallet, worldPoint('对象001', [0, 0.08, 0]), 1500);
    }
    if (flowAbort) return;

    if (includeTransport) {
      const sequence = allSavedPoseEntries();
      const missing = sequence.filter((entry) => !poses[entry.name]).map((entry) => entry.name);
      if (missing.length) throw new Error(`完整流程缺少已保存关键姿态：${missing.join('、')}`);
      await playSavedPoseEntries(sequence);
      if (flowAbort) return;
      selectedFlowPhase = null;
      renderFlowSteps();
      statusEl.textContent = '完整流程 1–13 已完成：机器人交接及流水线均使用已保存关键姿态';
      showToast('完整流程已按保存的关键姿态执行完毕');
      return;
    }

    statusEl.textContent = '步骤 5　桁架机械臂取得夹爪4';
    await usePoseIfAvailable('夹爪台');
    if (poses['夹爪台']?.source === 'auto') {
      await moveArmToTarget(worldPoint('夹爪4顶', [0, 0.03, 0]));
    }
    if (endEffector && gripper) {
      // 夹爪顶部连接点位于根节点下方，避免根部与 J6 几何体重叠。
      await attachUsingObjectPose(endEffector, gripper, objectPoseSpecsFor(0)[0], [0, -0.10, 0], GRIPPER_HOME_QUATERNION, 520);
    }
    await wait(300);

    statusEl.textContent = '步骤 6　夹取原材料';
    await usePoseIfAvailable('托盘取料');
    await moveArmToTarget(worldPoint('原材料', [0, 0.06, 0]));
    if (gripper) {
      await attachUsingObjectPose(gripper, raw, objectPoseSpecsFor(1)[0], [0, -0.12, 0], null, 460);
    } else {
      modelRoot.attach(raw);
    }
    await wait(250);

    statusEl.textContent = '步骤 7　原材料送入数控车床';
    await setGripperProcessMode(true);
    const latheTarget = worldPoint('紧固装置', [0.20, -0.10, 0.40]);
    await Promise.all([setLatheDoor(true), moveArmToTarget(latheTarget, 1700)]);
    // 物料保持挂在夹爪上随机械臂运动，不再脱离夹爪自行飞向车床。
    modelRoot.attach(raw);
    setWorldPosition(raw, latheTarget);

    statusEl.textContent = '步骤 8　数控车床加工并替换物料';
    await retractArmFromTarget(latheTarget, 1.25, -1.20);
    await wait(700);
    await setLatheDoor(false);
    raw.visible = false;
    modelRoot.attach(product);
    setWorldPosition(product, latheTarget);
    product.visible = true;
    refreshCompatibilityView(0);

    statusEl.textContent = '步骤 9　第一次视觉检测';
    await setGripperProcessMode(true);
    setStationToolRotation(0);
    await setLatheDoor(true);
    await wait(700);
    await usePoseIfAvailable('视觉检测');
    await moveArmToTarget(latheTarget, 1400);
    if (gripper) await attachUsingObjectPose(gripper, product, objectPoseSpecsFor(3)[0], [0, -0.12, 0], null, 460);
    await retractArmFromTarget(latheTarget, 1.25, -1.20);
    await wait(700);
    await moveArmWithApproach(worldPoint('Box012', [0, -0.22, 0]), 0.08);
    fineTuneJ5(-18);
    if (product.parent === gripper) applyStoredObjectPose(product, objectPoseSpecsFor(4)[0].key, [0, -0.12, 0]);
    await setLatheDoor(false);
    await playInspectionEffect(1500, objectPoseSpecsFor(4).find((spec) => spec.label === '检测灯发光节点位姿')?.key);

    statusEl.textContent = '步骤 10　送入加工中心';
    await setGripperProcessMode(true);
    setStationToolRotation(0);
    await usePoseIfAvailable('加工中心');
    const centerTarget = worldPoint('印章目标位置', [0, -0.08, 0]);
    if (centerLeftDoor && centerRightDoor) {
      statusEl.textContent = '步骤 10　打开加工中心门';
      await Promise.all([
        moveObjectLocal(centerLeftDoor, centerLeftDoor.position.clone().add(new THREE.Vector3(0.45, 0, 0)), 600),
        moveObjectLocal(centerRightDoor, centerRightDoor.position.clone().add(new THREE.Vector3(-0.45, 0, 0)), 600)
      ]);
    }
    await moveArmWithApproach(centerTarget, 0.45, 0);
    fineTuneJ5(-18);
    if (product.parent === gripper) applyStoredObjectPose(product, objectPoseSpecsFor(5)[0].key, [0, -0.12, 0]);
    modelRoot.attach(product);
    setWorldPosition(product, product.getWorldPosition(new THREE.Vector3()));
    if (centerLeftDoor && centerRightDoor) statusEl.textContent = '步骤 10　加工中心加工';
    await wait(850);
    await retractArmFromTarget(centerTarget, 1.10, -1.00);
    await wait(300);
    if (centerLeftDoor && centerRightDoor) {
      await Promise.all([
        moveObjectLocal(centerLeftDoor, previewInitialState['左门']?.position?.clone() || centerLeftDoor.position.clone(), 550),
        moveObjectLocal(centerRightDoor, previewInitialState['右门']?.position?.clone() || centerRightDoor.position.clone(), 550)
      ]);
    }

    statusEl.textContent = '步骤 11　第二次视觉检测';
    await setGripperProcessMode(true);
    setStationToolRotation(0);
    if (centerLeftDoor && centerRightDoor) {
      await Promise.all([
        moveObjectLocal(centerLeftDoor, centerLeftDoor.position.clone().add(new THREE.Vector3(0.45, 0, 0)), 500),
        moveObjectLocal(centerRightDoor, centerRightDoor.position.clone().add(new THREE.Vector3(-0.45, 0, 0)), 500)
      ]);
    }
    await moveArmWithApproach(centerTarget);
    if (gripper) await attachUsingObjectPose(gripper, product, objectPoseSpecsFor(6)[0], [0, -0.12, 0], null, 460);
    await retractArmFromTarget(centerTarget);
    if (centerLeftDoor && centerRightDoor) {
      await Promise.all([
        moveObjectLocal(centerLeftDoor, previewInitialState['左门']?.position?.clone() || centerLeftDoor.position.clone(), 500),
        moveObjectLocal(centerRightDoor, previewInitialState['右门']?.position?.clone() || centerRightDoor.position.clone(), 500)
      ]);
    }
    await moveArmWithApproach(worldPoint('Box012', [0, -0.22, 0]), 0.08);
    fineTuneJ5(-18);
    if (product.parent === gripper) applyStoredObjectPose(product, objectPoseSpecsFor(7)[0].key, [0, -0.12, 0]);
    await playInspectionEffect(1500, objectPoseSpecsFor(7).find((spec) => spec.label === '检测灯发光节点位姿')?.key);

    statusEl.textContent = '步骤 12　印章放置到印章底座';
    await usePoseIfAvailable('装配位');
    const assemblyTarget = worldPoint('印章底座', [0, 0.06, 0]);
    await moveArmWithApproach(assemblyTarget, 0.35);
    if (product.parent === gripper) applyStoredObjectPose(product, objectPoseSpecsFor(8)[0].key, [0, -0.12, 0]);
    modelRoot.attach(product);
    setWorldPosition(product, assemblyTarget);

    statusEl.textContent = '步骤 13　包装盒盖合';
    await setGripperProcessMode(false);
    await usePoseIfAvailable('包装位');
    const packageSource = worldPoint('包装盒', [0, 0.06, 0]);
    await moveArmWithApproach(packageSource, 0.30);
    const packageTarget = assemblyTarget.clone().add(new THREE.Vector3(0, 0.10, 0));
    if (gripper) await attachUsingObjectPose(gripper, packageBox, objectPoseSpecsFor(9)[0], [0, -0.10, 0], null, 420);
    await moveArmWithApproach(packageTarget, 0.35);
    if (packageBox.parent === gripper) applyStoredObjectPose(packageBox, objectPoseSpecsFor(9)[1].key, [0, -0.10, 0]);
    modelRoot.attach(packageBox);
    setWorldPosition(packageBox, packageTarget);
    statusEl.textContent = includeTransport ? '完整流程 1–13 已完成：机器人交接、加工、检测、装配和包装' : '非移动机器人流程预览完成';
    showToast('步骤 4 至 13 的物料流程预览完成');
  } catch (error) {
    console.error(error);
    showToast(error.message, true);
  } finally {
    processRunning = false;
    document.querySelector('#run-full-process').disabled = false;
    runButton.disabled = false;
    stopButton.disabled = true;
    refreshCompatibilityView(0);
  }
}

async function runPoseFlow() {
  if (processRunning) return showToast('请先停止当前完整流程');
  const sequence = allSavedPoseEntries().filter((entry) => poses[entry.name]);
  if (!sequence.length) {
    showToast('请先至少保存一个细分关键姿态', true);
    renderFlowSteps();
    return;
  }
  resetQuickPreview();
  flowAbort = false;
  processRunning = true;
  document.querySelector('#run-pose-flow').disabled = true;
  document.querySelector('#stop-pose-flow').disabled = false;
  document.querySelector('#run-quick-preview').disabled = true;
  document.querySelector('#run-full-process').disabled = true;
  try {
    await playSavedPoseEntries(sequence);
  } finally {
    processRunning = false;
    document.querySelector('#run-quick-preview').disabled = false;
    document.querySelector('#run-full-process').disabled = false;
    document.querySelector('#run-pose-flow').disabled = false;
    document.querySelector('#stop-pose-flow').disabled = true;
  }
  selectedFlowPhase = null;
  renderFlowSteps();
  showToast(flowAbort ? '姿态联调已停止' : '已完成姿态联调');
}

function createNudgeButtons(container, kind) {
  ['x', 'y', 'z'].forEach((axis) => {
    [-1, 1].forEach((direction) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = `${axis.toUpperCase()}${direction > 0 ? '+' : '−'}`;
      button.addEventListener('click', () => {
        if (!selected) return;
        const step = Number(document.querySelector('#move-step').value);
        if (kind === 'position') selected.position[axis] += step * direction;
        else selected.rotation[axis] += THREE.MathUtils.degToRad(step * direction);
        updateTransformInputs();
        refreshCompatibilityView();
      });
      container.append(button);
    });
  });
}

document.querySelectorAll('.nudge-grid').forEach((container) => createNudgeButtons(container, container.dataset.kind));

document.querySelectorAll('.tab').forEach((tab) => tab.addEventListener('click', () => activateTab(tab.dataset.tab)));
document.querySelector('#layout-mode').addEventListener('change', (event) => {
  layoutModeEnabled = event.target.checked;
  if (layoutModeEnabled && selected) {
    const root = movableRootFor(selected);
    if (root) selectObject(root, false);
    else updateTransformHandle();
  } else {
    transformControls.detach();
  }
});
document.querySelector('#layout-target').addEventListener('change', (event) => {
  const target = findByName(event.target.value);
  if (target) selectObject(target, false);
});
document.querySelectorAll('[data-transform-mode]').forEach((button) => button.addEventListener('click', () => {
  const mode = button.dataset.transformMode;
  transformControls.setMode(mode);
  document.querySelectorAll('[data-transform-mode]').forEach((item) => item.classList.toggle('active', item === button));
}));
document.querySelector('#object-pose-move').addEventListener('click', () => {
  transformControls.setMode('translate');
});
document.querySelector('#object-pose-rotate').addEventListener('click', () => {
  transformControls.setMode('rotate');
});
document.querySelector('#object-pose-scale').addEventListener('click', () => {
  transformControls.setMode('scale');
});
document.querySelector('#save-object-pose').addEventListener('click', saveActiveObjectPose);
document.querySelector('#use-reference-cylinder').addEventListener('click', () => {
  if (!activeObjectPose?.spec) return showToast('请先选择一个物体位姿节点', true);
  beginObjectPoseEditing(activeObjectPose.spec, true);
});
document.querySelector('#layout-snap').addEventListener('change', (event) => {
  const value = Number(event.target.value);
  transformControls.setTranslationSnap(value || null);
  transformControls.setRotationSnap(value ? THREE.MathUtils.degToRad(5) : null);
});
document.querySelector('#pallet-to-conveyor').addEventListener('click', placePalletAtConveyor);
document.querySelector('#apply-layout').addEventListener('click', applyRecommendedLayout);
document.querySelector('#restore-layout').addEventListener('click', restoreInitialLayout);
document.querySelector('#tree-search').addEventListener('input', (event) => filterTree(event.target.value));
document.querySelector('#expand-tree').addEventListener('click', () => {
  document.querySelectorAll('.tree-node').forEach((node) => node.classList.remove('collapsed'));
  document.querySelectorAll('.tree-toggle:not(:disabled)').forEach((button) => { button.textContent = '▾'; });
});
document.querySelector('#collapse-tree').addEventListener('click', () => {
  document.querySelectorAll('.tree-node').forEach((node, index) => node.classList.toggle('collapsed', index > 0));
  document.querySelectorAll('.tree-toggle:not(:disabled)').forEach((button, index) => { button.textContent = index ? '▸' : '▾'; });
});
document.querySelector('#show-axes').addEventListener('change', updateAxes);
document.querySelector('#fit-scene').addEventListener('click', () => fitObject());
function setPanoramaMode(enabled) {
  document.body.classList.toggle('ui-hidden', enabled);
  document.querySelector('#toggle-ui').textContent = enabled ? '退出全景' : '全景模式';
  requestAnimationFrame(() => {
    resize();
    refreshCompatibilityView(0);
  });
}
document.querySelector('#toggle-ui').addEventListener('click', () => setPanoramaMode(true));
document.querySelector('#show-ui').addEventListener('click', () => setPanoramaMode(false));
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && document.body.classList.contains('ui-hidden')) setPanoramaMode(false);
});
document.querySelector('#focus-selected').addEventListener('click', () => fitObject(selected));
document.querySelector('#reset-selected').addEventListener('click', () => {
  if (!selected) return;
  const initial = initialTransforms.get(selected.uuid);
  if (!initial) return;
  selected.position.copy(initial.position);
  selected.quaternion.copy(initial.quaternion);
  selected.scale.copy(initial.scale);
  updateTransformInputs();
  refreshCompatibilityView();
  showToast('已恢复选中节点的初始变换');
});

document.querySelectorAll('#position-inputs input').forEach((input) => input.addEventListener('change', () => {
  if (!selected) return;
  selected.position[input.dataset.axis] = Number(input.value);
  refreshCompatibilityView();
}));
document.querySelectorAll('#rotation-inputs input').forEach((input) => input.addEventListener('change', () => {
  if (!selected) return;
  selected.rotation[input.dataset.axis] = THREE.MathUtils.degToRad(Number(input.value));
  refreshCompatibilityView();
}));

document.querySelector('#export-transforms').addEventListener('click', () => {
  const payload = {
    source: MODEL_URL.replace('../', ''),
    exportedAt: new Date().toISOString(),
    changedNodes: changedTransforms()
  };
  downloadBlob(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), '产线节点调整数据.json');
  showToast(`已导出 ${payload.changedNodes.length} 个变更节点`);
});

document.querySelector('#export-glb').addEventListener('click', async () => {
  if (!modelRoot) return;
  try {
    showToast('正在生成 GLB，请稍候');
    const exporter = new GLTFExporter();
    const result = await exporter.parseAsync(modelRoot, { binary: true, trs: true, onlyVisible: false, animations: transportClip ? [transportClip] : [] });
    downloadBlob(new Blob([result], { type: 'model/gltf-binary' }), '产线非机器人流程工作场景.glb');
    showToast('GLB 已导出');
  } catch (error) {
    console.error(error);
    showToast(`GLB 导出失败：${error.message}`, true);
  }
});

document.querySelector('#save-pose').addEventListener('click', () => {
  const nameInput = document.querySelector('#pose-name');
  const name = nameInput.value.trim();
  if (!name) return showToast('请先填写姿态名称', true);
  try {
    poses[name] = captureArmPose();
    selectedFlowPhase = name;
    storePoses();
    renderFlowSteps();
    showToast(`已保存姿态：${name}`);
  } catch (error) {
    showToast(error.message, true);
  }
});

document.querySelector('#generate-auto-poses').addEventListener('click', () => generateMissingAutoPoses(true));

document.querySelector('#reset-arm').addEventListener('click', () => {
  for (const name of JOINT_NAMES) {
    const joint = findByName(name);
    const initial = joint && initialTransforms.get(joint.uuid);
    if (!joint || !initial) continue;
    joint.position.copy(initial.position);
    joint.quaternion.copy(initial.quaternion);
    joint.scale.copy(initial.scale);
  }
  syncJointControlValues();
  updateTransformInputs();
  showToast('机械臂已恢复初始姿态');
});

document.querySelector('#export-poses').addEventListener('click', () => {
  downloadBlob(new Blob([JSON.stringify({ version: 1, poses }, null, 2)], { type: 'application/json' }), '桁架机械臂关键姿态.json');
});
document.querySelector('#import-poses').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    const payload = JSON.parse(await file.text());
    poses = payload.poses || payload;
    storePoses();
    showToast('姿态数据已导入');
  } catch {
    showToast('姿态 JSON 无法读取', true);
  }
  event.target.value = '';
});
document.querySelector('#run-pose-flow').addEventListener('click', runPoseFlow);
document.querySelector('#stop-pose-flow').addEventListener('click', () => { flowAbort = true; });
document.querySelector('#run-quick-preview').addEventListener('click', () => runQuickPreview(false));
document.querySelector('#run-full-process').addEventListener('click', () => runQuickPreview(true));
document.querySelector('#reset-quick-preview').addEventListener('click', resetQuickPreview);

renderer.domElement.addEventListener('pointerdown', (event) => {
  if (!modelRoot || event.button !== 0 || transformControls.dragging || transformControls.axis) return;
  const rect = renderer.domElement.getBoundingClientRect();
  pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
  const hit = raycaster.intersectObject(modelRoot, true).find((entry) => !entry.object.userData.isToolHelper);
  if (hit) selectObject(hit.object);
  else clearSelection();
});

renderPoseList();

const loader = new GLTFLoader();
loader.load(
  MODEL_URL,
  (gltf) => {
    modelRoot = gltf.scene;
    modelRoot.name ||= '产线';
    const legacyJ1 = modelRoot.getObjectByName('J1_X');
    if (legacyJ1) legacyJ1.name = 'J1_Y';
    scene.add(modelRoot);
    transportClip = gltf.animations.find((clip) => clip.name === '搬运托盘') || null;
    if (transportClip) {
      transportMixer = new THREE.AnimationMixer(modelRoot);
      transportInitial = [];
      const animatedObjects = new Set();
      for (const track of transportClip.tracks) {
        const binding = THREE.PropertyBinding.parseTrackName(track.name);
        const object = THREE.PropertyBinding.findNode(modelRoot, binding.nodeName);
        if (object) animatedObjects.add(object);
      }
      for (const object of animatedObjects) transportInitial.push({
        object, position: object.position.clone(), quaternion: object.quaternion.clone(), scale: object.scale.clone()
      });
    }
    saveInitialTransforms(modelRoot);
    buildTree(modelRoot);
    renderJointControls();
    populateLayoutTargets();
    if (MODEL_URL.includes('产线优化版')) applyRecommendedLayout();
    previewInitialState = captureQuickPreviewState();
    generateMissingAutoPoses(false);
    clearSelection();
    fitObject(modelRoot);
    refreshCompatibilityView(250);
    statusEl.textContent = `已加载 ${[...objectRows.keys()].length} 个场景节点，内置动画 ${gltf.animations.length} 个`;
    progressEl.parentElement.style.display = 'none';
    showToast('场景加载完成');
  },
  (event) => {
    if (!event.total) return;
    const percent = Math.round((event.loaded / event.total) * 100);
    progressEl.style.width = `${percent}%`;
    statusEl.textContent = `正在加载${MODEL_URL.replace('../', '')}　${percent}%`;
  },
  (error) => {
    console.error(error);
    statusEl.textContent = '场景加载失败';
    showToast('请通过启动脚本打开工具，不要直接双击 HTML 文件', true);
  }
);
