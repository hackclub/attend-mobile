import type { ReactElement } from 'react';
import { appleWalletBadgeXml, googleWalletBadgeXml } from '../../assets/walletBadges';
import { inlineSvgClassStyles } from '../svgClassStyles';

// react-native-svg's own XML parser and its CSS support, without the native
// components: every tag becomes its name, so the tree can be compared.
jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
jest.mock('react-native-svg/lib/commonjs/xmlTags', () => ({
  tags: new Proxy({}, { get: (_target, tag) => tag }),
}));
jest.mock('react-native-svg', () => jest.requireActual('react-native-svg/lib/commonjs/xml'));

type Ast = { tag: string; props: Record<string, unknown>; children: unknown[] };
const { parse } = jest.requireActual('react-native-svg/lib/commonjs/xml') as {
  parse: (xml: string, middleware?: (ast: Ast) => Ast) => Ast;
};
const { inlineStyles } = jest.requireActual('react-native-svg/lib/commonjs/css/css') as {
  inlineStyles: (ast: Ast) => Ast;
};

// What React would be asked to draw: each element's tag and props, in order.
function drawn(node: unknown): unknown {
  if (typeof node !== 'object' || node === null) return node;
  const { type, props } = node as ReactElement<{ children?: unknown[] }>;
  const { children = [], ...rest } = props;
  return { type, props: rest, children: children.map(drawn) };
}

function tree(ast: Ast) {
  return { tag: ast.tag, props: ast.props, children: ast.children.map(drawn) };
}

describe('inlineSvgClassStyles', () => {
  it.each([
    ['Apple Wallet', appleWalletBadgeXml],
    ['Google Wallet', googleWalletBadgeXml],
  ])('draws the %s badge exactly as SvgCss does', (_name, xml) => {
    const withCssEngine = tree(parse(xml, inlineStyles));
    const withInlinedClasses = tree(parse(inlineSvgClassStyles(xml)));

    expect(withInlinedClasses).toEqual(withCssEngine);
  });

  it('is needed: without it the Apple badge loses every class-based style', () => {
    const withCssEngine = tree(parse(appleWalletBadgeXml, inlineStyles));
    const plain = tree(parse(appleWalletBadgeXml));

    expect(plain).not.toEqual(withCssEngine);
    expect(JSON.stringify(withCssEngine)).toContain('"style":{"fill":"#A6A6A6"}');
    expect(JSON.stringify(plain)).not.toContain('#A6A6A6"}');
  });

  it('gives the Apple badge its colours, which plain SvgXml would leave black', () => {
    const inlined = inlineSvgClassStyles(appleWalletBadgeXml);

    expect(appleWalletBadgeXml).toContain('class="st0"');
    expect(inlined).toContain('class="st0" style="fill:#A6A6A6;"');
    expect(inlined).toContain('class="st1" style="clip-path:url(#SVGID_2_);fill:#DEDBCE;"');
  });

  it('leaves artwork without a stylesheet untouched', () => {
    expect(inlineSvgClassStyles(googleWalletBadgeXml)).toBe(googleWalletBadgeXml);
  });

  it('combines several classes and ignores ones with no rule', () => {
    const xml = '<svg><style>.a{fill:red;} .b{stroke:blue;}</style><path class="a b c" d="M0 0"/><path class="c" d="M1 1"/></svg>';

    expect(inlineSvgClassStyles(xml)).toBe(
      '<svg><style>.a{fill:red;} .b{stroke:blue;}</style><path class="a b c" style="fill:red;stroke:blue;" d="M0 0"/><path class="c" d="M1 1"/></svg>'
    );
  });
});
