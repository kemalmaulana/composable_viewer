// Flutter Viewer — live Flutter UI preview.
//
// Pipeline: editor code -> DartPad compile service (DDC) -> decorated with
// the same bootstrap wrapper DartPad itself uses -> sandboxed
// dartpad.dev/frame.html execution iframe (postMessage 'execute').
//
// The decoration is required: compileDDC returns a bare AMD module
// ('dartpad_main') that nothing executes on its own. The wrapper below
// configures requirejs against the backend's artifacts (dart_sdk.js,
// flutter_web.js) and invokes the module's bootstrap main — mirroring
// dart-pad's pkgs/dartpad_ui/lib/app/execution/view_factory/frame.dart
// (_decorateJavaScript, non-"new DDC" branch).

const COMPILE_URL = 'https://stable.api.dartpad.dev/api/v3/compileNewDDC';
const COMPLETE_URL = 'https://stable.api.dartpad.dev/api/v3/complete';
const VERSION_URL = 'https://stable.api.dartpad.dev/api/v3/version';
const ARTIFACTS_URL = 'https://stable.api.dartpad.dev/artifacts/';
const FRAME_URL = 'frame/index.html'; // local copy of dartpad.dev/frame.html (see frame/)

const DEFAULT_SOURCE = `import 'package:flutter/material.dart';

// The Jetpack Compose "expanding card" sample, translated to Flutter.
// Tap the card to expand/collapse.
void main() => runApp(const JetpackCompose());

class JetpackCompose extends StatefulWidget {
  const JetpackCompose({super.key});

  @override
  State<JetpackCompose> createState() => _JetpackComposeState();
}

class _JetpackComposeState extends State<JetpackCompose> {
  bool expanded = false;

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      debugShowCheckedModeBanner: false,
      theme: ThemeData(brightness: Brightness.dark, useMaterial3: true),
      home: Scaffold(
        body: Center(
          child: Card(
            clipBehavior: Clip.antiAlias,
            child: InkWell(
              onTap: () => setState(() => expanded = !expanded),
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Image.network(
                      'https://upload.wikimedia.org/wikipedia/commons/9/98/Jetpack_Compose_logo.png',
                      width: 220,
                      errorBuilder: (context, error, stackTrace) =>
                          const FlutterLogo(size: 220),
                    ),
                    AnimatedSize(
                      duration: const Duration(milliseconds: 250),
                      child: expanded
                          ? Padding(
                              padding: const EdgeInsets.only(top: 12),
                              child: Text(
                                'Jetpack Compose',
                                style:
                                    Theme.of(context).textTheme.bodyLarge,
                              ),
                            )
                          : const SizedBox.shrink(),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
`;

// Wraps the compiled AMD module in the bootstrap DartPad's frame expects.
// This is the "new DDC" branch of dart-pad's _decorateJavaScript — the
// current backend's artifacts use the dartDevEmbedder module system
// (ddc_module_loader / dart_sdk_new / flutter_web_new).
function decorateJavaScript(javaScript) {
  const lines = [];

  // Redirect print() output to the host console strip.
  lines.push(`
function dartPrint(message) {
  parent.postMessage({
    'sender': 'frame',
    'type': 'stdout',
    'message': message.toString(),
  }, '*');
}
`);

  // Report JS errors (including async assertion failures) to the host.
  lines.push(`
window.onerror = function(message, url, line, column, error) {
  var errorMessage = error == null ? '' : ', error: ' + error;
  parent.postMessage({
    'sender': 'frame',
    'type': 'jserr',
    'message': message + errorMessage
  }, '*');
};
`);

  // requirejs resolves the SDK modules from the backend's artifacts.
  lines.push(`
require.config({
  "baseUrl": "${ARTIFACTS_URL}",
  "waitSeconds": 60,
  "onNodeCreated": function(node, config, id, url) { node.setAttribute('crossorigin', 'anonymous'); }
});
`);

  // Scope __ddcInitCode to this blob in case multiple blobs are loaded into
  // the frame. The code depends on ddc_module_loader already being loaded in
  // the page, so it's wrapped in a function called after the loader is up.
  lines.push('{');
  lines.push('let __ddcInitCode = function() {' + javaScript + '}');
  lines.push(`
function contextLoaded() {
  __ddcInitCode();
  dartDevEmbedder.runMain('package:dartpad_sample/bootstrap.dart', {});
}
function moduleLoaderLoaded() {
  require(["dart_sdk_new", "flutter_web_new"], contextLoaded);
}
require(["ddc_module_loader"], moduleLoaderLoaded);
`);
  lines.push('}');

  return lines.join('\n');
}

