# bare-rpc-schema-python

Python code generation for <https://github.com/holepunchto/bare-rpc-schema>. It turns a schema into a Python module with a type for each type of the schema and a class for each role, built on <https://github.com/holepunchto/bare-rpc-python> and <https://github.com/holepunchto/compact-encoding-python>.

```
npm i bare-rpc-schema-python
```

## Usage

```js
const fs = require('fs')
const Schema = require('bare-rpc-schema')
const generate = require('bare-rpc-schema-python')

const schema = new Schema({ roles: ['host', 'bundle'] })

schema.struct('point', [
  { name: 'x', type: 'int' },
  { name: 'y', type: 'int' }
])

schema.request('move', { server: 'bundle', request: 'point', response: 'point' })
schema.request('watch', { server: 'bundle', request: 'point', response: { stream: 'point' } })
schema.event('log', { server: 'host', data: 'string' })

const { source, dependencies } = generate(schema)

fs.writeFileSync('app/schema.py', source)
```

`generate(schema[, opts])` returns the Python `source`, and the distributions it imports as `dependencies`. These map the name of each distribution to the version specifier that the module works with, such as `~=0.3.0`.

`opts.roles` lists the roles to declare a class for, and defaults to both roles of the schema. Leave out a role that the Python side never plays.

The module needs Python 3.10 or later.

`generate.className(role)` returns the name of the class that the module declares for `role`. Its handlers are of the class named `<className>Handlers`. It also gives the name of a type, such as `BlobsBlob` for `blobs/blob`.

## Roles

Each role becomes a class that runs one side of a session over a `bare_rpc.Transport`. It has a method for each command that the role sends, and takes handlers for each command that the role serves:

```python
host = Host(transport)

moved = await host.move(Point(x=1, y=2))

async for point in host.watch(Point(x=0, y=0)):
    print(point)
```

```python
class Handlers(BundleHandlers):
    async def move(self, data, request):
        return Point(x=data.x + 1, y=data.y)

    async def watch(self, data, request):
        yield data


bundle = Bundle(transport, Handlers())
```

`Host(transport, handlers=None, **options)` starts the session. The `options` are passed on to `bare_rpc.RPC`, such as `max_frame_size` and `on_error`. The `rpc` attribute is that `bare_rpc.RPC`, to close the session or wait for it to end. The session must be created while an event loop is running.

