import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const appUrl = new URL('../src/app/', import.meta.url);
const sidebarConfig = {
  sheetWidthMM: 2400,
  sheetHeightMM: 1200,
  GA: {
    GENERATIONS: 75,
    POPULATION_SIZE: 120,
    MUTATION_RATE: 0.15,
    ROTATION_MODE: 'five-degree',
  },
  paddingMM: 4,
};
const tokenNames = [
  'ConfigStateService',
  'NestingControlsStateService',
  'PartLibraryStateService',
  'PartLibraryCommandsBridgeService',
  'ConfigFormService',
  'CadUploadCommandsBridgeService',
  'NestingCommandsBridgeService',
];
const tokens = Object.fromEntries(tokenNames.map((name) => [name, class {}]));
const services = {
  ConfigStateService: {
    config: () => sidebarConfig,
  },
  NestingControlsStateService: {
    nestingComplete: () => nestingComplete,
  },
  PartLibraryStateService: {
    filteredPieces: () => [],
    pieces: () => [],
    materials: () => [],
    quantities: () => ({}),
    defaultQuantities: () => ({}),
    selectedMaterial: () => '',
    setSelectedMaterial: (material) => selectedMaterials.push(material),
    allPiecesSelected: () => true,
    includedPieceCodes: () => includedPieceCodes,
    setAllPiecesSelected: (selected) => allPieceSelectionUpdates.push(selected),
    setPieceIncluded: (...args) => pieceInclusionUpdates.push(args),
    setQuantity: (...args) => quantityUpdates.push(args),
    updateQuantities: (value) => bulkQuantityUpdates.push(value),
  },
  PartLibraryCommandsBridgeService: {
    ready: () => true,
    dispatch: (command) => dispatchedPartCommands.push(command),
  },
  ConfigFormService: {
    ready: () => true,
    update: (...args) => configUpdates.push(args),
  },
  CadUploadCommandsBridgeService: {
    ready: () => true,
    dispatch: (file) => dispatchedUploadFiles.push(file),
  },
  NestingCommandsBridgeService: {
    ready: () => true,
    dispatch: (command) => dispatchedNestingCommands.push(command),
  },
};
const dispatchedPartCommands = [];
const dispatchedUploadFiles = [];
const dispatchedNestingCommands = [];
const configUpdates = [];
const selectedMaterials = [];
const allPieceSelectionUpdates = [];
const pieceInclusionUpdates = [];
let includedPieceCodes = [];
let nestingComplete = false;
const quantityUpdates = [];
const bulkQuantityUpdates = [];
const inputValidity = [];

class EventEmitter {
  listeners = [];
  emit(value) {
    for (const listener of this.listeners) listener(value);
  }
}

class InputElement {
  constructor({ type = 'number', value = '', files = [], checked = false } = {}) {
    this.type = type;
    this.value = value;
    this.files = files;
    this.checked = checked;
    this.dataset = {};
    this.validityMessage = '';
    this.validityReports = 0;
  }

  setCustomValidity(message) {
    this.validityMessage = message;
    inputValidity.push(message);
  }

  reportValidity() {
    this.validityReports += 1;
    return !this.validityMessage;
  }
}

const angularCore = {
  Component: () => (target) => target,
  EventEmitter,
  Input: () => () => {},
  inject: (token) => {
    const name = tokenNames.find((serviceName) => tokens[serviceName] === token);
    assert(name, `Unexpected injection token: ${token.name}`);
    return services[name];
  },
  Output: () => () => {},
};

