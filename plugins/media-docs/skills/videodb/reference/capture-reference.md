# Capture Reference

Code-level details for VideoDB capture sessions. For workflow guide, see [capture.md](capture.md).

---

## WebSocket Events

Real-time events from capture sessions and AI pipelines. No webhooks or polling required.

Use [scripts/ws_listener.py](../scripts/ws_listener.py) to connect and dump events to `${VIDEODB_EVENTS_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/videodb}/videodb_events.jsonl`.

### Event Channels

| Channel | Source | Content |
|---------|--------|---------|
| `capture_session` | Session lifecycle | Status changes |
| `transcript` | `start_transcript()` | Speech-to-text |
| `visual_index` / `scene_index` | `index_visuals()` | Visual analysis |
| `audio_index` | `index_audio()` | Audio analysis |
| `alert` | `create_alert()` | Alert notifications |

### Session Lifecycle Events

| Event | Status | Key Data |
|-------|--------|----------|
| `capture_session.created` | `created` | — |
| `capture_session.starting` | `starting` | — |
| `capture_session.active` | `active` | `rtstreams[]` |
| `capture_session.stopping` | `stopping` | — |
| `capture_session.stopped` | `stopped` | — |
| `capture_session.exported` | `exported` | `exported_video_id`, `stream_url`, `player_url` |
| `capture_session.failed` | `failed` | `error` |

### Event Structures

**Transcript event:**
```json
{
  "channel": "transcript",
  "rtstream_id": "rts-xxx",
  "rtstream_name": "mic:default",
  "data": {
    "text": "Let's schedule the meeting for Thursday",
    "is_final": true,
    "start": 1710000001234,
    "end": 1710000002345
  }
}
```

**Visual index event:**
```json
{
  "channel": "visual_index",
  "rtstream_id": "rts-xxx",
  "rtstream_name": "display:1",
  "data": {
    "text": "User is viewing a Slack conversation with 3 unread messages",
    "start": 1710000012340,
    "end": 1710000018900
  }
}
```

**Audio index event:**
```json
{
  "channel": "audio_index",
  "rtstream_id": "rts-xxx",
  "rtstream_name": "mic:default",
  "data": {
    "text": "Discussion about scheduling a team meeting",
    "start": 1710000021500,
    "end": 1710000029200
  }
}
```

**Session active event:**
```json
{
  "event": "capture_session.active",
  "capture_session_id": "cap-xxx",
  "status": "active",
  "data": {
    "rtstreams": [
      { "rtstream_id": "rts-1", "name": "mic:default", "media_types": ["audio"] },
      { "rtstream_id": "rts-2", "name": "system_audio:default", "media_types": ["audio"] },
      { "rtstream_id": "rts-3", "name": "display:1", "media_types": ["video"] }
    ]
  }
}
```

**Session exported event:**
```json
{
  "event": "capture_session.exported",
  "capture_session_id": "cap-xxx",
  "status": "exported",
  "data": {
    "exported_video_id": "v_xyz789",
    "stream_url": "https://stream.videodb.io/...",
    "player_url": "https://console.videodb.io/player?url=..."
  }
}
```