// Monaco (VS Code's editor) setup. Loaded from CDN; the worker proxy keeps
// Monaco's web workers working cross-origin.
require.config({
  paths: {
    vs: 'https://cdnjs.cloudflare.com/ajax/libs/monaco-editor/0.52.2/min/vs',
  },
});
self.MonacoEnvironment = {
  getWorkerUrl: () =>
    'data:text/javascript;charset=utf-8,' +
    encodeURIComponent(
      "self.MonacoEnvironment={baseUrl:'https://cdnjs.cloudflare.com/ajax/libs/monaco-editor/0.52.2/min/'};" +
        "importScripts('https://cdnjs.cloudflare.com/ajax/libs/monaco-editor/0.52.2/min/vs/base/worker/workerMain.min.js');"
    ),
};

// Flutter snippets, suggested as you type like VS Code / Android Studio live
// templates. ${1:name} / ${0} are real tab stops.
const SNIPPETS = [
  {
    label: 'stless',
    detail: 'StatelessWidget boilerplate',
    insertText: `class \${1:MyWidget} extends StatelessWidget {
  const \${1:MyWidget}({super.key});

  @override
  Widget build(BuildContext context) {
    return \${0:const Placeholder()};
  }
}`,
  },
  {
    label: 'stful',
    detail: 'StatefulWidget + State boilerplate',
    insertText: `class \${1:MyWidget} extends StatefulWidget {
  const \${1:MyWidget}({super.key});

  @override
  State<\${1:MyWidget}> createState() => _\${1:MyWidget}State();
}

class _\${1:MyWidget}State extends State<\${1:MyWidget}> {
  @override
  Widget build(BuildContext context) {
    return \${0:const Placeholder()};
  }
}`,
  },
  {
    label: 'main',
    detail: 'runApp entry point',
    insertText: 'void main() => runApp(const ${1:MyApp}());',
  },
  {
    label: 'scaf',
    detail: 'Scaffold skeleton',
    insertText: `Scaffold(
  appBar: AppBar(title: const Text('\${1:Title}')),
  body: \${0:const Center(child: Text('Hello'))},
)`,
  },
];

// Context-aware, analyzer-backed suggestions.
//
//  - expression positions (children lists, widget arguments, after '.')
//    -> live semantic completions from the DartPad analysis service
//  - inside a widget's constructor -> its named parameters, taken from the
//    constructor signatures the same service reports (see ctorParams cache)
//  - if the service is unreachable -> the static lists below as a fallback
//
// The /complete endpoint never returns named-argument completions, only
// invocations/identifiers — but every constructor suggestion carries its
// full parameter list, so we harvest those into ctorParams once and serve
// named params from the cache.

