import asyncio
import sys

from bare_rpc import StreamTransport
from schema import (
    Everything,
    Guest,
    GuestHandlers,
    Left,
    Mode,
    Node,
    Point,
    Right,
    ShapeCircle,
    ShapeGroup,
    ShapeNone,
    ShapeRect,
)

sample = Everything(
    bool=True,
    uint=300,
    uint8=255,
    uint16=65535,
    uint32=4294967295,
    uint64=2**53 - 1,
    int=-300,
    int8=-128,
    int16=-32768,
    int32=-2147483648,
    int64=-(2**52),
    float32=1.5,
    float64=-0.25,
    string="hello",
    buffer=bytes([0, 1, 255]),
    json={"a": [1, 2]},
    mode=Mode.TEXT_PLAIN,
    points=[Point(x=1, y=-1)],
    labels={"a": "b"},
    shapes=[
        ShapeCircle(radius=2.0),
        ShapeRect(width=3, height=4),
        ShapeGroup(object=ShapeNone()),
        ShapeNone(),
    ],
    values=["s", 1, False, Point(x=0, y=0), [b"\x01"]],
    tree=Node(value=1, next=Node(value=2, children=[]), children=[Node(value=3, children=[])]),
    left=Left(right=Right(left=Left())),
    self=True,
)


class Failure(Exception):
    pass


def expect(condition, what):
    if not condition:
        raise Failure(f"Unexpected result of {what}")


async def collect(values):
    return [value async for value in values]


async def check(guest):
    expect(await guest.host_echo(sample) == sample, "host_echo")
    expect(await collect(guest.host_count(3)) == [0, 1, 2], "host_count")
    expect(await guest.host_sum([1, -2, 3]) == 2, "host_sum")
    expect(await collect(guest.host_shout(["a", "b"])) == ["A", "B"], "host_shout")
    expect(
        [mode.value for mode in Mode] == ["auto", "GET", "text/plain", "1080p", "self"],
        "Mode",
    )

    await guest.host_note(7)


class Handlers(GuestHandlers):
    def __init__(self):
        self.guest = None
        self.notes = []

    async def count(self, data, request):
        for i in range(data):
            yield i

    async def default(self, request):
        return sorted(self.notes)

    async def echo(self, data, request):
        return data

    async def fail(self, request):
        raise Failure("Nope")

    async def mode(self, data, request):
        return data

    async def note(self, data, event):
        self.notes.append(data)

    async def ping(self, event):
        self.notes.append("ping")

    async def run(self, request):
        await check(self.guest)

    async def shout(self, values, request):
        async for value in values:
            yield value.upper()

    async def sum(self, values, request):
        return sum([value async for value in values])


async def main():
    loop = asyncio.get_running_loop()

    reader = asyncio.StreamReader()
    await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin)

    transport, protocol = await loop.connect_write_pipe(
        asyncio.streams.FlowControlMixin, sys.stdout
    )
    writer = asyncio.StreamWriter(transport, protocol, None, loop)

    handlers = Handlers()
    guest = Guest(StreamTransport(reader, writer), handlers)
    handlers.guest = guest

    await guest.rpc.wait()


asyncio.run(main())
