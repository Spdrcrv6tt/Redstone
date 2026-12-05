def wc(text):
    """Return (lines, words, chars) for text."""
    lines = text.count("\n") + (1 if text and not text.endswith("\n") else 0)
    return lines, len(text.split()), len(text)


def top_words(text, n=3):
    counts = {}
    for w in text.lower().split():
        w = w.strip(".,!?;:\"'()")
        if w:
            counts[w] = counts.get(w, 0) + 1
    return sorted(counts.items(), key=lambda kv: -kv[1])[:n]
