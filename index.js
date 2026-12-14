const SchemaError = require('bare-rpc-schema/errors')

// A command or namespace of these names would clash with the members of a role or namespace class.
const reservedMembers = new Set(['handle', 'rpc'])

const keywords = new Set([
  'False',
  'None',
  'True',
  'and',
  'as',
  'assert',
  'async',
  'await',
  'break',
  'class',
  'continue',
  'def',
  'del',
  'elif',
  'else',
  'except',
  'finally',
  'for',
  'from',
  'global',
  'if',
  'import',
  'in',
  'is',
  'lambda',
  'nonlocal',
  'not',
  'or',
  'pass',
  'raise',
  'return',
  'try',
  'while',
  'with',
  'yield'
])

const primitives = {
  bool: ['bool', 'bool'],
  uint: ['int', 'uint'],
  uint8: ['int', 'uint8'],
  uint16: ['int', 'uint16'],
  uint32: ['int', 'uint32'],
  uint64: ['int', 'uint64'],
  int: ['int', 'int'],
  int8: ['int', 'int8'],
  int16: ['int', 'int16'],
  int32: ['int', 'int32'],
  int64: ['int', 'int64'],
  float32: ['float', 'float32'],
  float64: ['float', 'float64'],
  string: ['str', 'utf8'],
  buffer: ['bytes', 'buffer'],
  json: ['_typing.Any', 'json']
}

// `bool` is a subclass of `int`, so it is ruled out for numbers.
const primitiveTests = {
  bool: 'isinstance(value, bool)',
  string: 'isinstance(value, str)',
  buffer: 'isinstance(value, (bytes, bytearray, memoryview))',
  number: 'isinstance(value, (int, float)) and not isinstance(value, bool)'
}

// Every module is imported under a name with a leading `_`, which no generated name takes, so that
// no type of the schema hides one.
const header = `\
from __future__ import annotations

import asyncio as _asyncio
import collections.abc as _abc
import dataclasses as _dataclasses
import enum as _enum
import typing as _typing

import bare_rpc as _bare_rpc
import compact_encoding as _c
`

const runtime = `\
class _Optional:
    def __init__(self, codec):
        self._codec = codec

    def preencode(self, state, value):
        state.end += 1
        if value is not None:
            self._codec.preencode(state, value)

    def encode(self, state, value):
        if value is None:
            _c.uint8.encode(state, 0)
        else:
            _c.uint8.encode(state, 1)
            self._codec.encode(state, value)

    def decode(self, state):
        present = _c.uint8.decode(state)
        if present == 0:
            return None
        if present == 1:
            return self._codec.decode(state)
        raise _c.CompactError("Invalid optional value")


def _handle(namespace, handlers, name):
    nested = getattr(handlers, name, None)
    if nested is not None:
        namespace.handle(nested)


def _unknown(command):
    return _bare_rpc.RPCRemoteError(f"Unknown command {command}", "UNKNOWN_COMMAND", 0)


def _remote_error(error):
    if isinstance(error, _bare_rpc.RPCRemoteError):
        return error
    return _bare_rpc.RPCRemoteError(
        str(error), getattr(error, "code", "") or "", getattr(error, "errno", 0) or 0
    )


def _data(request, codec):
    if request.data is None:
        raise ValueError("Expected a request without a stream")
    return _c.decode(codec, request.data)


async def _values(request, codec):
    stream = request.request_stream
    if stream is None:
        raise ValueError("Expected a streamed request")
    try:
        async for chunk in stream:
            yield _c.decode(codec, chunk)
    finally:
        stream.destroy()


async def _reply(request, values, codec):
    stream = await request.create_response_stream()
    async for value in values:
        await stream.write(_c.encode(codec, value))
    await stream.end()


async def _iterate(values):
    if isinstance(values, _abc.AsyncIterable):
        async for value in values:
            yield value
    else:
        for value in values:
            yield value


async def _write(stream, values, codec):
    try:
        async for value in _iterate(values):
            await stream.write(_c.encode(codec, value))
    except Exception as error:
        stream.destroy(_remote_error(error))
    except BaseException:
        stream.destroy(None)
        raise
    else:
        await stream.end()


# Once the reply has come, the rest of the request stream would go unread.
async def _send(rpc, command, values, codec):
    stream, reply = await rpc.stream_request(command)
    writing = _asyncio.ensure_future(_write(stream, values, codec))
    try:
        return await reply
    finally:
        writing.cancel()


async def _receive(rpc, command, data, codec):
    incoming = await rpc.request_with_response_stream(command, data)
    try:
        async for chunk in incoming:
            yield _c.decode(codec, chunk)
    finally:
        incoming.destroy()


async def _exchange(rpc, command, values, codec, reply_codec):
    stream, incoming = await rpc.create_bidirectional_stream(command)
    writing = _asyncio.ensure_future(_write(stream, values, codec))
    try:
        async for chunk in incoming:
            yield _c.decode(reply_codec, chunk)
    finally:
        writing.cancel()
        incoming.destroy()
`

