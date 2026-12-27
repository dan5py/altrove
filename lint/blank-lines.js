const always = (prev, next) => ({ blankLine: 'always', prev, next })
const optional = (prev, next) => ({ blankLine: 'any', prev, next })

const values = ['const', 'let']
const oneLineValues = ['singleline-const', 'singleline-let']

// function parse(value: string): Date
const overload = {
  selector:
    ':matches(TSDeclareFunction, ExportNamedDeclaration[declaration.type="TSDeclareFunction"])',
}

const large = [
  'multiline-const',
  'multiline-let',
  'multiline-expression',
  'multiline-block-like',
  'multiline-type',
  'multiline-export',
  'function',
  'class',
  'interface',
  'if',
  overload,
]

const oneLineIf = { selector: 'IfStatement', lineMode: 'singleline' }

// if (person) params.set('person', person)
const oneLineStep = {
  selector: 'IfStatement[consequent.type="ExpressionStatement"]',
  lineMode: 'singleline',
}

const inBlockOfTwo = { selector: 'BlockStatement[body.length=2] > *' }

const returnValue = {
  selector: ':matches(BlockStatement, Program)[body.length>2] > ReturnStatement[argument]',
}

// For a pair of statements the last match wins, so the exceptions come last
export const blankLines = [
  always('import', '*'),
  optional('import', 'import'),

  always('*', large),
  always(large, '*'),

  always(['expression', 'for'], values),
  always('*', returnValue),

  // A value can stay with the statement that uses it, unless both take several lines.
  // `altrove/blank-line-between-groups` moves away the ones that do not use it
  optional(values, ['singleline-expression', 'if']),
  optional(oneLineValues, ['expression', 'for', 'while', 'do', 'switch', 'try']),

  // One-line checks stay together, and so do one-line steps
  optional(oneLineIf, 'if'),
  optional('singleline-expression', oneLineStep),
  optional(oneLineStep, 'singleline-expression'),

  optional('expression', { selector: 'ReturnStatement:not([argument])' }),
  optional('*', ['case', 'default']),
  optional(overload, '*'),

  // The `;` of a line that starts with `;(`
  optional('empty', '*'),

  // Two steps stay compact, unless both take several lines
  optional({ ...inBlockOfTwo, lineMode: 'singleline' }, inBlockOfTwo),
  optional(inBlockOfTwo, { ...inBlockOfTwo, lineMode: 'singleline' }),
]

const assertions = [
  // expect(a).toBe(b)
  'callee.object.callee.name="expect"',

  // expect.soft(a).toBe(b)
  'callee.object.callee.object.name="expect"',

  // expect(a).not.toBe(b)
  'callee.object.object.callee.name="expect"',

  // await expect(a).toBeVisible()
  'argument.callee.object.callee.name="expect"',

  // await expect(a).resolves.toBe(b)
  'argument.callee.object.object.callee.name="expect"',

  // await expect(a).rejects.not.toBe(b)
  'argument.callee.object.object.object.callee.name="expect"',

  // await expect.poll(a).toBe(b)
  'argument.callee.object.callee.object.name="expect"',

  // await expect.poll(a).not.toBe(b)
  'argument.callee.object.object.callee.object.name="expect"',

  // assert(a)
  'callee.name="assert"',

  // assert.equal(a, b)
  'callee.object.name="assert"',

  // await assert.rejects(a)
  'argument.callee.object.name="assert"',
]

const assertion = {
  selector: `ExpressionStatement:matches(${assertions.map((call) => `[expression.${call}]`).join(', ')})`,
}

export const testBlankLines = [
  ...blankLines,

  // Each value stays with its assertions, and so does the action before them
  optional([...values, 'singleline-expression'], assertion),
  optional(assertion, [assertion, 'for']),
]
