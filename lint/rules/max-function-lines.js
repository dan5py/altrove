const NAMED = [
  'AssignmentExpression',
  'MethodDefinition',
  'Property',
  'PropertyDefinition',
  'VariableDeclarator',
]

const hasName = (node) => Boolean(node.id) || NAMED.includes(node.parent.type)

/**
 * The rule of ESLint counts the functions inside another one twice, so a function is too long for
 * the small functions it returns. Here a function with a name counts on its own.
 */
export const maxFunctionLines = {
  meta: {
    type: 'suggestion',
    schema: [{ type: 'integer', minimum: 1 }],
    messages: {
      long: '{{count}} lines of code in one function, at most {{max}}: split it into steps with a name.',
    },
  },

  create(context) {
    const max = context.options[0] ?? 60
    const code = context.sourceCode

    // At each line, the lines with code up to there: no blank lines and no comments
    const total = [0]

    // The functions being read, each with the ones inside it that count on their own
    const open = []

    function countLines({ body }) {
      const lines = new Set()

      for (const { loc } of body.flatMap((node) => code.getTokens(node))) {
        for (let line = loc.start.line; line <= loc.end.line; line++) lines.add(line)
      }

      for (let line = 1; line <= code.lines.length; line++) {
        total[line] = total[line - 1] + (lines.has(line) ? 1 : 0)
      }
    }

    function enter() {
      open.push([])
    }

    function exit(node) {
      const { start, end } = node.loc
      const apart = open.pop()

      const count = apart.reduce(
        (sum, { loc }) => sum - (total[loc.end.line] - total[loc.start.line]),
        total[end.line] - total[start.line - 1]
      )

      if (count > max) context.report({ node, messageId: 'long', data: { count, max } })

      open.at(-1)?.push(...(count > max || hasName(node) ? [node] : apart))
    }

    return {
      Program: countLines,
      FunctionDeclaration: enter,
      FunctionExpression: enter,
      ArrowFunctionExpression: enter,
      'FunctionDeclaration:exit': exit,
      'FunctionExpression:exit': exit,
      'ArrowFunctionExpression:exit': exit,
    }
  },
}
