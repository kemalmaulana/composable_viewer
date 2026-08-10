// Jetpack Compose (Kotlin) <-> IR.
// Emits canonical @Composable source; parser reads that style back plus
// reasonable hand-written variants. Out-of-subset code -> TODO comments.

'use strict';

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

// 16.dp / 20.sp arrive as access(target: number, name: 'dp'|'sp').
function composeNum(e) {
  if (!e) return undefined;
  if (e.kind === 'number') return parseFloat(e.value);
  if (e.kind === 'access' && (e.name === 'dp' || e.name === 'sp')) return composeNum(e.target);
  return undefined;
}

function composeColor(e) {
  if (!e) return undefined;
  if (e.kind === 'member' && e.path.startsWith('Color.')) return e.path.slice(6).toLowerCase();
  if (e.kind === 'call' && e.name === 'Color') {
    const v = posArg(e, 0);
    if (v && v.kind === 'number') {
      const hex = v.value.replace(/^0x/i, '');
      return '#' + hex.slice(-6).toUpperCase();
    }
  }
  return undefined;
}

// Walk a Modifier chain, collecting {padding, width, height, color, clickable, weight, fillMax}.
function composeModifiers(e) {
  const mods = { padding: {} };
  for (const seg of chainSegments(e)) {
    const a = seg.args || [];
    const pos0 = a.filter((x) => !x.name)[0];
    const named = (n) => {
      const f = a.find((x) => x.name === n);
      return f ? f.value : undefined;
    };
    switch (seg.name) {
      case 'padding':
        if (pos0) mods.padding.all = composeNum(pos0.value);
        for (const side of ['left', 'top', 'right', 'bottom']) {
          const v = named(side);
          if (v) mods.padding[side] = composeNum(v);
        }
        if (named('all')) mods.padding.all = composeNum(named('all'));
        const h = named('horizontal');
        const v2 = named('vertical');
        if (h) { mods.padding.left = composeNum(h); mods.padding.right = composeNum(h); }
        if (v2) { mods.padding.top = composeNum(v2); mods.padding.bottom = composeNum(v2); }
        break;
      case 'width': mods.width = composeNum(pos0 && pos0.value); break;
      case 'height': mods.height = composeNum(pos0 && pos0.value); break;
      case 'size':
        mods.width = composeNum(pos0 && pos0.value);
        mods.height = composeNum(pos0 && pos0.value);
        break;
      case 'fillMaxWidth': mods.fillWidth = true; break;
      case 'fillMaxHeight': mods.fillHeight = true; break;
      case 'fillMaxSize': mods.fillWidth = true; mods.fillHeight = true; break;
      case 'background': mods.color = composeColor(pos0 && pos0.value); break;
      case 'clickable': {
        // clickable { x = !x } — trailing lambda arrives as seg.block.
        const stmts = seg.block || [];
        const toggle = stmts.find((s) => s.kind === 'statetoggle');
        const arg0 = pos0 && pos0.value;
        if (toggle) mods.onTap = { kind: 'toggle', state: toggle.name };
        else if (arg0 && arg0.kind === 'statetoggle') mods.onTap = { kind: 'toggle', state: arg0.name };
        break;
      }
      case 'weight': mods.weight = composeNum(pos0 && pos0.value) || 1; break;
    }
  }
  if (!Object.keys(mods.padding).length) delete mods.padding;
  return mods;
}

// Wrap a mapped node in IR nodes for the modifiers we promote to structure.
function composeApplyMods(node, mods) {
  let out = node;
  if (mods.onTap && out.type !== 'button') {
    out = IR.node('clickable', { onTap: mods.onTap }, [out]);
  }
  if (mods.color || mods.width !== undefined || mods.height !== undefined || mods.fillWidth || mods.fillHeight) {
    if (out.type === 'container' || out.type === 'card' || out.type === 'text' || out.type === 'image') {
      if (mods.color && !out.props.color) out.props.color = mods.color;
      if (mods.width !== undefined && out.props.width === undefined) out.props.width = mods.width;
      if (mods.height !== undefined && out.props.height === undefined) out.props.height = mods.height;
    } else {
      const props = {};
      if (mods.color) props.color = mods.color;
      if (mods.width !== undefined) props.width = mods.width;
      if (mods.height !== undefined) props.height = mods.height;
      out = IR.node('container', props, [out]);
    }
  }
  if (mods.padding) {
    out = IR.node('padding', mods.padding, [out]);
  }
  if (mods.weight) {
    out = IR.node('expanded', { flex: mods.weight }, [out]);
  }
  return out;
}

