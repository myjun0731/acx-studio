---
name: fal-ai-media
description: Unified media generation via fal.ai MCP — image, video, and audio. Covers text-to-image (Nano Banana), text/image-to-video (Seedance, Kling, Veo 3), text-to-speech (Chatterbox), and video-to-audio (MMAudio). Use when the user wants to generate images, videos, or audio with AI.
metadata:
  hosts: [claude]
  origin: ECC
---

# fal.ai Media Generation

> **Requires:** the fal.ai MCP server and a `FAL_KEY`. Generation calls are billed to that account.

> **Drift-prone skill.** fal.ai model IDs, pricing, inputs, and MCP tool names
> change quickly. Search or fetch the current model metadata before promising a
> specific model, parameter, output format, or cost.

Generate images, videos, and audio using fal.ai models via MCP.

## When to Activate

- User wants to generate images from text prompts
- Creating videos from text or images
- Generating speech, music, or sound effects
- Any media generation task
- User says "generate image", "create video", "text to speech", "make a thumbnail", or similar

## MCP Requirement

fal.ai MCP server must be configured. Add to `~/.claude.json`:

```json
"fal-ai": {
  "command": "npx",
  "args": ["-y", "fal-ai-mcp-server"],
  "env": { "FAL_KEY": "YOUR_FAL_KEY_HERE" }
}
```

Get an API key at [fal.ai](https://fal.ai).

## MCP Tools

`fal-ai-mcp-server` is a community package (github.com/derekalia/fal-mcp-ts), not published by fal.ai. It provides these tools:
- `search` — Find available models by keyword
- `find` — Get model details and parameters
- For a model's input/output schema, call `find` with `expand: ["openapi-3.0"]` (the README's `schema` tool is not registered in current releases)
- `generate` — Run a model with parameters
- `result` — Check async generation status
- `status` — Check job status
- `cancel` — Cancel a running job
- `estimate_cost` — Estimate generation cost
- `pricing` — Get unit pricing for endpoints
- `usage` / `analytics` — Billing usage and request statistics
- `models` — List popular models
- `upload` — Upload files for use as inputs

---

## Image Generation

### Nano Banana 2 (Fast)
Best for: quick iterations, drafts, text-to-image, image editing.

```
generate(
  app_id: "fal-ai/nano-banana-2",
  input_data: {
    "prompt": "a futuristic cityscape at sunset, cyberpunk style",
    "aspect_ratio": "16:9",
    "num_images": 1,
    "seed": 42
  }
)
```

### Nano Banana Pro (High Fidelity)
Best for: production images, realism, typography, detailed prompts.

```
generate(
  app_id: "fal-ai/nano-banana-pro",
  input_data: {
    "prompt": "professional product photo of wireless headphones on marble surface, studio lighting",
    "aspect_ratio": "1:1",
    "resolution": "2K",
    "num_images": 1
  }
)
```

### Common Image Parameters

| Param | Type | Options | Notes |
|-------|------|---------|-------|
| `prompt` | string | required | Describe what you want |
| `aspect_ratio` | string | `auto`, `1:1`, `16:9`, `9:16`, `4:3`, `3:4`, `21:9`, ... | Frame ratio (default `auto` on Nano Banana 2) |
| `resolution` | string | `1K`, `2K`, `4K` (Nano Banana 2 also `0.5K`) | Output size (default `1K`) |
| `num_images` | number | 1-4 | How many to generate |
| `seed` | number | any integer | Reproducibility |

### Image Editing
Use the Nano Banana 2 edit endpoint with input images for inpainting, outpainting, or style transfer:

```
# First upload the source image
upload(file_path: "/path/to/image.png")

# Then generate with image input
generate(
  app_id: "fal-ai/nano-banana-2/edit",
  input_data: {
    "prompt": "same scene but in watercolor style",
    "image_urls": ["<uploaded_url>"],
    "aspect_ratio": "16:9"
  }
)
```

---

## Video Generation

### Seedance 1.0 Pro (ByteDance)
Best for: text-to-video, image-to-video with high motion quality.

```
generate(
  app_id: "fal-ai/bytedance/seedance/v1/pro/text-to-video",
  input_data: {
    "prompt": "a drone flyover of a mountain lake at golden hour, cinematic",
    "duration": "5",
    "aspect_ratio": "16:9",
    "seed": 42
  }
)
```

