"""Mask secret values before repository content leaves for another model service (design D5 "before an external send").

stdin:  {"items": [{"name": "...", "text": "..."}]}
stdout: {"items": [{"name": "...", "text": "<masked>", "masked": <number of values replaced>}]}

Uses runguard's rg_mask (copied into ../guard by scripts/sync_runner.cjs). Exit 0 on success; any failure is a non-zero
exit and the caller sends nothing (fail-closed).
"""
import json, os, sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "guard"))
import rg_mask  # noqa: E402


def main():
    data = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    out = []
    for item in data.get("items", []):
        text = item.get("text") or ""
        masked = rg_mask.mask(text) if text else ""
        n = max(0, masked.count(rg_mask.MASK) - text.count(rg_mask.MASK))
        out.append({"name": item.get("name"), "text": masked, "masked": n})
    sys.stdout.buffer.write(json.dumps({"items": out}, ensure_ascii=False).encode("utf-8"))


if __name__ == "__main__":
    main()
