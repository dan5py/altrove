/** oxfmt sorts the imports by module, and leaves two of the same module in the order it finds. */
export const importTypeLast = {
  meta: {
    type: 'layout',
    fixable: 'code',
    schema: [],
    messages: { order: 'Put `import type` after the import of the same module.' },
  },

  create(context) {
    const code = context.sourceCode

    /** On two lines and without comments, which stay where they are and may be of the import below. */
    function canMove(node, next) {
      if (node.loc.end.line === next.loc.start.line) return false

      return ![node, next].some((statement) => code.getCommentsBefore(statement).length)
    }

    function check({ body }) {
      for (const [index, node] of body.entries()) {
        const next = body[index + 1]
        if (node.importKind !== 'type' || next?.importKind !== 'value') continue
        if (next.source?.value !== node.source?.value || !canMove(node, next)) continue

        context.report({
          node,
          messageId: 'order',
          fix: (fixer) => [
            fixer.replaceText(node, code.getText(next)),
            fixer.replaceText(next, code.getText(node)),
          ],
        })
      }
    }

    return { Program: check }
  },
}