### Kling Video v3 Pro
Best for: text/image-to-video with native audio generation.

```
generate(
  app_id: "fal-ai/kling-video/v3/pro/text-to-video",
  input_data: {
    "prompt": "ocean waves crashing on a rocky coast, dramatic clouds",
    "duration": "5",
    "aspect_ratio": "16:9"
  }
)
```

### Veo 3 (Google DeepMind)
Best for: video with generated sound, high visual quality.

```
generate(
  app_id: "fal-ai/veo3",
  input_data: {
    "prompt": "a bustling Tokyo street market at night, neon signs, crowd noise",
    "aspect_ratio": "16:9"
  }
)
```

### Image-to-Video
Start from an existing image:

```
generate(
  app_id: "fal-ai/bytedance/seedance/v1/pro/image-to-video",
  input_data: {
    "prompt": "camera slowly zooms out, gentle wind moves the trees",
    "image_url": "<uploaded_image_url>",
    "duration": "5"
  }
)
```

### Video Parameters

| Param | Type | Options | Notes |
|-------|------|---------|-------|
| `prompt` | string | required | Describe the video |
| `duration` | string | Seedance/Kling: whole seconds without unit (`"5"`, `"10"`); Veo 3: `"4s"`, `"6s"`, `"8s"` | Video length -- check each model's schema |
| `aspect_ratio` | string | `"16:9"`, `"9:16"`, `"1:1"` | Frame ratio |
| `seed` | number | any integer | Reproducibility |
| `image_url` | string | URL | Source image for image-to-video |

---

## Audio Generation

### Chatterbox (Text-to-Speech)
Text-to-speech (up to 5000 characters). `audio_url` optionally points to a reference clip whose style and
tone the model tries to match. Check the current schema with `find(endpoint_ids: ["fal-ai/chatterbox/text-to-speech"], expand: ["openapi-3.0"])` before calling.

```
generate(
  app_id: "fal-ai/chatterbox/text-to-speech",
  input_data: {
    "text": "Hello, welcome to the demo. Let me show you how this works."
  }
)
```

### MMAudio V2 (Video-to-Audio)
Generate matching audio for a video. Both `video_url` and `prompt` are required; the result is the input
video with the generated soundtrack (`video` output), not a separate audio file.

```
generate(
  app_id: "fal-ai/mmaudio-v2",
  input_data: {
    "video_url": "<video_url>",
    "prompt": "ambient forest sounds with birds chirping"
  }
)
```

### ElevenLabs (via API, no MCP)
For professional voice synthesis, use ElevenLabs directly:

```python
import os
import requests

resp = requests.post(
    "https://api.elevenlabs.io/v1/text-to-speech/<voice_id>",
    headers={
        "xi-api-key": os.environ["ELEVENLABS_API_KEY"],
        "Content-Type": "application/json"
    },
    json={
        "text": "Your text here",
        "model_id": "eleven_flash_v2_5",
        "voice_settings": {"stability": 0.5, "similarity_boost": 0.75}
    }
)
resp.raise_for_status()  # otherwise an error body is saved as output.mp3
with open("output.mp3", "wb") as f:
    f.write(resp.content)
```

### VideoDB Generative Audio
If VideoDB is configured, use its generative audio:

```python
# Voice generation
audio = coll.generate_voice(text="Your narration here", voice_name="Default")

# Music generation
music = coll.generate_music(prompt="upbeat electronic background music", duration=30)

# Sound effects
sfx = coll.generate_sound_effect(prompt="thunder crack followed by rain")
```

---

## Cost Estimation

Before generating, check estimated cost:

```
estimate_cost(
  estimate_type: "unit_price",
  endpoints: {
    "fal-ai/nano-banana-pro": {
      "unit_quantity": 1
    }
  }
)
```

## Model Discovery

Find models for specific tasks:

```
search(query: "text to video")
find(endpoint_ids: ["fal-ai/bytedance/seedance/v1/pro/text-to-video"])
models()
```

## Tips

- Use `seed` for reproducible results when iterating on prompts
- Start with lower-cost models (Nano Banana 2) for prompt iteration, then switch to Pro for finals
- For video, keep prompts descriptive but concise — focus on motion and scene
- Image-to-video produces more controlled results than pure text-to-video
- Check `estimate_cost` before running expensive video generations

## Related Skills

- `videodb` — Video processing, editing, and streaming
- `video-editing` — AI-powered video editing workflows
