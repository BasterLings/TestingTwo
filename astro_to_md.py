#!/usr/bin/env python3
"""
Astro Project Scanner -> Markdown Exporter
Scans an Astro project directory, respects .gitignore and lock files,
and outputs the directory tree + file contents into a single Markdown (.md) file.
"""

from __future__ import annotations

import argparse
import os
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable

# Common lock files & Astro/Node build artifacts
DEFAULT_LOCK_FILES = {
    "package-lock.json",
    "yarn.lock",
    "pnpm-lock.yaml",
    "bun.lockb",
    "bun.lock",
    "npm-shrinkwrap.json",
    "deno.lock",
}

ALWAYS_EXCLUDE_DIRS = {
    ".git",
    "node_modules",
}

BINARY_EXTENSIONS = {
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".ico", ".bmp", ".tiff",
    ".woff", ".woff2", ".ttf", ".otf", ".eot",
    ".mp3", ".mp4", ".wav", ".ogg", ".webm", ".mov",
    ".pdf", ".zip", ".tar", ".gz", ".7z", ".rar",
    ".exe", ".dll", ".so", ".dylib", ".bin", ".lockb", ".pyc",
}

LANG_MAP = {
    ".astro": "astro",
    ".ts": "typescript",
    ".tsx": "tsx",
    ".js": "javascript",
    ".mjs": "javascript",
    ".cjs": "javascript",
    ".jsx": "jsx",
    ".css": "css",
    ".scss": "scss",
    ".sass": "sass",
    ".less": "less",
    ".html": "html",
    ".htm": "html",
    ".json": "json",
    ".jsonc": "jsonc",
    ".md": "markdown",
    ".mdx": "mdx",
    ".yaml": "yaml",
    ".yml": "yaml",
    ".toml": "toml",
    ".xml": "xml",
    ".svg": "svg",
    ".sh": "bash",
    ".bash": "bash",
    ".zsh": "zsh",
    ".py": "python",
    ".sql": "sql",
    ".graphql": "graphql",
    ".gql": "graphql",
    ".svelte": "svelte",
    ".vue": "vue",
    ".txt": "text",
}


@dataclass
class IgnoreRule:
    raw: str
    regex: re.Pattern[str]
    negated: bool
    dir_only: bool


def _glob_to_regex(pattern: str, anchored: bool) -> re.Pattern[str]:
    """Convert a .gitignore glob pattern into a compiled regex."""
    i = 0
    n = len(pattern)
    regex_parts: list[str] = []

    while i < n:
        c = pattern[i]
        if c == "*":
            if i + 1 < n and pattern[i + 1] == "*":
                # Handle '**'
                if i + 2 < n and pattern[i + 2] == "/":
                    regex_parts.append("(?:.+/)?")
                    i += 3
                    continue
                else:
                    regex_parts.append(".*")
                    i += 2
                    continue
            else:
                regex_parts.append("[^/]*")
        elif c == "?":
            regex_parts.append("[^/]")
        elif c == "[":
            j = i + 1
            if j < n and pattern[j] in ("!", "^"):
                j += 1
            if j < n and pattern[j] == "]":
                j += 1
            while j < n and pattern[j] != "]":
                j += 1
            if j >= n:
                regex_parts.append(r"\[")
            else:
                content = pattern[i + 1 : j]
                if content.startswith("!"):
                    content = "^" + content[1:]
                regex_parts.append(f"[{content}]")
                i = j
        else:
            regex_parts.append(re.escape(c))
        i += 1

    body = "".join(regex_parts)
    if anchored:
        return re.compile(rf"^{body}(?:/.*)?$")
    return re.compile(rf"(?:^|/){body}(?:/.*)?$")


class GitIgnoreMatcher:
    """Parses .gitignore and tests relative POSIX paths against its rules."""

    def __init__(self, gitignore_path: Path) -> None:
        self.rules: list[IgnoreRule] = []
        self.has_negation = False
        if gitignore_path.is_file():
            self._load(gitignore_path)

    def _load(self, path: Path) -> None:
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
        for raw_line in lines:
            line = raw_line.rstrip("\r\n")
            if not line.strip() or line.lstrip().startswith("#"):
                continue

            negated = False
            if line.startswith("!"):
                negated = True
                self.has_negation = True
                line = line[1:]

            # Handle escaped leading '#' or '!'
            if line.startswith(r"\#") or line.startswith(r"\!"):
                line = line[1:]

            dir_only = line.endswith("/")
            if dir_only:
                line = line.rstrip("/")

            if not line:
                continue

            anchored = "/" in line
            if line.startswith("/"):
                line = line.lstrip("/")

            regex = _glob_to_regex(line, anchored=anchored)
            self.rules.append(
                IgnoreRule(raw=raw_line, regex=regex, negated=negated, dir_only=dir_only)
            )

    def is_ignored(self, rel_posix: str, is_dir: bool) -> bool:
        ignored = False
        for rule in self.rules:
            if rule.dir_only and not is_dir:
                # If a rule is dir_only, it still ignores files inside that dir
                # because of the `(?:/.*)?$` suffix, unless we check parent dirs.
                pass
            if rule.regex.search(rel_posix):
                if rule.dir_only and not is_dir:
                    # Only match if a parent segment matched the dir pattern
                    parts = rel_posix.split("/")
                    if any(
                        rule.regex.search("/".join(parts[: idx + 1]))
                        for idx in range(len(parts) - 1)
                    ):
                        ignored = not rule.negated
                else:
                    ignored = not rule.negated
        return ignored


