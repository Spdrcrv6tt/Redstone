"""Turns streamed reply text into speakable sentences."""
from __future__ import annotations

import re

_ABBREV = {"mr", "mrs", "ms", "dr", "st", "vs", "etc", "e.g", "i.e", "jr", "sr", "no", "approx", "inc", "ltd", "co", "u.s", "a.m", "p.m"}
_FENCE = "```"


def speakable(text: str) -> str:
    """Strip Markdown and other things a voice shouldn't read out."""
    t = text
    t = re.sub(r"`([^`\n]+)`", r"\1", t)  # inline code
    t = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", t)  # images
    t = re.sub(r"\[([^\]]+)\]\((?:[^)]*)\)", r"\1", t)  # links
    t = re.sub(r"\s?\[\d+\](?:\[\d+\])*", "", t)  # citations like [2][3]
    t = re.sub(r"https?://\S+", "the link", t)
    t = re.sub(r"^\s{0,3}#{1,6}\s*", "", t, flags=re.M)  # headings
    t = re.sub(r"^\s*(?:[-*+•]|\d+[.)])\s+", "", t, flags=re.M)  # list markers
    t = re.sub(r"^\s*>\s?", "", t, flags=re.M)  # quotes
    t = re.sub(r"(\*\*|__|\*|_|~~)(?=\S)(.+?)(?<=\S)\1", r"\2", t)  # emphasis
    t = t.replace("|", ", ")
    t = re.sub(r"\s*[—–]\s*", ", ", t)
    t = re.sub(r"\bQwen", "Kwen", t)  # a name the voice says wrong
    t = re.sub(r"[ \t]+", " ", t)
    t = re.sub(r"\s*\n+\s*", " ", t)
    return t.strip(" ,")


class Segmenter:
    """Feed streamed text; get back complete sentences as soon as they end. The first words of a reply go at the
    first clause break of two words or more instead ("Good question," then the rest), so the voice starts while
    the first sentence is still being written and synthesized: Kokoro takes 0.3 to 0.6 s for a whole sentence and
    about 0.15 s for a short clause."""

    def __init__(self) -> None:
        self.buf = ""
        self.in_code = False
        self.said_code = False
        self.first = True

    def feed(self, delta: str) -> list[str]:
        self.buf += delta
        out: list[str] = []
        while True:
            seg = self._next()
            if seg is None:
                break
            if seg:
                out.append(seg)
                self.first = False
        return out

    def flush(self) -> list[str]:
        rest, self.buf = self.buf, ""
        if self.in_code:
            return []
        s = speakable(rest)
        return [s] if s else []

    def _code_note(self) -> str:
        if self.said_code:
            return ""
        self.said_code = True
        return "I've put the code in the chat."

    def _next(self) -> str | None:
        b = self.buf
        if self.in_code:
            end = b.find(_FENCE)
            if end < 0:
                return None
            nl = b.find("\n", end)
            self.buf = b[nl + 1 :] if nl >= 0 else b[end + 3 :]
            self.in_code = False
            return self._code_note()
        fence = b.find(_FENCE)
        limit = fence if fence >= 0 else len(b)
        cut = self._boundary(b[:limit])
        if cut is None and self.first:
            cut = self._clause(b[:limit])
        if cut is not None:
            seg, self.buf = b[:cut], b[cut:]
            return speakable(seg)
        if fence >= 0:
            before = speakable(b[:fence])
            self.buf = b[fence + 3 :]
            self.in_code = True
            return before
        return None

    @staticmethod
    def _clause(b: str) -> int | None:
        """Index just past a comma, semicolon, colon or dash that closes a clause of two words or more."""
        for m in re.finditer(r"[,;:]\s+|\s[—–]\s+", b):
            head = b[: m.start()]
            # Not inside markup that the rest of the sentence closes (*single* and _underscore_ emphasis too, but
            # not a "* " list marker): try the next comma.
            inline = re.sub(r"(?m)^\s*[*+-]\s+", "", head).replace("**", "")
            if (head.count("**") % 2 or inline.count("*") % 2 or len(re.findall(r"(?<!\w)_|_(?!\w)", inline)) % 2
                    or head.count("`") % 2 or head.count("[") != head.count("]")):
                continue
            if len(head.split()) >= 2:
                return m.end()
        return None

    @staticmethod
    def _boundary(b: str) -> int | None:
        """Index just past the first sentence end in `b`, if one is certain."""
        for m in re.finditer(r"[.!?…]+[\"')\]]*(\s+)|\n\s*\n|\n(?=\s*(?:[-*+•]|\d+[.)])\s)", b):
            end = m.end()
            if m.group(0).strip() and m.group(1) is not None:
                word = re.search(r"([A-Za-z.]+)[.!?…]+[\"')\]]*\s+$", b[:end])
                if word and word.group(1).lower().rstrip(".") in _ABBREV:
                    continue
                if len(b[:end].strip()) < 2:
                    continue
            return end
        # A very long sentence: break at a comma so the voice can start.
        if len(b) > 220:
            i = b.rfind(", ", 80, 220)
            if i > 0:
                return i + 2
        return None