function compileComponent(fileName, dependencies) {
  const componentUrl = new URL(fileName, appUrl);
  const source = readFileSync(componentUrl, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      experimentalDecorators: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const componentDependencies = {
    '@angular/core': angularCore,
    ...dependencies,
  };
  const context = vm.createContext({
    exports: {},
    HTMLInputElement: InputElement,
    require: (specifier) => {
      assert(Object.hasOwn(componentDependencies, specifier), `Unexpected import: ${specifier}`);
      return componentDependencies[specifier];
    },
  });
  vm.runInContext(outputText, context, { filename: componentUrl.href });
  return context.exports;
}

const configStateDependency = {
  '../../../store/config-state.service': { ConfigStateService: tokens.ConfigStateService },
};
const configFormDependencies = {
  ...configStateDependency,
  '../../../store/config-form.service': { ConfigFormService: tokens.ConfigFormService },
  '../../../store/config-defaults': {
    MAX_SHEET_HEIGHT_MM: 3000,
    MAX_SHEET_WIDTH_MM: 1500,
  },
  '../../store/config-state.service': { ConfigStateService: tokens.ConfigStateService },
  '../../store/config-form.service': { ConfigFormService: tokens.ConfigFormService },
  '../../shared/components/numeric-field/numeric-field.component': {
    NumericFieldComponent: class {},
  },
  '../../shared/components/sidebar-section-title/sidebar-section-title.component': {
    SidebarSectionTitleComponent: class {},
  },
};
const partLibraryDependencies = {
  '../../../store/part-library-state.service': { PartLibraryStateService: tokens.PartLibraryStateService },
  '../../../store/part-library-commands-bridge.service': {
    PartLibraryCommandsBridgeService: tokens.PartLibraryCommandsBridgeService,
  },
  '../../../store/cad-upload-commands-bridge.service': {
    CadUploadCommandsBridgeService: tokens.CadUploadCommandsBridgeService,
  },
  '../../../store/nesting-controls-state.service': {
    NestingControlsStateService: tokens.NestingControlsStateService,
  },
  '../../shared/components/sidebar-section-title/sidebar-section-title.component': {
    SidebarSectionTitleComponent: class {},
  },
};
const [
  { NestingSidebarComponent },
  { NestingAlgorithmSettingsComponent },
  { FileImportComponent },
  { NestingControlsComponent },
] = [
  compileComponent('nesting-sidebar/nesting-sidebar.component.ts', {
    ...configFormDependencies,
    './algorithm-settings/nesting-algorithm-settings.component': {
      NestingAlgorithmSettingsComponent: class {},
    },
    './file-import/file-import.component': { FileImportComponent: class {} },
    './leather-sheet/leather-sheet.component': { LeatherSheetComponent: class {} },
    './nesting-controls/nesting-controls.component': { NestingControlsComponent: class {} },
    './models/config-field-change': {},
  }),
  compileComponent(
    'nesting-sidebar/algorithm-settings/nesting-algorithm-settings.component.ts',
    configFormDependencies
  ),
  compileComponent('nesting-sidebar/file-import/file-import.component.ts', partLibraryDependencies),
  compileComponent('nesting-sidebar/nesting-controls/nesting-controls.component.ts', {
    '../../../store/nesting-controls-state.service': {
      NestingControlsStateService: tokens.NestingControlsStateService,
    },
    '../../../store/nesting-commands-bridge.service': {
      NestingCommandsBridgeService: tokens.NestingCommandsBridgeService,
    },
    '../../control-button/control-button.component': { ControlButtonComponent: class {} },
    '../../shared/components/sidebar-section-title/sidebar-section-title.component': {
      SidebarSectionTitleComponent: class {},
    },
  }),
];

const { NumericFieldComponent } = compileComponent(
  'shared/components/numeric-field/numeric-field.component.ts',
  {}
);

function assertJsonEqual(actual, expected) {
  assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected);
}

test('sidebar contains leather scanning, algorithm, import, and nesting sections', () => {
  const template = readFileSync(new URL('nesting-sidebar/nesting-sidebar.component.html', appUrl), 'utf8');
  assert.doesNotMatch(template, /<cad-sheet-dimensions/);
  assert.match(template, /<cad-leather-sheet\s*\/>/);
  assert.match(template, /<cad-nesting-algorithm-settings/);
  assert.match(template, /<cad-file-import\s*\/>/);
  assert.match(template, /<cad-nesting-controls\s*\/>/);
});

