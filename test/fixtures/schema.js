const Schema = require('bare-rpc-schema')

const schema = new Schema({ roles: ['host', 'guest'] })

schema.enum('mode', ['auto', 'GET', 'text/plain', '1080p', 'self'])

schema.struct('point', [
  { name: 'x', type: 'int' },
  { name: 'y', type: 'int' }
])

schema.variant('shape', {
  tag: 'type',
  branches: [
    { value: 'circle', fields: [{ name: 'radius', type: 'float64' }] },
    {
      value: 'rect',
      fields: [
        { name: 'width', type: 'uint' },
        { name: 'height', type: 'uint' }
      ]
    },
    { value: 'group', fields: [{ name: 'object', type: 'shape' }] },
    { value: 'none' }
  ]
})

schema.union('value', ['string', 'uint', 'bool', 'point', { array: 'value' }, 'buffer'])

schema.struct('node', [
  { name: 'value', type: 'uint' },
  { name: 'next', type: { optional: 'node' } },
  { name: 'children', type: { array: 'node' } }
])

schema.struct('left', [{ name: 'right', type: { optional: 'right' } }])
schema.struct('right', [{ name: 'left', type: 'left' }])

schema.struct('everything', [
  { name: 'bool', type: 'bool' },
  { name: 'uint', type: 'uint' },
  { name: 'uint8', type: 'uint8' },
  { name: 'uint16', type: 'uint16' },
  { name: 'uint32', type: 'uint32' },
  { name: 'uint64', type: 'uint64' },
  { name: 'int', type: 'int' },
  { name: 'int8', type: 'int8' },
  { name: 'int16', type: 'int16' },
  { name: 'int32', type: 'int32' },
  { name: 'int64', type: 'int64' },
  { name: 'float32', type: 'float32' },
  { name: 'float64', type: 'float64' },
  { name: 'string', type: 'string' },
  { name: 'buffer', type: 'buffer' },
  { name: 'json', type: 'json' },
  { name: 'mode', type: 'mode' },
  { name: 'points', type: { array: 'point' } },
  { name: 'labels', type: { record: 'string' } },
  { name: 'note', type: { optional: 'string' } },
  { name: 'shapes', type: { array: 'shape' } },
  { name: 'values', type: { array: 'value' } },
  { name: 'tree', type: 'node' },
  { name: 'left', type: 'left' },
  { name: 'self', type: 'bool' }
])

schema.request('echo', { server: 'guest', request: 'everything', response: 'everything' })
schema.request('count', { server: 'guest', request: 'uint', response: { stream: 'uint' } })
schema.request('sum', { server: 'guest', request: { stream: 'int' }, response: 'int' })
schema.request('shout', {
  server: 'guest',
  request: { stream: 'string' },
  response: { stream: 'string' }
})
schema.request('fail', { server: 'guest' })
schema.request('mode', { server: 'guest', request: 'mode', response: 'mode' })
schema.request('default', { server: 'guest', response: { array: 'string' } })
schema.request('run', { server: 'guest' })
schema.event('note', { server: 'guest', data: 'string' })
schema.event('ping', { server: 'guest' })
schema.event('in', { server: 'guest' })

schema.request('host-echo', { server: 'host', request: 'everything', response: 'everything' })
schema.request('host-count', { server: 'host', request: 'uint', response: { stream: 'uint' } })
schema.request('host-sum', { server: 'host', request: { stream: 'int' }, response: 'int' })
schema.request('host-shout', {
  server: 'host',
  request: { stream: 'string' },
  response: { stream: 'string' }
})
schema.event('host-note', { server: 'host', data: 'uint' })
schema.request('swap', { server: 'guest' })

schema.use('blobs', (schema) => {
  const [host, guest] = schema.roles

  schema.struct('blob', [{ name: 'data', type: 'buffer' }])
  schema.request('put', { server: host, request: 'blob', response: 'string' })
  schema.request('name', { server: guest, response: 'string' })
  schema.event('changed', { server: guest, data: 'string' })

  schema.use('index', (schema) => {
    schema.request('get', { server: host, request: 'string', response: 'uint' })
    schema.request('name', { server: guest, response: 'string' })
  })
})

module.exports = schema