def is_lock_file(filename: str) -> bool:
    return (
        filename in DEFAULT_LOCK_FILES
        or filename.endswith(".lock")
        or filename.endswith("-lock.json")
        or filename.endswith("-lock.yaml")
    )


def is_binary_file(path: Path) -> bool:
    if path.suffix.lower() in BINARY_EXTENSIONS:
        return True
    try:
        with path.open("rb") as f:
            chunk = f.read(4096)
        if b"\x00" in chunk:
            return True
    except OSError:
        return True
    return False


def get_fence(content: str) -> str:
    """Return a markdown code fence longer than any backtick run in content."""
    runs = re.findall(r"`+", content)
    max_len = max((len(r) for r in runs), default=2)
    return "`" * max(3, max_len + 1)


def detect_language(path: Path) -> str:
    suffix = path.suffix.lower()
    if suffix in LANG_MAP:
        return LANG_MAP[suffix]
    name = path.name.lower()
    if name == "dockerfile":
        return "dockerfile"
    if name.startswith(".env"):
        return "dotenv"
    return ""


def build_tree(paths: Iterable[Path]) -> str:
    """Build a visual ASCII tree from sorted relative paths."""
    tree_dict: dict = {}
    for p in paths:
        curr = tree_dict
        for part in p.parts:
            curr = curr.setdefault(part, {})

    lines: list[str] = ["."]

    def _walk(node: dict, prefix: str = "") -> None:
        items = sorted(node.items(), key=lambda kv: (len(kv[1]) == 0, kv[0].lower()))
        for idx, (name, children) in enumerate(items):
            is_last = idx == len(items) - 1
            connector = "└── " if is_last else "├── "
            lines.append(f"{prefix}{connector}{name}")
            if children:
                extension = "    " if is_last else "│   "
                _walk(children, prefix + extension)

    _walk(tree_dict)
    return "\n".join(lines)


def scan_project(
    root_dir: Path,
    output_file: Path,
    use_gitignore: bool = True,
    exclude_locks: bool = True,
    extra_excludes: list[str] | None = None,
    max_size_kb: int = 500,
) -> tuple[list[Path], int]:
    """Walk root_dir and return (included_relative_paths, excluded_count)."""
    matcher = GitIgnoreMatcher(root_dir / ".gitignore") if use_gitignore else None
    extra_set = {e.strip() for e in (extra_excludes or []) if e.strip()}
    output_resolved = output_file.resolve()

    included: list[Path] = []
    excluded_count = 0

    for current_root, dirs, files in os.walk(root_dir, topdown=True):
        current_path = Path(current_root)

        # Prune directories
        kept_dirs: list[str] = []
        for d in sorted(dirs):
            dir_path = current_path / d
            rel_posix = dir_path.relative_to(root_dir).as_posix()

            if d in ALWAYS_EXCLUDE_DIRS or d in extra_set:
                excluded_count += 1
                continue

            if matcher and not matcher.has_negation and matcher.is_ignored(rel_posix, is_dir=True):
                excluded_count += 1
                continue

            kept_dirs.append(d)
        dirs[:] = kept_dirs

        for f in sorted(files):
            file_path = current_path / f

            # Never include the generated output markdown itself
            if file_path.resolve() == output_resolved:
                continue

            rel_path = file_path.relative_to(root_dir)
            rel_posix = rel_path.as_posix()

            if f in extra_set or rel_posix in extra_set:
                excluded_count += 1
                continue

            if exclude_locks and is_lock_file(f):
                excluded_count += 1
                continue

            if matcher and matcher.is_ignored(rel_posix, is_dir=False):
                excluded_count += 1
                continue

            try:
                size_bytes = file_path.stat().st_size
            except OSError:
                excluded_count += 1
                continue

            if size_bytes > max_size_kb * 1024:
                excluded_count += 1
                continue

            if is_binary_file(file_path):
                excluded_count += 1
                continue

            included.append(rel_path)

    return included, excluded_count