function composeBlockChildren(callNode, states) {
  const items = callNode.block || [];
  const kids = [];
  for (const stmt of items) {
    const n = mapCompose(stmt, states);
    if (n) kids.push(n);
  }
  return kids;
}

function mapCompose(e, states) {
  if (!e) return null;

  if (e.kind === 'if') {
    const condName = e.cond && (e.cond.code || e.cond.path || '').trim();
    const state = states.find((s) => s.name === condName);
    if (state) {
      const thenKids = e.then.map((x) => mapCompose(x, states)).filter(Boolean);
      const elseKids = (e.else || []).map((x) => mapCompose(x, states)).filter(Boolean);
      const thenN = thenKids.length === 1 ? thenKids[0] : IR.node('column', {}, thenKids);
      const n = IR.node('conditional', { state: state.name, hasElse: elseKids.length > 0 }, [thenN]);
      if (elseKids.length) n.children.push(elseKids.length === 1 ? elseKids[0] : IR.node('column', {}, elseKids));
      return n;
    }
    return IR.unsupported('if (' + condName + ')');
  }

  if (e.kind === 'exprlist') {
    const kids = e.items.map((x) => mapCompose(x, states)).filter(Boolean);
    return kids.length === 1 ? kids[0] : IR.node('column', {}, kids);
  }

  if (e.kind !== 'call') {
    if (e.kind === 'raw' && /remember|mutableStateOf/.test(e.code)) return null; // state decl
    if (e.kind === 'raw' || e.kind === 'statetoggle' || e.kind === 'assign') return null; // statements
    return IR.unsupported(e.path || e.value || e.kind);
  }

  const mods = composeModifiers(argOf(e, 'modifier'));
  const name = e.name;
  let out;

  switch (name) {
    case 'Column':
    case 'Row': {
      const props = {};
      const va = argOf(e, 'verticalArrangement') || argOf(e, 'horizontalArrangement');
      if (va) {
        const flat = flattenAccess(va);
        if (flat && flat.startsWith('Arrangement.spacedBy')) {
          props.spacing = composeNum(posArg(va.kind === 'access' ? va : va, 0));
        }
      }
      out = IR.node(name.toLowerCase(), props, composeBlockChildren(e, states));
      break;
    }
    case 'Box': {
      const ca = argOf(e, 'contentAlignment');
      const flat = ca ? flattenAccess(ca) : null;
      if (flat === 'Alignment.Center' && mods.fillWidth && mods.fillHeight) {
        delete mods.fillWidth;
        delete mods.fillHeight; // consumed by the center pattern
        out = IR.node('center', {}, composeBlockChildren(e, states));
        break;
      }
      out = IR.node('stack', {}, composeBlockChildren(e, states));
      break;
    }
    case 'Text': {
      const value = strOf(posArg(e, 0));
      const props = { value: value !== undefined ? value : '(dynamic text)' };
      const st = argOf(e, 'style');
      const flat = st ? flattenAccess(st) : null;
      if (flat && /typography\.(\w+)/.test(flat)) props.style = flat.match(/typography\.(\w+)/)[1];
      const col = composeColor(argOf(e, 'color'));
      if (col) props.color = col;
      const fs = argOf(e, 'fontSize');
      if (fs) props.fontSize = composeNum(fs);
      out = IR.node('text', props, []);
      break;
    }
    case 'AsyncImage': {
      const props = { url: strOf(argOf(e, 'model')) || '' };
      out = IR.node('image', props, []);
      break;
    }
    case 'Card':
      out = IR.node('card', {}, composeBlockChildren(e, states));
      break;
    case 'Surface': {
      const props = {};
      const col = composeColor(argOf(e, 'color'));
      if (col) props.color = col;
      const kids = composeBlockChildren(e, states);
      out = IR.node('container', props, kids.slice(0, 1));
      break;
    }
    case 'Spacer': {
      if (mods.width !== undefined || mods.height !== undefined) {
        const props = {};
        if (mods.width !== undefined) props.width = mods.width;
        if (mods.height !== undefined) props.height = mods.height;
        delete mods.width; delete mods.height;
        out = IR.node('sizedbox', props, []);
      } else {
        out = IR.node('spacer', {}, []);
      }
      break;
    }
    case 'HorizontalDivider':
    case 'Divider':
      out = IR.node('divider', {}, []);
      break;
    case 'Button':
    case 'ElevatedButton':
    case 'TextButton':
    case 'OutlinedButton':
    case 'FilledTonalButton': {
      const variant = { Button: 'filled', ElevatedButton: 'elevated', TextButton: 'text', OutlinedButton: 'outlined', FilledTonalButton: 'filled' }[name];
      const props = { variant };
      const oc = argOf(e, 'onClick');
      if (oc && oc.kind === 'statetoggle') props.onTap = { kind: 'toggle', state: oc.name };
      const kids = composeBlockChildren(e, states);
      if (kids.length === 1 && kids[0].type === 'text') {
        props.label = kids[0].props.value;
        out = IR.node('button', props, []);
      } else {
        out = IR.node('button', props, kids);
      }
      break;
    }
    case 'IconButton': {
      const props = { variant: 'icon', label: 'icon' };
      const oc = argOf(e, 'onClick');
      if (oc && oc.kind === 'statetoggle') props.onTap = { kind: 'toggle', state: oc.name };
      out = IR.node('button', props, []);
      break;
    }
    default:
      return IR.unsupported(name + '(…)');
  }

  return composeApplyMods(out, mods);
}

