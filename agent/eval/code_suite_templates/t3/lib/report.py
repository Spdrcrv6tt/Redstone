from lib.textutil import wc, top_words


def report(text):
    lines, words, chars = wc(text)
    top = ", ".join(f"{w} ({c})" for w, c in top_words(text))
    return f"{lines} lines, {words} words, {chars} chars. Top: {top}"
