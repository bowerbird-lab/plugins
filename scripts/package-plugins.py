#!/usr/bin/env python3
"""Package zero-build native plugins and the marketplace registry."""

from __future__ import annotations

import argparse
import json
import re
import shutil
from datetime import datetime, timezone
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
IGNORED = {"node_modules", "dist", ".git", "__pycache__"}
COVER_WIDTH = 1200
COVER_HEIGHT = 675
COVER_QUALITY = 82

CATEGORY_META = {
    "all": {"name": "全部插件", "enName": "All Plugins", "icon": "Category2", "group": "all"},
    "preview": {"name": "预览扩展", "enName": "Preview Plugins", "icon": "Layers", "group": "kind"},
    "metadata": {"name": "元数据透视", "enName": "Metadata Plugins", "icon": "Sparkles", "group": "kind"},
    "action": {"name": "快捷动作", "enName": "Actions", "icon": "Flash", "group": "kind"},
    "resolver": {"name": "链接解析", "enName": "Resolvers", "icon": "Link", "group": "kind"},
    "document": {"name": "文档与文本", "enName": "Documents", "icon": "DocumentText", "group": "subCategory"},
    "media": {"name": "音视频与图像", "enName": "Media & Visual", "icon": "Music", "group": "subCategory"},
    "code": {"name": "开发与代码", "enName": "Dev & Code", "icon": "Code2", "group": "subCategory"},
    "data": {"name": "数据与表格", "enName": "Data & Tables", "icon": "Database", "group": "subCategory"},
    "ai": {"name": "AI 创作", "enName": "AI & Creative", "icon": "WandSparkle", "group": "subCategory"},
}

DOCUMENT_EXTS = {"md", "markdown", "mdx", "txt", "pdf", "doc", "docx", "rtf", "epub"}
MEDIA_EXTS = {
    "mp3", "wav", "flac", "aac", "ogg", "m4a", "opus", "wma",
    "mp4", "mov", "mkv", "webm", "avi", "m4v", "flv", "ts",
    "png", "jpg", "jpeg", "webp", "gif", "svg", "bmp", "ico", "avif",
    "psd", "psb", "hsj", "ipv", "pntr", "glb", "gltf", "obj", "fbx",
}
CODE_EXTS = {"ts", "tsx", "js", "jsx", "py", "go", "rs", "java", "c", "cpp", "h", "css", "html", "sh", "yaml", "yml", "toml"}
DATA_EXTS = {"json", "csv", "tsv", "xlsx", "xls", "sqlite", "db", "sql", "parquet", "xml"}


def infer_sub_category(manifest: dict) -> str | None:
    explicit = manifest.get("subCategory")
    if isinstance(explicit, str) and explicit.strip():
        return explicit.strip().lower()
    exts = {str(e).lower().lstrip(".") for e in (manifest.get("extensions") or [])}
    mimes = [str(m).lower() for m in (manifest.get("mimePrefixes") or [])]
    pid = str(manifest.get("id") or "").lower()
    if any(k in pid for k in ("mage", "ai-", "prompt", "flow")):
        return "ai"
    if exts & DOCUMENT_EXTS or any(m.startswith("text/") for m in mimes):
        return "document"
    if exts & MEDIA_EXTS or any(m.startswith(("audio/", "video/", "image/", "model/")) for m in mimes):
        return "media"
    if exts & DATA_EXTS:
        return "data"
    if exts & CODE_EXTS:
        return "code"
    return None


