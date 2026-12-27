import { isOneLine } from './nodes.js'

const isSum = (node) => node.type === 'BinaryExpression' && node.operator === '+'
const isText = (node) => node.type === 'Literal' && typeof node.value === 'string'

/** `a`, `b` and `c` of `a + b + c`. */
function operands(node) {
  return isSum(node) ? [...operands(node.left), node.right] : [node]
}

/**
 * The rule of ESLint also rewrites a text on several lines, and leaves templates inside templates.
 * That text reads better as it is, and so does one with characters to escape.
 */
export const preferTemplate = {
  meta: {
    type: 'suggestion',
    fixable: 'code',
    schema: [],
    messages: { template: 'Use a template: `Hello ${name}`.' },
  },

  create(context) {
    const code = context.sourceCode

    const toTemplate = (part) => (isText(part) ? part.value : `\${${code.getText(part)}}`)

    function check(node) {
      if (!isSum(node) || isSum(node.parent) || !isOneLine(node)) return
      if (code.getAncestors(node).some(({ type }) => type === 'TemplateLiteral')) return

      const parts = operands(node)

      // In `width + 1 + 'px'` the first `+` is a sum
      const isConcatenation = parts.slice(0, 2).some(isText) && !parts.every(isText)
      if (!isConcatenation || /[`$\\]/.test(code.getText(node))) return
      if (code.getCommentsInside(node).length) return

      context.report({
        node,
        messageId: 'template',
        fix: (fixer) => fixer.replaceText(node, `\`${parts.map(toTemplate).join('')}\``),
      })
    }

    return { BinaryExpression: check }
  },
}
