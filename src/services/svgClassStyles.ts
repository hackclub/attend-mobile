/**
 * Copies an SVG's stylesheet onto the elements it styles, as `style`
 * attributes, so react-native-svg's plain `SvgXml` draws it.
 *
 * Illustrator exports fills as `.st0{fill:#A6A6A6;}` in a `<style>` block
 * with `class="st0"` on the shapes. `SvgXml` ignores stylesheets (everything
 * comes out black); the alternative, `SvgCss`, handles any CSS but brings a
 * full CSS parser and selector engine into the bundle (css-tree, its MDN
 * property data, css-select: about 550 KB of minified JS) to do it.
 *
 * This handles what such an export contains, plain class selectors, and
 * leaves everything else alone: the artwork itself is not edited, and the
 * result is the same element tree `SvgCss` builds (see the test).
 */
export function inlineSvgClassStyles(xml: string): string {
  const rules = new Map<string, string>();
  for (const [, css] of xml.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) {
    for (const [, name, declarations] of css.matchAll(/\.([\w-]+)\s*\{([^}]*)\}/g)) {
      rules.set(name, `${rules.get(name) ?? ''}${declarations.trim()}`);
    }
  }
  if (rules.size === 0) return xml;

  return xml.replace(/\sclass="([^"]*)"/g, (attribute, names: string) => {
    const style = names
      .split(/\s+/)
      .map(name => rules.get(name) ?? '')
      .join('');
    return style ? `${attribute} style="${style}"` : attribute;
  });
}