function parseCompose(source) {
  const states = [];
  const stateRe = /var\s+(\w+)\s+by\s+remember\s*\{\s*mutableStateOf\(\s*(true|false)\s*\)\s*\}/g;
  let m;
  while ((m = stateRe.exec(source))) states.push({ name: m[1], initial: m[2] });

  const funMatch = source.match(/fun\s+\w+\s*\([^)]*\)\s*\{/);
  if (!funMatch) throw new Error('no @Composable function found');
  const openIdx = source.indexOf('{', funMatch.index + funMatch[0].length - 1);
  let depth = 0;
  let closeIdx = -1;
  for (let i = openIdx; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') { depth--; if (depth === 0) { closeIdx = i; break; } }
  }
  if (closeIdx < 0) throw new Error('unbalanced braces');
  const body = source.slice(openIdx + 1, closeIdx);

  const ast = GenericParser.parse(body);
  if (ast.kind === 'error') throw new Error('Compose parse failed: ' + ast.message);
  const bodyNode = mapCompose(ast, states) || IR.unsupported('empty body');
  return IR.screen(states, bodyNode);
}

// ---------------------------------------------------------------------------
// Emission
// ---------------------------------------------------------------------------

function composeColorCode(color) {
  if (!color) return null;
  if (color.startsWith('#')) return 'Color(0xFF' + color.slice(1) + ')';
  return 'Color.' + color[0].toUpperCase() + color.slice(1);
}

