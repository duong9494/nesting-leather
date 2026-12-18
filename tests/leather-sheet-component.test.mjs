import assert from 'node:assert/strict';
import { File } from 'node:buffer';
import { readFileSync } from 'node:fs';
import test, { beforeEach } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const configStateToken = class ConfigStateService {};
const configFormToken = class ConfigFormService {};
const canvasCommandsToken = class CanvasCommandsBridgeService {};
const ngZoneToken = class NgZone {};
const sourceMask = { data: new Uint8Array(8).fill(1), width: 4, height: 2 };
const config = {
  sheetWidthMM: 3000,
  sheetHeightMM: 1500,
  widthPX: 12,
  heightPX: 6,
  sheetMask: new Uint8Array(72).fill(1),
  sheetMaskSource: sourceMask,
  GA: { GENERATIONS: 10, POPULATION_SIZE: 20, MUTATION_RATE: 0.1 },
  paddingMM: 1,
};
const configUpdates = [];
const canvasCommands = [];
const scanCalls = [];
let cameraTrackStops = 0;
let getUserMediaImpl;
let enumerateDevicesImpl;
let alignmentInspections = 0;
let alignmentTimerClears = 0;
const state = {
  config: () => config,
  setConfig(nextConfig) {
    Object.assign(config, nextConfig);
    configUpdates.push(nextConfig);
  },
};
let controlsReady = true;
function resetState() {
  Object.assign(config, {
    sheetWidthMM: 3000,
    sheetHeightMM: 1500,
    widthPX: 12,
    heightPX: 6,
    sheetMask: new Uint8Array(72).fill(1),
    sheetMaskSource: sourceMask,
  });
  configUpdates.length = 0;
  canvasCommands.length = 0;
  scanCalls.length = 0;
  cameraTrackStops = 0;
  alignmentInspections = 0;
  alignmentTimerClears = 0;
  getUserMediaImpl = async () => {
    const track = {
      stop: () => cameraTrackStops++,
      getSettings: () => ({ deviceId: 'default-camera' }),
    };
    return { getTracks: () => [track], getVideoTracks: () => [track] };
  };
  enumerateDevicesImpl = async () => [];
  controlsReady = true;
}
beforeEach(resetState);

