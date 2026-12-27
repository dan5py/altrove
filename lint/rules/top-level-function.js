import { isOneLine } from './nodes.js'

const TOP_LEVEL = ['Program', 'ExportNamedDeclaration']

/** Not a generator or a function with a name of its own, nor an arrow that takes `this` from outside. */
function canBeDeclared(init, code) {
  if (init?.type === 'FunctionExpression') return !init.generator && !init.id
  if (init?.type !== 'ArrowFunctionExpression') return false

  return !code.getTokens(init).some(({ value }) => value === 'this' || value === 'arguments')
}

export const topLevelFunction = {
  meta: {
    type: 'suggestion',
    fixable: 'code',
    schema: [],
    messages: { declare: 'Write a function of several lines as `function {{name}}() {}`.' },
  },

  create(context) {
    const code = context.sourceCode
    const text = (node) => (node ? code.getText(node) : '')

    function toDeclaration({ id, init }) {
      const { async: isAsync, body, params, returnType, typeParameters } = init
      const start = `${isAsync ? 'async ' : ''}function ${id.name}${text(typeParameters)}`
      const block = body.type === 'BlockStatement' ? text(body) : `{\n  return ${text(body)}\n}`

      return `${start}(${params.map(text).join(', ')})${text(returnType)} ${block}`
    }

    function check(node) {
      const [declaration, ...others] = node.declarations
      const { id, init } = declaration

      const isPlain = id.type === 'Identifier' && !id.typeAnnotation
      const isConstant = node.kind === 'const' && isPlain && !others.length
      if (!isConstant || !TOP_LEVEL.includes(node.parent.type) || isOneLine(node)) return
      if (!canBeDeclared(init, code)) return

      // A comment outside the body would be lost
      const [bodyStart, bodyEnd] = init.body.range

      const hasComment = code
        .getCommentsInside(node)
        .some(({ range: [start, end] }) => start < bodyStart || end > bodyEnd)

      context.report({
        node: id,
        messageId: 'declare',
        data: { name: id.name },
        fix: hasComment ? null : (fixer) => fixer.replaceText(node, toDeclaration(declaration)),
      })
    }

    return { VariableDeclaration: check }
  },
}
