// Approximation preview: renders the IR straight to DOM.
//
// This is NOT a real Compose/SwiftUI runtime — it's a visual sketch of the
// translated UI tree so those tabs have instant feedback without a compile
// backend. Skins: 'compose' (Material-ish) and 'swiftui' (iOS-ish).

'use strict';

const APPROX_COLORS = {
  red: '#F44336', pink: '#E91E63', purple: '#9C27B0', deepPurple: '#673AB7',
  indigo: '#3F51B5', blue: '#2196F3', lightBlue: '#03A9F4', cyan: '#00BCD4',
  teal: '#009688', green: '#4CAF50', lightGreen: '#8BC34A', lime: '#CDDC39',
  yellow: '#FFEB3B', amber: '#FFC107', orange: '#FF9800', deepOrange: '#FF5722',
  brown: '#795548', grey: '#9E9E9E', gray: '#9E9E9E', blueGrey: '#607D8B',
  black: '#000000', white: '#FFFFFF',
};

function approxColor(c) {
  if (!c) return null;
  if (c.startsWith('#')) return c;
  return APPROX_COLORS[c] || APPROX_COLORS[c.toLowerCase()] || c;
}

const APPROX_SKINS = {
  compose: {
    font: "Roboto, 'Segoe UI', system-ui, sans-serif",
    accent: '#6750A4',
    onAccent: '#FFFFFF',
    bg: '#1D1B20',
    card: '#2A2830',
    text: '#E6E1E5',
    radius: '12px',
    buttonRadius: '20px',
    textStyles: {
      displaySmall: '45px', titleLarge: '22px', titleMedium: '16px',
      titleSmall: '14px', headlineSmall: '24px', bodyLarge: '16px',
      bodyMedium: '14px', bodySmall: '12px',
    },
  },
  swiftui: {
    font: "-apple-system, 'SF Pro Text', 'Helvetica Neue', sans-serif",
    accent: '#007AFF',
    onAccent: '#FFFFFF',
    bg: '#F2F2F7',
    card: '#FFFFFF',
    text: '#1C1C1E',
    radius: '10px',
    buttonRadius: '8px',
    textStyles: {
      displaySmall: '34px', titleLarge: '28px', titleMedium: '22px',
      titleSmall: '20px', headlineSmall: '17px', bodyLarge: '17px',
      bodyMedium: '16px', bodySmall: '12px',
    },
  },
};

