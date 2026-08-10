// Composable Viewer — IR (intermediate representation) + generic parser.
//
// Every supported language module (js/dart.js, js/compose.js, js/swiftui.js)
// parses source into this shared tree and emits source back from it:
//
//   screen = { states: [{ name, initial }], body: node }
//   node   = { type, props: {...}, children: [node] }   (see TYPES below)
//
// Node types (the translatable subset — anything else becomes 'unsupported'):
//   column, row, stack            props: spacing?, mainAxisSize?, align?
//   text                          props: value, style?, color?, fontSize?
//   image                         props: url, width?, height?
//   divider                       props: —
//   card                          props: color?, elevation?      children: [child]
//   container                     props: color?, width?, height?, padding?  children: [child?]
//   padding                       props: all | top/right/bottom/left        children: [child]
//   sizedbox                      props: width?, height?         children: [child?]
//   spacer                        props: flex?
//   expanded                      props: flex?                   children: [child]
//   center, align                 props: alignment?              children: [child]
//   button                        props: variant ('elevated'|'filled'|'text'|'outlined'|'icon'),
//                                        onTap?, label?          children: [child?]
//   clickable                     props: onTap                   children: [child]
//   conditional                   props: state, hasElse          children: [then, else?]
//   unsupported                   props: code (original source fragment)
//
// onTap actions: { kind: 'toggle', state } — the only cross-framework action.
// padding values are numbers (logical px / dp / pt — treated as equivalent).

'use strict';

const IR = {
  TYPES: [
    'column', 'row', 'stack', 'text', 'image', 'divider', 'card', 'container',
    'padding', 'sizedbox', 'spacer', 'expanded', 'center', 'align', 'button',
    'clickable', 'conditional', 'unsupported',
  ],

  node(type, props, children) {
    return { type, props: props || {}, children: children || [] };
  },

  unsupported(code) {
    return { type: 'unsupported', props: { code: String(code).trim() }, children: [] };
  },

  screen(states, body) {
    return { states: states || [], body: body || IR.unsupported('empty') };
  },

  isStateToggle(expr) {
    return expr && expr.kind === 'statetoggle';
  },
};

// ---------------------------------------------------------------------------
// Generic tolerant parser: turns Dart/Kotlin/Swift declarative UI code into a
// language-neutral call tree that the per-language mappers then walk.
//
// AST nodes carry source spans ({start, end}) so unrecognized expressions can
// be recovered verbatim as {kind:'raw'}.
//
//   {kind:'call', name, args:[{name?, value}], block?}   Foo(a, b: 1) { ... }
//   {kind:'string'|'number'|'bool'|'ident', value|name}
//   {kind:'member', path:'a.b.c'}                        plain dotted idents
//   {kind:'access', target, name}                        expr.something
//   {kind:'ternary', cond, then, else}
//   {kind:'if', cond, then:[expr], else:[expr]}          in statement blocks
//   {kind:'list', items:[expr]}
//   {kind:'lambda', raw}                                 { ... } / () => ...
//   {kind:'statetoggle', name}                           x = !x / x.toggle() / setState(() => x = !x)
//   {kind:'assign', name, value}
//   {kind:'raw', code}