module.exports = function generate(schema, opts = {}) {
  const json = schema.toJSON()
  const { roles = json.roles } = opts

  for (const role of roles) {
    if (!json.roles.includes(role)) throw new TypeError(`Unknown role '${role}' of the schema`)
  }

  const names = new Names(json, roles)

  const blocks = [
    '# This file is generated by bare-rpc-schema-python. Do not edit it.\n\n' + header
  ]

  for (const type of json.types) blocks.push(generateType(type, names), generateCodec(type, names))

  for (const role of roles) {
    const tree = treeOf(json, role)

    blocks.push(...generateHandlers(tree, role, [], names), ...generateClasses(tree, role, names))
  }

  blocks.push(runtime)

  if (names.composites.size > 0) {
    blocks.push([...names.composites].map(([codec, name]) => `${name} = ${codec}\n`).join(''))
  }

  return {
    source: blocks.join('\n\n'),
    dependencies: {
      'bare-rpc': '~=0.3.0',
      'compact-encoding': '~=0.1.2'
    }
  }
}

module.exports.className = function className(role) {
  return escape(pascal(role))
}

function generateType(type, names) {
  const name = names.typeName(type)

  switch (type.kind) {
    case 'enum': {
      const members = type.values.map(
        (value) => `    ${names.caseOf(type, value)} = ${literal(value)}`
      )

      return `class ${name}(_enum.Enum):\n${members.join('\n')}\n`
    }

    case 'struct':
      return dataclass(name, type.fields, names)

    case 'variant': {
      const branches = type.branches.map((branch) =>
        dataclass(names.caseOf(type, branch.value), branch.fields, names)
      )

      const alias = type.branches.map((branch) => names.caseOf(type, branch.value)).join(' | ')

      return `${branches.join('\n\n')}\n\n${name}: _typing.TypeAlias = ${alias}\n`
    }

    case 'union': {
      // The types of a union may be declared after it, so they are named as strings.
      const alias = type.types.map((ref) => names.typeOf(ref, { quoted: true })).join(', ')

      return `${name}: _typing.TypeAlias = _typing.Union[${alias}]\n`
    }
  }
}

function dataclass(name, fields, names) {
  const properties = fields.map((field) => {
    const optional = field.type.kind === 'optional' ? ' = None' : ''

    return `    ${names.fieldOf(field)}: ${names.typeOf(field.type)}${optional}`
  })

  const body = properties.length === 0 ? '    pass' : properties.join('\n')

  return `@_dataclasses.dataclass(kw_only=True)\nclass ${name}:\n${body}\n`
}