// Widget -> named-parameter fallback, used only when the analysis service
// is unreachable.
const WIDGET_PARAMS = {
  Container: ['child', 'padding', 'margin', 'color', 'width', 'height', 'decoration', 'alignment'],
  Padding: ['padding', 'child'],
  Center: ['child'],
  SizedBox: ['width', 'height', 'child'],
  Expanded: ['flex', 'child'],
  Flexible: ['flex', 'child'],
  Column: ['children', 'mainAxisAlignment', 'crossAxisAlignment', 'mainAxisSize'],
  Row: ['children', 'mainAxisAlignment', 'crossAxisAlignment', 'mainAxisSize'],
  Stack: ['children', 'alignment'],
  Positioned: ['top', 'left', 'right', 'bottom', 'width', 'height', 'child'],
  ListView: ['children', 'padding', 'scrollDirection', 'itemCount', 'itemBuilder'],
  GridView: ['gridDelegate', 'children', 'padding'],
  Text: ['style', 'textAlign', 'maxLines', 'overflow'],
  Icon: ['color', 'size'],
  'Image.network': ['width', 'height', 'fit', 'errorBuilder', 'loadingBuilder'],
  'Image.asset': ['width', 'height', 'fit'],
  Card: ['child', 'color', 'elevation', 'margin', 'clipBehavior'],
  Divider: ['height', 'thickness', 'indent', 'endIndent', 'color'],
  TextField: ['controller', 'decoration', 'onChanged', 'obscureText', 'keyboardType'],
  ElevatedButton: ['onPressed', 'child', 'style'],
  FilledButton: ['onPressed', 'child', 'style'],
  OutlinedButton: ['onPressed', 'child', 'style'],
  TextButton: ['onPressed', 'child', 'style'],
  IconButton: ['onPressed', 'icon', 'color', 'iconSize'],
  FloatingActionButton: ['onPressed', 'child', 'tooltip'],
  InkWell: ['onTap', 'child'],
  GestureDetector: ['onTap', 'onDoubleTap', 'onLongPress', 'child'],
  Scaffold: ['appBar', 'body', 'floatingActionButton', 'bottomNavigationBar', 'drawer', 'backgroundColor'],
  AppBar: ['title', 'leading', 'actions', 'backgroundColor', 'elevation'],
  BottomNavigationBar: ['items', 'currentIndex', 'onTap'],
  SafeArea: ['child'],
  Align: ['alignment', 'child'],
  ClipRRect: ['borderRadius', 'child'],
  Opacity: ['opacity', 'child'],
  AnimatedContainer: ['duration', 'child', 'color', 'padding', 'width', 'height', 'decoration'],
  AnimatedOpacity: ['opacity', 'duration', 'child'],
  AnimatedSize: ['duration', 'child'],
  AnimatedCrossFade: ['firstChild', 'secondChild', 'crossFadeState', 'duration'],
  FutureBuilder: ['future', 'builder', 'initialData'],
  StreamBuilder: ['stream', 'builder', 'initialData'],
  MaterialApp: ['home', 'theme', 'darkTheme', 'debugShowCheckedModeBanner', 'routes'],
};

// Widgets offered inside a `children: [...]` list.
const CHILD_WIDGETS = [
  'Text', 'Icon', 'SizedBox', 'Spacer', 'Expanded', 'Flexible', 'Padding',
  'Container', 'Card', 'Divider', 'Image.network', 'ElevatedButton',
  'TextField', 'Center', 'Align', 'GestureDetector',
];

// Small fallback set offered outside any known widget context.
const CORE_WIDGETS = [
  'MaterialApp', 'Scaffold', 'AppBar', 'Center', 'Column', 'Row',
  'Container', 'Text', 'ListView',
];

// Works out where the cursor is, by scanning backwards for the innermost
// unmatched opening bracket. Naive about strings/comments — good enough for
// suggestions, never used for anything correctness-critical.
function getSuggestionContext(model, position) {
  const text = model.getValueInRange({
    startLineNumber: 1,
    startColumn: 1,
    endLineNumber: position.lineNumber,
    endColumn: position.column,
  });
  let parens = 0;
  let brackets = 0;
  let braces = 0;
  for (let i = text.length - 1; i >= 0; i--) {
    const c = text[i];
    if (c === ')') parens++;
    else if (c === ']') brackets++;
    else if (c === '}') braces++;
    else if (c === '(') {
      if (parens === 0) {
        const m = text.slice(0, i).match(/([A-Za-z_.][A-Za-z0-9_.]*)\s*$/);
        return { kind: 'params', name: m ? m[1] : null };
      }
      parens--;
    } else if (c === '[') {
      if (brackets === 0) {
        const m = text.slice(0, i).match(/([A-Za-z_][A-Za-z0-9_]*)\s*:\s*$/);
        return { kind: 'list', property: m ? m[1] : null };
      }
      brackets--;
    } else if (c === '{') {
      if (braces === 0) return { kind: 'block' };
      braces--;
    }
  }
  return { kind: 'toplevel' };
}

// Calls the DartPad analysis service for semantic completions at `offset`.
function fetchCompletions(source, offset) {
  return fetch(COMPLETE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ source, offset }),
  }).then((r) => r.json());
}