// Renders `screen` (IR) into `container`. Returns nothing; re-renders itself
// on state toggles.
function renderApprox(container, screen, skinName) {
  const skin = APPROX_SKINS[skinName] || APPROX_SKINS.compose;
  const state = {};
  for (const s of screen.states) state[s.name] = s.initial === 'true';

  const el = (tag, styles, text) => {
    const d = document.createElement(tag);
    Object.assign(d.style, styles || {});
    if (text !== undefined) d.textContent = text;
    return d;
  };

  function renderNode(n) {
    switch (n.type) {
      case 'column':
      case 'row': {
        const d = el('div', {
          display: 'flex',
          flexDirection: n.type === 'column' ? 'column' : 'row',
          gap: (n.props.spacing || 0) + 'px',
          alignItems: 'center',
        });
        if (n.props.mainAxisSize !== 'min') d.style.alignSelf = 'stretch';
        for (const c of n.children) d.appendChild(renderNode(c));
        return d;
      }
      case 'stack': {
        const d = el('div', { display: 'grid' });
        for (const c of n.children) {
          const cell = renderNode(c);
          cell.style.gridArea = '1 / 1';
          d.appendChild(cell);
        }
        return d;
      }
      case 'center':
      case 'align': {
        const d = el('div', {
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          width: '100%', height: '100%', flex: '1', minHeight: '120px',
        });
        if (n.children[0]) d.appendChild(renderNode(n.children[0]));
        return d;
      }
      case 'text': {
        const d = el('div', {
          fontSize: (n.props.style && skin.textStyles[n.props.style]) || (n.props.fontSize ? n.props.fontSize + 'px' : skin.textStyles.bodyLarge),
          color: approxColor(n.props.color) || skin.text,
          fontWeight: n.props.style && n.props.style.startsWith('title') ? '600' : (n.props.style === 'headlineSmall' ? '600' : '400'),
        }, n.props.value);
        return d;
      }
      case 'image': {
        const img = document.createElement('img');
        img.src = n.props.url;
        img.alt = '';
        img.style.display = 'block';
        img.style.objectFit = 'contain';
        if (n.props.width !== undefined) img.style.width = n.props.width + 'px';
        if (n.props.height !== undefined) img.style.height = n.props.height + 'px';
        img.onerror = () => {
          const ph = el('div', {
            width: (n.props.width || 80) + 'px', height: (n.props.height || 80) + 'px',
            background: skin.card, borderRadius: skin.radius, display: 'flex',
            alignItems: 'center', justifyContent: 'center', color: skin.text,
            fontSize: '11px', border: '1px dashed ' + skin.text,
          }, 'image');
          img.replaceWith(ph);
        };
        return img;
      }
      case 'divider':
        return el('hr', { border: 'none', borderTop: '1px solid ' + skin.text + '33', width: '100%', margin: '4px 0' });
      case 'card': {
        const d = el('div', {
          background: approxColor(n.props.color) || skin.card,
          borderRadius: skin.radius,
          boxShadow: '0 ' + (n.props.elevation || 2) + 'px ' + ((n.props.elevation || 2) * 3) + 'px rgba(0,0,0,0.25)',
          display: 'inline-block',
        });
        if (n.children[0]) d.appendChild(renderNode(n.children[0]));
        return d;
      }
      case 'container': {
        const d = el('div', { display: 'inline-block' });
        if (n.props.color) d.style.background = approxColor(n.props.color);
        if (n.props.width !== undefined) d.style.width = n.props.width + 'px';
        if (n.props.height !== undefined) d.style.height = n.props.height + 'px';
        if (n.props.padding) applyPadding(d, n.props.padding);
        if (n.children[0]) d.appendChild(renderNode(n.children[0]));
        return d;
      }
      case 'padding': {
        const d = el('div', { display: 'inline-block' });
        applyPadding(d, n.props);
        if (n.children[0]) d.appendChild(renderNode(n.children[0]));
        return d;
      }
      case 'sizedbox':
        return el('div', { width: (n.props.width || 0) + 'px', height: (n.props.height || 0) + 'px', flexShrink: '0' });
      case 'spacer':
        return el('div', { flex: '1' });
      case 'expanded': {
        const d = el('div', { flex: String(n.props.flex || 1), display: 'flex', flexDirection: 'column' });
        if (n.children[0]) d.appendChild(renderNode(n.children[0]));
        return d;
      }
      case 'button': {
        const b = document.createElement('button');
        b.textContent = n.props.label !== undefined ? n.props.label : (n.props.variant === 'icon' ? '★' : 'Button');
        b.style.fontFamily = skin.font;
        b.style.fontSize = '14px';
        b.style.cursor = 'pointer';
        b.style.borderRadius = skin.buttonRadius;
        b.style.padding = '8px 20px';
        b.style.border = 'none';
        if (n.props.variant === 'filled' || n.props.variant === 'elevated') {
          b.style.background = skin.accent;
          b.style.color = skin.onAccent;
        } else if (n.props.variant === 'outlined') {
          b.style.background = 'transparent';
          b.style.color = skin.accent;
          b.style.border = '1px solid ' + skin.accent;
        } else {
          b.style.background = 'transparent';
          b.style.color = skin.accent;
        }
        if (n.props.onTap) b.onclick = () => toggle(n.props.onTap.state);
        return b;
      }
      case 'clickable': {
        const d = el('div', { display: 'inline-block', cursor: 'pointer' });
        d.onclick = () => toggle(n.props.onTap.state);
        if (n.children[0]) d.appendChild(renderNode(n.children[0]));
        return d;
      }
      case 'conditional': {
        const on = !!state[n.props.state];
        const branch = on ? n.children[0] : n.children[1];
        return branch ? renderNode(branch) : el('span');
      }
      case 'unsupported':
        return el('div', {
          border: '1px dashed ' + skin.text, borderRadius: '6px', padding: '8px',
          color: skin.text, fontSize: '11px', opacity: '0.6', fontFamily: 'monospace',
          maxWidth: '280px', overflow: 'hidden', textOverflow: 'ellipsis',
        }, '⚠ ' + n.props.code);
      default:
        return el('span');
    }
  }

  function applyPadding(d, p) {
    if (p.all !== undefined) d.style.padding = p.all + 'px';
    else {
      if (p.top !== undefined) d.style.paddingTop = p.top + 'px';
      if (p.right !== undefined) d.style.paddingRight = p.right + 'px';
      if (p.bottom !== undefined) d.style.paddingBottom = p.bottom + 'px';
      if (p.left !== undefined) d.style.paddingLeft = p.left + 'px';
    }
  }

  function toggle(name) {
    state[name] = !state[name];
    render();
  }

  function render() {
    container.innerHTML = '';
    container.style.fontFamily = skin.font;
    container.style.background = skin.bg;
    container.style.color = skin.text;
    const root = el('div', {
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      width: '100%', height: '100%', overflow: 'auto',
    });
    root.appendChild(renderNode(screen.body));
    container.appendChild(root);
  }

  render();
}