// Modifiers emitted for a node: padding / size / background / clickable /
// weight. extraMod carries modifiers from wrapper nodes (padding, clickable,
// expanded) that Compose collapses onto the child.
function composeModifierCode(n, extraMod) {
  const parts = [];
  if (extraMod) parts.push(extraMod);
  if (n.type === 'padding') {
    const p = n.props;
    if (p.all !== undefined) parts.push('padding(' + p.all + '.dp)');
    else {
      const sides = ['left', 'top', 'right', 'bottom'].filter((s) => p[s] !== undefined);
      if (sides.length) parts.push('padding(' + sides.map((s) => s + ' = ' + p[s] + '.dp').join(', ') + ')');
    }
  }
  if (n.type === 'container' || n.type === 'image' || n.type === 'text' || n.type === 'card') {
    if (n.props.width !== undefined) parts.push('width(' + n.props.width + '.dp)');
    if (n.props.height !== undefined) parts.push('height(' + n.props.height + '.dp)');
    if (n.props.color && n.type === 'container') parts.push('background(' + composeColorCode(n.props.color) + ')');
  }
  if (n.type === 'clickable' && n.props.onTap) {
    parts.push('clickable { ' + n.props.onTap.state + ' = !' + n.props.onTap.state + ' }');
  }
  if (n.type === 'expanded') parts.push('weight(' + (n.props.flex || 1) + 'f)');
  return parts.length ? parts.join('.') : null;
}

function composeOnClick(action) {
  if (action && action.kind === 'toggle') return '{ ' + action.state + ' = !' + action.state + ' }';
  return '{ }';
}