// Splits on commas that are not nested inside any brackets.
function splitTopLevel(text) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if ('(<[{'.includes(c)) depth++;
    else if (')>]}'.includes(c)) depth--;
    else if (c === ',' && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

// Parses an elementParameters signature into [{ name, type, required }].
// Handles both all-named "({Key? key, ...})" and mixed
// "(String data, {Key? key, ...})" — only the named ({...}) section is
// extracted; positional params are not suggestible as `name:`.
function parseParams(sig) {
  const m = sig.match(/\{([\s\S]*)\}/);
  if (!m) return [];
  const out = [];
  for (let part of splitTopLevel(m[1])) {
    part = part.trim();
    if (!part) continue;
    const required = part.startsWith('required ');
    if (required) part = part.slice('required '.length).trim();
    // Strip a default value (" = ..." at top level).
    let depth = 0;
    for (let i = 0; i < part.length; i++) {
      const c = part[i];
      if ('(<[{'.includes(c)) depth++;
      else if (')>]}'.includes(c)) depth--;
      else if (c === '=' && depth === 0) {
        part = part.slice(0, i).trim();
        break;
      }
    }
    const sp = part.lastIndexOf(' ');
    if (sp < 0) continue;
    out.push({ type: part.slice(0, sp), name: part.slice(sp + 1), required });
  }
  return out;
}

// Constructor name -> parsed named parameters, harvested once from the
// analysis service using a fixed probe source. One call returns ~500
// constructors with full signatures — every common Material widget.
const ctorParams = new Map();
let ctorParamsPromise = null;
function ensureCtorParams() {
  if (!ctorParamsPromise) {
    const probe =
      "import 'package:flutter/material.dart';\nvoid main() { runApp(";
    ctorParamsPromise = fetchCompletions(probe, probe.length)
      .then((d) => {
        for (const s of d.suggestions || []) {
          if (s.elementKind === 'CONSTRUCTOR' && s.elementParameters) {
            ctorParams.set(s.completion, parseParams(s.elementParameters));
          }
        }
      })
      .catch(() => {
        ctorParamsPromise = null; // allow a retry on the next request
      });
  }
  return ctorParamsPromise;
}

// Constructor name -> parsed named parameters, with on-demand lookup.
// The startup probe above is capped by the backend (~500 constructors), so
// anything it missed (e.g. TextStyle) is fetched here with a prefix-filtered
// probe that the cap can't hide. Misses are cached as [] so we don't refetch.
async function lookupCtorParams(name) {
  await ensureCtorParams();
  if (ctorParams.has(name)) return ctorParams.get(name);
  try {
    const probe =
      "import 'package:flutter/material.dart';\nvoid main() { runApp(" + name;
    const d = await fetchCompletions(probe, probe.length);
    for (const s of d.suggestions || []) {
      if (s.elementKind === 'CONSTRUCTOR' && s.elementParameters) {
        ctorParams.set(s.completion, parseParams(s.elementParameters));
      }
    }
  } catch {
    return undefined; // service unreachable — let the caller fall back
  }
  if (!ctorParams.has(name)) ctorParams.set(name, []); // known miss
  return ctorParams.get(name);
}

// Maps the service's suggestion kinds to Monaco's.
function toCompletionKind(s, K) {
  if (s.kind === 'KEYWORD') return K.Keyword;
  switch (s.elementKind) {
    case 'CONSTRUCTOR':
    case 'CLASS':
      return K.Class;
    case 'ENUM':
      return K.Enum;
    case 'ENUM_CONSTANT':
      return K.EnumMember;
    case 'FUNCTION':
    case 'METHOD':
      return K.Function;
    case 'TYPE_ALIAS':
      return K.Interface;
    case 'GETTER':
    case 'SETTER':
    case 'FIELD':
    case 'PROPERTY':
      return K.Field;
    case 'VARIABLE':
    case 'TOP_LEVEL_VARIABLE':
      return K.Variable;
    case 'LIBRARY':
    case 'PREFIX':
      return K.Module;
    default:
      return K.Text;
  }
}

// Monotonic counter so a slow completion response never wins over a newer
// request for a newer cursor position.
let completionSeq = 0;

// ---------------------------------------------------------------------------
// Tabs: one Monaco model per framework, translation via the shared IR.
//
// flutter -> real preview (DartPad compile pipeline below)
// compose / swiftui -> approximation renderer (js/approx.js)
//
// Smart auto sync: switching tabs translates the source you left into the
// tab you enter — silently if that tab is untouched since its last
// generated version, after a confirm() if you edited it by hand.
// ---------------------------------------------------------------------------

const TABS = {
  flutter: {
    label: 'Flutter', language: 'dart', preview: 'flutter',
    parse: parseDart, emit: emitDart,
  },
  compose: {
    label: 'Compose', language: 'kotlin', preview: 'approx', skin: 'compose',
    parse: parseCompose, emit: emitCompose,
  },
  swiftui: {
    label: 'SwiftUI', language: 'swift', preview: 'approx', skin: 'swiftui',
    parse: parseSwiftUI, emit: emitSwiftUI,
  },
};
let activeTab = 'flutter';

function updateTabBar() {
  document.querySelectorAll('.tab').forEach((b) => {
    const id = b.dataset.tab;
    b.classList.toggle('active', id === activeTab);
    const t = TABS[id];
    const dirty = t.generated && t.model && t.model.getValue() !== t.generated;
    b.classList.toggle('dirty', !!dirty);
  });
}

// Translate from's editor content into to's model, honoring the smart-auto
// overwrite rules. Returns true if to's model now holds a fresh translation.
function syncTab(fromId, toId) {
  const from = TABS[fromId];
  const to = TABS[toId];
  const current = to.model.getValue();
  const untouched = current.trim() === '' || current === to.generated;
  if (!untouched) {
    const ok = confirm(
      to.label + ' has manual edits. Overwrite with a fresh translation from ' + from.label + '?'
    );
    if (!ok) return false;
  }
  let screen;
  try {
    screen = from.parse(from.model.getValue());
  } catch (err) {
    log('Cannot translate ' + from.label + ' → ' + to.label + ': ' + err.message, 'error');
    return false;
  }
  const code = to.emit(screen);
  to.model.setValue(code);
  to.generated = code;
  return true;
}

function switchTab(id) {
  if (id === activeTab || !editor) return;
  const from = TABS[activeTab];
  from.viewState = editor.saveViewState();
  syncTab(activeTab, id);
  activeTab = id;
  const to = TABS[id];
  editor.setModel(to.model);
  if (to.viewState) editor.restoreViewState(to.viewState);
  editor.focus();
  updateTabBar();
  routePreview();
  if (to.preview === 'approx') runApprox();
}

function routePreview() {
  const isFlutter = TABS[activeTab].preview === 'flutter';
  previewFrame.hidden = !isFlutter;
  approxEl.hidden = isFlutter;
}

let editor = null;

require(['vs/editor/editor.main'], () => {
  // Warm the constructor-parameter cache as soon as the editor is up.
  ensureCtorParams();

  monaco.languages.registerCompletionItemProvider('dart', {
    triggerCharacters: ['.'],
    provideCompletionItems: async (model, position) => {
      const word = model.getWordUntilPosition(position);
      let range = new monaco.Range(
        position.lineNumber,
        word.startColumn,
        position.lineNumber,
        word.endColumn
      );
      const K = monaco.languages.CompletionItemKind;
      const snippet =
        monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet;

      const snippetItems = SNIPPETS.map((s) => ({
        ...s,
        range,
        kind: K.Snippet,
        insertTextRules: snippet,
      }));

      // Is the cursor completing a member access (`foo.bar`)?
      const charBefore =
        word.startColumn > 1
          ? model.getValueInRange({
              startLineNumber: position.lineNumber,
              startColumn: word.startColumn - 1,
              endLineNumber: position.lineNumber,
              endColumn: word.startColumn,
            })
          : '';
      const afterDot = charBefore === '.';

      const ctx = getSuggestionContext(model, position);

      // Inside a widget's constructor -> its named parameters, from the
      // analyzer-reported signature. Member access still goes to the live
      // service below.
      if (!afterDot && ctx.kind === 'params' && ctx.name) {
        const params = await lookupCtorParams(ctx.name);
        if (params && params.length) {
          return {
            suggestions: params.map((p, i) => ({
              label: p.name,
              detail: p.type + (p.required ? ' — required' : ''),
              documentation: ctx.name + '(' + p.name + ')',
              range,
              kind: K.Field,
              insertText: p.name + ': $0',
              insertTextRules: snippet,
              // Required parameters first, then declaration order.
              sortText: (p.required ? '0' : '1') + String(i).padStart(3, '0'),
            })),
          };
        }
        // Analyzer lookup failed entirely (offline) — static fallback.
        if (params === undefined && WIDGET_PARAMS[ctx.name]) {
          return {
            suggestions: WIDGET_PARAMS[ctx.name].map((param, i) => ({
              label: param,
              detail: ctx.name,
              range,
              kind: K.Field,
              insertText: param + ': $0',
              insertTextRules: snippet,
              sortText: String(i).padStart(3, '0'),
            })),
          };
        }
        // Constructor the analyzer doesn't know (user-defined widget, or a
        // typo) — nothing meaningful to offer here; showing snippets like
        // `stless` inside an argument list is nonsense, so offer nothing.
        return { suggestions: [] };
      }

      // Expression position — ask the analysis service for real semantic
      // completions. Debounced: only the latest request in a burst runs.
      const seq = ++completionSeq;
      await new Promise((resolve) => setTimeout(resolve, 200));
      if (seq !== completionSeq) return { suggestions: [] };

      try {
        const d = await fetchCompletions(
          model.getValue(),
          model.getOffsetAt(position)
        );
        if (seq !== completionSeq) return { suggestions: [] };

        // The service reports the exact range its completions replace.
        const start = model.getPositionAt(d.replacementOffset);
        const end = model.getPositionAt(
          d.replacementOffset + d.replacementLength
        );
        range = monaco.Range.fromPositions(start, end);

        const items = (d.suggestions || [])
          .slice()
          .sort((a, b) => (b.relevance || 0) - (a.relevance || 0))
          .slice(0, 150)
          .map((s) => {
            const item = {
              label: s.completion,
              filterText: s.completion,
              detail: s.returnType || undefined,
              documentation: s.elementParameters || undefined,
              range,
              kind: toCompletionKind(s, K),
              sortText: String(100000 - (s.relevance || 0)).padStart(7, '0'),
            };
            if (s.deprecated) {
              item.tags = [monaco.languages.CompletionItemTag.Deprecated];
            }
            // Invocations get parentheses + a tab stop, like VS Code.
            if (s.kind === 'INVOCATION') {
              item.insertText = s.completion + '($0)';
              item.insertTextRules = snippet;
            }
            return item;
          });

        return { suggestions: afterDot ? items : [...snippetItems, ...items] };
      } catch (err) {
        // Offline fallback: the static lists.
        if (ctx.kind === 'list' && ctx.property === 'children') {
          return {
            suggestions: CHILD_WIDGETS.map((name, i) => ({
              label: name,
              range,
              kind: K.Class,
              sortText: String(i).padStart(3, '0'),
            })),
          };
        }
        return {
          suggestions: [
            ...snippetItems,
            ...CORE_WIDGETS.map((name) => ({ label: name, range, kind: K.Class })),
          ],
        };
      }
    },
  });

  // One model per tab; Flutter starts with the sample, the others start
  // empty and get their first translation on first switch.
  for (const [id, tab] of Object.entries(TABS)) {
    tab.model = monaco.editor.createModel(
      id === 'flutter' ? DEFAULT_SOURCE : '',
      tab.language
    );
    // Flutter's sample is its canonical generated state; other tabs start
    // empty and get their first translation on first switch.
    tab.generated = id === 'flutter' ? DEFAULT_SOURCE : '';
    tab.viewState = null;
  }

  editor = monaco.editor.create(document.getElementById('editor'), {
    model: TABS.flutter.model,
    theme: 'vs-dark',
    fontSize: 14,
    fontFamily:
      "'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
    minimap: { enabled: true },
    automaticLayout: true,
    tabSize: 2,
    insertSpaces: true,
    scrollBeyondLastLine: false,
    padding: { top: 8 },
    stickyScroll: { enabled: false },
    // VS Code defaults — Ctrl+Space triggers this list explicitly, typing
    // triggers it automatically.
    quickSuggestions: true,
    suggestOnTriggerCharacters: true,
    wordBasedSuggestions: 'currentDocument',
    tabCompletion: 'on',
    acceptSuggestionOnEnter: 'on',
  });

  // Explicit trigger, same as VS Code. (Monaco binds this by default too;
  // keeping it explicit so the binding survives future Monaco upgrades.)
  editor.addCommand(monaco.KeyMod.WinCtrl | monaco.KeyCode.Space, () => {
    editor.trigger('keyboard', 'editor.action.triggerSuggest', {});
  });

  // Cmd/Ctrl+S — save & update the preview (the only thing that runs it).
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, run);

  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, run);

  editor.onDidChangeModelContent(updateTabBar);

  document.querySelectorAll('.tab').forEach((b) => {
    b.addEventListener('click', () => switchTab(b.dataset.tab));
  });

  // Initial render once everything is up — after that, only Save re-runs.
  run();
});