def write_markdown(root_dir: Path, files: list[Path], excluded_count: int, output_file: Path) -> None:
    tree_str = build_tree(files)

    output_file.parent.mkdir(parents=True, exist_ok=True)
    with output_file.open("w", encoding="utf-8") as out:
        out.write(f"# Project Scan: `{root_dir.name}`\n\n")
        out.write(f"- **Root Directory:** `{root_dir}`\n")
        out.write(f"- **Included Files:** {len(files)}\n")
        out.write(f"- **Excluded Items:** {excluded_count}\n\n")

        out.write("## Directory Tree\n\n")
        out.write(f"```text\n{tree_str}\n```\n\n")
        out.write("## Files\n\n")

        for rel_path in files:
            full_path = root_dir / rel_path
            try:
                content = full_path.read_text(encoding="utf-8", errors="replace")
            except OSError as exc:
                content = f"[Error reading file: {exc}]"

            lang = detect_language(rel_path)
            fence = get_fence(content)
            out.write(f"### `{rel_path.as_posix()}`\n\n")
            out.write(f"{fence}{lang}\n")
            out.write(content)
            if content and not content.endswith("\n"):
                out.write("\n")
            out.write(f"{fence}\n\n")


def prompt_bool(prompt_text: str, default: bool) -> bool:
    hint = "Y/n" if default else "y/N"
    while True:
        ans = input(f"{prompt_text} [{hint}]: ").strip().lower()
        if not ans:
            return default
        if ans in ("y", "yes"):
            return True
        if ans in ("n", "no"):
            return False
        print("Please enter 'y' or 'n'.")


def interactive_wizard(args: argparse.Namespace) -> argparse.Namespace:
    print("\n=== Astro Project -> Markdown Scanner (Interactive Mode) ===\n")

    dir_input = input(f"Project directory to scan [{args.dir}]: ").strip()
    if dir_input:
        args.dir = dir_input

    root_name = Path(args.dir).resolve().name or "project"
    default_out = args.output if args.output != "astro_scan.md" else f"{root_name}_scan.md"
    out_input = input(f"Output Markdown file [{default_out}]: ").strip()
    args.output = out_input or default_out

    args.no_gitignore = not prompt_bool("Exclude files using .gitignore?", default=not args.no_gitignore)
    args.include_locks = not prompt_bool("Exclude lock files (package-lock.json, pnpm-lock.yaml, etc.)?", default=not args.include_locks)

    extra = input("Extra files/folders to exclude (comma-separated, optional): ").strip()
    if extra:
        args.exclude.extend([item.strip() for item in extra.split(",") if item.strip()])

    size_input = input(f"Max file size in KB [{args.max_size}]: ").strip()
    if size_input.isdigit():
        args.max_size = int(size_input)

    print()
    return args


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Scan an Astro project directory and export it to a Markdown (.md) file."
    )
    parser.add_argument(
        "-d", "--dir",
        default=".",
        help="Path to the Astro project directory (default: current directory).",
    )
    parser.add_argument(
        "-o", "--output",
        default="astro_scan.md",
        help="Output Markdown file path (default: astro_scan.md).",
    )
    parser.add_argument(
        "--no-gitignore",
        action="store_true",
        help="Do not use .gitignore rules for exclusion.",
    )
    parser.add_argument(
        "--include-locks",
        action="store_true",
        help="Include lock files (excluded by default).",
    )
    parser.add_argument(
        "-e", "--exclude",
        action="append",
        default=[],
        help="Additional file/folder names or relative paths to exclude (repeatable).",
    )
    parser.add_argument(
        "--max-size",
        type=int,
        default=500,
        help="Maximum file size in KB to include (default: 500).",
    )
    parser.add_argument(
        "-i", "--interactive",
        action="store_true",
        help="Run in interactive prompt mode.",
    )
    return parser


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()

    # Launch interactive prompts if explicitly requested OR run with no CLI args
    if args.interactive or len(sys.argv) == 1:
        try:
            args = interactive_wizard(args)
        except (KeyboardInterrupt, EOFError):
            print("\nCancelled.")
            return 1

    root_dir = Path(args.dir).resolve()
    if not root_dir.is_dir():
        print(f"Error: '{root_dir}' is not a valid directory.", file=sys.stderr)
        return 1

    output_file = Path(args.output)
    if not output_file.is_absolute():
        output_file = Path.cwd() / output_file

    if output_file.suffix.lower() != ".md":
        output_file = output_file.with_suffix(".md")

    print(f"Scanning '{root_dir}'...")
    files, excluded_count = scan_project(
        root_dir=root_dir,
        output_file=output_file,
        use_gitignore=not args.no_gitignore,
        exclude_locks=not args.include_locks,
        extra_excludes=args.exclude,
        max_size_kb=args.max_size,
    )

    write_markdown(root_dir, files, excluded_count, output_file)
    print(f"Done! Included {len(files)} files (excluded {excluded_count} items).")
    print(f"Saved Markdown output to: {output_file}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())