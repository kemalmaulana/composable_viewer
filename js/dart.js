// Dart <-> IR. Parser maps Flutter widget trees onto the shared IR;
// emitter produces canonical, compilable Flutter source from IR.
//
// Unsupported constructs become IR.unsupported() and are emitted back as
// TODO comments — translation never fails hard on real-world code.

'use strict';

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

// Colors.xxx -> 'xxx' ; Color(0xFFAABBCC) -> '#AABBCC'
function dartColor(e) {
  if (!e) return undefined;
  if (e.kind === 'member' && e.path.startsWith('Colors.')) return e.path.slice(7);
  if (e.kind === 'call' && e.name === 'Color') {
    const v = posArg(e, 0);
    if (v && v.kind === 'number') {
      const hex = v.value.replace(/^0x/i, '');
      return '#' + hex.slice(-6).toUpperCase();
    }
  }
  return undefined;
}

function dartAlignment(e) {
  if (!e) return undefined;
  if (e.kind === 'member' && e.path.startsWith('Alignment.')) return e.path.slice(10);
  if (e.kind === 'member' && e.path.startsWith('AlignmentDirectional.')) return e.path.slice(21);
  return undefined;
}

// EdgeInsets.all(16) / .only(...) / .symmetric(...) arrive as access chains.
function dartInsets(e) {
  if (!e) return undefined;
  const flat = flattenAccess(e);
  if (!flat || !flat.startsWith('EdgeInsets.')) return undefined;
  // Walk to the innermost access (the actual factory call with args).
  let cur = e;
  while (cur && cur.kind === 'access' && cur.target && cur.target.kind === 'access') cur = cur.target;
  const argsSrc = cur && cur.args ? cur.args : [];
  const get = (n) => {
    const a = argsSrc.find((x) => x.name === n);
    return a ? numOf(a.value) : undefined;
  };
  if (flat.startsWith('EdgeInsets.all')) {
    const v = posArg(cur, 0);
    return { all: numOf(v) };
  }
  if (flat.startsWith('EdgeInsets.only')) {
    const out = {};
    for (const side of ['left', 'top', 'right', 'bottom']) {
      const v = get(side);
      if (v !== undefined) out[side] = v;
    }
    return out;
  }
  if (flat.startsWith('EdgeInsets.symmetric')) {
    const out = {};
    const h = get('horizontal');
    const v = get('vertical');
    if (h !== undefined) { out.left = h; out.right = h; }
    if (v !== undefined) { out.top = v; out.bottom = v; }
    return out;
  }
  return undefined;
}

function dartTextStyle(e) {
  // Theme.of(context).textTheme.bodyLarge -> {style:'bodyLarge'}
  // TextStyle(fontSize: 20, color: Colors.red) -> {fontSize, color}
  if (!e) return {};
  const flat = flattenAccess(e);
  if (flat && /Theme\.of\(\)\.textTheme\.(\w+)/.test(flat)) {
    return { style: flat.match(/textTheme\.(\w+)/)[1] };
  }
  if (e.kind === 'call' && e.name === 'TextStyle') {
    const out = {};
    const fs = argOf(e, 'fontSize');
    if (fs) out.fontSize = numOf(fs);
    const col = dartColor(argOf(e, 'color'));
    if (col) out.color = col;
    const fw = argOf(e, 'fontWeight');
    if (fw && fw.kind === 'member') out.fontWeight = fw.path.replace('FontWeight.', '');
    return out;
  }
  return {};
}

function dartOnTap(e) {
  if (!e) return undefined;
  if (e.kind === 'statetoggle') return { kind: 'toggle', state: e.name };
  return undefined; // arbitrary lambdas are out of subset
}

// Transparent wrappers: descended into, dropping the wrapper itself.
const DART_TRANSPARENT = new Set([
  'MaterialApp', 'Scaffold', 'AnimatedSize', 'AnimatedOpacity', 'AnimatedContainer',
  'SafeArea', 'KeyedSubtree', 'Semantics',
]);
// Args that hold the meaningful child for transparent wrappers.
const DART_DESCEND_ARGS = ['home', 'body', 'child'];

