import assert from 'node:assert/strict';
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
  NgZone: ngZoneToken,
  inject: (token) => {
    assert(services.has(token), `Unexpected injection token: ${token.name}`);
    return services.get(token);
  },
};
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
    resizeSheetMask: (_source, width, height) => new Uint8Array(width * height),
  },
  '../../../modules/leather-scan-processor': {
    inspectCornerMarkerAlignment: () => ({ state: 'searching', message: '', corners: null }),
  },
  '../../../modules/opencv-runtime': { loadOpenCv: async () => ({ cv: {} }) },
  '../../../modules/leather-image-scan': {
    scanLeatherImage: async (_file, options) => {
      scanCalls.push(options);
      return {
        mask: new Uint8Array([1, 0, 1, 1]),
        maskWidth: 2,
        maskHeight: 2,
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

test('camera stream is requested and stopped when the camera is closed', async () => {
  const component = new context.exports.LeatherSheetComponent();
  let constraints;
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
  assert.match(component.status, /Camera ready/);

  component.stopCamera();

  assert.equal(component.cameraStream, null);
  assert.equal(cameraTrackStops, 1);
});

test('selected USB camera is requested by device ID and listed after permission', async () => {
  const component = new context.exports.LeatherSheetComponent();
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

test('color swatch mode requires a click sample and passes normalized coordinates to scanning', async () => {
  const component = new context.exports.LeatherSheetComponent();
  component.setReferenceMode({ target: { value: 'color-swatch' } });
  component.selectedFile = { name: 'hide.jpg' };

  await component.scanLeather();
  assert.match(component.status, /Click the solid-colored 15 × 15 cm reference/);
  assert.equal(scanCalls.length, 0);

  component.selectColorSample({
    currentTarget: {
      naturalWidth: 400,
      naturalHeight: 400,
      getBoundingClientRect: () => ({ left: 10, top: 20, width: 200, height: 100 }),
    },
    clientX: 70,
    clientY: 70,
  });
  assert.deepEqual(
    [component.referenceSamplePoint.x, component.referenceSamplePoint.y],
    [0.1, 0.5]
  );
  assert.deepEqual(
    [component.referenceMarkerPoint.x, component.referenceMarkerPoint.y],
    [0.3, 0.5]
  );

  await component.scanLeather();
  assert.equal(scanCalls.length, 1);
  assert.equal(scanCalls[0].referenceMode, 'color-swatch');
  assert.deepEqual(
    [scanCalls[0].samplePoint.x, scanCalls[0].samplePoint.y],
    [0.1, 0.5]
  );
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

test('leather panel applies the scanned mask and adopts its calibrated dimensions', () => {
  const component = new context.exports.LeatherSheetComponent();
  component.scanOutput = {
    mask: new Uint8Array([1, 0, 1, 1]),
    maskWidth: 2,
    maskHeight: 2,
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

test('leather panel reports when no mobile boundary is present', () => {
  config.sheetMask = undefined;
  config.sheetMaskSource = undefined;
  const component = new context.exports.LeatherSheetComponent();

  assert.equal(component.hasBoundary, false);
  component.clearLeather();
  assert.match(component.status, /No mobile leather boundary/);
  assert.equal(configUpdates.length, 0);
});