const GenericParser = (() => {
  const PUNCT = ['=>', '...', '(', ')', '[', ']', '{', '}', ',', ':', '?', '!', '=', ';', '.'];

  function tokenize(src) {
    const tokens = [];
    let i = 0;
    const n = src.length;
    while (i < n) {
      const c = src[i];
      if (/\s/.test(c)) { i++; continue; }
      if (c === '/' && src[i + 1] === '/') {
        while (i < n && src[i] !== '\n') i++;
        continue;
      }
      if (c === '/' && src[i + 1] === '*') {
        i += 2;
        while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++;
        i += 2;
        continue;
      }
      if (c === "'" || c === '"') {
        const start = i;
        const quote = c;
        // Swift/Dart raw triple strings are out of subset; handle plain only.
        i++;
        let value = '';
        while (i < n && src[i] !== quote) {
          if (src[i] === '\\') { value += src[i] + src[i + 1]; i += 2; continue; }
          value += src[i]; i++;
        }
        i++; // closing quote
        tokens.push({ t: 'string', value, start, end: i });
        continue;
      }
      if (/[0-9]/.test(c)) {
        const start = i;
        if (c === '0' && (src[i + 1] === 'x' || src[i + 1] === 'X')) {
          i += 2;
          while (i < n && /[0-9a-fA-F]/.test(src[i])) i++;
        } else {
          while (i < n && /[0-9.]/.test(src[i])) i++;
        }
        tokens.push({ t: 'number', value: src.slice(start, i), start, end: i });
        continue;
      }
      if (/[A-Za-z_@$]/.test(c)) {
        const start = i;
        while (i < n && /[A-Za-z0-9_@$]/.test(src[i])) i++;
        tokens.push({ t: 'ident', value: src.slice(start, i), start, end: i });
        continue;
      }
      const two = src.slice(i, i + 2);
      const three = src.slice(i, i + 3);
      if (PUNCT.includes(three)) { tokens.push({ t: three, start: i, end: i + 3 }); i += 3; continue; }
      if (PUNCT.includes(two)) { tokens.push({ t: two, start: i, end: i + 2 }); i += 2; continue; }
      if (PUNCT.includes(c)) { tokens.push({ t: c, start: i, end: i + 1 }); i++; continue; }
      // Unknown character — keep it so spans stay contiguous.
      tokens.push({ t: 'char', value: c, start: i, end: i + 1 });
      i++;
    }
    return tokens;
  }

  function parse(src) {
    const tokens = tokenize(src);
    let pos = 0;
    let suppressTrailingBlock = 0;

    const peek = (k = 0) => tokens[pos + k];
    const at = (t) => tokens[pos] && tokens[pos].t === t;
    const atIdent = (v) =>
      tokens[pos] && tokens[pos].t === 'ident' && (v === undefined || tokens[pos].value === v);
    const eat = () => tokens[pos++];
    const expect = (t) => {
      if (!at(t)) throw new Error('expected ' + t + ' at ' + (tokens[pos] ? tokens[pos].start : 'EOF'));
      return tokens[pos++];
    };
    const raw = (node) => ({ kind: 'raw', code: src.slice(node.start, node.end), start: node.start, end: node.end });

    // Balanced-skip: returns [start, end) source span of a bracketed region.
    function skipBalanced(openT, closeT) {
      const startTok = expect(openT);
      let depth = 1;
      while (pos < tokens.length && depth > 0) {
        const tk = eat();
        if (tk.t === openT) depth++;
        else if (tk.t === closeT) depth--;
      }
      if (depth !== 0) throw new Error('unbalanced ' + openT);
      return { start: startTok.start, end: tokens[pos - 1].end };
    }

    function parseBlockStatements() {
      // Inside { ... }: a list of statements/expressions. 'if' gets structure;
      // everything else is a plain expression list.
      const stmts = [];
      while (pos < tokens.length && !at('}')) {
        if (at(';')) { eat(); continue; }
        if (atIdent('if')) {
          stmts.push(parseIf());
          continue;
        }
        const e = parseExpr();
        if (!e) { eat(); continue; }
        stmts.push(e);
        if (at(';')) eat();
      }
      return stmts;
    }

    function parseIf() {
      const startTok = eat(); // if
      let cond;
      if (at('(')) {
        const span = skipBalanced('(', ')');
        cond = { kind: 'raw', code: src.slice(span.start + 1, span.end - 1).trim(), start: span.start, end: span.end };
      } else {
        // Swift: `if expanded { ... }` — the brace is the if's body, NOT a
        // trailing block on the condition, so suppress that parse.
        suppressTrailingBlock++;
        cond = parseExpr();
        suppressTrailingBlock--;
      }
      let thenBody = [];
      let elseBody = [];
      if (at('{')) {
        expect('{');
        thenBody = parseBlockStatements();
        expect('}');
      }
      if (atIdent('else')) {
        eat();
        if (atIdent('if')) {
          elseBody = [parseIf()];
        } else if (at('{')) {
          expect('{');
          elseBody = parseBlockStatements();
          expect('}');
        }
      }
      return {
        kind: 'if', cond, then: thenBody, else: elseBody,
        start: startTok.start, end: tokens[pos - 1] ? tokens[pos - 1].end : startTok.end,
      };
    }

    // A lambda in any of the supported syntaxes; returns {kind:'lambda'} or
    // {kind:'statetoggle'} when the body is recognizably a state toggle.
    function parseLambdaLike() {
      const startTok = tokens[pos];
      let bodySrc = '';
      let endPos;
      if (at('{')) {
        const span = skipBalanced('{', '}');
        bodySrc = src.slice(span.start + 1, span.end - 1);
        endPos = span.end;
      } else {
        // () => expr  |  () { ... }  |  identifier patterns — capture raw.
        if (at('(')) skipBalanced('(', ')');
        if (at('=>')) {
          eat();
          const e = parseExpr();
          bodySrc = e ? src.slice(e.start, e.end) : '';
          endPos = e ? e.end : startTok.end;
        } else if (at('{')) {
          const span = skipBalanced('{', '}');
          bodySrc = src.slice(span.start + 1, span.end - 1);
          endPos = span.end;
        } else {
          return null;
        }
      }
      const toggle = detectToggle(bodySrc);
      if (toggle) return { kind: 'statetoggle', name: toggle, start: startTok.start, end: endPos };
      return { kind: 'lambda', raw: bodySrc.trim(), start: startTok.start, end: endPos };
    }

    function detectToggle(body) {
      // setState(() => x = !x) / x = !x / x.toggle()
      let m = body.match(/([A-Za-z_]\w*)\s*\.toggle\s*\(\s*\)/);
      if (m) return m[1];
      m = body.match(/([A-Za-z_]\w*)\s*=\s*!\s*([A-Za-z_]\w*)/);
      if (m && m[1] === m[2]) return m[1];
      return null;
    }

    function parseArgs() {
      // Inside ( ... ): positional or named (name: expr | name = expr).
      const args = [];
      while (pos < tokens.length && !at(')')) {
        // Trailing-lambda-style closure passed inline: { ... }
        if (at('{')) {
          const lam = parseLambdaLike();
          args.push({ name: null, value: lam });
        } else {
          let name = null;
          if (
            tokens[pos] && tokens[pos].t === 'ident' &&
            tokens[pos + 1] && (tokens[pos + 1].t === ':' || tokens[pos + 1].t === '=') &&
            !(tokens[pos + 2] && tokens[pos + 2].t === '=') // avoid '=='
          ) {
            name = eat().value;
            eat(); // ':' or '='
          }
          const value = parseExpr();
          if (!value) { eat(); continue; }
          args.push({ name, value });
        }
        if (at(',')) eat();
      }
      return args;
    }

    function parsePrimary() {
      const tk = tokens[pos];
      if (!tk) return null;

      if (tk.t === 'string') { eat(); return { kind: 'string', value: tk.value, start: tk.start, end: tk.end }; }
      if (tk.t === 'number') { eat(); return { kind: 'number', value: tk.value, start: tk.start, end: tk.end }; }
      if (tk.t === '[') {
        const startTok = eat();
        const items = [];
        while (pos < tokens.length && !at(']')) {
          const e = parseExpr();
          if (e) items.push(e);
          if (at(',')) eat();
        }
        const close = expect(']');
        return { kind: 'list', items, start: startTok.start, end: close.end };
      }
      if (tk.t === '(') {
        // Lambda? `(...) => expr` / `(...) { ... }` — scan past the matching
        // close paren and check what follows.
        let scan = pos;
        let sDepth = 0;
        while (scan < tokens.length) {
          const t2 = tokens[scan];
          if (t2.t === '(') sDepth++;
          else if (t2.t === ')') { sDepth--; if (sDepth === 0) break; }
          scan++;
        }
        const after = tokens[scan + 1];
        if (after && (after.t === '=>' || after.t === '{')) {
          return parseLambdaLike();
        }
        const span = skipBalanced('(', ')');
        const inner = src.slice(span.start + 1, span.end - 1).trim();
        // Re-parse the inside as a single expression if possible.
        try {
          const sub = parse(inner);
          if (sub.kind === 'exprlist' && sub.items.length === 1) {
            const item = sub.items[0];
            return { ...item, start: span.start, end: span.end };
          }
        } catch (_) { /* fall through */ }
        return { kind: 'raw', code: inner, start: span.start, end: span.end };
      }
      if (tk.t === '{') {
        return parseLambdaLike();
      }
      // Prefix ! — e.g. !expanded in assignments/conditions.
      if (tk.t === '!') {
        eat();
        const inner = parsePrimary();
        return { kind: 'raw', code: src.slice(tk.start, inner ? inner.end : tk.end), start: tk.start, end: inner ? inner.end : tk.end };
      }
      // Leading-dot enum shorthand (Swift: .infinity, .top) — a member.
      if (tk.t === '.') {
        eat();
        const idTok = eat();
        if (idTok && idTok.t === 'ident') {
          return { kind: 'member', path: '.' + idTok.value, start: tk.start, end: idTok.end };
        }
        return { kind: 'raw', code: '.', start: tk.start, end: tk.end };
      }
      if (tk.t === 'ident') {
        if (/^(true|false)$/.test(tk.value)) { eat(); return { kind: 'bool', value: tk.value, start: tk.start, end: tk.end }; }
        // `const` / `final` are transparent expression prefixes (const Foo()).
        if (/^(const|final)$/.test(tk.value)) {
          eat();
          return parsePrimary();
        }
        // Declaration/control keywords we don't model (return, var, val,
        // let, await): capture the rest of the statement as raw. The capture
        // ends at a depth-0 ';' or '}', or at an ident followed by '('/'{'
        // once at least one bracket group has closed (a new statement).
        if (/^(return|val|var|let|await)$/.test(tk.value)) {
          const startTok2 = eat();
          let end = startTok2.end;
          let depth = 0;
          let closedGroup = false;
          while (pos < tokens.length) {
            const t2 = tokens[pos];
            if (depth === 0) {
              if (t2.t === ';' || t2.t === '}') break;
              if (closedGroup && t2.t === 'ident' && peek(1) && (peek(1).t === '(' || peek(1).t === '{')) break;
            }
            if ('([{'.includes(t2.t)) depth++;
            if (')]}'.includes(t2.t)) { depth--; if (depth === 0) closedGroup = true; }
            end = t2.end;
            eat();
          }
          if (at(';')) eat();
          const codeStr = src.slice(startTok2.start, end);
          const toggle = detectToggle(codeStr);
          if (toggle) return { kind: 'statetoggle', name: toggle, start: startTok2.start, end };
          return { kind: 'raw', code: codeStr, start: startTok2.start, end };
        }
        eat();
        // Plain dotted member path: a.b.c (no call yet).
        let path = tk.value;
        let end = tk.end;
        while (at('.') && peek(1) && peek(1).t === 'ident') {
          eat(); // .
          const part = eat();
          path += '.' + part.value;
          end = part.end;
        }
        if (at('(')) {
          eat();
          const args = parseArgs();
          const close = expect(')');
          const callNode = { kind: 'call', name: path, args, start: tk.start, end: close.end };
          // Trailing block: Foo(...) { ... } — Kotlin/Swift trailing lambda.
          if (at('{') && !suppressTrailingBlock) {
            expect('{');
            const body = parseBlockStatements();
            const closeB = expect('}');
            callNode.block = body;
            callNode.end = closeB.end;
          }
          return callNode;
        }
        // SwiftUI: VStack { ... } / VStack(alignment:...) { ... } without parens.
        if (at('{') && !suppressTrailingBlock) {
          expect('{');
          const body = parseBlockStatements();
          const closeB = expect('}');
          return { kind: 'call', name: path, args: [], block: body, start: tk.start, end: closeB.end };
        }
        return { kind: 'member', path, start: tk.start, end };
      }
      return null;
    }

    function parsePostfix() {
      let e = parsePrimary();
      if (!e) return null;
      // Chains: .name, .name(args), and trailing Swift modifiers.
      while (true) {
        if (at('.')) {
          const dot = eat();
          const nameTok = tokens[pos];
          if (!nameTok || nameTok.t !== 'ident') { pos--; break; }
          eat();
          if (at('(')) {
            eat();
            const args = parseArgs();
            const close = expect(')');
            e = { kind: 'access', target: e, name: nameTok.value, args, start: e.start, end: close.end };
          } else if (at('{') && !suppressTrailingBlock) {
            // Trailing closure on a paren-less modifier: .onTapGesture { ... }
            const lam = parseLambdaLike();
            e = { kind: 'access', target: e, name: nameTok.value, args: [{ name: null, value: lam }], start: e.start, end: lam ? lam.end : nameTok.end };
          } else {
            e = { kind: 'access', target: e, name: nameTok.value, start: e.start, end: nameTok.end };
          }
          continue;
        }
        // Postfix ! (force unwrap) — ignore.
        if (at('!') && !(peek(1) && peek(1).t === '=')) { eat(); continue; }
        break;
      }
      return e;
    }

    function parseExpr() {
      let e = parsePostfix();
      if (!e) return null;
      // Ternary: cond ? a : b
      if (at('?')) {
        eat();
        const thenE = parseExpr();
        expect(':');
        const elseE = parseExpr();
        return { kind: 'ternary', cond: e, then: thenE, else: elseE, start: e.start, end: elseE ? elseE.end : e.end };
      }
      // Assignment as expression statement: x = !x
      if (at('=') && !(peek(1) && peek(1).t === '=')) {
        eat();
        const v = parseExpr();
        const codeStr = src.slice(e.start, v ? v.end : e.end);
        const toggle = detectToggle(codeStr);
        if (toggle) return { kind: 'statetoggle', name: toggle, start: e.start, end: v.end };
        return { kind: 'assign', name: e.name || (e.kind === 'ident' ? e.value : codeStr), value: v, start: e.start, end: v ? v.end : e.end };
      }
      return e;
    }

    // Top level: a list of expressions/statements.
    const items = [];
    try {
      while (pos < tokens.length) {
        if (at(';')) { eat(); continue; }
        if (atIdent('if')) { items.push(parseIf()); continue; }
        const e = parseExpr();
        if (!e) { eat(); continue; }
        items.push(e);
        if (at(';')) eat();
      }
    } catch (err) {
      return { kind: 'error', message: String(err), items };
    }
    if (items.length === 1) return items[0];
    return { kind: 'exprlist', items };
  }

  return { tokenize, parse };
})();