function mapDart(e, states) {
  if (!e) return null;

  if (e.kind === 'ternary') {
    const condName = e.cond && (e.cond.path || e.cond.name);
    if (condName && states.some((s) => s.name === condName)) {
      const thenN = mapDart(e.then, states) || IR.unsupported('then branch');
      const elseN = mapDart(e.else, states);
      const n = IR.node('conditional', { state: condName, hasElse: !!elseN }, [thenN]);
      if (elseN && !(elseN.type === 'sizedbox' && !elseN.props.width && !elseN.props.height)) n.children.push(elseN);
      return n;
    }
    return IR.unsupported('conditional: ' + (e.cond ? '' : ''));
  }

  if (e.kind === 'exprlist') {
    // Multiple root widgets — wrap in a column.
    return IR.node('column', {}, e.items.map((x) => mapDart(x, states)).filter(Boolean));
  }

  if (e.kind !== 'call') {
    return IR.unsupported(e.kind === 'raw' ? e.code : String(e.value || e.path || e.kind));
  }

  const name = e.name;

  if (DART_TRANSPARENT.has(name)) {
    for (const argName of DART_DESCEND_ARGS) {
      const inner = argOf(e, argName);
      if (inner) return mapDart(inner, states);
    }
    const pos = posArg(e, 0);
    if (pos) return mapDart(pos, states);
    return IR.unsupported(name + '()');
  }

  switch (name) {
    case 'Column':
    case 'Row': {
      const childrenArg = argOf(e, 'children');
      const items = childrenArg && childrenArg.kind === 'list' ? childrenArg.items : [];
      const props = {};
      const mas = argOf(e, 'mainAxisSize');
      if (mas && mas.kind === 'member') props.mainAxisSize = mas.path.replace('MainAxisSize.', '');
      const sp = argOf(e, 'spacing');
      if (sp) props.spacing = numOf(sp);
      return IR.node(name.toLowerCase(), props, items.map((x) => mapDart(x, states)).filter(Boolean));
    }
    case 'Stack': {
      const childrenArg = argOf(e, 'children');
      const items = childrenArg && childrenArg.kind === 'list' ? childrenArg.items : [];
      return IR.node('stack', {}, items.map((x) => mapDart(x, states)).filter(Boolean));
    }
    case 'Center':
      return IR.node('center', {}, [mapDart(argOf(e, 'child'), states)].filter(Boolean));
    case 'Align': {
      const props = {};
      const al = dartAlignment(argOf(e, 'alignment'));
      if (al) props.alignment = al;
      return IR.node('align', props, [mapDart(argOf(e, 'child'), states)].filter(Boolean));
    }
    case 'Padding': {
      const props = dartInsets(argOf(e, 'padding')) || {};
      return IR.node('padding', props, [mapDart(argOf(e, 'child'), states)].filter(Boolean));
    }
    case 'Container': {
      const props = {};
      const col = dartColor(argOf(e, 'color'));
      if (col) props.color = col;
      const w = argOf(e, 'width');
      if (w) props.width = numOf(w);
      const h = argOf(e, 'height');
      if (h) props.height = numOf(h);
      const pad = dartInsets(argOf(e, 'padding'));
      if (pad) Object.assign(props, { padding: pad });
      const child = argOf(e, 'child');
      return IR.node('container', props, child ? [mapDart(child, states)] : []);
    }
    case 'Card': {
      const props = {};
      const col = dartColor(argOf(e, 'color'));
      if (col) props.color = col;
      const el = argOf(e, 'elevation');
      if (el) props.elevation = numOf(el);
      return IR.node('card', props, [mapDart(argOf(e, 'child'), states)].filter(Boolean));
    }
    case 'Text': {
      const value = posArg(e, 0);
      const props = { value: strOf(value) !== undefined ? strOf(value) : '(dynamic text)' };
      Object.assign(props, dartTextStyle(argOf(e, 'style')));
      const ta = argOf(e, 'textAlign');
      if (ta && ta.kind === 'member') props.textAlign = ta.path.replace('TextAlign.', '');
      return IR.node('text', props, []);
    }
    case 'Image.network': {
      const props = { url: strOf(posArg(e, 0)) || '' };
      const w = argOf(e, 'width');
      if (w) props.width = numOf(w);
      const h = argOf(e, 'height');
      if (h) props.height = numOf(h);
      return IR.node('image', props, []);
    }
    case 'Divider':
      return IR.node('divider', {}, []);
    case 'SizedBox': {
      const props = {};
      const w = argOf(e, 'width');
      if (w) props.width = numOf(w);
      const h = argOf(e, 'height');
      if (h) props.height = numOf(h);
      const child = argOf(e, 'child');
      return IR.node('sizedbox', props, child ? [mapDart(child, states)] : []);
    }
    case 'SizedBox.shrink':
      return IR.node('sizedbox', { width: 0, height: 0 }, []);
    case 'Spacer':
      return IR.node('spacer', {}, []);
    case 'Expanded':
    case 'Flexible': {
      const props = {};
      const flex = argOf(e, 'flex');
      if (flex) props.flex = numOf(flex);
      return IR.node('expanded', props, [mapDart(argOf(e, 'child'), states)].filter(Boolean));
    }
    case 'ElevatedButton':
    case 'FilledButton':
    case 'TextButton':
    case 'OutlinedButton': {
      const variant = name.replace('Button', '').toLowerCase();
      const props = { variant };
      const action = dartOnTap(argOf(e, 'onPressed'));
      if (action) props.onTap = action;
      const child = argOf(e, 'child');
      if (child && child.kind === 'call' && child.name === 'Text') {
        props.label = strOf(posArg(child, 0)) || '';
        return IR.node('button', props, []);
      }
      return IR.node('button', props, child ? [mapDart(child, states)] : []);
    }
    case 'IconButton': {
      const props = { variant: 'icon', label: 'icon' };
      const action = dartOnTap(argOf(e, 'onPressed'));
      if (action) props.onTap = action;
      return IR.node('button', props, []);
    }
    case 'InkWell':
    case 'GestureDetector': {
      const props = {};
      const action = dartOnTap(argOf(e, 'onTap'));
      if (action) props.onTap = action;
      if (!props.onTap) return mapDart(argOf(e, 'child'), states); // no supported action — unwrap
      return IR.node('clickable', props, [mapDart(argOf(e, 'child'), states)].filter(Boolean));
    }
    default:
      return IR.unsupported(dartReconstruct(e));
  }
}