def build_categories(plugins: list[dict]) -> list[dict]:
    counts: dict[str, int] = {}
    for plugin in plugins:
        kind = str(plugin.get("kind") or "").lower()
        sub = str(plugin.get("subCategory") or "").lower()
        if kind:
            counts[kind] = counts.get(kind, 0) + 1
        if sub:
            counts[sub] = counts.get(sub, 0) + 1

    ordered_ids = [
        "all",
        "preview",
        "metadata",
        "action",
        "resolver",
        "media",
        "document",
        "ai",
        "code",
        "data",
    ]
    for key in sorted(counts.keys()):
        if key not in ordered_ids:
            ordered_ids.append(key)

    categories = []
    for cat_id in ordered_ids:
        count = len(plugins) if cat_id == "all" else counts.get(cat_id, 0)
        if cat_id != "all" and count == 0:
            continue
        meta = CATEGORY_META.get(
            cat_id,
            {"name": cat_id.capitalize(), "enName": cat_id.capitalize(), "icon": "Box", "group": "subCategory"},
        )
        categories.append({
            "id": cat_id,
            "name": meta["name"],
            "enName": meta["enName"],
            "icon": meta["icon"],
            "group": meta["group"],
            "count": count,
        })
    return categories


def process_cover(source_dir: Path, target_dir: Path, manifest: dict) -> str | None:
    declared = manifest.get("cover")
    cover_src: Path | None = None
    if declared:
        candidate = (source_dir / declared).resolve()
        if not candidate.is_relative_to(source_dir.resolve()) or not candidate.is_file():
            raise ValueError(f"{source_dir}: missing or unsafe cover image {declared}")
        cover_src = candidate
    else:
        for fallback_name in ("cover.webp", "cover.png", "cover.jpg", "cover.jpeg"):
            candidate = source_dir / fallback_name
            if candidate.is_file():
                cover_src = candidate
                break

    if cover_src is None:
        return None

    out_cover = target_dir / "cover.webp"
    try:
        from PIL import Image, ImageOps  # type: ignore

        with Image.open(cover_src) as img:
            if img.mode not in ("RGB", "RGBA"):
                img = img.convert("RGB")
            fitted = ImageOps.fit(img, (COVER_WIDTH, COVER_HEIGHT), method=Image.Resampling.LANCZOS)
            fitted.save(out_cover, format="WEBP", quality=COVER_QUALITY, method=6)
    except ImportError:
        if cover_src.suffix.lower() != ".webp":
            raise RuntimeError(
                f"Pillow is required to convert {cover_src.name} to WebP. Install with: pip install pillow"
            )
        if cover_src.resolve() != out_cover.resolve():
            shutil.copy2(cover_src, out_cover)

    # Remove non-webp original cover copies from packaged output
    for stale in ("cover.png", "cover.jpg", "cover.jpeg"):
        stale_path = target_dir / stale
        if stale_path.is_file():
            stale_path.unlink()
    if declared and declared != "cover.webp":
        declared_copy = target_dir / declared
        if declared_copy.is_file() and declared_copy.resolve() != out_cover.resolve():
            declared_copy.unlink()

    return "cover.webp"