function emitComposeNode(n, ind, extraMod) {
  const pad = '    '.repeat(ind);
  const childAt = (i) => (n.children[i] ? emitComposeNode(n.children[i], ind + 1) : null);
  const mod = composeModifierCode(n, extraMod || null);
  const modArg = mod ? 'modifier = Modifier.' + mod : null;

  // Modifier-only wrappers collapse onto their child in Compose.
  if (n.type === 'padding' || n.type === 'clickable' || n.type === 'expanded') {
    return emitComposeNode(n.children[0], ind, mod);
  }

  switch (n.type) {
    case 'column':
    case 'row': {
      const C = n.type === 'column' ? 'Column' : 'Row';
      const arr = n.type === 'column' ? 'verticalArrangement' : 'horizontalArrangement';
      const args = [];
      if (n.props.spacing) args.push(arr + ' = Arrangement.spacedBy(' + n.props.spacing + '.dp)');
      if (modArg) args.push(modArg);
      const kids = n.children.map((c) => emitComposeNode(c, ind + 1)).join('\n');
      return pad + C + '(' + args.join(', ') + ') {\n' + kids + '\n' + pad + '}';
    }
    case 'stack': {
      const kids = n.children.map((c) => emitComposeNode(c, ind + 1)).join('\n');
      return pad + 'Box' + (modArg ? '(' + modArg + ')' : '') + ' {\n' + kids + '\n' + pad + '}';
    }
    case 'center': {
      const kid = childAt(0);
      const args = ['modifier = Modifier.fillMaxSize()' + (extraMod ? '.' + extraMod : ''), 'contentAlignment = Alignment.Center'];
      return pad + 'Box(\n' + pad + '    ' + args.join(',\n' + pad + '    ') + '\n' + pad + ') {\n' + kid + '\n' + pad + '}';
    }
    case 'align': {
      const kid = childAt(0);
      const al = n.props.alignment ? 'Alignment.' + camelAlign(n.props.alignment) : 'Alignment.Center';
      const args = ['modifier = Modifier.fillMaxSize()' + (extraMod ? '.' + extraMod : ''), 'contentAlignment = ' + al];
      return pad + 'Box(\n' + pad + '    ' + args.join(',\n' + pad + '    ') + '\n' + pad + ') {\n' + kid + '\n' + pad + '}';
    }
    case 'container': {
      const args = [];
      if (n.props.color) args.push('color = ' + composeColorCode(n.props.color));
      const sizeArgs = [];
      if (n.props.width !== undefined) sizeArgs.push('width(' + n.props.width + '.dp)');
      if (n.props.height !== undefined) sizeArgs.push('height(' + n.props.height + '.dp)');
      const full = (sizeArgs.length ? sizeArgs.join('.') : '') + (extraMod ? (sizeArgs.length ? '.' : '') + extraMod : '');
      if (full) args.push('modifier = Modifier.' + full);
      const kid = childAt(0);
      return pad + 'Surface(' + args.join(', ') + ') {\n' + (kid || '') + '\n' + pad + '}';
    }
    case 'card': {
      const kid = childAt(0);
      return pad + 'Card' + (modArg ? '(' + modArg + ')' : '') + ' {\n' + (kid || '') + '\n' + pad + '}';
    }
    case 'text': {
      const args = [JSON.stringify(n.props.value)];
      if (n.props.style) args.push('style = MaterialTheme.typography.' + n.props.style);
      if (n.props.color) args.push('color = ' + composeColorCode(n.props.color));
      if (n.props.fontSize) args.push('fontSize = ' + n.props.fontSize + '.sp');
      if (extraMod) args.push('modifier = Modifier.' + extraMod);
      return pad + 'Text(' + args.join(', ') + ')';
    }
    case 'image': {
      const args = ['model = ' + JSON.stringify(n.props.url)];
      const sizeArgs = [];
      if (n.props.width !== undefined) sizeArgs.push('width(' + n.props.width + '.dp)');
      if (n.props.height !== undefined) sizeArgs.push('height(' + n.props.height + '.dp)');
      const full = (sizeArgs.length ? sizeArgs.join('.') : '') + (extraMod ? (sizeArgs.length ? '.' : '') + extraMod : '');
      if (full) args.push('modifier = Modifier.' + full);
      args.push('contentDescription = null');
      return pad + 'AsyncImage(' + args.join(', ') + ')';
    }
    case 'divider':
      return pad + 'HorizontalDivider(' + (modArg || '') + ')';
    case 'sizedbox': {
      const parts = [];
      if (n.props.width !== undefined) parts.push('width(' + n.props.width + '.dp)');
      if (n.props.height !== undefined) parts.push('height(' + n.props.height + '.dp)');
      if (extraMod) parts.push(extraMod);
      return pad + 'Spacer(Modifier.' + (parts.join('.') || 'size(0.dp)') + ')';
    }
    case 'spacer':
      return pad + 'Spacer(Modifier.weight(1f))';
    case 'button': {
      const C = { elevated: 'ElevatedButton', filled: 'Button', text: 'TextButton', outlined: 'OutlinedButton' }[n.props.variant] || 'Button';
      if (n.props.variant === 'icon') {
        return pad + 'IconButton(onClick = ' + composeOnClick(n.props.onTap) + ') {\n' + pad +
          '    Icon(Icons.Default.Star, contentDescription = null)\n' + pad + '}';
      }
      const label = n.props.label !== undefined ? 'Text(' + JSON.stringify(n.props.label) + ')'
        : childAt(0) ? childAt(0).trimStart() : 'Text("Button")';
      const args = ['onClick = ' + composeOnClick(n.props.onTap)];
      if (extraMod) args.push('modifier = Modifier.' + extraMod);
      return pad + C + '(' + args.join(', ') + ') {\n' + pad + '    ' + label + '\n' + pad + '}';
    }
    case 'conditional': {
      const thenCode = childAt(0);
      let out = pad + 'if (' + n.props.state + ') {\n' + thenCode + '\n' + pad + '}';
      if (n.children[1]) out += ' else {\n' + childAt(1) + '\n' + pad + '}';
      return out;
    }
    case 'unsupported':
      return pad + '// TODO: unsupported: ' + n.props.code.replace(/\n/g, ' ');
    default:
      return pad + '// TODO: unsupported node: ' + n.type;
  }
}

function camelAlign(a) {
  return a.replace(/(^|_)(\w)/g, (_, __, c) => c.toUpperCase());
}

function emitCompose(screen) {
  const stateLines = screen.states.map((s) => '    var ' + s.name + ' by remember { mutableStateOf(' + s.initial + ') }');
  const body = emitComposeNode(screen.body, 1);
  return `// Jetpack Compose — translated by Composable Viewer.
// Requires: androidx.compose, coil (AsyncImage). Imports omitted for brevity.

@Composable
fun Screen() {
${stateLines.join('\n')}${stateLines.length ? '\n' : ''}${body}
}
`;
}