function generateCodec(type, names) {
  const name = names.typeName(type)

  let attributes = ''
  let preencode
  let encode
  let decode

  switch (type.kind) {
    case 'enum': {
      attributes = `    values = tuple(${name})\n    positions = {value: i for i, value in enumerate(values)}\n\n`

      const position = `_${name}Codec.positions[value]`

      preencode = `_c.uint.preencode(state, ${position})`
      encode = `_c.uint.encode(state, ${position})`
      decode = `\
i = _c.uint.decode(state)
if i >= len(_${name}Codec.values):
    raise _c.CompactError(f"Invalid value {i} of enum '${type.name}'")
return _${name}Codec.values[i]`

      break
    }

    case 'struct': {
      const write = (method) => writeFields(type.fields, method, names)

      preencode = write('preencode')
      encode = write('encode')
      decode = `return ${construct(name, type.fields, names)}`

      break
    }

    case 'variant':
    case 'union': {
      const branches =
        type.kind === 'variant'
          ? type.branches.map((branch) => {
              const branchName = names.caseOf(type, branch.value)

              return {
                test: `isinstance(value, ${branchName})`,
                write: (method) => writeFields(branch.fields, method, names),
                read: `return ${construct(branchName, branch.fields, names)}`
              }
            })
          : type.types.map((ref) => ({
              test: names.testOf(ref),
              write: (method) => `${codecOf(ref, names)}.${method}(state, value)`,
              read: `return ${codecOf(ref, names)}.decode(state)`
            }))

      const write = (method) => {
        const cases = branches.map((branch, i) => {
          const body = [`_c.uint.${method}(state, ${i})`, branch.write(method)].filter(Boolean)

          return `${i === 0 ? 'if' : 'elif'} ${branch.test}:\n${indent(body.join('\n'), 4)}`
        })

        return `${cases.join('\n')}\nelse:\n    raise TypeError("Invalid value of ${type.kind} '${type.name}'")`
      }

      const reads = branches.map((branch, i) => `if i == ${i}:\n    ${branch.read}`)
      const what = type.kind === 'variant' ? 'branch' : 'type'

      preencode = write('preencode')
      encode = write('encode')
      decode = `\
i = _c.uint.decode(state)
${reads.join('\n')}
raise _c.CompactError(f"Invalid ${what} {i} of ${type.kind} '${type.name}'")`

      break
    }
  }

  const method = (signature, body) =>
    `    @staticmethod\n    def ${signature}:\n${indent(body || 'pass', 8)}\n`

  return `\
class _${name}Codec:
${attributes}${method('preencode(state, value)', preencode)}
${method('encode(state, value)', encode)}
${method('decode(state)', decode)}`
}

function writeFields(fields, method, names) {
  return fields
    .map((field) => `${codecOf(field.type, names)}.${method}(state, value.${names.fieldOf(field)})`)
    .join('\n')
}

function construct(name, fields, names) {
  const args = fields.map(
    (field) => `${names.fieldOf(field)}=${codecOf(field.type, names)}.decode(state)`
  )

  if (args.length === 0) return `${name}()`

  return `${name}(\n${indent(args.join(',\n'), 4)},\n)`
}

function generateHandlers(tree, role, path, names) {
  const name = names.levelName(role, path) + 'Handlers'
  const where = path.length === 0 ? '' : ` in the namespace '${path.join('/')}'`

  const attributes = [...tree.namespaces.keys()].map((namespace) => {
    const handlers = names.levelName(role, [...path, namespace]) + 'Handlers'

    return `    ${names.namespaceOf(namespace)}: ${handlers} | None = None`
  })

  const methods = tree.served.map((command) => {
    const member = names.memberOf(command)
    const params = handlerParams(command, names)

    if (command.kind === 'event') return `    async def ${member}(${params}) -> None:\n        pass`

    const result = handlerResult(command, names)

    // A handler that streams its reply is an async generator, which is not awaited.
    const def = command.response?.stream ? 'def' : 'async def'

    return `    ${def} ${member}(${params}) -> ${result}:\n        raise _unknown(request.command)`
  })

  const nested =
    attributes.length === 0
      ? ''
      : `

    The attribute of each namespace holds its handlers. Leave it \`\`None\`\` to keep the handlers
    that the namespace has.`

  const body = [attributes.join('\n'), ...methods].filter((part) => part !== '')

  const source = `\
class ${name}:
    """The handlers of the commands that the role '${role}' serves${where}.

    Override the methods of the commands to handle. A request whose method is not overridden is
    rejected with the code \`\`UNKNOWN_COMMAND\`\`, and an event whose method is not overridden is
    dropped.${nested}
    """${body.map((part) => '\n\n' + part).join('')}
`

  return [
    source,
    ...[...tree.namespaces].flatMap(([namespace, nested]) =>
      generateHandlers(nested, role, [...path, namespace], names)
    )
  ]
}