const previewFrame = document.getElementById('preview');
const approxEl = document.getElementById('approx');
const approxBody = document.getElementById('approx-body');
const consoleEl = document.getElementById('console');
const runButton = document.getElementById('run');

let frameReady = false;
let pendingPayload = null;
let canvasKitBaseUrl = ''; // resolved from the version endpoint, best-effort

function log(message, kind) {
  consoleEl.textContent = message;
  consoleEl.className = 'console' + (kind ? ' ' + kind : '');
}

// The frame announces itself once loaded; it also forwards stdout/stderr.
window.addEventListener('message', (e) => {
  const obj = e.data;
  if (!obj || obj.sender !== 'frame') return;

  if (obj.type === 'ready') {
    frameReady = true;
    consoleEl.dataset.ready = 'yes';
    if (pendingPayload) {
      sendExecute(pendingPayload);
      log('[frame ready] execute sent (' + (pendingPayload.js.length / 1024).toFixed(0) + ' KB)', 'ok');
      pendingPayload = null;
    } else {
      log('[frame ready] no payload pending');
    }
  } else if (obj.type === 'stderr' || obj.type === 'jserr') {
    log(String(obj.message), 'error');
  } else if (obj.type === 'stdout' && obj.message) {
    log(String(obj.message));
  }
});

