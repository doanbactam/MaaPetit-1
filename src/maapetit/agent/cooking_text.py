"""Localized cooking overlays. Keep identifiers, recognition and task records in game language."""

from __future__ import annotations

from dataclasses import dataclass, field
import json
import locale
import re
from typing import cast

from maapetit.agent.client_config import mxu_config
from maapetit.agent.task_control import TaskStopped
from maapetit.paths import app_root

_FIELD = re.compile(r"\{([A-Za-z_][A-Za-z0-9_]*)\}")
_CJK = re.compile(r"[\u4e00-\u9fff]")
# Joined onto an already translated clause. The clause itself is translated first.
_SUFFIXES = (
    "，已撤回选料，未制作。",
    "，无法确认安全清空，停止操作。",
    "，已取消制作。",
    "；托盘没能清空，已停下。",
)
_PREFIXES = ("没有探索：",)


def _literal_weight(template: str) -> int:
    literal = _FIELD.sub("", template)
    marks = sum(literal.count(mark) for mark in "（）「」★")
    return len(_CJK.findall(literal)) + marks


def _compile_templates(words: dict[str, str]) -> tuple[tuple[int, re.Pattern[str], tuple[str, ...], str], ...]:
    compiled = []
    for source, translated in words.items():
        weight = _literal_weight(source)
        if "{" not in source or weight < 1:
            continue
        fields: list[str] = []
        parts: list[str] = []
        last = 0
        for match in _FIELD.finditer(source):
            parts.append(re.escape(source[last:match.start()]))
            fields.append(match.group(1))
            parts.append("(.+?)")
            last = match.end()
        parts.append(re.escape(source[last:]))
        compiled.append((weight, re.compile("^" + "".join(parts) + "$"), tuple(fields), translated))
    compiled.sort(key=lambda item: item[0], reverse=True)
    return tuple(compiled)


@dataclass(frozen=True)
class CookingText:
    words: dict[str, str] = field(default_factory=dict)

    @classmethod
    def load(cls) -> CookingText:
        root = app_root()
        try:
            settings = (mxu_config(root) or {}).get("settings")
            language = settings.get("language", "system") if isinstance(settings, dict) else "system"
            if language == "system":
                language = locale.getlocale()[0] or ""
            code = str(language).replace("_", "-").lower()
            if code in {"zh", "zh-cn", "zh-hans", "zh-sg"}:
                return cls()
            data = root / "resource" / "data"
            bundle = json.loads((data / "cooking_overlay.json").read_text(encoding="utf-8"))
            if code.startswith(("zh-tw", "zh-hk", "zh-mo", "zh-hant")):
                language = "zh-TW"
            else:
                prefix = code.split("-")[0]
                prefix = {"vietnamese": "vi", "english": "en", "japanese": "ja", "korean": "ko"}.get(prefix, prefix)
                language = next((lang for lang in bundle["languages"] if lang.startswith(prefix + "-")), None)
            if not language:
                return cls()
            index = bundle["languages"].index(language)
            words = {key: row[index] for key, row in bundle["messages"].items()}
            # Source checkouts read the same names used by React. Releases include a small subset.
            packed = data / "cooking_names.json"
            if packed.is_file():
                names = json.loads(packed.read_text(encoding="utf-8"))[language]
            else:
                source = bundle["handbooks"][language]
                path = root / "client/src/data/handbook" / f"{source}.json"
                names = json.loads(path.read_text(encoding="utf-8"))["names"]
            return cls({**names, **words})
        except TaskStopped:
            raise
        except (OSError, ValueError, IndexError, KeyError, TypeError):
            return cls()

    def __call__(self, source: str, **values: object) -> str:
        found = self._lookup(source)
        template = source if found is None else found
        return template.format(**values) if values else template

    def detail(self, source: str, fallback: str = "详见日志") -> str:
        """Keep dynamic details visible even if the agent has no matching translation."""
        if not self.words:
            return source
        found = self._lookup(source)
        if found is not None:
            return found
        return f"{self(fallback)} · {source}"

    def _lookup(self, source: str, depth: int = 0) -> str | None:
        if not self.words or depth > 4:
            return None
        exact = self.words.get(source)
        if exact is not None:
            return exact
        for _weight, pattern, fields, translated in self._templates():
            match = pattern.fullmatch(source)
            if match is None:
                continue
            values = {name: self._capture(value, depth + 1) for name, value in zip(fields, match.groups())}
            try:
                return translated.format(**values)
            except (KeyError, IndexError, ValueError):
                return None
        for suffix in _SUFFIXES:
            if source.endswith(suffix) and source != suffix:
                head = self._lookup(source[: -len(suffix)], depth + 1)
                tail = self.words.get(suffix)
                if head is not None and tail is not None:
                    return head + tail
        for prefix in _PREFIXES:
            if source.startswith(prefix) and source != prefix:
                head = self.words.get(prefix)
                tail = self._lookup(source[len(prefix):], depth + 1)
                if head is not None and tail is not None:
                    return head + tail
        return None

    def _capture(self, value: str, depth: int) -> str:
        found = self._lookup(value, depth)
        if found is not None:
            return found
        for separator in ("；", "、"):
            if separator in value:
                return separator.join(self._capture(part, depth) for part in value.split(separator))
        return value

    def _templates(self) -> tuple[tuple[int, re.Pattern[str], tuple[str, ...], str], ...]:
        cached = getattr(self, "_compiled", None)
        if cached is None:
            cached = _compile_templates(self.words)
            object.__setattr__(self, "_compiled", cached)
        return cast(tuple[tuple[int, re.Pattern[str], tuple[str, ...], str], ...], cached)
