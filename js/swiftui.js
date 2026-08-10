// SwiftUI (Swift) <-> IR.
// Emits canonical SwiftUI source; parser reads that style back plus
// reasonable hand-written variants. Out-of-subset code -> TODO comments.

'use strict';

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

const SWIFT_STYLES = {
  largeTitle: 'displaySmall', title: 'titleLarge', title2: 'titleMedium',
  title3: 'titleSmall', headline: 'headlineSmall', body: 'bodyLarge',
  callout: 'bodyMedium', caption: 'bodySmall',
};

function swiftColorFromArgs(e) {
  // Color.red handled as member; Color(red: 0.5, green: .., blue: ..) as call.
  if (!e) return undefined;
  if (e.kind === 'member') return e.path.replace(/^\./, '').toLowerCase();
  if (e.kind === 'call' && e.name === 'Color') {
    const r = numOf(argOf(e, 'red'));
    const g = numOf(argOf(e, 'green'));
    const b = numOf(argOf(e, 'blue'));
    if (r !== undefined && g !== undefined && b !== undefined) {
      const h = (v) => Math.round(v * 255).toString(16).padStart(2, '0').toUpperCase();
      return '#' + h(r) + h(g) + h(b);
    }
    const named = posArg(e, 0);
    if (named && named.kind === 'member') return named.path.toLowerCase();
  }
  return undefined;
}

// Peel a SwiftUI modifier chain off a base view call.
// Returns { base, mods } where mods is a flat list of {name, args}.
function swiftPeel(e) {
  const mods = [];
  let cur = e;
  while (cur && cur.kind === 'access') {
    mods.unshift({ name: cur.name, args: cur.args || [] });
    cur = cur.target;
  }
  return { base: cur, mods };
}

function swiftModsToProps(mods, states) {
  const props = { padding: {} };
  let variant;
  for (const m of mods) {
    const pos = (m.args || []).filter((x) => !x.name).map((x) => x.value);
    const named = (n) => {
      const f = (m.args || []).find((x) => x.name === n);
      return f ? f.value : undefined;
    };
    switch (m.name) {
      case 'padding': {
        const first = pos[0];
        if (first && first.kind === 'number') props.padding.all = parseFloat(first.value);
        else if (first && first.kind === 'member') {
          const sideMap = { top: 'top', bottom: 'bottom', leading: 'left', trailing: 'right', horizontal: null, vertical: null };
          const edge = first.path.replace(/^\./, '');
          const v = pos[1] && pos[1].kind === 'number' ? parseFloat(pos[1].value) : undefined;
          if (edge === 'horizontal' && v !== undefined) { props.padding.left = v; props.padding.right = v; }
          else if (edge === 'vertical' && v !== undefined) { props.padding.top = v; props.padding.bottom = v; }
          else if (sideMap[edge] && v !== undefined) props.padding[sideMap[edge]] = v;
        }
        break;
      }
      case 'frame': {
        const w = named('width');
        const h = named('height');
        if (w) props.width = numOf(w);
        if (h) props.height = numOf(h);
        const mw = named('maxWidth');
        const mh = named('maxHeight');
        if (mw && mw.kind === 'member' && /infinity/.test(mw.path)) props.fillWidth = true;
        if (mh && mh.kind === 'member' && /infinity/.test(mh.path)) props.fillHeight = true;
        break;
      }
      case 'background': {
        const c = pos[0] ? swiftColorFromArgs(pos[0]) : undefined;
        if (c) props.color = c;
        break;
      }
      case 'cornerRadius': props.cornerRadius = numOf(pos[0]); break;
      case 'shadow': props.shadow = true; break;
      case 'font': {
        const f = pos[0];
        if (f && f.kind === 'member') props.style = SWIFT_STYLES[f.path.replace(/^\./, '')] || f.path.replace(/^\./, '');
        if (f && f.kind === 'access' && f.name === 'system') {
          const size = (f.args || []).find((x) => x.name === 'size');
          if (size) props.fontSize = numOf(size.value);
        }
        break;
      }
      case 'foregroundStyle':
      case 'foregroundColor': {
        const c = pos[0] ? swiftColorFromArgs(pos[0]) : undefined;
        if (c) props.fgColor = c;
        break;
      }
      case 'buttonStyle': {
        const b = pos[0];
        if (b && b.kind === 'member') {
          variant = { borderedProminent: 'filled', bordered: 'outlined', plain: 'text', borderless: 'text' }[b.path.replace(/^\./, '')];
        }
        break;
      }
      case 'onTapGesture': {
        const lam = pos[0];
        if (lam && lam.kind === 'statetoggle') props.onTap = { kind: 'toggle', state: lam.name };
        break;
      }
    }
  }
  if (!Object.keys(props.padding).length) delete props.padding;
  return { props, variant };
}