// Flatten an access chain into a dotted string, e.g. the AST for
// Theme.of(context).textTheme.bodyLarge -> 'Theme.of().textTheme.bodyLarge'.
function flattenAccess(e) {
  const parts = [];
  let cur = e;
  while (cur && cur.kind === 'access') {
    parts.unshift(cur.args ? cur.name + '()' : cur.name);
    cur = cur.target;
  }
  if (cur) {
    if (cur.kind === 'call') parts.unshift(cur.name + '()');
    else if (cur.kind === 'member') parts.unshift(cur.path);
    else if (cur.kind === 'ident') parts.unshift(cur.name);
    else return null;
  }
  return parts.join('.').replace(/\.\(\)/g, '()');
}

// Normalize a modifier chain into segments: [{name, args, block?}].
// Handles both postfix access chains (Modifier.padding(..).width(..)) and
// calls whose dotted name got folded into one path (Modifier.fillMaxSize()
// as a single call). Order is not guaranteed; consumers collect properties
// per segment name, so it doesn't matter.
function chainSegments(e) {
  const segs = [];
  let cur = e;
  while (cur) {
    if (cur.kind === 'access') {
      segs.push({ name: cur.name, args: cur.args || [] });
      cur = cur.target;
    } else if (cur.kind === 'call' || cur.kind === 'member') {
      const parts = (cur.kind === 'call' ? cur.name : cur.path).split('.');
      for (let i = 0; i < parts.length; i++) {
        const isLast = i === parts.length - 1;
        segs.push({
          name: parts[i],
          args: isLast && cur.kind === 'call' ? cur.args || [] : [],
          block: isLast ? cur.block : undefined,
        });
      }
      cur = null;
    } else {
      cur = null;
    }
  }
  return segs;
}

// Extract a number from an AST literal ('16', '16.0' -> 16).
function numOf(e) {
  if (!e) return undefined;
  if (e.kind === 'number') return parseFloat(e.value);
  return undefined;
}

// Extract a string literal's value.
function strOf(e) {
  if (!e) return undefined;
  if (e.kind === 'string') return e.value;
  return undefined;
}

// Find a named arg in a call node's args list.
function argOf(callNode, name) {
  if (!callNode || !callNode.args) return undefined;
  const a = callNode.args.find((x) => x.name === name);
  return a ? a.value : undefined;
}

// First positional (unnamed) arg.
function posArg(callNode, i) {
  if (!callNode || !callNode.args) return undefined;
  const positional = callNode.args.filter((x) => !x.name);
  return positional[i] ? positional[i].value : undefined;
}