test('sidebar sections use the shared title component', () => {
  const sectionTemplates = [
    'nesting-sidebar/leather-sheet/leather-sheet.component.html',
    'nesting-sidebar/algorithm-settings/nesting-algorithm-settings.component.html',
    'nesting-sidebar/file-import/file-import.component.html',
    'nesting-sidebar/nesting-controls/nesting-controls.component.html',
  ].map((fileName) => readFileSync(new URL(fileName, appUrl), 'utf8'));

  for (const template of sectionTemplates) {
    assert.match(template, /<cad-section-title>/);
  }
  assert.match(sectionTemplates[2], /title-action id="pieceCount"/);
});

test('sidebar numeric fields share the reusable numeric input component', () => {
  const templates = [
    'nesting-sidebar/algorithm-settings/nesting-algorithm-settings.component.html',
  ].map((fileName) => readFileSync(new URL(fileName, appUrl), 'utf8'));

  for (const template of templates) {
    assert.match(template, /<cad-numeric-field/);
  }
  assert.match(templates[0], /label="Generations"/);
  assert.match(templates[0], /label="Part Spacing \(mm\)"/);
  assert.match(templates[0], /id="sheetWidthInput"/);
  assert.match(templates[0], /id="sheetHeightInput"/);
  assert.match(templates[0], /hasLeatherBoundary/);
  assert.doesNotMatch(templates[0], /Sheet size is fixed to the detected leather boundary/);
  assert.doesNotMatch(templates[0], /Population Size|Mutation Rate|populationInput|mutationInput/);
});

test('sheet-size fields disable only while a leather boundary is present', () => {
  const algorithm = new NestingAlgorithmSettingsComponent();
  assert.equal(algorithm.hasLeatherBoundary, false);

  sidebarConfig.sheetMask = new Uint8Array([1]);
  assert.equal(algorithm.hasLeatherBoundary, true);
  sidebarConfig.sheetMask = undefined;

  sidebarConfig.sheetMaskSource = {
    data: new Uint8Array([1]),
    width: 1,
    height: 1,
  };
  assert.equal(algorithm.hasLeatherBoundary, true);
  delete sidebarConfig.sheetMaskSource;
});

test('sheet sizes display and emit values rounded to two decimal places', () => {
  const algorithm = new NestingAlgorithmSettingsComponent();
  const changes = [];
  algorithm.configChanged.listeners.push((change) => changes.push(change));
  sidebarConfig.sheetWidthMM = 1234;
  sidebarConfig.sheetHeightMM = 2345;

  assert.equal(algorithm.sheetWidthM, 1.23);
  assert.equal(algorithm.sheetHeightM, 2.35);

  algorithm.onConfigChange('sheetWidth', 1.236);

  assertJsonEqual(changes, [
    { field: 'sheetWidth', value: 1.24 },
  ]);
  sidebarConfig.sheetWidthMM = 2400;
  sidebarConfig.sheetHeightMM = 1200;
});

test('numeric field emits a number when its input changes', () => {
  const field = new NumericFieldComponent();
  const values = [];
  const inputEvents = [];
  field.valueChange.listeners.push((value) => values.push(value));
  field.inputChange.listeners.push((event) => inputEvents.push(event));
  const event = { currentTarget: new InputElement({ value: '75' }) };

  field.onChange(event);

  assert.deepEqual(values, [75]);
  assert.deepEqual(inputEvents, [event]);
});

test('sidebar applies config change while preserving the other current fields', () => {
  const component = new NestingSidebarComponent();

  component.onConfigChange({ field: 'mutation', value: 0.25 });

  assert.equal(configUpdates.length, 1);
  assert.equal(configUpdates[0][0], 'mutation');
  assertJsonEqual(configUpdates[0][1], {
    width: 2.4,
    height: 1.2,
    generations: 75,
    population: 120,
    mutation: 0.25,
    padding: 4,
  });
});

test('sidebar forwards sheet-size changes to the config form', () => {
  const component = new NestingSidebarComponent();

  component.onConfigChange({ field: 'sheetWidth', value: 1.1 });

  assert.equal(configUpdates.at(-1)[0], 'sheetWidth');
  assertJsonEqual(configUpdates.at(-1)[1], {
    width: 1.1,
    height: 1.2,
    generations: 75,
    population: 120,
    mutation: 0.15,
    padding: 4,
  });
});