> For latest details, see [VideoDB Realtime Context docs](https://docs.videodb.io/pages/ingest/capture-sdks/realtime-context.md).

---

## Event Persistence

Use `ws_listener.py` to dump all WebSocket events to a JSONL file for later analysis.

### Start Listener and Get WebSocket ID

```bash
STATE_DIR="${VIDEODB_EVENTS_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/videodb}"
# Remove a dead ID first, or the wait loop below can read the previous run's ID before the
# listener deletes it (a hard kill, the usual way a listener ends on Windows, leaves it behind)
rm -f "$STATE_DIR/videodb_ws_id"

# Start with --clear to clear old events (recommended for new sessions)
python scripts/ws_listener.py --clear "$STATE_DIR" &

# Append to existing events (for reconnects)
python scripts/ws_listener.py "$STATE_DIR" &
```

Or specify a custom output directory:

```bash
python scripts/ws_listener.py --clear /path/to/output &
# Or via environment variable:
VIDEODB_EVENTS_DIR=/path/to/output python scripts/ws_listener.py --clear &
```

The script prints `WS_ID=<connection_id>` on stdout once the first connection succeeds (its first
stdout line, even if earlier attempts failed), then listens indefinitely. It prints a new `WS_ID=` line
after each reconnect.

**Get the ws_id** (the file appears once the connection is up; wait up to 30 s for it to be non-empty):
```bash
for i in $(seq 60); do [ -s "$STATE_DIR/videodb_ws_id" ] && break; sleep 0.5; done; cat "$STATE_DIR/videodb_ws_id"
```

**Stop the listener** (any OS, including Windows):
```bash
python scripts/ws_listener.py --stop "$STATE_DIR"
```
On macOS and Linux, `kill "$(cat "$STATE_DIR/videodb_ws_pid")"` also stops it cleanly.

**Functions that accept `ws_connection_id`:**

| Function | Purpose |
|----------|---------|
| `conn.create_capture_session()` | Session lifecycle events |
| RTStream methods | See [rtstream-reference.md](rtstream-reference.md) |

**Output files** (in the output directory: the positional argument, else `$VIDEODB_EVENTS_DIR`, else
`${XDG_STATE_HOME:-$HOME/.local/state}/videodb`; both variables come from the shell environment only, a `.env` value is ignored):
- `videodb_ws_id` - WebSocket connection ID
- `videodb_events.jsonl` - All events
- `videodb_ws_pid` - Process ID for easy termination
- `videodb_ws.lock` - Held while a listener runs (one listener per directory)

**Features:**
- `--clear` flag to clear events file on start (use for new sessions)
- Auto-reconnect with exponential backoff after clean closes, abnormal disconnects and network errors
  (gives up after 10 consecutive failed attempts). Each reconnect gets a new connection ID, which is
  logged and rewritten to `videodb_ws_id`; sessions and pipelines created earlier keep the old ID.
- Graceful shutdown on SIGINT/SIGTERM (Ctrl+C or Ctrl+Break on Windows); a hard kill (SIGKILL, or
  `taskkill /F` on a native Windows process) skips cleanup and leaves the ID and PID files behind.
  `--stop` works on every OS and removes those files once the listener is gone. On Windows, Git Bash's
  `kill` cannot reach the native PID in `videodb_ws_pid` ("No such process"), so use `--stop` there.
- One listener per output directory: a second one exits with status 1 instead of overwriting the first
  one's PID and ID files. The listener also exits with status 1 when it gives up reconnecting; a
  connection that stayed up for a minute or more does not count toward the 10 attempts.
- Connection status logging

### JSONL Format

Each line is a JSON object with added timestamps (`ts` is `datetime.isoformat()` in UTC, so it ends in
`+00:00`, not `Z`; `unix_ts` is the same instant in epoch seconds):

```jsonl
{"ts": "2026-03-02T10:15:30.123000+00:00", "unix_ts": 1772446530.123, "channel": "visual_index", "data": {"text": "..."}}
{"ts": "2026-03-02T10:15:31.456000+00:00", "unix_ts": 1772446531.456, "event": "capture_session.active", "capture_session_id": "cap-xxx"}
```

### Reading Events

```python
import json
import os
import time
from pathlib import Path

state_dir = Path(
    os.environ.get("VIDEODB_EVENTS_DIR")
    or Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local" / "state") / "videodb"
)  # same rule as ws_listener.py, which reads both names from the shell only, never from .env:
# compute this before load_dotenv() (or keep them out of .env), or the two may point at different folders
events_path = state_dir / "videodb_events.jsonl"
transcripts = []
recent = []
visual = []

cutoff = time.time() - 600
with events_path.open(encoding="utf-8") as handle:
    for line in handle:
        event = json.loads(line)
        if event.get("channel") == "transcript":
            transcripts.append(event)
        if event.get("unix_ts", 0) > cutoff:
            recent.append(event)
        if (
            event.get("channel") in ("scene_index", "visual_index")
            and "code" in event.get("data", {}).get("text", "").lower()
        ):
            visual.append(event)
```

---

## WebSocket Connection

Connect to receive real-time AI results from transcription and indexing pipelines.

```python
ws_wrapper = conn.connect_websocket()
ws = await ws_wrapper.connect()
ws_id = ws.connection_id
```

| Property / Method | Type | Description |
|-------------------|------|-------------|
| `ws.connection_id` | `str` | Unique connection ID (pass to AI pipeline methods) |
| `ws.receive()` | `AsyncIterator[dict]` | Async iterator yielding real-time messages |

---

## CaptureSession

### Connection Methods

| Method | Returns | Description |
|--------|---------|-------------|
| `conn.create_capture_session(end_user_id, collection_id, ws_connection_id, metadata)` | `CaptureSession` | Create a new capture session |
| `conn.get_capture_session(capture_session_id)` | `CaptureSession` | Retrieve an existing capture session |
| `conn.generate_client_token()` | `str` | Generate a client-side authentication token |

### Create a Capture Session

```python
import os
import time
from pathlib import Path

state_dir = Path(
    os.environ.get("VIDEODB_EVENTS_DIR")
    or Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local" / "state") / "videodb"
)  # same rule as ws_listener.py, which reads both names from the shell only, never from .env:
# compute this before load_dotenv() (or keep them out of .env), or the two may point at different folders
ws_id_file = state_dir / "videodb_ws_id"
ws_id = ""
for _ in range(60):  # the listener writes the file only once it is connected
    try:
        ws_id = ws_id_file.read_text().strip()
    except OSError:  # not written yet, or removed/replaced by a reconnect while we read
        ws_id = ""
    if ws_id:
        break
    time.sleep(0.5)
if not ws_id:
    raise SystemExit("videodb_ws_id is missing or empty; wait for the listener to connect")

session = conn.create_capture_session(
    end_user_id="user-123",  # required
    collection_id="default",
    ws_connection_id=ws_id,
    metadata={"app": "my-app"},
)
print(f"Session ID: {session.id}")
```

> **Note:** `end_user_id` is required and identifies the user initiating the capture. For testing or demo purposes, any unique string identifier works (e.g., `"demo-user"`, `"test-123"`).

### CaptureSession Properties

| Property | Type | Description |
|----------|------|-------------|
| `session.id` | `str` | Unique capture session ID |

### CaptureSession Methods

| Method | Returns | Description |
|--------|---------|-------------|
| `session.get_rtstream(type)` | `list[RTStream]` | Get RTStreams by type: `"mic"`, `"screen"`, or `"system_audio"` |

### Generate a Client Token

```python
token = conn.generate_client_token()
```

---

## CaptureClient

The client runs on the user's machine and handles permissions, channel discovery, and streaming.

```python
from videodb.capture import CaptureClient

client = CaptureClient(client_token=token)
```

### CaptureClient Methods

| Method | Returns | Description |
|--------|---------|-------------|
| `await client.request_permission(kind)` | `bool` | Request device permission (`"microphone"`, `"screen_capture"`); `True` if granted or requested |
| `await client.list_channels()` | `Channels` | Discover available audio/video channels |
| `await client.start_session(capture_session_id, channels)` | `None` | Start streaming selected channels (mark the primary video channel with `channel.is_primary = True`) |
| `await client.stop_session()` | `None` | Gracefully stop the capture session |
| `await client.shutdown()` | `None` | Clean up client resources |

### Request Permissions

```python
await client.request_permission("microphone")
await client.request_permission("screen_capture")
```

### Start a Session

```python
selected_channels = [c for c in [mic, display, system_audio] if c]
if display:
    display.is_primary = True  # replaces the deprecated primary_video_channel_id argument
await client.start_session(
    capture_session_id=session.id,
    channels=selected_channels,
)
```

### Stop a Session

```python
await client.stop_session()
await client.shutdown()
```

---

## Channels

Returned by `client.list_channels()`. Groups available devices by type.

```python
channels = await client.list_channels()
for ch in channels.all():
    print(f"  {ch.id} ({ch.type}): {ch.name}")

mic = channels.mics.default
display = channels.displays.default
system_audio = channels.system_audio.default
```

### Channel Groups

| Property | Type | Description |
|----------|------|-------------|
| `channels.mics` | `ChannelList` | Available microphones |
| `channels.displays` | `ChannelList` | Available screen displays |
| `channels.system_audio` | `ChannelList` | Available system audio sources |
| `channels.cameras` | `ChannelList` | Available cameras (not included in `channels.all()`) |

### ChannelList Properties

`ChannelList` is a `list` subclass: iterate or index it directly to get every channel in the group.

| Member | Type | Description |
|--------|------|-------------|
| `group.default` | `Channel` | First channel in the group (or `None` if empty) |

### Channel Properties

| Property | Type | Description |
|----------|------|-------------|
| `ch.id` | `str` | Unique channel ID |
| `ch.type` | `str` | Channel media type (`"audio"` or `"video"`); the source kind is the `ch.id` prefix (`mic:`, `display:`, `system_audio:`) |
| `ch.name` | `str` | Human-readable channel name |
| `ch.store` | `bool` | Whether to persist the recording (set to `True` to save) |

Without `store = True`, streams are processed in real-time but not saved.

---

## RTStreams and AI Pipelines

After session is active, retrieve RTStream objects with `session.get_rtstream()`.

For RTStream methods (indexing, transcription, alerts, batch config), see [rtstream-reference.md](rtstream-reference.md).

---

## Session Lifecycle

```
  create_capture_session()
          │
          v
  ┌───────────────┐
  │    created     │
  └───────┬───────┘
          │  client.start_session()
          v
  ┌───────────────┐     WebSocket: capture_session.starting
  │   starting     │ ──> Capture channels connect
  └───────┬───────┘
          │
          v
  ┌───────────────┐     WebSocket: capture_session.active
  │    active      │ ──> Start AI pipelines
  └───────┬──────────────┐
          │              │
          │              v
          │      ┌───────────────┐     WebSocket: capture_session.failed
          │      │    failed      │ ──> Inspect error payload and retry setup
          │      └───────────────┘
          │      unrecoverable capture error
          │
          │  client.stop_session()
          v
  ┌───────────────┐     WebSocket: capture_session.stopping
  │   stopping     │ ──> Finalize streams
  └───────┬───────┘
          │
          v
  ┌───────────────┐     WebSocket: capture_session.stopped
  │   stopped      │ ──> All streams finalized
  └───────┬───────┘
          │  (if store=True)
          v
  ┌───────────────┐     WebSocket: capture_session.exported
  │   exported     │ ──> Access video_id, stream_url, player_url
  └───────────────┘
```