const services = new Map([
  [configStateToken, state],
  [configFormToken, { ready: () => controlsReady }],
  [canvasCommandsToken, { dispatch: (command) => canvasCommands.push(command) }],
  [ngZoneToken, {
    run: (callback) => callback(),
    runOutsideAngular: (callback) => callback(),
  }],
]);
const angularCore = {
  Component: () => (target) => target,
  EventEmitter: class {
    listeners = [];

    emit(value) {
      this.listeners.forEach((listener) => listener(value));
    }

    subscribe(listener) {
      this.listeners.push(listener);
      return { unsubscribe: () => this.listeners.splice(this.listeners.indexOf(listener), 1) };
    }
  },
  Input: () => () => {},
  NgZone: ngZoneToken,
  Output: () => () => {},
  inject: (token) => {
    assert(services.has(token), `Unexpected injection token: ${token.name}`);
    return services.get(token);
  },
};
const defectMaskUrl = new URL('../src/modules/leather-defect-mask.ts', import.meta.url);
const { outputText: defectMaskOutput } = ts.transpileModule(
  readFileSync(defectMaskUrl, 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }
);
const defectMaskExports = {};
vm.runInContext(defectMaskOutput, vm.createContext({
  exports: defectMaskExports,
  module: { exports: defectMaskExports },
}), { filename: defectMaskUrl.href });
const sheetMaskGeometryUrl = new URL('../src/modules/sheet-mask-geometry.ts', import.meta.url);
const { outputText: sheetMaskGeometryOutput } = ts.transpileModule(
  readFileSync(sheetMaskGeometryUrl, 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }
);
const sheetMaskGeometryExports = {};
vm.runInContext(sheetMaskGeometryOutput, vm.createContext({
  exports: sheetMaskGeometryExports,
  module: { exports: sheetMaskGeometryExports },
}), { filename: sheetMaskGeometryUrl.href });
const dependencies = {
  '@angular/core': angularCore,
  '@angular/common': { CommonModule: class {} },
  '../../../store/config-state.service': { ConfigStateService: configStateToken },
  '../../../store/config-form.service': { ConfigFormService: configFormToken },
  '../../../store/canvas-commands-bridge.service': {
    CanvasCommandsBridgeService: canvasCommandsToken,
  },
  '../../../store/config-defaults': {
    buildDynamicConfig: (widthMM, heightMM) => ({
      sheetWidthMM: widthMM,
      sheetHeightMM: heightMM,
      widthPX: Math.ceil(widthMM / 100),
      heightPX: Math.ceil(heightMM / 100),
      CURRENT_SCALE: 0.01,
      paddingMM: 3,
      paddingPX: 1,
      GA: {},
    }),
    MAX_SHEET_HEIGHT_MM: 3000,
    MAX_SHEET_WIDTH_MM: 1500,
  },
  '../../../modules/sheet-mask': {
    resizeSheetMask: sheetMaskGeometryExports.resizeSheetMask,
  },
  '../../../modules/leather-defect-mask': defectMaskExports,
  '../../../modules/leather-scan-processor': {
    inspectCornerMarkerAlignment: () => ({ state: 'searching', message: '', corners: null }),
  },
  '../../../modules/opencv-runtime': { loadOpenCv: async () => ({ cv: {} }) },
  './leather-camera.component': { LeatherCameraComponent: class {} },
  '../../../modules/leather-image-scan': {
    scanLeatherImage: async (_file, options) => {
      scanCalls.push(options);
      return {
        mask: new Uint8Array([1, 0, 1, 1]),
        maskWidth: 2,
        maskHeight: 2,
        maskOffsetX: 0,
        maskOffsetY: 0,
        widthMM: 100,
        heightMM: 100,
        pixelsPerMM: 2,
        areaMM2: 2500,
        preview: new Blob(),
        previewWidth: 200,
        previewHeight: 200,
        referenceMode: options.referenceMode,
      };
    },
  },
  '../../shared/components/sidebar-section-title/sidebar-section-title.component': {
    SidebarSectionTitleComponent: class {},
  },
};
const cameraComponentUrl = new URL(
  '../src/app/nesting-sidebar/leather-sheet/leather-camera.component.ts',
  import.meta.url
);
const { outputText: cameraComponentOutput } = ts.transpileModule(
  readFileSync(cameraComponentUrl, 'utf8'),
  {
    compilerOptions: {
      experimentalDecorators: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }
);
const cameraContext = vm.createContext({
  exports: {},
  Blob,
  File,
  navigator: {
    mediaDevices: {
      getUserMedia: (...args) => getUserMediaImpl(...args),
      enumerateDevices: () => enumerateDevicesImpl(),
    },
  },
  document: {
    createElement: () => ({
      getContext: () => ({
        drawImage() {},
        getImageData: (_x, _y, width, height) => ({
          data: new Uint8ClampedArray(width * height * 4),
        }),
      }),
      toBlob: (callback) => callback(new Blob(['camera photo'], { type: 'image/jpeg' })),
    }),
  },
  window: {
    isSecureContext: true,
    setInterval: () => 1,
    clearInterval: () => alignmentTimerClears++,
  },
  require: (specifier) => {
    if (specifier === '@angular/core') return angularCore;
    if (specifier === '@angular/common') return { CommonModule: class {} };
    if (specifier === '../../../modules/leather-scan-processor') {
      return {
        inspectCornerMarkerAlignment: () => {
          alignmentInspections++;
          return { state: 'aligned', message: 'Markers aligned', corners: null };
        },
      };
    }
    if (specifier === '../../../modules/opencv-runtime') {
      return { loadOpenCv: async () => ({ cv: {} }) };
    }
    assert.fail(`Unexpected camera import: ${specifier}`);
  },
});
vm.runInContext(cameraComponentOutput, cameraContext, { filename: cameraComponentUrl.href });
dependencies['./leather-camera.component'] = {
  LeatherCameraComponent: cameraContext.exports.LeatherCameraComponent,
};
const componentUrl = new URL(
  '../src/app/nesting-sidebar/leather-sheet/leather-sheet.component.ts',
  import.meta.url
);
const { outputText } = ts.transpileModule(readFileSync(componentUrl, 'utf8'), {
  compilerOptions: {
    experimentalDecorators: true,
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
});
const context = vm.createContext({
  exports: {},
  setTimeout,
  navigator: {
    mediaDevices: {
      getUserMedia: (...args) => getUserMediaImpl(...args),
      enumerateDevices: () => enumerateDevicesImpl(),
    },
  },
  window: { isSecureContext: true },
  require: (specifier) => {
    assert(Object.hasOwn(dependencies, specifier), `Unexpected import: ${specifier}`);
    return dependencies[specifier];
  },
});
vm.runInContext(outputText, context, { filename: componentUrl.href });

test('leather panel consumes a mobile-provided boundary and can clear it', () => {
  const component = new context.exports.LeatherSheetComponent();

  assert.equal(component.hasBoundary, true);
  component.clearLeather();

  assert.equal(config.sheetMask, undefined);
  assert.equal(config.sheetMaskSource, undefined);
  assert.equal(config.sheetWidthMM, 3000);
  assert.equal(config.sheetHeightMM, 1500);
  assert.match(component.status, /Leather boundary cleared/);
  assert.equal(configUpdates.length, 1);
  assert.deepEqual(canvasCommands.map(({ type }) => type), ['refresh-sheet']);
});

test('leather scanner defaults the fixed ArUco frame to 1000 × 700 mm', () => {
  const component = new context.exports.LeatherSheetComponent();

  assert.equal(component.referenceMode, 'corner-markers');
  assert.equal(component.referenceWidthMM, 1000);
  assert.equal(component.referenceHeightMM, 700);
});

test('leather panel ignores the removed A4 calibration option', () => {
  const component = new context.exports.LeatherSheetComponent();

  component.setReferenceMode({ target: { value: 'a4' } });

  assert.equal(component.referenceMode, 'corner-markers');
});

test('camera stream is requested and stopped when the camera is closed', async () => {
  const component = new cameraContext.exports.LeatherCameraComponent();
  let constraints;
  const statuses = [];
  const activeChanges = [];
  component.statusChange.subscribe((status) => statuses.push(status));
  component.cameraActiveChange.subscribe((active) => activeChanges.push(active));
  getUserMediaImpl = async (value) => {
    constraints = value;
    const track = {
      stop: () => cameraTrackStops++,
      getSettings: () => ({ deviceId: 'usb-camera' }),
    };
    return {
      getTracks: () => [track],
      getVideoTracks: () => [track],
    };
  };

  await component.openCamera();

  assert.equal(constraints.audio, false);
  assert.equal(constraints.video.facingMode.ideal, 'environment');
  assert.ok(component.cameraStream);
  assert.equal(component.selectedCameraId, 'usb-camera');
  assert.match(statuses.at(-1), /Camera ready/);
  assert.deepEqual(activeChanges, [true]);

  component.stopCamera();

  assert.equal(component.cameraStream, null);
  assert.equal(cameraTrackStops, 1);
  assert.deepEqual(activeChanges, [true, false]);
});

test('selected USB camera is requested by device ID and listed after permission', async () => {
  const component = new cameraContext.exports.LeatherCameraComponent();
  component.selectedCameraId = 'usb-camera';
  let constraints;
  getUserMediaImpl = async (value) => {
    constraints = value;
    const track = {
      stop: () => cameraTrackStops++,
      getSettings: () => ({ deviceId: 'usb-camera' }),
    };
    return { getTracks: () => [track], getVideoTracks: () => [track] };
  };
  enumerateDevicesImpl = async () => [
    { deviceId: 'laptop-camera', kind: 'videoinput', label: 'Laptop camera' },
    { deviceId: 'usb-camera', kind: 'videoinput', label: 'USB camera' },
    { deviceId: 'microphone', kind: 'audioinput', label: 'Microphone' },
  ];

  await component.openCamera();
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(constraints.video.deviceId.exact, 'usb-camera');
  assert.deepEqual(component.cameraDevices.map(({ deviceId }) => deviceId), [
    'laptop-camera',
    'usb-camera',
  ]);
  component.stopCamera();
});

test('camera alignment polling updates the guide and is cleared when the stream stops', async () => {
  const component = new cameraContext.exports.LeatherCameraComponent();
  await component.openCamera();

  component.startCameraAlignment({ videoWidth: 1280, videoHeight: 720 });
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(alignmentInspections, 1);
  assert.equal(component.cameraAlignment.state, 'aligned');
  component.stopCamera();
  assert.equal(alignmentTimerClears, 1);
});

test('capturing a camera photo stops the stream and emits a local image file', async () => {
  const component = new cameraContext.exports.LeatherCameraComponent();
  const selectedImages = [];
  const statuses = [];
  component.imageSelected.subscribe((file) => selectedImages.push(file));
  component.statusChange.subscribe((status) => statuses.push(status));
  await component.openCamera();

  component.captureCameraPhoto({ videoWidth: 640, videoHeight: 480 });

  assert.equal(selectedImages.length, 1);
  assert.ok(selectedImages[0] instanceof File);
  assert.match(selectedImages[0].name, /^leather-camera-\d+\.jpg$/);
  assert.equal(selectedImages[0].type, 'image/jpeg');
  assert.equal(component.cameraStream, null);
  assert.equal(cameraTrackStops, 1);
  assert.match(statuses.at(-1), /Photo captured/);
});

test('selecting an image file closes the camera and emits the chosen file', async () => {
  const component = new cameraContext.exports.LeatherCameraComponent();
  const selectedImages = [];
  component.imageSelected.subscribe((file) => selectedImages.push(file));
  await component.openCamera();
  const file = { name: 'hide.jpg' };
  const input = { files: [file], value: 'hide.jpg' };

  component.onImageSelected({ target: input });

  assert.equal(selectedImages[0], file);
  assert.equal(input.value, '');
  assert.equal(component.cameraStream, null);
  assert.equal(cameraTrackStops, 1);
});

test('camera component destruction releases the active stream', async () => {
  const component = new cameraContext.exports.LeatherCameraComponent();
  await component.openCamera();

  component.ngOnDestroy();

  assert.equal(component.cameraStream, null);
  assert.equal(cameraTrackStops, 1);
});

test('leather panel receives the selected photo from its camera input', () => {
  const component = new context.exports.LeatherSheetComponent();
  const file = { name: 'hide.jpg' };

  component.onImageSelected(file);
  component.onCameraStatus('Camera ready.');

  assert.equal(component.selectedFile, file);
  assert.match(component.status, /Camera ready/);
});

test('square reference mode scans without requiring a color sample', async () => {
  const component = new context.exports.LeatherSheetComponent();
  component.setReferenceMode({ target: { value: 'square-reference' } });
  component.selectedFile = { name: 'hide.jpg' };

  await component.scanLeather();
  assert.equal(scanCalls.length, 1);
  assert.equal(scanCalls[0].referenceMode, 'square-reference');
  component.ngOnDestroy();
});

test('leather panel does not change boundary state before controls are ready', () => {
  const component = new context.exports.LeatherSheetComponent();
  controlsReady = false;

  component.clearLeather();

  assert.equal(config.sheetMask instanceof Uint8Array, true);
  assert.equal(config.sheetMaskSource, sourceMask);
  assert.match(component.status, /finish initializing/);
  assert.equal(configUpdates.length, 0);
});

test('leather panel applies the scanned mask before nesting controls are ready', () => {
  const component = new context.exports.LeatherSheetComponent();
  controlsReady = false;
  component.scanOutput = {
    mask: new Uint8Array([1, 0, 1, 1]),
    maskWidth: 2,
    maskHeight: 2,
    maskOffsetX: 0,
    maskOffsetY: 0,
    widthMM: 1,
    heightMM: 1,
    pixelsPerMM: 2,
    areaMM2: 0.75,
    preview: new Blob(),
    previewWidth: 2,
    previewHeight: 2,
    referenceMode: 'corner-markers',
  };

  component.applyDetectedBoundary();

  assert.equal(config.sheetWidthMM, 1);
  assert.equal(config.sheetHeightMM, 1);
  assert.equal(config.sheetMaskSource.width, 2);
  assert.equal(config.sheetMaskSource.height, 2);
  assert.deepEqual(Array.from(config.sheetMaskSource.data), [1, 0, 1, 1]);
  assert.equal(config.sheetMask.length, config.widthPX * config.heightPX);
  assert.equal(config.GA.GENERATIONS, 10);
  assert.equal(config.GA.POPULATION_SIZE, 20);
  assert.equal(config.GA.MUTATION_RATE, 0.1);
  assert.match(component.status, /Leather boundary applied/);
  assert.deepEqual(canvasCommands.map(({ type }) => type), ['refresh-sheet']);
});

test('leather panel excludes marked defect regions from the applied nesting mask', () => {
  const component = new context.exports.LeatherSheetComponent();
  component.scanOutput = {
    mask: new Uint8Array(16).fill(1),
    maskWidth: 4,
    maskHeight: 4,
    maskOffsetX: 0,
    maskOffsetY: 0,
    widthMM: 100,
    heightMM: 100,
    pixelsPerMM: 2,
    areaMM2: 10000,
    preview: new Blob(),
    previewWidth: 4,
    previewHeight: 4,
    referenceMode: 'corner-markers',
  };
  component.defectRegions = [[
    { x: 1, y: 1 },
    { x: 3, y: 1 },
    { x: 3, y: 3 },
    { x: 1, y: 3 },
  ]];

  component.applyDetectedBoundary();

  assert.deepEqual(Array.from(config.sheetMaskSource.data), [
    1, 1, 1, 1,
    1, 0, 0, 1,
    1, 0, 0, 1,
    1, 1, 1, 1,
  ]);
  assert.equal(config.sheetMaskSource.pixelsPerMM, undefined);
  assert.match(component.status, /4 defect pixels excluded/);
});

test('defect editor opens large, supports polygon points, zoom, and panning', () => {
  const component = new context.exports.LeatherSheetComponent();
  component.scanOutput = { previewWidth: 1000, previewHeight: 500 };
  component.startDefectRegion();

  const addPoint = (x, y) => component.addDefectPoint({
    currentTarget: {
      getScreenCTM: () => ({ inverse: () => ({}) }),
      createSVGPoint: () => ({
        matrixTransform: () => ({ x, y }),
      }),
    },
    clientX: x,
    clientY: y,
  });
  addPoint(100, 100);
  addPoint(200, 100);
  addPoint(200, 200);
  component.finishDefectRegion();

  assert.equal(component.defectEditorOpen, true);
  assert.equal(component.defectRegions.length, 1);
  assert.equal(component.activeDefectPoints.length, 0);

  component.setDefectTool('pan');
  const svg = {
    getScreenCTM: () => ({ inverse: () => ({}) }),
    createSVGPoint: () => ({
      x: 0,
      y: 0,
      matrixTransform() {
        return { x: this.x, y: this.y };
      },
    }),
    setPointerCapture() {},
    hasPointerCapture: () => true,
    releasePointerCapture() {},
  };
  component.startPanning({
    currentTarget: svg,
    pointerId: 7,
    clientX: 100,
    clientY: 100,
    preventDefault() {},
  });
  component.panImage({
    currentTarget: svg,
    pointerId: 7,
    clientX: 120,
    clientY: 110,
  });
  component.stopPanning({ currentTarget: svg, pointerId: 7 });

  assert.equal(component.defectPanX, 20);
  assert.equal(component.defectPanY, 10);
  component.zoomIn();

  assert.equal(component.defectZoom, 1.25);
  assert.match(component.defectViewTransform, /translate\(-100 -50\) scale\(1.25\)/);
});

test('leather panel rejects defect markings that remove the entire detected hide', () => {
  const component = new context.exports.LeatherSheetComponent();
  component.scanOutput = {
    mask: new Uint8Array(4).fill(1),
    maskWidth: 2,
    maskHeight: 2,
    maskOffsetX: 0,
    maskOffsetY: 0,
    widthMM: 100,
    heightMM: 100,
    pixelsPerMM: 2,
    areaMM2: 10000,
    preview: new Blob(),
    previewWidth: 2,
    previewHeight: 2,
    referenceMode: 'corner-markers',
  };
  component.defectRegions = [[
    { x: 0, y: 0 },
    { x: 2, y: 0 },
    { x: 2, y: 2 },
    { x: 0, y: 2 },
  ]];

  component.applyDetectedBoundary();

  assert.equal(configUpdates.length, 0);
  assert.match(component.status, /Every detected leather pixel is marked as defective/);
});

test('leather panel reports when no mobile boundary is present', () => {
  config.sheetMask = undefined;
  config.sheetMaskSource = undefined;
  const component = new context.exports.LeatherSheetComponent();

  assert.equal(component.hasBoundary, false);
  component.clearLeather();
  assert.match(component.status, /No mobile leather boundary/);
  assert.equal(configUpdates.length, 0);
});