function handlerParams(command, names) {
  const params = ['self']

  if (command.kind === 'event') {
    if (command.data) params.push(`data: ${names.typeOf(command.data)}`)
    params.push('event: _bare_rpc.IncomingEvent')

    return params.join(', ')
  }

  if (command.request !== null) {
    const type = names.typeOf(command.request.type)

    params.push(command.request.stream ? `values: _abc.AsyncIterator[${type}]` : `data: ${type}`)
  }

  params.push('request: _bare_rpc.IncomingRequest')

  return params.join(', ')
}

function handlerResult(command, names) {
  const { response } = command

  if (response === null) return 'None'

  const type = names.typeOf(response.type)

  return response.stream ? `_abc.AsyncIterable[${type}]` : type
}

function generateClasses(tree, role, names) {
  const name = names.levelName(role, [])

  const cases = (kind, route) =>
    tree.all
      .filter((command) => command.server === role && command.kind === kind)
      .map((command) => {
        const level = ['self', ...command.path.map((namespace) => names.namespaceOf(namespace))]

        return `case ${command.id}:\n    handlers = ${level.join('.')}._handlers\n${indent(route(command), 4)}`
      })

  const requests = cases('request', (command) => generateRoute(command, names))

  const events = cases('event', (command) => {
    const args = command.data
      ? `_c.decode(${codecOf(command.data, names)}, event.data), event`
      : 'event'

    return `await handlers.${names.memberOf(command)}(${args})`
  })

  const root = `\
class ${name}:
    """One side of a session as the role '${role}', over \`\`transport\`\`.

    \`\`options\`\` are passed on to \`\`bare_rpc.RPC\`\`, such as \`\`max_frame_size\`\` and
    \`\`on_error\`\`.
    """

    def __init__(
        self,
        transport: _bare_rpc.Transport,
        handlers: ${name}Handlers | None = None,
        **options: _typing.Any,
    ) -> None:
        self._handlers = ${name}Handlers()
        self.rpc = _bare_rpc.RPC(
            transport, on_request=self._request, on_event=self._event, **options
        )
${namespaceFields(tree, role, [], names)}
        if handlers is not None:
            self.handle(handlers)

${handleMethod(tree, name, names)}

    async def _request(self, request: _bare_rpc.IncomingRequest) -> None:
        match request.command:
${indent([...requests, 'case _:\n    raise _unknown(request.command)'].join('\n'), 12)}

    async def _event(self, event: _bare_rpc.IncomingEvent) -> None:
        match event.command:
${indent([...events, 'case _:\n    pass'].join('\n'), 12)}
${methodsOf(tree, names)}`

  return [root, ...namespaceClasses(tree, role, [], names)]
}

function namespaceClasses(tree, role, path, names) {
  return [...tree.namespaces].flatMap(([namespace, nested]) => {
    const inner = [...path, namespace]
    const name = names.levelName(role, inner)

    const source = `\
class ${name}:
    """The commands of the namespace '${inner.join('/')}' as the role '${role}'."""

    def __init__(self, rpc: _bare_rpc.RPC) -> None:
        self._handlers = ${name}Handlers()
        self.rpc = rpc
${namespaceFields(nested, role, inner, names)}
${handleMethod(nested, name, names)}
${methodsOf(nested, names)}`

    return [source, ...namespaceClasses(nested, role, inner, names)]
  })
}

function namespaceFields(tree, role, path, names) {
  return [...tree.namespaces.keys()]
    .map((namespace) => {
      const name = names.levelName(role, [...path, namespace])

      return `        self.${names.namespaceOf(namespace)} = ${name}(self.rpc)\n`
    })
    .join('')
}