test('algorithm fields emit their changed value', () => {
  const algorithm = new NestingAlgorithmSettingsComponent();
  const changes = [];
  algorithm.configChanged.listeners.push((change) => changes.push(change));

  algorithm.onConfigChange('generations', 90);

  assertJsonEqual(changes, [
    { field: 'generations', value: 90 },
  ]);
});

test('rotation mode changes are forwarded through the config form service', () => {
  const component = new NestingSidebarComponent();

  component.onConfigChange({ field: 'rotationMode', value: 'quarter-turn' });

  assert.equal(configUpdates.at(-1)[0], 'rotationMode');
  assertJsonEqual(configUpdates.at(-1)[1], {
    width: 2.4,
    height: 1.2,
    generations: 75,
    population: 120,
    mutation: 0.15,
    padding: 4,
    rotationMode: 'quarter-turn',
  });
});

test('selected files are dispatched and the file input is cleared', () => {
  const component = new FileImportComponent();
  const file = { name: 'parts.dxf' };
  const input = new InputElement({
    type: 'file',
    value: 'C:\\fakepath\\parts.dxf',
    files: [file],
  });

  component.onFileSelected({ currentTarget: input });

  assert.equal(input.value, '');
  assert.equal(dispatchedUploadFiles.at(-1), file);
});

test('part selection updates all and individual nesting inclusion', () => {
  const component = new FileImportComponent();

  component.onAllPiecesSelectedChange({
    currentTarget: new InputElement({ type: 'checkbox', checked: false }),
  });
  component.onPieceIncludedChange({
    currentTarget: new InputElement({ type: 'checkbox', checked: false }),
  }, 'P1');

  assert.deepEqual(allPieceSelectionUpdates.at(-1), false);
  assert.deepEqual(pieceInclusionUpdates.at(-1), ['P1', false]);
  assertJsonEqual(dispatchedPartCommands.slice(-2), [
    { type: 'piece-inclusion-change' },
    { type: 'piece-inclusion-change' },
  ]);
});

test('empty part quantity restores the default quantity of one', () => {
  const component = new FileImportComponent();
  const input = new InputElement({ value: '' });

  component.onQuantityChange({ currentTarget: input }, 'P1');

  assert.equal(input.value, '1');
  assert.equal(input.dataset.previousValue, '1');
  assertJsonEqual(quantityUpdates.at(-1), ['P1', 1]);
  assertJsonEqual(dispatchedPartCommands.at(-1), {
    type: 'quantity-change',
    code: 'P1',
    quantity: 1,
  });
});

test('invalid part quantity is reported and the previous value is restored', () => {
  const component = new FileImportComponent();
  const input = new InputElement({ value: '501' });
  input.dataset.previousValue = '4';

  component.onQuantityChange({ currentTarget: input }, 'P1');

  assert.equal(input.validityMessage, 'Enter a whole number between 0 and 500.');
  assert.equal(input.validityReports, 1);
  assert.equal(input.value, '4');
});

test('valid part quantity updates state and dispatches its command', () => {
  const component = new FileImportComponent();
  const input = new InputElement({ value: '12' });

  component.onQuantityChange({ currentTarget: input }, 'P2');

  assert.equal(input.value, '12');
  assert.equal(input.dataset.previousValue, '12');
  assertJsonEqual(quantityUpdates.at(-1), ['P2', 12]);
  assertJsonEqual(dispatchedPartCommands.at(-1), {
    type: 'quantity-change',
    code: 'P2',
    quantity: 12,
  });
});

