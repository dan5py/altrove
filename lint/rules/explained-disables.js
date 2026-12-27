export const explainedDisables = {
  meta: {
    type: 'suggestion',
    schema: [],
    messages: {
      reason:
        'Say why the rule is off, after two dashes: `oxlint-disable-next-line rule -- reason`.',
    },
  },

  create(context) {
    function check() {
      for (const comment of context.sourceCode.getAllComments()) {
        const isDisable = /^\s*(eslint|oxlint)-disable/.test(comment.value)
        if (!isDisable || / -- \S/.test(comment.value)) continue

        // `/* oxlint-disable */` turns off every rule from its end on, this one too
        context.report({ loc: comment.loc.start, messageId: 'reason' })
      }
    }

    return { Program: check }
  },
}