function handleMethod(tree, name, names) {
  const nested = [...tree.namespaces.keys()].map((namespace) => {
    const member = names.namespaceOf(namespace)

    return `\n        _handle(self.${member}, handlers, ${literal(member)})`
  })

  const doc =
    nested.length === 0
      ? 'Replace the handlers as a whole.'
      : 'Replace the handlers, and those of each namespace that ``handlers`` has.'

  return `\
    def handle(self, handlers: ${name}Handlers) -> None:
        """${doc}"""
        self._handlers = handlers${nested.join('')}`
}

function methodsOf(tree, names) {
  return tree.sent.map((command) => '\n' + indent(generateMethod(command, names), 4)).join('')
}

// The commands that a role serves and sends, grouped by their namespaces. Each command is given
// the path of its namespace.
function treeOf(json, role) {
  const root = { served: [], sent: [], namespaces: new Map(), all: [] }

  for (const command of json.commands) {
    if (command.server !== role && command.client !== role) continue

    const path = command.name.split('/').slice(0, -1)

    let tree = root

    for (const namespace of path) {
      if (!tree.namespaces.has(namespace)) {
        tree.namespaces.set(namespace, { served: [], sent: [], namespaces: new Map() })
      }

      tree = tree.namespaces.get(namespace)
    }

    const entry = { ...command, path }

    tree[command.server === role ? 'served' : 'sent'].push(entry)
    root.all.push(entry)
  }

  return root
}

function generateRoute(command, names) {
  const { request, response } = command
  const args = []

  if (request !== null) {
    const codec = codecOf(request.type, names)

    args.push(request.stream ? `_values(request, ${codec})` : `_data(request, ${codec})`)
  }

  args.push('request')

  const call = `handlers.${names.memberOf(command)}(${args.join(', ')})`

  if (response === null) return `await ${call}\nawait request.reply()`

  const codec = codecOf(response.type, names)

  if (response.stream) return `await _reply(request, ${call}, ${codec})`

  return `result = await ${call}\nawait request.reply(_c.encode(${codec}, result))`
}

function generateMethod(command, names) {
  const member = names.memberOf(command)
  const id = command.id

  if (command.kind === 'event') {
    if (command.data === null) {
      return `async def ${member}(self) -> None:\n    await self.rpc.event(${id})\n`
    }

    return `\
async def ${member}(self, data: ${names.typeOf(command.data)}) -> None:
    await self.rpc.event(${id}, _c.encode(${codecOf(command.data, names)}, data))
`
  }

  const { request, response } = command
  const result = response === null ? 'None' : names.typeOf(response.type)
  const decode = (call) =>
    response === null
      ? `await ${call}`
      : `reply = await ${call}\n    return _c.decode(${codecOf(response.type, names)}, reply)`

  if (request?.stream) {
    const type = names.typeOf(request.type)
    const codec = codecOf(request.type, names)
    const values = `values: _abc.AsyncIterable[${type}] | _abc.Iterable[${type}]`

    if (response?.stream) {
      return `\
def ${member}(self, ${values}) -> _abc.AsyncIterator[${result}]:
    return _exchange(self.rpc, ${id}, values, ${codec}, ${codecOf(response.type, names)})
`
    }

    return `\
async def ${member}(self, ${values}) -> ${result}:
    ${decode(`_send(self.rpc, ${id}, values, ${codec})`)}
`
  }

  const params = request === null ? 'self' : `self, data: ${names.typeOf(request.type)}`
  const data = request === null ? null : `_c.encode(${codecOf(request.type, names)}, data)`

  if (response?.stream) {
    return `\
def ${member}(${params}) -> _abc.AsyncIterator[${result}]:
    return _receive(self.rpc, ${id}, ${data ?? 'None'}, ${codecOf(response.type, names)})
`
  }

  const payload = data === null ? '' : `, ${data}`

  return `\
async def ${member}(${params}, *, timeout: float | None = None) -> ${result}:
    ${decode(`self.rpc.request(${id}${payload}, timeout=timeout)`)}
`
}