`handle(handlers)` replaces the handlers. Those of a namespace are kept unless `handlers` has them, as described in [Namespaces](#namespaces).

The handlers are a class with a method for each command that the role serves. Override the methods of the commands to handle. A request whose method is not overridden is rejected with the code `UNKNOWN_COMMAND`, and an event whose method is not overridden is dropped.

A handler gets the data of the command, if any, and then the `IncomingRequest` or `IncomingEvent`. A handler of a request returns the data of the reply. An exception raised by a handler of a request rejects the request with its message, and with its `code` and `errno` attributes if it has them. An exception raised by a handler of an event fails the session.

## Namespaces

A namespace of the schema, such as `blobs` of `schema.use('blobs', ...)`, becomes an attribute of the role class, named in snake case. It is an object of its own class, with a method for each command that the role sends in it, its own `rpc` and `handle(handlers)`, and an attribute for each namespace within it:

```python
await host.blobs.put(BlobsBlob(data=b"hello"))

count = await host.blobs.index.count()
```

Its class is named after the role and the namespace in Pascal case, such as `HostBlobs` for `blobs` and `HostBlobsIndex` for `blobs/index`, and its handlers are of the class named `<class>Handlers`, such as `HostBlobsHandlers`. The handlers of a role or namespace have an attribute for each namespace within it, which holds the handlers of that namespace:

```python
class BlobsHandlers(HostBlobsHandlers):
    async def changed(self, data, event):
        print(data)


class Handlers(HostHandlers):
    blobs = BlobsHandlers()


host = Host(transport, Handlers())
```

`handle(handlers)` replaces the handlers of the commands in its own namespace, and of each namespace within it whose attribute in `handlers` is not `None`. It keeps the handlers of the other namespaces. A module can therefore be given `host.blobs` and call `host.blobs.handle(...)` without touching the rest.

The namespaces of a type are words of its name, such as `BlobsBlob` for the type `blobs/blob`.

## Commands

The method of a command and its handler take these forms, by what the command sends and gets back:

| Command          | Method takes      | Method returns     | Handler takes      | Handler returns    |
| ---------------- | ----------------- | ------------------ | ------------------ | ------------------ |
| Request          | `data`, `timeout` | `R`                | `T`                | `R`                |
| Streamed request | `values`          | `R`                | `AsyncIterator[T]` | `R`                |
| Streamed reply   | `data`            | `AsyncIterator[R]` | `T`                | `AsyncIterable[R]` |
| Both streamed    | `values`          | `AsyncIterator[R]` | `AsyncIterator[T]` | `AsyncIterable[R]` |
| Event            | `data`            | `None`             | `T`                | `None`             |

`values` is any iterable or async iterable of `T`. Handlers also get the `IncomingRequest` or `IncomingEvent` last. A command without data leaves out its parameter, and a request without a reply returns `None`.

Methods and handlers are coroutine functions, except those that stream their reply. A method that streams its reply returns an async iterator, which sends the request once it is first iterated. A handler that streams its reply is an async generator function.

A stream is sent by iterating the values given, as the peer reads them. An exception raised by the values ends the stream with the error. Once the reply of a streamed request has come, the rest of its values are not sent. Closing the iterator of a stream from the peer before its end, as `contextlib.aclosing()` does when the iteration is left, stops the stream, and so does a value of it that cannot be decoded.

Only requests that send and get plain data take a `timeout`, in seconds, as `bare-rpc-python` has none for streams.

## Types

| Schema               | Python                |
| -------------------- | --------------------- |
| `bool`               | `bool`                |
| `uint`, `int`        | `int`                 |
| `uint8` to `uint64`  | `int`                 |
| `int8` to `int64`    | `int`                 |
| `float32`, `float64` | `float`               |
| `string`             | `str`                 |
| `buffer`             | `bytes`               |
| `json`               | `Any`                 |
| `{ array: T }`       | `list[T]`             |
| `{ record: T }`      | `dict[str, T]`        |
| `{ optional: T }`    | `T \| None`           |
| Struct               | Data class            |
| Enum                 | `enum.Enum`           |
| Variant              | Union of data classes |
| Union                | Union of its types    |

`json` is a JSON value, as `json.loads()` returns it. Python holds every value of the 64-bit integers, but a JavaScript peer only holds its safe integers: up to 2^53 - 1 for unsigned integers, and from -2^52 to 2^52 - 1 for signed ones. Keep to those when the peer is JavaScript, as it is in `bare-stow`.

A struct is a data class with keyword-only fields, named as the fields of the struct. Optional fields default to `None`.

An enum has a member for each value, with the value as its `value`. Members are named after the value: its letters and digits, in upper snake case, such as `TEXT_PLAIN` for `text/plain` and `_1080P` for `1080p`.

A variant has a data class for each branch, with the fields of the branch, and drops its tag. The class is named after the variant and the value of its branch, in Pascal case, such as `ShapeCircle` for the branch `circle` of the variant `shape`. The variant is the union of these classes.

A union is the union of its types. Its values are told apart by their Python type, as its types hold different kinds of values.

Names that are Python keywords get a trailing underscore, such as `from_` for `from`.

## Errors

`generate()` throws a `TypeError` when a role of `opts.roles` is not a role of the schema.

It throws a `SchemaError` from `bare-rpc-schema` when the schema cannot be expressed in Python:

- `RESERVED_NAME`: A command or namespace is named `rpc` or `handle`, or a field starts with two underscores, which Python mangles.
- `DUPLICATE_NAME`: Two types, roles, namespaces or classes of variant branches have the same name in Python, such as a role `bundle` and a type `bundle-handlers`, a type `blobs-blob` and a type `blobs/blob`, or a struct `shape-circle` and the branch `circle` of a variant `shape`. Or two values of an enum or branches of a variant have the same name, such as `a-b` and `a_b`. Or two fields have the same name, such as `from` and `from_`.
- `INVALID_NAME`: A value of an enum or branch of a variant has no letters or digits.

## Tests

The tests run a Python program with the generated module against the JavaScript generator of `bare-rpc-schema`, so they need Python 3.10 or later with `bare-rpc` and `compact-encoding` installed.

## License

Apache-2.0