test('quantity multiplier applies to visible pieces without resetting its input', () => {
  services.PartLibraryStateService.filteredPieces = () => [{ code: 'P1' }, { code: 'P2' }];
  services.PartLibraryStateService.quantities = () => ({ P1: 2, P2: 3, P3: 7 });
  services.PartLibraryStateService.defaultQuantities = () => ({ P1: 2, P2: 3, P3: 7 });
  const component = new FileImportComponent();
  const input = new InputElement({ value: '3' });

  component.onQuantityMultiplierChange({ currentTarget: input });

  assert.equal(input.value, '3');
  assertJsonEqual(bulkQuantityUpdates.at(-1), { P1: 6, P2: 9 });
  assertJsonEqual(dispatchedPartCommands.at(-1), {
    type: 'quantities-change',
    quantities: { P1: 6, P2: 9 },
  });
  services.PartLibraryStateService.quantities = () => ({ P1: 6, P2: 9, P3: 7 });
  const secondInput = new InputElement({ value: '4' });
  component.onQuantityMultiplierChange({ currentTarget: secondInput });
  assert.equal(secondInput.value, '4');
  assertJsonEqual(bulkQuantityUpdates.at(-1), { P1: 8, P2: 12 });
  services.PartLibraryStateService.filteredPieces = () => [];
  services.PartLibraryStateService.quantities = () => ({});
  services.PartLibraryStateService.defaultQuantities = () => ({});
});

test('quantity multiplier rejects invalid and overflowing values', () => {
  const component = new FileImportComponent();
  const invalidInput = new InputElement({ value: '' });
  component.onQuantityMultiplierChange({ currentTarget: invalidInput });
  assert.equal(invalidInput.validityReports, 1);
  const belowMinimumInput = new InputElement({ value: '0' });
  component.onQuantityMultiplierChange({ currentTarget: belowMinimumInput });
  assert.equal(belowMinimumInput.validityMessage, 'Enter a whole number between 1 and 500.');

  services.PartLibraryStateService.filteredPieces = () => [{ code: 'P1' }];
  services.PartLibraryStateService.quantities = () => ({ P1: 200 });
  services.PartLibraryStateService.defaultQuantities = () => ({ P1: 200 });
  const overflowInput = new InputElement({ value: '3' });
  component.onQuantityMultiplierChange({ currentTarget: overflowInput });
  assert.equal(overflowInput.value, '1');
  assert.equal(overflowInput.validityMessage, 'The resulting quantity must be between 1 and 500.');
  services.PartLibraryStateService.filteredPieces = () => [];
  services.PartLibraryStateService.quantities = () => ({});
  services.PartLibraryStateService.defaultQuantities = () => ({});
});

test('material and focus actions dispatch part-library commands', () => {
  const component = new FileImportComponent();
  component.quantityMultiplier = '4';
  includedPieceCodes = ['P1'];
  nestingComplete = true;

  component.onMaterialChange({ currentTarget: { value: 'Cotton' } });
  component.focusPiece('P1');

  assert.equal(component.quantityMultiplier, '1');
  assert.equal(selectedMaterials.at(-1), 'Cotton');
  assertJsonEqual(dispatchedPartCommands.slice(-2), [
    { type: 'material-change', material: 'Cotton' },
    { type: 'piece-focus', code: 'P1' },
  ]);
  includedPieceCodes = [];
  nestingComplete = false;
});

test('piece focus is disabled until nesting is complete and the part is selected', () => {
  const template = readFileSync(
    new URL('nesting-sidebar/file-import/file-import.component.html', appUrl),
    'utf8'
  );

  assert.match(template, /!nestingControls\.nestingComplete\(\)/);
  assert.match(template, /!partLibrary\.includedPieceCodes\(\)\.includes\(piece\.code\)/);
});

test('nesting controls dispatch commands without transformation', () => {
  const component = new NestingControlsComponent();

  component.onNestingCommand('optimize');

  assert.equal(dispatchedNestingCommands.at(-1), 'optimize');
});

test('nesting actions use the shared control button component', () => {
  const template = readFileSync(
    new URL('nesting-sidebar/nesting-controls/nesting-controls.component.html', appUrl),
    'utf8'
  );
  assert.equal((template.match(/<cad-control-button/g) ?? []).length, 3);
  assert.doesNotMatch(template, /Quick Preview/);
  assert.match(template, /variant="danger"/);
  assert.doesNotMatch(template, /onNestingCommand\('estimate'\)/);
});