function codecOf(ref, names) {
  switch (ref.kind) {
    case 'primitive':
      return `_c.${primitives[ref.name][1]}`
    case 'array':
      return names.composite(`_c.array(${codecOf(ref.type, names)})`)
    case 'record':
      return names.composite(`_c.record(_c.utf8, ${codecOf(ref.type, names)})`)
    case 'optional':
      return names.composite(`_Optional(${codecOf(ref.type, names)})`)
    default:
      return `_${names.typeName(ref)}Codec`
  }
}

class Names {
  constructor(json, roles) {
    this.types = new Map(json.types.map((type) => [type.name, type]))
    this.cases = new Map()
    this.composites = new Map()

    const owners = new Map()

    const claim = (identifier, owner) => {
      const existing = owners.get(identifier)

      if (existing !== undefined) {
        throw SchemaError.DUPLICATE_NAME(
          `${existing} and ${owner} are both named '${identifier}' in Python`
        )
      }

      owners.set(identifier, owner)
    }

    for (const type of json.types) {
      claim(this.typeName(type), `Type '${type.name}'`)

      if (type.kind === 'struct') checkFields(type, type.fields)

      if (type.kind === 'variant') {
        for (const branch of type.branches) checkFields(type, branch.fields)
      }

      if (type.kind !== 'struct' && type.kind !== 'union') {
        const cases = casesOf(type, this.typeName(type))

        this.cases.set(type.name, cases)

        if (type.kind === 'variant') {
          for (const [value, name] of cases) {
            claim(name, `Branch '${value}' of variant '${type.name}'`)
          }
        }
      }
    }

    for (const role of roles) {
      claim(this.roleName(role), `Role '${role}'`)
      claim(this.roleName(role) + 'Handlers', `The handlers of role '${role}'`)

      const claimNamespaces = (tree, path) => {
        for (const [namespace, nested] of tree.namespaces) {
          const inner = [...path, namespace]
          const name = this.levelName(role, inner)
          const owner = `namespace '${inner.join('/')}' of role '${role}'`

          claim(name, `The ${owner}`)
          claim(name + 'Handlers', `The handlers of ${owner}`)
          claimNamespaces(nested, inner)
        }
      }

      claimNamespaces(treeOf(json, role), [])
    }

    for (const command of json.commands) {
      const parts = command.name.split('/')

      for (const [i, part] of parts.entries()) {
        const name = snake(part)

        if (reservedMembers.has(name)) {
          const what = i === parts.length - 1 ? 'Command' : 'Namespace'
          const full = parts.slice(0, i + 1).join('/')

          throw SchemaError.RESERVED_NAME(
            `${what} '${full}' is named '${name}' in Python, which is reserved`
          )
        }
      }
    }
  }

  typeName(ref) {
    return escape(pascal(ref.name))
  }

  roleName(role) {
    return escape(pascal(role))
  }

  // The name of the class of a role, or of a namespace of it.
  levelName(role, path) {
    return escape(pascal(role) + path.map(pascal).join(''))
  }

  namespaceOf(namespace) {
    return escape(snake(namespace))
  }

  caseOf(type, value) {
    return this.cases.get(type.name).get(value)
  }

  fieldOf(field) {
    return escape(field.name)
  }

  memberOf(command) {
    return escape(snake(command.name.slice(command.name.lastIndexOf('/') + 1)))
  }

  // Composite codecs are built once, at the end of the module, as each costs an object to build.
  composite(codec) {
    if (!this.composites.has(codec)) this.composites.set(codec, `_codec${this.composites.size}`)

    return this.composites.get(codec)
  }