// Best-effort source fragment for an unsupported call.
function dartReconstruct(e) {
  return e.name + '(…)';
}

function parseDart(source) {
  const states = [];
  const stateRe = /\bbool\s+(\w+)\s*=\s*(true|false)\s*;/g;
  let m;
  while ((m = stateRe.exec(source))) {
    states.push({ name: m[1], initial: m[2] });
  }

  // Locate `return <expr>;` inside a build method.
  const buildMatch = source.match(/Widget\s+build\s*\([^)]*\)\s*(async\s*)?\{/);
  let exprSrc = null;
  if (buildMatch) {
    const openIdx = source.indexOf('{', buildMatch.index);
    let depth = 0;
    let closeIdx = -1;
    for (let i = openIdx; i < source.length; i++) {
      if (source[i] === '{') depth++;
      else if (source[i] === '}') {
        depth--;
        if (depth === 0) { closeIdx = i; break; }
      }
    }
    if (closeIdx > 0) {
      const body = source.slice(openIdx + 1, closeIdx);
      const ret = body.match(/return\s([\s\S]*);?\s*$/);
      if (ret) exprSrc = ret[1].replace(/;\s*$/, '');
    }
  }
  if (!exprSrc) {
    // Maybe the file is just a bare widget expression.
    exprSrc = source.trim();
  }

  const ast = GenericParser.parse(exprSrc);
  if (ast.kind === 'error') throw new Error('Dart parse failed: ' + ast.message);
  const body = mapDart(ast, states) || IR.unsupported('empty build()');
  return IR.screen(states, body);
}

// ---------------------------------------------------------------------------
// Emission
// ---------------------------------------------------------------------------

