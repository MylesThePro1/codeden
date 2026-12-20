#!/usr/bin/env python3
"""Validate a Minecraft resource pack with the standard library only.

    python tools/validate_pack.py [pack-root] [expected-pack-format]

Checks:
- pack.mcmeta exists, is valid JSON, and declares pack_format or min_format+max_format;
- every JSON file parses;
- every path under assets/ is lowercase (Minecraft resource paths are);
- every texture a model references in this pack's own namespaces exists as a PNG.

Exit 0 when the pack is valid, 1 with one line per problem otherwise. The pack format is
version-specific: set it from minecraft.wiki's Pack_format table for the client family you
target (26.3 resource packs are 97.x; 1.21.9+ clients read min_format/max_format).
"""

from __future__ import annotations

import json
import sys
from pathlib import Path


def main() -> int:
    root = Path(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).resolve().parents[1])
    expected = sys.argv[2] if len(sys.argv) > 2 else None
    problems: list[str] = []

    def fail(message: str) -> None:
        problems.append(message)

    def load(path: Path) -> object | None:
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as error:
            fail(f"{path.relative_to(root).as_posix()}: invalid JSON: {error}")
            return None

    meta = root / "pack.mcmeta"
    if not meta.is_file():
        fail("pack.mcmeta is missing")
    else:
        data = load(meta)
        pack = data.get("pack", {}) if isinstance(data, dict) else {}
        has_range = "min_format" in pack or "max_format" in pack
        if has_range and not {"min_format", "max_format"} <= set(pack):
            fail("pack.mcmeta: min_format and max_format go together (1.21.9+ clients)")
        if not has_range and "pack_format" not in pack:
            fail("pack.mcmeta: no pack_format, min_format or max_format")
        declared = pack.get("max_format", pack.get("pack_format"))
        if expected is not None and str(declared) != str(expected):
            fail(f"pack.mcmeta: format {declared}, expected {expected}")

    assets = root / "assets"
    if not assets.is_dir():
        fail("assets/ is missing")
        namespaces: set[str] = set()
    else:
        namespaces = {child.name for child in assets.iterdir() if child.is_dir()}

    for path in sorted(root.rglob("*")):
        if not path.is_file() or ".git" in path.parts or ".venv" in path.parts:
            continue
        relative = path.relative_to(root).as_posix()
        if relative.startswith("assets/") and relative != relative.lower():
            fail(f"{relative}: uppercase in a resource path")
        if path.suffix == ".json":
            load(path)

    for model in sorted(assets.glob("*/models/**/*.json")) if assets.is_dir() else []:
        data = load(model)
        textures = data.get("textures") if isinstance(data, dict) else None
        if not isinstance(textures, dict):
            continue
        for reference in textures.values():
            if not isinstance(reference, str) or reference.startswith("#"):
                continue
            namespace, _, texture = reference.partition(":")
            if not texture:
                namespace, texture = "minecraft", namespace
            if namespace == "minecraft" or namespace not in namespaces:
                continue
            wanted = assets / namespace / "textures" / f"{texture}.png"
            if not wanted.is_file():
                fail(f"{model.relative_to(root).as_posix()}: missing texture {reference}")

    if problems:
        for problem in problems:
            print(problem, file=sys.stderr)
        print(f"{len(problems)} problem(s)", file=sys.stderr)
        return 1
    print(f"resource pack OK ({root})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