  // How a union tells the values of its types apart.
  testOf(ref) {
    switch (ref.kind) {
      case 'primitive':
        return primitiveTests[ref.name] ?? primitiveTests.number
      case 'array':
        return 'isinstance(value, list)'
      case 'record':
        return 'isinstance(value, dict)'
      default: {
        const type = this.types.get(ref.name)

        if (type.kind === 'variant') {
          const branches = type.branches.map((branch) => this.caseOf(type, branch.value))

          return `isinstance(value, (${branches.join(', ')},))`
        }

        return `isinstance(value, ${this.typeName(ref)})`
      }
    }
  }

  // The type of `ref` in an annotation.
  typeOf(ref, { quoted = false } = {}) {
    switch (ref.kind) {
      case 'primitive':
        return primitives[ref.name][0]
      case 'array':
        return `list[${this.typeOf(ref.type, { quoted })}]`
      case 'record':
        return `dict[str, ${this.typeOf(ref.type, { quoted })}]`
      case 'optional':
        return quoted
          ? `_typing.Optional[${this.typeOf(ref.type, { quoted })}]`
          : `${this.typeOf(ref.type)} | None`
      default: {
        const name = this.typeName(ref)

        return quoted ? literal(name) : name
      }
    }
  }
}

function checkFields(type, fields) {
  const seen = new Map()

  for (const field of fields) {
    // Names with two leading underscores are mangled in the body of a class.
    if (field.name.startsWith('__')) {
      throw SchemaError.RESERVED_NAME(
        `Type '${type.name}' has a field named '${field.name}', which Python mangles`
      )
    }

    const name = escape(field.name)
    const existing = seen.get(name)

    if (existing !== undefined) {
      throw SchemaError.DUPLICATE_NAME(
        `Fields '${existing}' and '${field.name}' of type '${type.name}' are both named '${name}' in Python`
      )
    }

    seen.set(name, field.name)
  }
}

// The names of the members of an enum or the classes of the branches of a variant, by the value or
// branch that each stands for.
function casesOf(type, typeName) {
  const entries =
    type.kind === 'enum'
      ? type.values.map((value) => [value, constantName(value)])
      : type.branches.map((branch) => [branch.value, typeName + className(branch.value)])

  const cases = new Map()
  const owners = new Map()

  for (const [value, name] of entries) {
    if (name === '' || name === typeName) {
      throw SchemaError.INVALID_NAME(
        `Value '${value}' of ${type.kind} '${type.name}' has no letters or digits to name it by in Python`
      )
    }

    const existing = owners.get(name)

    if (existing !== undefined) {
      throw SchemaError.DUPLICATE_NAME(
        `Values '${existing}' and '${value}' of ${type.kind} '${type.name}' are both named '${name}' in Python`
      )
    }

    owners.set(name, value)
    cases.set(value, name)
  }

  return cases
}

// Values may be any string, so their names are made of their letters and digits only, split into
// words where the case changes.
function words(value) {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter((word) => word !== '')
}

function constantName(value) {
  const name = words(value)
    .map((word) => word.toUpperCase())
    .join('_')

  return /^[0-9]/.test(name) ? '_' + name : name
}

function className(value) {
  return words(value)
    .map((word) => word[0].toUpperCase() + word.slice(1).toLowerCase())
    .join('')
}

function escape(name) {
  return keywords.has(name) ? name + '_' : name
}

function snake(name) {
  return name.replace(/-/g, '_')
}

// Namespaces are words of the name too, so that a type such as `blobs/blob` is `BlobsBlob`.
function pascal(name) {
  return name
    .split(/[-/]/)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join('')
}

function literal(string) {
  const escapes = { '\\': '\\\\', '"': '\\"', '\n': '\\n', '\r': '\\r', '\t': '\\t' }

  let result = ''

  for (const char of string) {
    const code = char.codePointAt(0)

    if (char in escapes) result += escapes[char]
    else if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || (code >= 0xd800 && code <= 0xdfff)) {
      result += '\\u' + code.toString(16).padStart(4, '0')
    } else result += char
  }

  return '"' + result + '"'
}

function indent(code, n) {
  const padding = ' '.repeat(n)

  return code
    .split('\n')
    .map((line) => (line === '' ? line : padding + line))
    .join('\n')
}