def package_plugins(source: Path, output: Path) -> None:
    manifests = []
    ids = set()
    # Validate all inputs before replacing the previous distribution.
    for path in sorted(source.glob("*/plugin.json")):
        manifest = json.loads(path.read_text(encoding="utf-8"))
        plugin_id = manifest.get("id", "")
        version = manifest.get("version", "")
        if not re.fullmatch(r"[A-Za-z0-9_-]+(?:[.-][A-Za-z0-9_-]+)*", plugin_id):
            raise ValueError(f"{path}: invalid plugin id")
        if plugin_id in ids:
            raise ValueError(f"{path}: duplicate plugin id {plugin_id}")
        if not re.fullmatch(r"\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?(?:\+[A-Za-z0-9.-]+)?", version):
            raise ValueError(f"{path}: invalid plugin version")
        if not manifest.get("name"):
            raise ValueError(f"{path}: missing plugin name")
        main = manifest.get("main")
        native = manifest.get("native") or manifest.get("preview", {}).get("renderer")
        preview_entry = (manifest.get("preview") or {}).get("entry", "")
        ui = manifest.get("ui") or {}
        windows = ui.get("windows", [])
        panels = ui.get("panels", [])
        entries = windows + panels
        if not main and not native and not preview_entry and not entries:
            raise ValueError(f"{path}: plugin must declare main, preview, or UI")
        if preview_entry:
            entry = (path.parent / preview_entry).resolve()
            if not entry.is_relative_to(path.parent.resolve()) or not entry.is_file():
                raise ValueError(f"{path}: missing or unsafe preview entry {preview_entry}")
        for contribution in windows:
            if not contribution.get("id"):
                raise ValueError(f"{path}: missing UI window id")
            url_val = contribution.get("url", "")
            entry_name = contribution.get("entry", "")
            if url_val:
                if entry_name or not url_val.startswith("https://"):
                    raise ValueError(f"{path}: invalid UI window url {url_val}")
                continue
            entry = (path.parent / entry_name).resolve()
            if not entry_name or not entry.is_relative_to(path.parent.resolve()) or not entry.is_file():
                raise ValueError(f"{path}: missing or unsafe UI entry {entry_name}")
        for contribution in panels:
            entry_name = contribution.get("entry", "")
            entry = (path.parent / entry_name).resolve()
            if not contribution.get("id") or not entry_name or not entry.is_relative_to(path.parent.resolve()) or not entry.is_file():
                raise ValueError(f"{path}: missing or unsafe UI panel entry {entry_name}")
        if main:
            entry = (path.parent / main).resolve()
            if not entry.is_relative_to(path.parent.resolve()) or not entry.is_file():
                raise ValueError(f"{path}: missing or unsafe entry module {main}")
            if not manifest.get("hooks"):
                raise ValueError(f"{path}: JavaScript plugin must declare hooks")
        ids.add(plugin_id)
        manifests.append((path, manifest))
    if not manifests:
        raise ValueError(f"No plugin.json files found under {source}")

    if output.exists():
        shutil.rmtree(output)
    releases = output / "releases"
    releases.mkdir(parents=True)
    index = []
    for path, manifest in manifests:
        plugin_id = manifest["id"]
        target = output / plugin_id
        shutil.copytree(
            path.parent, target,
            ignore=shutil.ignore_patterns(*IGNORED, ".*", "*.zip", "*.tsbuildinfo"),
        )
        # Keep the legacy manifest endpoint usable while native installers use
        # plugin.json. Both files describe the same zero-build plugin.
        packaged_manifest = {**manifest}
        cover_rel = process_cover(path.parent, target, packaged_manifest)
        if cover_rel:
            packaged_manifest["cover"] = cover_rel
        (target / "plugin.json").write_text(
            json.dumps(packaged_manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8",
        )
        (target / "manifest.json").write_text(
            json.dumps(packaged_manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8",
        )
        asset = f"{plugin_id}-v{manifest['version']}.zip"
        with ZipFile(releases / asset, "w", compression=ZIP_DEFLATED) as archive:
            for file in sorted(target.rglob("*")):
                if file.is_file():
                    archive.write(file, file.relative_to(target).as_posix())
        enriched = {
            **packaged_manifest,
            "category": packaged_manifest.get("category") or packaged_manifest.get("kind") or "action",
            "assetFileName": asset,
        }
        inferred_sub = infer_sub_category(manifest)
        if inferred_sub:
            enriched["subCategory"] = inferred_sub
        index.append(enriched)
        print(f"Packaged {asset}")

    categories = build_categories(index)
    registry = {
        "schemaVersion": 1,
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "categories": categories,
        "plugins": index,
    }
    (output / "registry.json").write_text(
        json.dumps(registry, ensure_ascii=False, indent=2) + "\n", encoding="utf-8",
    )
    (output / "index.min.json").write_text(
        json.dumps(registry, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=ROOT / "plugins")
    parser.add_argument("--output", type=Path, default=ROOT / "dist/plugins")
    args = parser.parse_args()
    source, output = args.source.resolve(), args.output.resolve()
    if source == output or source.is_relative_to(output) or output.is_relative_to(source):
        parser.error("source and output must not overlap")
    package_plugins(source, output)
