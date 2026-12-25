// Arc's own lint rules. `.oxlintrc.jsonc` loads this plugin and selects the files that each rule reads.

// U+25B2 to U+25C5, written as the character, a script escape or a CSS escape.
const TRIANGLE = /[\u25B2-\u25C5]|\\u(?:\{0*)?25(?:B[2-9A-F]|C[0-5])|\\0{0,2}25(?:B[2-9A-F]|C[0-5])/gi;

const noTextTriangle = {
  create(context) {
    return {
      Program() {
        // The whole text, so that a triangle in a comment counts too.
        const { sourceCode } = context;
        for (const match of sourceCode.text.matchAll(TRIANGLE)) {
          context.report({
            loc: {
              start: sourceCode.getLocFromIndex(match.index),
              end: sourceCode.getLocFromIndex(match.index + match[0].length),
            },
            message: 'Panel code draws no text triangle as a chevron or a fold mark.',
          });
        }
      },
    };
  },
};

export default { meta: { name: 'arc' }, rules: { 'no-text-triangle': noTextTriangle } };