function dartColorCode(color) {
  if (!color) return null;
  if (color.startsWith('#')) return 'Color(0xFF' + color.slice(1) + ')';
  return 'Colors.' + color;
}

function dartInsetsCode(p) {
  if (!p) return null;
  if (p.all !== undefined) return 'EdgeInsets.all(' + p.all + ')';
  const sides = ['left', 'top', 'right', 'bottom'].filter((s) => p[s] !== undefined);
  if (!sides.length) return null;
  return 'EdgeInsets.only(' + sides.map((s) => s + ': ' + p[s]).join(', ') + ')';
}

function dartOnTapCode(action) {
  if (action && action.kind === 'toggle') {
    return '() => setState(() => ' + action.state + ' = !' + action.state + ')';
  }
  return '() {}';
}

function emitDartNode(n, ind) {
  const pad = '  '.repeat(ind);
  const childAt = (i) => (n.children[i] ? emitDartNode(n.children[i], ind + 1) : null);

  switch (n.type) {
    case 'column':
    case 'row': {
      const C = n.type === 'column' ? 'Column' : 'Row';
      const lines = [];
      if (n.props.mainAxisSize) lines.push('mainAxisSize: MainAxisSize.' + n.props.mainAxisSize);
      if (n.props.spacing) lines.push('spacing: ' + n.props.spacing);
      const kids = n.children.map((c) => emitDartNode(c, ind + 2)).join(',\n');
      lines.push('children: [\n' + kids + '\n' + pad + '  ]');
      return pad + C + '(\n' + lines.map((l) => pad + '  ' + l).join(',\n') + ',\n' + pad + ')';
    }
    case 'stack': {
      const kids = n.children.map((c) => emitDartNode(c, ind + 2)).join(',\n');
      return pad + 'Stack(\n' + pad + '  children: [\n' + kids + '\n' + pad + '  ],\n' + pad + ')';
    }
    case 'center':
      return pad + 'Center(\n' + pad + '  child: ' + childAt(0).trimStart() + ',\n' + pad + ')';
    case 'align': {
      const al = n.props.alignment ? 'alignment: Alignment.' + n.props.alignment + ',\n' + pad + '  ' : '';
      return pad + 'Align(\n' + pad + '  ' + al + 'child: ' + childAt(0).trimStart() + ',\n' + pad + ')';
    }
    case 'padding':
      return pad + 'Padding(\n' + pad + '  padding: const ' + dartInsetsCode(n.props) + ',\n' + pad +
        '  child: ' + childAt(0).trimStart() + ',\n' + pad + ')';
    case 'container': {
      const lines = [];
      if (n.props.color) lines.push('color: ' + dartColorCode(n.props.color));
      if (n.props.width !== undefined) lines.push('width: ' + n.props.width);
      if (n.props.height !== undefined) lines.push('height: ' + n.props.height);
      if (n.props.padding) lines.push('padding: const ' + dartInsetsCode(n.props.padding));
      const child = childAt(0);
      if (child) lines.push('child: ' + child.trimStart());
      return pad + 'Container(\n' + lines.map((l) => pad + '  ' + l).join(',\n') + '\n' + pad + ')';
    }
    case 'card': {
      const lines = [];
      if (n.props.color) lines.push('color: ' + dartColorCode(n.props.color));
      if (n.props.elevation !== undefined) lines.push('elevation: ' + n.props.elevation);
      const child = childAt(0);
      if (child) lines.push('child: ' + child.trimStart());
      return pad + 'Card(\n' + lines.map((l) => pad + '  ' + l).join(',\n') + '\n' + pad + ')';
    }
    case 'text': {
      const styleParts = [];
      if (n.props.style) return pad + "Text(\n" + pad + '  ' + JSON.stringify(n.props.value) + ',\n' + pad +
        '  style: Theme.of(context).textTheme.' + n.props.style + ',\n' + pad + ')';
      if (n.props.fontSize) styleParts.push('fontSize: ' + n.props.fontSize);
      if (n.props.color) styleParts.push('color: ' + dartColorCode(n.props.color));
      const styleArg = styleParts.length ? ',\n' + pad + '  style: TextStyle(' + styleParts.join(', ') + ')' : '';
      return pad + 'Text(\n' + pad + '  ' + JSON.stringify(n.props.value) + styleArg + ',\n' + pad + ')';
    }
    case 'image': {
      const lines = [JSON.stringify(n.props.url)];
      if (n.props.width !== undefined) lines.push('width: ' + n.props.width);
      if (n.props.height !== undefined) lines.push('height: ' + n.props.height);
      return pad + 'Image.network(\n' + lines.map((l) => pad + '  ' + l).join(',\n') + '\n' + pad + ')';
    }
    case 'divider':
      return pad + 'const Divider()';
    case 'sizedbox': {
      const parts = [];
      if (n.props.width !== undefined) parts.push('width: ' + n.props.width);
      if (n.props.height !== undefined) parts.push('height: ' + n.props.height);
      const child = childAt(0);
      if (child) parts.push('child: ' + child.trimStart());
      return pad + 'SizedBox(' + parts.join(', ') + ')';
    }
    case 'spacer':
      return pad + 'const Spacer()';
    case 'expanded':
      return pad + 'Expanded(\n' + (n.props.flex ? pad + '  flex: ' + n.props.flex + ',\n' : '') +
        pad + '  child: ' + childAt(0).trimStart() + ',\n' + pad + ')';
    case 'button': {
      const C = { elevated: 'ElevatedButton', filled: 'FilledButton', text: 'TextButton', outlined: 'OutlinedButton' }[n.props.variant] || 'ElevatedButton';
      if (n.props.variant === 'icon') {
        return pad + 'IconButton(\n' + pad + '  onPressed: ' + dartOnTapCode(n.props.onTap) + ',\n' + pad +
          '  icon: const Icon(Icons.star),\n' + pad + ')';
      }
      const label = n.props.label !== undefined
        ? 'Text(' + JSON.stringify(n.props.label) + ')'
        : childAt(0) ? childAt(0).trimStart() : "Text('Button')";
      return pad + C + '(\n' + pad + '  onPressed: ' + dartOnTapCode(n.props.onTap) + ',\n' + pad +
        '  child: ' + label + ',\n' + pad + ')';
    }
    case 'clickable':
      return pad + 'InkWell(\n' + pad + '  onTap: ' + dartOnTapCode(n.props.onTap) + ',\n' + pad +
        '  child: ' + childAt(0).trimStart() + ',\n' + pad + ')';
    case 'conditional': {
      const thenCode = childAt(0).trimStart();
      const elseCode = n.children[1] ? childAt(1).trimStart() : 'const SizedBox.shrink()';
      return pad + n.props.state + '\n' + pad + '    ? ' + thenCode + '\n' + pad + '    : ' + elseCode;
    }
    case 'unsupported':
      return pad + '// TODO: unsupported: ' + n.props.code.replace(/\n/g, ' ') + '\n' + pad +
        'const SizedBox.shrink()';
    default:
      return pad + 'const SizedBox.shrink()';
  }
}

function emitDart(screen) {
  const hasStates = screen.states.length > 0;

  if (!hasStates) {
    return `import 'package:flutter/material.dart';

void main() => runApp(const App());

class App extends StatelessWidget {
  const App({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      debugShowCheckedModeBanner: false,
      theme: ThemeData(brightness: Brightness.dark, useMaterial3: true),
      home: Scaffold(
        body: ${emitDartNode(screen.body, 5).trimStart()},
      ),
    );
  }
}
`;
  }

  const stateDecls = screen.states.map((s) => '  bool ' + s.name + ' = ' + s.initial + ';').join('\n');
  return `import 'package:flutter/material.dart';

void main() => runApp(const App());

class App extends StatefulWidget {
  const App({super.key});

  @override
  State<App> createState() => _AppState();
}

class _AppState extends State<App> {
${stateDecls}

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      debugShowCheckedModeBanner: false,
      theme: ThemeData(brightness: Brightness.dark, useMaterial3: true),
      home: Scaffold(
        body: ${emitDartNode(screen.body, 5).trimStart()},
      ),
    );
  }
}
`;
}