function swiftBlockChildren(callNode, states) {
  return (callNode.block || []).map((x) => mapSwift(x, states)).filter(Boolean);
}

function mapSwift(e, states) {
  if (!e) return null;

  if (e.kind === 'if') {
    const condName = (e.cond && (e.cond.code || e.cond.path || '')).trim();
    const state = states.find((s) => s.name === condName);
    if (state) {
      const thenKids = e.then.map((x) => mapSwift(x, states)).filter(Boolean);
      const elseKids = (e.else || []).map((x) => mapSwift(x, states)).filter(Boolean);
      const thenN = thenKids.length === 1 ? thenKids[0] : IR.node('column', {}, thenKids);
      const n = IR.node('conditional', { state: state.name, hasElse: elseKids.length > 0 }, [thenN]);
      if (elseKids.length) n.children.push(elseKids.length === 1 ? elseKids[0] : IR.node('column', {}, elseKids));
      return n;
    }
    return IR.unsupported('if ' + condName);
  }

  if (e.kind === 'exprlist') {
    const kids = e.items.map((x) => mapSwift(x, states)).filter(Boolean);
    return kids.length === 1 ? kids[0] : IR.node('column', {}, kids);
  }

  // Peel modifier chains; the base must be a call.
  const { base, mods } = e.kind === 'access' ? swiftPeel(e) : { base: e, mods: [] };
  if (!base || base.kind !== 'call') {
    if (base && base.kind === 'raw') return IR.unsupported(base.code);
    return null;
  }
  const { props: mp, variant } = swiftModsToProps(mods, states);

  let out;
  switch (base.name) {
    case 'VStack':
    case 'HStack': {
      const props = {};
      const sp = argOf(base, 'spacing');
      if (sp) props.spacing = numOf(sp);
      const kids = swiftBlockChildren(base, states);
      out = IR.node(base.name === 'VStack' ? 'column' : 'row', props, kids);
      break;
    }
    case 'ZStack': {
      const kids = swiftBlockChildren(base, states);
      if (mp.fillWidth && mp.fillHeight) {
        delete mp.fillWidth; delete mp.fillHeight;
        out = IR.node('center', {}, kids);
      } else {
        out = IR.node('stack', {}, kids);
      }
      break;
    }
    case 'Text': {
      const props = { value: strOf(posArg(base, 0)) || '(dynamic text)' };
      if (mp.style) props.style = mp.style;
      if (mp.fontSize) props.fontSize = mp.fontSize;
      if (mp.fgColor) props.color = mp.fgColor;
      out = IR.node('text', props, []);
      break;
    }
    case 'AsyncImage': {
      let url = '';
      const urlArg = argOf(base, 'url');
      if (urlArg && urlArg.kind === 'call' && urlArg.name === 'URL') url = strOf(argOf(urlArg, 'string')) || '';
      const props = { url };
      if (mp.width !== undefined) props.width = mp.width;
      if (mp.height !== undefined) props.height = mp.height;
      out = IR.node('image', props, []);
      break;
    }
    case 'Button': {
      const props = { variant: variant || 'filled' };
      const labelArg = posArg(base, 0);
      const label = strOf(labelArg);
      const block = base.block || [];
      const toggle = block.find((s) => s.kind === 'statetoggle');
      if (toggle) props.onTap = { kind: 'toggle', state: toggle.name };
      const actionArg = argOf(base, 'action');
      if (!props.onTap && actionArg && actionArg.kind === 'statetoggle') {
        props.onTap = { kind: 'toggle', state: actionArg.name };
      }
      if (label !== undefined) {
        props.label = label;
        out = IR.node('button', props, []);
      } else {
        const kids = block.map((x) => mapSwift(x, states)).filter(Boolean);
        out = IR.node('button', props, kids);
      }
      break;
    }
    case 'Spacer': {
      if (mp.width !== undefined || mp.height !== undefined) {
        const props = {};
        if (mp.width !== undefined) props.width = mp.width;
        if (mp.height !== undefined) props.height = mp.height;
        delete mp.width; delete mp.height;
        out = IR.node('sizedbox', props, []);
      } else {
        out = IR.node('spacer', {}, []);
      }
      break;
    }
    case 'EmptyView':
      out = IR.node('sizedbox', { width: 0, height: 0 }, []);
      break;
    case 'Divider':
      out = IR.node('divider', {}, []);
      break;
    default:
      return IR.unsupported(base.name + '(…)');
  }

  // Promote remaining modifier props to structural wrappers.
  if (mp.onTap && out.type !== 'button') out = IR.node('clickable', { onTap: mp.onTap }, [out]);
  if (mp.color) {
    if (mp.cornerRadius !== undefined || mp.shadow) {
      const props = { color: mp.color };
      out = IR.node('card', props, [out]);
    } else if (out.type === 'container' || out.type === 'card') {
      out.props.color = mp.color;
    } else if (out.type !== 'text') {
      const props = { color: mp.color };
      if (mp.width !== undefined) { props.width = mp.width; delete mp.width; }
      if (mp.height !== undefined) { props.height = mp.height; delete mp.height; }
      out = IR.node('container', props, [out]);
    }
  }
  if (mp.width !== undefined || mp.height !== undefined) {
    if (out.type === 'text' || out.type === 'image' || out.type === 'container' || out.type === 'card') {
      if (mp.width !== undefined) out.props.width = mp.width;
      if (mp.height !== undefined) out.props.height = mp.height;
    } else {
      const props = {};
      if (mp.width !== undefined) props.width = mp.width;
      if (mp.height !== undefined) props.height = mp.height;
      out = IR.node('container', props, [out]);
    }
  }
  if (mp.fillWidth && out.type !== 'center') out = IR.node('expanded', {}, [out]);
  if (mp.padding) out = IR.node('padding', mp.padding, [out]);
  return out;
}

