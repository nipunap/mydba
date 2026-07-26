class EventEmitter<T> {
  private listeners: Array<(e: T) => unknown> = [];
  event = (listener: (e: T) => unknown): Disposable => {
    this.listeners.push(listener);
    const d = new Disposable();
    d.dispose = () => { const i = this.listeners.indexOf(listener); if (i >= 0) this.listeners.splice(i, 1); };
    return d;
  };
  fire(data: T): void { this.listeners.forEach(l => l(data)); }
}

class Disposable {
  dispose(): void { /* no-op */ }
  [Symbol.dispose](): void { this.dispose(); }
}

const ConfigurationTarget = { Global: 1, Workspace: 2, WorkspaceFolder: 3 };

class OutputChannel {
  constructor(public name: string) {}
  appendLine = jest.fn();
  append = jest.fn();
  clear = jest.fn();
  show = jest.fn();
  hide = jest.fn();
  dispose = jest.fn();
  replace = jest.fn();
}

class SecretStorage {
  private _data = new Map<string, string>();
  get = jest.fn(async (key: string) => this._data.get(key));
  store = jest.fn(async (key: string, value: string) => { this._data.set(key, value); });
  delete = jest.fn(async (key: string) => this._data.delete(key));
  onDidChange = new EventEmitter<{ key: string }>().event;
}

class Memento {
  private store = new Map<string, unknown>();
  get = jest.fn(<T>(key: string, defaultValue?: T) => (this.store.has(key) ? this.store.get(key) : defaultValue) as T);
  update = jest.fn(async (key: string, value: unknown) => { this.store.set(key, value); });
  keys = jest.fn(() => Array.from(this.store.keys()));
}

class ExtensionContext {
  subscriptions: Disposable[] = [];
  workspaceState = new Memento();
  globalState = new Memento();
  secrets = new SecretStorage();
  extensionUri = { scheme: 'file', authority: '', path: '/mock-extension', query: '', fragment: '', with: () => this.extensionUri, toString: () => 'file:///mock-extension', toJSON: () => '{}' };
  extensionPath = '/mock-extension';
  storagePath = '/mock-storage';
  globalStoragePath = '/mock-global-storage';
  logPath = '/mock-log';
  asAbsolutePath = jest.fn((relativePath: string) => `/mock-extension/${relativePath}`);
  extensionMode = 1;
}

const window = {
  createOutputChannel: jest.fn((name: string) => new OutputChannel(name)),
  createTreeView: jest.fn(),
  registerTreeDataProvider: jest.fn(),
  showInformationMessage: jest.fn(),
  showWarningMessage: jest.fn(),
  showErrorMessage: jest.fn(),
  showInputBox: jest.fn(),
  showQuickPick: jest.fn(),
  showOpenDialog: jest.fn(),
  showSaveDialog: jest.fn(),
  setStatusBarMessage: jest.fn(),
  withProgress: jest.fn(),
  activeTextEditor: undefined,
  visibleTextEditors: [],
  onDidChangeActiveTextEditor: new EventEmitter(),
  onDidChangeVisibleTextEditors: new EventEmitter(),
  terminals: [],
  createTerminal: jest.fn(),
  state: 'normal' as const,
};

const workspace = {
  getConfiguration: jest.fn((_section?: string) => ({
    get: jest.fn(<T>(key: string, defaultValue?: T) => defaultValue as T),
    update: jest.fn(async () => {}),
    has: jest.fn(() => true),
    inspect: jest.fn(() => undefined),
  })),
  workspaceFolders: [],
  workspaceFile: undefined,
  name: 'mock-workspace',
  rootPath: '/mock-root',
  workspaceFoldersChanged: new EventEmitter(),
  onDidChangeConfiguration: new EventEmitter<void>().event,
  onDidChangeWorkspaceFolders: new EventEmitter().event,
  onDidOpenTextDocument: new EventEmitter().event,
  onDidCloseTextDocument: new EventEmitter().event,
  onDidSaveTextDocument: new EventEmitter().event,
  openTextDocument: jest.fn(),
  applyEdit: jest.fn(),
  registerTextDocumentContentProvider: jest.fn(),
};

const commands = {
  executeCommand: jest.fn(async () => {}),
  registerCommand: jest.fn((id: string, handler: (...args: unknown[]) => unknown) => {
    handler({});
    const d = new Disposable();
    d.dispose = jest.fn();
    return d;
  }),
  registerTextEditorCommand: jest.fn(),
};

const env = {
  machineId: 'mock-machine-id',
  sessionId: 'mock-session-id',
  appName: 'Visual Studio Code',
  appRoot: '/mock-vscode',
  language: 'en',
  uriScheme: 'vscode',
  clipboard: { writeText: jest.fn(async () => {}), readText: jest.fn(async () => '') },
  openExternal: jest.fn(async () => true),
  asExternalUri: jest.fn(async (uri: Uri) => uri),
};

class Uri {
  scheme: string;
  authority: string;
  path: string;
  query: string;
  fragment: string;
  private static cache = new Map<string, Uri>();
  constructor(scheme: string, authority: string, path: string, query: string, fragment: string) {
    this.scheme = scheme; this.authority = authority; this.path = path; this.query = query; this.fragment = fragment;
  }
  with(change: Partial<Uri>): Uri {
    return new Uri(change.scheme || this.scheme, change.authority || this.authority, change.path || this.path, change.query || this.query, change.fragment || this.fragment);
  }
  toString(_skipEncoding?: boolean): string {
    return `${this.scheme}://${this.authority}${this.path}${this.query ? '?' + this.query : ''}${this.fragment ? '#' + this.fragment : ''}`;
  }
  toJSON(): object { return { scheme: this.scheme, authority: this.authority, path: this.path, query: this.query, fragment: this.fragment }; }
  static parse(value: string): Uri {
    const cached = Uri.cache.get(value); if (cached) return cached;
    const uri = new Uri('', '', '', '', '');
    const match = value.match(/^([^:]+):\/\/([^/]*)([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/);
    if (match) { uri.scheme = match[1]; uri.authority = match[2]; uri.path = match[3]; uri.query = match[4] || ''; uri.fragment = match[5] || ''; }
    else { uri.path = value; }
    Uri.cache.set(value, uri);
    return uri;
  }
  static file(path: string): Uri { return Uri.parse(`file:///${path}`); }
  static joinPath(base: Uri, ...pathSegments: string[]): Uri { return new Uri(base.scheme, base.authority, [base.path, ...pathSegments].join('/'), base.query, base.fragment); }
}

const OverviewRulerLane = { Left: 1, Center: 2, Right: 4, Full: 8 };
const ThemeColor = {};

module.exports = {
  EventEmitter,
  Disposable,
  ConfigurationTarget,
  OutputChannel,
  SecretStorage,
  Memento,
  ExtensionContext,
  window,
  workspace,
  commands,
  env,
  Uri,
  OverviewRulerLane,
  ThemeColor,
};