function sendExecute(payload) {
  previewFrame.contentWindow.postMessage(
    {
      command: 'execute',
      js: payload.js,
      canvasKitBaseUrl: payload.canvasKitBaseUrl,
    },
    '*'
  );
}

// Fresh frame state per run (same as DartPad's non-reload path): reload the
// iframe, then send once it reports ready.
function resetFrame() {
  frameReady = false;
  previewFrame.src = FRAME_URL;
}

// Resolve the CanvasKit build matching the backend's Flutter engine, so the
// frame loads a compatible engine.
fetch(VERSION_URL)
  .then((r) => r.json())
  .then((v) => {
    if (v.engineVersion) {
      canvasKitBaseUrl =
        'https://www.gstatic.com/flutter-canvaskit/' + v.engineVersion + '/';
    }
  })
  .catch(() => {});

let running = false;

// Run dispatches per tab: Flutter compiles for real; Compose/SwiftUI render
// the approximation from the current editor content.
function run() {
  if (TABS[activeTab].preview === 'flutter') runFlutter();
  else runApprox();
}

function runApprox() {
  const tab = TABS[activeTab];
  try {
    const screen = tab.parse(tab.model.getValue());
    renderApprox(approxBody, screen, tab.skin);
    log('Approximation rendered from ' + tab.label + ' code — not a real runtime.', 'ok');
  } catch (err) {
    log(tab.label + ' parse failed: ' + err.message, 'error');
  }
}

async function runFlutter() {
  if (running || !editor) return;
  running = true;
  runButton.disabled = true;
  log('Compiling…');

  try {
    const response = await fetch(COMPILE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: editor.getValue() }),
    });

    const body = await response.json();

    if (!response.ok) {
      const message =
        body && body.error && body.error.message
          ? body.error.message
          : 'Compilation failed (HTTP ' + response.status + ')';
      log(message, 'error');
      return;
    }

    log(
      'Running — first load pulls ~60 MB of SDK artifacts, then runs from cache.',
      'ok'
    );
    pendingPayload = { js: decorateJavaScript(body.result), canvasKitBaseUrl };
    resetFrame();
    if (frameReady) {
      // resetFrame() just cleared this, so in practice we always wait for
      // the 'ready' message; kept for completeness.
      sendExecute(pendingPayload);
      pendingPayload = null;
    }
  } catch (err) {
    log('Compile request failed: ' + err, 'error');
  } finally {
    running = false;
    runButton.disabled = false;
  }
}

runButton.addEventListener('click', run);

// Cmd/Ctrl+S also works when focus is outside the editor — and must not
// reach the browser's own Save Page dialog.
window.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === 's') {
    e.preventDefault();
    run();
  }
});