function parseSwiftUI(source) {
  const states = [];
  const stateRe = /@State\s+(?:private\s+)?var\s+(\w+)\s*=\s*(true|false)/g;
  let m;
  while ((m = stateRe.exec(source))) states.push({ name: m[1], initial: m[2] });

  const bodyMatch = source.match(/var\s+body\s*:\s*some\s+View\s*\{/);
  if (!bodyMatch) throw new Error('no `var body: some View` found');
  const openIdx = source.indexOf('{', bodyMatch.index);
  let depth = 0;
  let closeIdx = -1;
  for (let i = openIdx; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') { depth--; if (depth === 0) { closeIdx = i; break; } }
  }
  if (closeIdx < 0) throw new Error('unbalanced braces');
  const body = source.slice(openIdx + 1, closeIdx);

  const ast = GenericParser.parse(body);
  if (ast.kind === 'error') throw new Error('SwiftUI parse failed: ' + ast.message);
  const bodyNode = mapSwift(ast, states) || IR.unsupported('empty body');
  return IR.screen(states, bodyNode);
}

// ---------------------------------------------------------------------------
// Emission
// ---------------------------------------------------------------------------

const SWIFT_STYLE_OUT = {
  displaySmall: 'largeTitle', titleLarge: 'title', titleMedium: 'title2',
  titleSmall: 'title3', headlineSmall: 'headline', bodyLarge: 'body',
  bodyMedium: 'callout', bodySmall: 'caption',
};

function swiftColorCode(color) {
  if (!color) return null;
  if (color.startsWith('#')) {
    const d = (i) => (parseInt(color.slice(i, i + 2), 16) / 255).toFixed(3).replace(/0+$/, '').replace(/\.$/, '.0');
    return 'Color(red: ' + d(1) + ', green: ' + d(3) + ', blue: ' + d(5) + ')';
  }
  return 'Color.' + color.toLowerCase();
}

function swiftPaddingCode(p) {
  if (p.all !== undefined) return '.padding(' + p.all + ')';
  const edgeMap = { left: 'leading', right: 'trailing', top: 'top', bottom: 'bottom' };
  return ['left', 'top', 'right', 'bottom']
    .filter((s) => p[s] !== undefined)
    .map((s) => '.padding(.' + edgeMap[s] + ', ' + p[s] + ')')
    .join('\n');
}

// extraMods: modifiers contributed by wrapper nodes (padding, clickable,
// expanded, container-as-modifiers, card chrome).
function emitSwiftNode(n, ind, extraMods) {
  const pad = '  '.repeat(ind);
  const mods = extraMods ? [extraMods] : [];
  const childAt = (i) => (n.children[i] ? emitSwiftNode(n.children[i], ind + 1) : null);
  const withMods = (code) => {
    // extraMods may itself be multi-line (wrapper modifiers joined by \n).
    const all = mods.filter(Boolean).join('\n').split('\n').filter(Boolean);
    if (!all.length) return code;
    return code + '\n' + all.map((mm) => pad + '  ' + mm).join('\n');
  };

  switch (n.type) {
    case 'padding':
      return emitSwiftNode(n.children[0], ind, [swiftPaddingCode(n.props), extraMods].filter(Boolean).join('\n'));
    case 'clickable':
      return emitSwiftNode(n.children[0], ind,
        ['.onTapGesture { ' + n.props.onTap.state + '.toggle() }', extraMods].filter(Boolean).join('\n'));
    case 'expanded':
      return emitSwiftNode(n.children[0], ind,
        ['.frame(maxWidth: .infinity)', extraMods].filter(Boolean).join('\n'));
    case 'container': {
      const inner = [];
      if (n.props.width !== undefined || n.props.height !== undefined) {
        const parts = [];
        if (n.props.width !== undefined) parts.push('width: ' + n.props.width);
        if (n.props.height !== undefined) parts.push('height: ' + n.props.height);
        inner.push('.frame(' + parts.join(', ') + ')');
      }
      if (n.props.color) inner.push('.background(' + swiftColorCode(n.props.color) + ')');
      inner.push(extraMods);
      if (n.children[0]) return emitSwiftNode(n.children[0], ind, inner.filter(Boolean).join('\n'));
      return pad + 'Color.clear' + '\n' + inner.filter(Boolean).map((mm) => pad + '  ' + mm).join('\n');
    }
    case 'card': {
      const inner = [
        '.background(' + swiftColorCode(n.props.color || '#2C2C2E') + ')',
        '.cornerRadius(12)',
        '.shadow(radius: ' + (n.props.elevation || 2) + ')',
        extraMods,
      ];
      return emitSwiftNode(n.children[0] || IR.node('sizedbox', { width: 0, height: 0 }, []), ind,
        inner.filter(Boolean).join('\n'));
    }
    case 'column':
    case 'row': {
      const C = n.type === 'column' ? 'VStack' : 'HStack';
      const args = n.props.spacing ? '(spacing: ' + n.props.spacing + ')' : '';
      const kids = n.children.map((c) => emitSwiftNode(c, ind + 1)).join('\n');
      return withMods(pad + C + args + ' {\n' + kids + '\n' + pad + '}');
    }
    case 'stack': {
      const kids = n.children.map((c) => emitSwiftNode(c, ind + 1)).join('\n');
      return withMods(pad + 'ZStack {\n' + kids + '\n' + pad + '}');
    }
    case 'center': {
      const kid = childAt(0);
      return withMods(pad + 'ZStack {\n' + kid + '\n' + pad + '}\n' + pad +
        '  .frame(maxWidth: .infinity, maxHeight: .infinity)');
    }
    case 'align': {
      const kid = childAt(0);
      const alignMap = { center: 'center', topLeft: 'topLeading', topRight: 'topTrailing', bottomLeft: 'bottomLeading', bottomRight: 'bottomTrailing', topCenter: 'top', bottomCenter: 'bottom' };
      const al = alignMap[n.props.alignment] || 'center';
      return withMods(pad + 'ZStack(alignment: .' + al + ') {\n' + kid + '\n' + pad + '}\n' + pad +
        '  .frame(maxWidth: .infinity, maxHeight: .infinity)');
    }
    case 'text': {
      const lines = [pad + 'Text(' + JSON.stringify(n.props.value) + ')'];
      if (n.props.style && SWIFT_STYLE_OUT[n.props.style]) lines.push(pad + '  .font(.' + SWIFT_STYLE_OUT[n.props.style] + ')');
      if (n.props.fontSize) lines.push(pad + '  .font(.system(size: ' + n.props.fontSize + '))');
      if (n.props.color) lines.push(pad + '  .foregroundStyle(' + swiftColorCode(n.props.color) + ')');
      return withMods(lines.join('\n'));
    }
    case 'image': {
      const lines = [pad + 'AsyncImage(url: URL(string: ' + JSON.stringify(n.props.url) + '))'];
      if (n.props.width !== undefined || n.props.height !== undefined) {
        const parts = [];
        if (n.props.width !== undefined) parts.push('width: ' + n.props.width);
        if (n.props.height !== undefined) parts.push('height: ' + n.props.height);
        lines.push(pad + '  .frame(' + parts.join(', ') + ')');
      }
      return withMods(lines.join('\n'));
    }
    case 'divider':
      return withMods(pad + 'Divider()');
    case 'sizedbox': {
      const parts = [];
      if (n.props.width !== undefined) parts.push('width: ' + n.props.width);
      if (n.props.height !== undefined) parts.push('height: ' + n.props.height);
      if (!parts.length) return pad + 'EmptyView()';
      return withMods(pad + 'Spacer()\n' + pad + '  .frame(' + parts.join(', ') + ')');
    }
    case 'spacer':
      return pad + 'Spacer()';
    case 'button': {
      const styleMod = { filled: '.buttonStyle(.borderedProminent)', elevated: '.buttonStyle(.borderedProminent)', outlined: '.buttonStyle(.bordered)', text: '.buttonStyle(.plain)' }[n.props.variant];
      const action = n.props.onTap && n.props.onTap.kind === 'toggle'
        ? '{ ' + n.props.onTap.state + '.toggle() }' : '{ }';
      let code;
      if (n.props.variant === 'icon') {
        code = pad + 'Button(action: ' + action + ') {\n' + pad + '  Image(systemName: "star")\n' + pad + '}';
      } else if (n.props.label !== undefined) {
        code = pad + 'Button(' + JSON.stringify(n.props.label) + ') ' + action;
      } else {
        code = pad + 'Button(action: ' + action + ') {\n' + (childAt(0) || '') + '\n' + pad + '}';
      }
      if (styleMod) code += '\n' + pad + '  ' + styleMod;
      return withMods(code);
    }
    case 'conditional': {
      const thenCode = childAt(0);
      let out = pad + 'if ' + n.props.state + ' {\n' + thenCode + '\n' + pad + '}';
      if (n.children[1]) out += ' else {\n' + childAt(1) + '\n' + pad + '}';
      return withMods(out);
    }
    case 'unsupported':
      return pad + '// TODO: unsupported: ' + n.props.code.replace(/\n/g, ' ');
    default:
      return pad + '// TODO: unsupported node: ' + n.type;
  }
}

function emitSwiftUI(screen) {
  const stateLines = screen.states.map((s) => '    @State private var ' + s.name + ' = ' + s.initial);
  const body = emitSwiftNode(screen.body, 2);
  return `// SwiftUI — translated by Composable Viewer.

import SwiftUI

struct ContentView: View {
${stateLines.join('\n')}${stateLines.length ? '\n' : ''}
    var body: some View {
${body}
    }
}

#Preview {
    ContentView()
}
`;
}
