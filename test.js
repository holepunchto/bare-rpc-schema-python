const test = require('brittle')
const fs = require('fs')
const path = require('path')
const { spawn, spawnSync } = require('child_process')
const { Duplex } = require('bare-stream')
const Schema = require('bare-rpc-schema')
const javascript = require('bare-rpc-schema/javascript')
const generate = require('.')
const schema = require('./test/fixtures/schema')

const sample = {
  bool: true,
  uint: 300,
  uint8: 255,
  uint16: 65535,
  uint32: 4294967295,
  uint64: 2 ** 53 - 1,
  int: -300,
  int8: -128,
  int16: -32768,
  int32: -2147483648,
  int64: -(2 ** 52),
  float32: 1.5,
  float64: -0.25,
  string: 'hello',
  buffer: Buffer.from([0, 1, 255]),
  json: { a: [1, 2] },
  mode: 'text/plain',
  points: [{ x: 1, y: -1 }],
  labels: Object.assign(Object.create(null), { a: 'b' }),
  note: null,
  shapes: [
    { type: 'circle', radius: 2 },
    { type: 'rect', width: 3, height: 4 },
    { type: 'group', object: { type: 'none' } },
    { type: 'none' }
  ],
  values: ['s', 1, false, { x: 0, y: 0 }, [Buffer.from([1])]],
  tree: {
    value: 1,
    next: { value: 2, next: null, children: [] },
    children: [{ value: 3, next: null, children: [] }]
  },
  left: { right: { left: { right: null } } },
  self: true
}

test('values round-trip through Python', { timeout: 600000 }, async (t) => {
  const { host } = start(t)

  t.alike(await host.echo(sample), sample)
})

test('streams in both directions', { timeout: 600000 }, async (t) => {
  const { host } = start(t)

  const counted = []
  for await (const n of host.count(3)) counted.push(n)
  t.alike(counted, [0, 1, 2])

  t.is(await host.sum([1, -2, 3]), 2)

  const shouted = []
  for await (const value of host.shout(['a', 'b'])) shouted.push(value)
  t.alike(shouted, ['A', 'B'])
})

test('errors of handlers reach the caller', { timeout: 600000 }, async (t) => {
  const { host } = start(t)

  await t.exception(host.fail(), /Nope/)
})

test('values that cannot be decoded reject the request', { timeout: 600000 }, async (t) => {
  const { host } = start(t)

  t.is(await host.mode('1080p'), '1080p')

  const { id } = schema.toJSON().commands.find((command) => command.name === 'mode')
  const request = host.rpc.request(id)

  request.send(Buffer.from([5]))

  await t.exception(request.reply(), /Invalid value 5 of enum 'mode'/)
})

test('events reach their handlers', { timeout: 600000 }, async (t) => {
  const { host } = start(t)

  host.note('hello')
  host.in()
  host.ping()

  let notes = []
  while (notes.length < 2) notes = await host.default()

  t.alike(notes, ['hello', 'ping'])
})

test('Python calls JavaScript', { timeout: 600000 }, async (t) => {
  const notes = []

  const { host } = start(t, {
    hostEcho: (value) => value,
    async *hostCount(n) {
      for (let i = 0; i < n; i++) yield i
    },
    async hostSum(values) {
      let sum = 0
      for await (const value of values) sum += value
      return sum
    },
    async *hostShout(values) {
      for await (const value of values) yield value.toUpperCase()
    },
    hostNote: (n) => notes.push(n),
    blobs: {
      put: (blob) => Buffer.from(blob.data).toString('hex'),
      index: {
        get: (key) => key.length
      }
    }
  })

  await host.run()

  t.alike(notes, [7])
})

test('namespaces route to their own handlers', { timeout: 600000 }, async (t) => {
  const { host } = start(t)

  host.blobs.changed('a')

  let notes = []
  while (notes.length < 1) notes = await host.default()

  t.alike(notes, ['a'])

  await host.swap()

  t.is(await host.blobs.name(), 'swapped')
  t.is(await host.blobs.index.name(), 'index')
  t.alike(await host.default(), ['a'])
})

test('names that clash in Python', (t) => {
  t.exception(() => generate(build((s) => s.struct('bundle-handlers', fields))), /DUPLICATE_NAME/)
  t.exception(() => generate(build((s) => s.enum('mode', ['a-b', 'a_b']))), /DUPLICATE_NAME/)
  t.exception(() => generate(build((s) => s.enum('mode', ['+']))), /INVALID_NAME/)
  t.exception(
    () =>
      generate(
        build((s) => {
          s.struct('shape-circle', fields)
          s.variant('shape', { tag: 'type', branches: [{ value: 'circle' }] })
        })
      ),
    /DUPLICATE_NAME/
  )
  t.exception(
    () =>
      generate(
        build((s) =>
          s.struct('point', [
            { name: 'from', type: 'uint' },
            { name: 'from_', type: 'uint' }
          ])
        )
      ),
    /DUPLICATE_NAME/
  )
  t.exception(
    () => generate(build((s) => s.struct('point', [{ name: '__x', type: 'uint' }]))),
    /RESERVED_NAME/
  )
  t.exception(() => generate(build((s) => s.request('rpc', { server: 'bundle' }))), /RESERVED_NAME/)
  t.exception(
    () =>
      generate(
        build((s) => {
          s.struct('blobs-blob', fields)
          s.use('blobs', (s) => s.struct('blob', fields))
        })
      ),
    /DUPLICATE_NAME/
  )
  t.exception(
    () => generate(build((s) => s.use('handle', (s) => s.request('put', { server: 'bundle' })))),
    /RESERVED_NAME/
  )
})

test('only the roles given are declared', (t) => {
  const { source } = generate(
    build((s) => s.struct('bundle-handlers', fields)),
    { roles: ['host'] }
  )

  t.ok(source.includes('\nclass Host:\n'))
  t.absent(source.includes('\nclass Bundle:\n'))
  t.exception.all(() => generate(build(), { roles: ['guest'] }), /Unknown role 'guest'/)
})

const fields = [{ name: 'x', type: 'uint' }]

function build(define = () => {}) {
  const schema = new Schema({ roles: ['host', 'bundle'] })
  define(schema)
  return schema
}

const fixture = path.join(__dirname, 'test', 'fixtures', 'interop')

const python = process.platform === 'win32' ? 'python' : 'python3'

let built = false

function buildFixture() {
  if (built) return

  const { source } = generate(schema)

  fs.writeFileSync(path.join(fixture, 'schema.py'), source)

  const result = spawnSync(python, ['-m', 'py_compile', path.join(fixture, 'schema.py')], {
    encoding: 'utf8'
  })

  if (result.status !== 0) throw new Error('Compiling the fixture failed\n' + result.stderr)

  built = true
}

function start(t, handlers = null) {
  buildFixture()

  const child = spawn(python, [path.join(fixture, 'main.py')], {
    stdio: ['pipe', 'pipe', 'inherit']
  })

  const stream = new Duplex({
    write(data, encoding, cb) {
      child.stdin.write(data, cb)
    },
    final(cb) {
      child.stdin.end(cb)
    }
  })

  child.stdout.on('data', (data) => stream.push(data))
  child.stdout.on('end', () => stream.push(null))

  t.teardown(() => {
    child.kill()
    stream.destroy()
  })

  const { Host } = load(schema)

  return { host: new Host(stream, handlers) }
}

function load(schema) {
  const { source } = javascript(schema)
  const module = { exports: {} }

  new Function('require', 'module', 'exports', source)(require, module, module.exports)

  return module.exports
}
